/**
 * 子进程执行与环境检查。
 *
 * - `npm` 在 Windows 上必须经 shell 启动（Node 直接 spawn `.cmd` 会 EINVAL），
 *   与 `scripts/sdk-packages.mjs` 的做法保持一致；
 * - 参数始终以数组传入，拼接只发生在 Windows shell 这一层，且做了引号转义，
 *   绝不把用户输入拼进命令字符串；
 * - 环境检查在生成任何文件之前执行：Node 版本与 npm 可用性不满足直接 E_ENV。
 */
import { spawnSync } from "node:child_process";

import type { EnvironmentReport, Runner, SpawnResult } from "./types.js";
import { NODE_MINIMUM } from "./versions.js";

/** npm 的所需条件（文案用）：随 Node 发布，只要求可执行并通过 `npm --version` 自检。 */
const NPM_REQUIRED = "available (npm --version)";

/** Windows 下把单个参数安全地拼进 `cmd.exe` 命令行。 */
function quoteWindowsArg(argument: string): string {
  return /[\s"]/.test(argument)
    ? `"${argument.replace(/"/g, '""')}"`
    : argument;
}

function normalize(result: ReturnType<typeof spawnSync>): SpawnResult {
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    error: result.error ? result.error.message : undefined,
  };
}

/** 默认执行器：捕获 stdout/stderr，供 CLI 按 JSON 模式转发到 stderr。 */
export const defaultRunner: Runner = (command, args, options) => {
  const base = {
    cwd: options.cwd,
    encoding: "utf8" as const,
    stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  };
  if (process.platform === "win32" && command === "npm") {
    return normalize(
      spawnSync(`npm ${args.map(quoteWindowsArg).join(" ")}`, {
        ...base,
        shell: true,
      }),
    );
  }
  return normalize(spawnSync(command, args, base));
};

/** 解析 `24.18.0` / `v22.12.0` 之类的版本号；解析失败按 0.0.0 处理。 */
export function parseVersion(version: string): [number, number, number] {
  const match = version.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** `actual >= minimum` 的语义化比较。 */
export function satisfiesMinimum(actual: string, minimum: string): boolean {
  const left = parseVersion(actual);
  const right = parseVersion(minimum);
  for (let index = 0; index < 3; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return true;
}

/**
 * 环境检查：Node 版本（主版本 22、次版本 12 以上）与 npm 可用性。
 *
 * `runner` 可注入，测试无需真的启动 npm。
 */
export function checkEnvironment(
  runner: Runner,
  cwd: string,
): EnvironmentReport {
  const nodeActual = process.versions.node;
  const nodeOk = satisfiesMinimum(nodeActual, NODE_MINIMUM);

  let npmActual = "unavailable";
  let npmOk = false;
  try {
    const probe = runner("npm", ["--version"], { cwd });
    const version = `${probe.stdout ?? ""}${probe.stderr ?? ""}`.trim();
    if (probe.status === 0 && version !== "") {
      npmActual = version.split(/\s+/)[0] ?? version;
      npmOk = true;
    } else if (probe.error !== undefined && probe.error !== "") {
      npmActual = probe.error;
    } else if (version !== "") {
      npmActual = version.split(/\s+/)[0] ?? version;
    }
  } catch (error) {
    npmActual = error instanceof Error ? error.message : String(error);
  }

  return {
    node: { required: `>=${NODE_MINIMUM}`, actual: nodeActual, ok: nodeOk },
    npm: { required: NPM_REQUIRED, actual: npmActual, ok: npmOk },
  };
}

/** 把子进程输出切成非空行（保留原始顺序，stdout 在前 stderr 在后）。 */
export function splitOutput(result: SpawnResult): string[] {
  const text = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line !== "");
}
