/**
 * `lull-ext-tools` 命令行：校验、生成完整性信息、打包。
 *
 * 输出契约（与创建流程/Agent 对接）：
 * - stdout 只输出人类可读进度或 `--json` 的单个 JSON 对象；
 * - 退出码 0 = 成功，1 = 校验/打包失败，2 = 用法错误；
 * - `--json` 模式不交互，错误也以结构化 JSON 输出。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeIntegrity } from "./digest.js";
import { PackError, packExtension } from "./pack.js";
import type { ExtensionType } from "./types.js";
import { detectKind, formatReport, validatePackage } from "./validate/index.js";

const VERSION = "0.1.0";
const SCHEMA_VERSION = 1;

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function usage(message?: string): CommandResult {
  const help = `lull-ext-tools v${VERSION} — Lull 扩展产物工具

用法
  lull-ext-tools check <dir> [--kind game|scene|widget] [--strict] [--json] [--expect-dir-name]
  lull-ext-tools integrity <dir> [--json]
  lull-ext-tools pack <dir> [--out <dir>] [--kind <type>] [--allow-warnings] [--json]
  lull-ext-tools kind <dir> [--json]

说明
  check      按宿主规则校验安装产物（默认 strict：warnings 也算失败）
  integrity  重算并写入完整性摘要（scene 写 catalog.json，widget/game 写 .lull-integrity.json）
  pack       校验通过后从产物目录生成可安装 ZIP
`;
  return {
    exitCode: 2,
    stdout: message ? `${message}\n\n${help}` : help,
    stderr: "",
  };
}

interface Flags {
  [key: string]: string | boolean | undefined;
}

function parseArgs(argv: readonly string[]): {
  command?: string;
  positional: string[];
  flags: Flags;
} {
  const positional: string[] = [];
  const flags: Flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const [rawKey = "", inline] = body.split("=");
    const key = rawKey.replace(/-([a-z])/g, (_, ch: string) =>
      ch.toUpperCase(),
    );
    if (inline !== undefined) {
      flags[key] = inline;
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("-")) {
      flags[key] = next;
      index += 1;
    } else {
      flags[key] = true;
    }
  }
  const [command, ...rest] = positional;
  return { command, positional: rest, flags };
}

function asKind(value: unknown): ExtensionType | undefined {
  if (value === "game" || value === "scene" || value === "widget") return value;
  return undefined;
}

function json(output: unknown): string {
  return `${JSON.stringify(output, null, 2)}\n`;
}

export function run(argv: readonly string[]): CommandResult {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h")
    return usage();
  if (argv[0] === "--version" || argv[0] === "-v")
    return { exitCode: 0, stdout: `${VERSION}\n`, stderr: "" };

  const { command, positional, flags } = parseArgs(argv);
  const target = positional[0];
  const wantJson = flags.json === true;
  const kind = asKind(flags.kind);
  if (flags.kind !== undefined && kind === undefined) {
    return usage(
      `--kind 只能是 game / scene / widget（实际 ${String(flags.kind)}）`,
    );
  }

  if (command === "kind") {
    if (!target) return usage("kind 需要目录参数");
    const detected = detectKind(target);
    if (wantJson) {
      return {
        exitCode: detected.kind ? 0 : 1,
        stdout: json({
          schemaVersion: SCHEMA_VERSION,
          command: "kind",
          ok: detected.kind !== null,
          kind: detected.kind,
          found: detected.found,
          reason: detected.reason,
        }),
        stderr: "",
      };
    }
    if (!detected.kind)
      return {
        exitCode: 1,
        stdout: "",
        stderr: `无法确定扩展类型：${detected.reason ?? "未知原因"}`,
      };
    return { exitCode: 0, stdout: `${detected.kind}\n`, stderr: "" };
  }

  if (command !== "check" && command !== "integrity" && command !== "pack") {
    return usage(`未知命令：${String(command)}`);
  }
  if (!target) return usage(`${command} 需要目录参数`);

  if (command === "check") {
    const strict = flags.strict !== false;
    const report = validatePackage(target, {
      kind,
      strict,
      expectDirName: flags.expectDirName === true,
    });
    if (wantJson) {
      return {
        exitCode: report.ok ? 0 : 1,
        stdout: json({
          schemaVersion: SCHEMA_VERSION,
          command: "check",
          ...report,
        }),
        stderr: "",
      };
    }
    const text = formatReport(report);
    return report.ok
      ? { exitCode: 0, stdout: text, stderr: "" }
      : { exitCode: 1, stdout: "", stderr: text };
  }

  if (command === "integrity") {
    const detected = kind ?? detectKind(target).kind;
    if (!detected) {
      const message = detectKind(target).reason ?? "无法确定扩展类型";
      if (wantJson) {
        return {
          exitCode: 1,
          stdout: json({
            schemaVersion: SCHEMA_VERSION,
            command: "integrity",
            ok: false,
            error: { code: "P-KIND", message },
          }),
          stderr: "",
        };
      }
      return { exitCode: 1, stdout: "", stderr: message };
    }
    try {
      const written = writeIntegrity(target, detected);
      if (wantJson) {
        return {
          exitCode: 0,
          stdout: json({
            schemaVersion: SCHEMA_VERSION,
            command: "integrity",
            ok: true,
            kind: detected,
            digest: written.digest,
            file: written.file,
          }),
          stderr: "",
        };
      }
      return {
        exitCode: 0,
        stdout: `已写入完整性摘要：${detected} ${written.digest.slice(0, 12)}…\n${written.file}\n`,
        stderr: "",
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (wantJson) {
        return {
          exitCode: 1,
          stdout: json({
            schemaVersion: SCHEMA_VERSION,
            command: "integrity",
            ok: false,
            error: { code: "P-INTEGRITY", message },
          }),
          stderr: "",
        };
      }
      return { exitCode: 1, stdout: "", stderr: message };
    }
  }

  // pack
  const allowWarnings = flags.allowWarnings === true;
  try {
    const report = validatePackage(target, { kind, strict: !allowWarnings });
    const result = packExtension(target, {
      kind,
      out: typeof flags.out === "string" ? flags.out : undefined,
      report,
      check: false,
    });
    if (wantJson) {
      return {
        exitCode: 0,
        stdout: json({
          schemaVersion: SCHEMA_VERSION,
          command: "pack",
          ok: true,
          result,
        }),
        stderr: "",
      };
    }
    return {
      exitCode: 0,
      stdout: `已生成安装包\n  kind    ${result.kind}\n  id      ${result.id}\n  version ${result.version}\n  digest  ${result.digest}\n  files   ${result.files}\n  output  ${result.file}\n`,
      stderr: "",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const report = error instanceof PackError ? error.report : undefined;
    if (wantJson) {
      return {
        exitCode: 1,
        stdout: json({
          schemaVersion: SCHEMA_VERSION,
          command: "pack",
          ok: false,
          error: { code: "PACK-FAILED", stage: "pack", message },
          report,
        }),
        stderr: "",
      };
    }
    const detail = report ? formatReport(report) : message;
    return { exitCode: 1, stdout: "", stderr: detail };
  }
}

export function main(argv: readonly string[]): number {
  const result = run(argv);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  return result.exitCode;
}

/** 读自己 package.json 的版本（用于 --version 之外的信息）。 */
export function packageVersion(): string {
  try {
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), "package.json"), "utf8"),
    ) as { version?: string };
    return manifest.version ?? VERSION;
  } catch {
    return VERSION;
  }
}
