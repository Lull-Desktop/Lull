#!/usr/bin/env node
/**
 * 隔离环境 smoke：只用 release 目录里的 tarball，在仓库外创建三类真实工程并独立校验。
 *
 *   node scripts/release-smoke.mjs [--dir artifacts/release] [--no-preview] [--keep]
 *                                  [--types game,scene,widget]
 *
 * 流程：
 * 1. 校验 release manifest（10 个发布单元、摘要全部匹配）；
 * 2. 把 `@lull-ext/create-extension` tarball 解到系统临时目录（仓库外），直接执行其 bin，
 *    不依赖全局安装/npx；生成工程时用 `--deps <release-dir>` 把 @lull-ext/* 依赖指向本地 tarball；
 * 3. 每个工程要求 creator 退出码 0、stdout JSON `ok:true, installed:true, verified:true`；
 * 4. 再独立跑一次 `npm run check`，要求退出码 0；
 * 5. （默认）在 widget 工程启动 `npm run dev -- --port <空闲端口>`，轮询
 *    `/__lull__/ready`（30s 内）确认 200 + `kind: "widget"`，然后杀掉整个进程树；
 *    CI 可用 `--no-preview` 跳过，速度更快；
 * 6. 输出紧凑表格；任何一步失败最终退出码为 1；默认清理临时目录（--keep 保留以便排查）。
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  DEFAULT_RELEASE_DIR,
  displayPath,
  formatBytes,
  log,
  parseArgs,
  printTable,
  ROOT,
  runCommand,
  runNode,
  runNpm,
  validateReleaseManifest,
  warn,
} from "./release-lib.mjs";

const HELP = `隔离环境 smoke（真实 tarball → 三类工程 → 独立校验 → 可选预览探活）

用法
  node scripts/release-smoke.mjs [选项]

选项
  --dir <dir>          release 目录（manifest.json + tarball），默认 artifacts/release
  --no-preview         跳过 widget 工程的 dev server / __lull__/ready 探活
  --keep               保留临时目录（默认结束后删除；目录始终在仓库之外）
  --types <list>       只测指定类型，逗号分隔（game,scene,widget），默认三类全测
  --help               显示本帮助

退出码：0 全部通过；1 任一步失败；2 参数错误。
`;

/** 检查 child 是否位于 parent 内（处理跨盘符：F:\\ vs C:\\ 时 relative 返回绝对路径）。 */
function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && !rel.startsWith("..") && !rel.includes(":");
}

function extractTarball(tarball, destDir) {
  mkdirSync(destDir, { recursive: true });
  const probe = runCommand("tar", ["--version"], { capture: true });
  if (probe.status !== 0) {
    throw new Error(
      "找不到 tar 命令：解包 tarball 需要 Windows 10+ / Linux / macOS 自带的 tar；" +
        "若确实没有，请在 CI 上安装 tar 或改用支持 tar 的镜像。",
    );
  }
  const result = runCommand("tar", ["-xzf", tarball, "-C", destDir], { capture: true });
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    throw new Error(`解包失败：${tarball}\n${detail}`);
  }
}

function parseCreatorResult(stdout) {
  const text = `${stdout ?? ""}`.trim();
  if (text === "") return { ok: false, problem: "creator stdout 为空，未返回 JSON" };
  try {
    return { ok: true, payload: JSON.parse(text) };
  } catch (error) {
    return { ok: false, problem: `creator stdout 不是单个 JSON：${error.message}` };
  }
}

function tail(text, lines = 20) {
  return `${text ?? ""}`
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-lines)
    .join("\n");
}

/** 用一个临时 TCP server 取一个当前空闲的端口（只保证取号时可用）。 */
function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port > 0 ? resolvePort(port) : reject(new Error("无法分配空闲端口"))));
    });
  });
}

/** 跨平台杀掉整棵子进程树（npm run dev → vite）。 */
function killTree(child) {
  if (!child || child.pid === undefined) return Promise.resolve();
  const pid = child.pid;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    return Promise.resolve();
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // 已经退出
    }
  }
  return new Promise((resolveDone) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // 已经退出
      }
      resolveDone();
    }, 3000);
    timer.unref?.();
    child.once("exit", () => {
      clearTimeout(timer);
      resolveDone();
    });
  });
}

function spawnNpm(args, options) {
  const env = { ...process.env, BROWSER: "none", ...(options.env ?? {}) };
  if (process.platform === "win32") {
    const quoted = args.map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg));
    return spawn(`npm ${quoted.join(" ")}`, {
      cwd: options.cwd,
      env,
      shell: true,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  }
  return spawn("npm", args, {
    cwd: options.cwd,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** 轮询 `/__lull__/ready` 直到 200 + kind 匹配；返回就绪 JSON。 */
async function waitForReady(port, expectedKind, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/__lull__/ready`, {
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) {
        const payload = await response.json();
        if (payload?.ok === true && payload.kind === expectedKind) {
          return { ok: true, payload };
        }
        lastError = `ready 返回 JSON 不匹配：${JSON.stringify(payload)}`;
      } else {
        lastError = `HTTP ${response.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  return { ok: false, error: lastError };
}

async function checkPreview(projectDir, logPath) {
  const port = await freePort();
  const child = spawnNpm(["run", "dev", "--", "--port", String(port)], { cwd: projectDir });
  const chunks = [];
  const collect = (chunk) => {
    chunks.push(`${chunk}`);
    if (chunks.length > 400) chunks.splice(0, chunks.length - 400);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  try {
    const ready = await waitForReady(port, "widget");
    if (!ready.ok) {
      return {
        ok: false,
        problem: `30s 内 /__lull__/ready 未就绪：${ready.error}`,
        log: tail(chunks.join(""), 25),
      };
    }
    const preview = await fetch(`http://127.0.0.1:${port}/__lull__/preview`, {
      signal: AbortSignal.timeout(5000),
    });
    const html = preview.ok ? await preview.text() : "";
    if (!preview.ok || !html.includes("__lull__/mock")) {
      return {
        ok: false,
        problem: `/__lull__/preview 不是模拟宿主页面（HTTP ${preview.status}）`,
        log: tail(chunks.join(""), 25),
      };
    }
    return {
      ok: true,
      port,
      ready: ready.payload,
      previewBytes: Buffer.byteLength(html),
    };
  } finally {
    writeFileSync(logPath, chunks.join(""), "utf8");
    await killTree(child);
  }
}

async function main(argv) {
  const args = parseArgs(argv, {
    dir: "string",
    "no-preview": "boolean",
    keep: "boolean",
    types: "string",
    help: "boolean",
  });
  const unknown = Object.keys(args).filter((key) => key.startsWith("unknown:"));
  if (unknown.length > 0) {
    warn(`未知参数：${unknown.map((key) => key.slice("unknown:".length)).join(", ")}`);
    log(HELP);
    return 2;
  }
  if (args.help) {
    log(HELP);
    return 0;
  }

  const allTypes = ["game", "scene", "widget"];
  const types = typeof args.types === "string" ? args.types.split(",").map((type) => type.trim()) : allTypes;
  const badTypes = types.filter((type) => !allTypes.includes(type));
  if (badTypes.length > 0) {
    warn(`--types 只支持 game,scene,widget，实际包含 ${badTypes.join(", ")}`);
    return 2;
  }

  const releaseDir = resolve(args.dir ?? DEFAULT_RELEASE_DIR);
  const check = validateReleaseManifest(releaseDir, { allowPartial: false });
  if (!check.ok) {
    warn(`release manifest 校验失败（${check.problems.length} 项）：`);
    for (const problem of check.problems) warn(`  - ${problem}`);
    return 1;
  }
  log(
    `release 目录：${displayPath(releaseDir)}（${check.units.length} 个发布单元，` +
      `总共 ${formatBytes(check.units.reduce((sum, unit) => sum + unit.bytes, 0))}）`,
  );

  const creator = check.units.find((unit) => unit.name === "@lull-ext/create-extension");
  if (!creator) {
    warn("manifest 中缺少 @lull-ext/create-extension");
    return 1;
  }

  // Windows 的 %TEMP% 可能是 8.3 短名（GitHub runner 就是 C:\Users\RUNNER~1\...）。
  // Vite 的多入口 HTML 构建按模块 id 精确匹配，短路径会产生
  // "No matching HTML proxy module found"，所以临时目录统一取真实长路径。
  const tempBase = realpathSync.native(tmpdir());
  const tempRoot = realpathSync.native(
    mkdtempSync(join(tmpdir(), "lull-release-smoke-")),
  );
  // 防御性断言：临时目录必须在系统临时目录下，且不能在仓库内（避免污染工作区）。
  if (!isInside(tempBase, tempRoot)) {
    warn(`临时目录异常（不在系统临时目录下）：${tempRoot}`);
    return 1;
  }
  if (isInside(ROOT, tempRoot)) {
    warn(`临时目录不能位于仓库内：${tempRoot}`);
    return 1;
  }
  log(`临时目录：${tempRoot}（仓库之外）`);

  const creatorDir = join(tempRoot, "creator");
  let exitCode = 0;
  const rows = [];
  try {
    extractTarball(creator.absFile, creatorDir);
    const creatorBin = join(creatorDir, "package", "bin", "create-extension.mjs");
    if (!existsSync(creatorBin)) {
      warn(`解包后找不到 creator bin：${creatorBin}`);
      return 1;
    }

    let widgetProject = null;
    for (const type of types) {
      const projectDir = join(tempRoot, "projects", type);
      mkdirSync(projectDir, { recursive: true });
      const startedAt = Date.now();
      log("");
      log(`[${type}] 创建工程：node <creator>/bin/create-extension.mjs ... --type ${type} --deps <release>`);
      const created = runNode(
        [creatorBin, projectDir, "--type", type, "--json", "--deps", releaseDir],
        { cwd: tempRoot, capture: true, timeout: 15 * 60 * 1000 },
      );
      let creatorOk = false;
      let creatorProblem = "";
      let payload = null;
      if (created.status !== 0) {
        creatorProblem = `creator 退出码 ${String(created.status)}：${tail(created.stderr, 12)}`;
      } else {
        const parsed = parseCreatorResult(created.stdout);
        if (!parsed.ok) {
          creatorProblem = parsed.problem;
        } else {
          payload = parsed.payload;
          creatorOk =
            payload.ok === true && payload.installed === true && payload.verified === true;
          if (!creatorOk) {
            creatorProblem =
              `JSON 契约不符：ok=${String(payload.ok)} installed=${String(payload.installed)} ` +
              `verified=${String(payload.verified)}`;
          }
        }
      }
      if (!creatorOk) {
        warn(`[${type}] 创建失败：${creatorProblem}`);
        exitCode = 1;
        rows.push([type, "FAIL", "-", "-", "-", `${Date.now() - startedAt} ms`]);
        continue;
      }
      log(
        `[${type}] creator ok：${payload.id}（SDK ${payload.sdkVersion}，` +
          `installed=${payload.installed}, verified=${payload.verified}）`,
      );

      // 独立重跑 npm run check：不信任 creator 的 verified，自己再确认一次。
      const independentStartedAt = Date.now();
      const independent = runNpm(["run", "check"], {
        cwd: projectDir,
        capture: true,
        env: { CI: "1" },
      });
      const independentOk = independent.status === 0;
      if (!independentOk) {
        warn(`[${type}] 独立 npm run check 失败（exit ${String(independent.status)}）：`);
        warn(tail(`${independent.stdout ?? ""}${independent.stderr ?? ""}`, 25));
        exitCode = 1;
      }
      log(
        `[${type}] 独立 npm run check：${independentOk ? "PASS" : "FAIL"}` +
          `（${Date.now() - independentStartedAt} ms）`,
      );
      rows.push([
        type,
        "PASS",
        String(payload.installed),
        String(payload.verified),
        independentOk ? "PASS" : "FAIL",
        `${Date.now() - startedAt} ms`,
      ]);
      if (type === "widget" && independentOk) widgetProject = projectDir;
    }

    // 预览探活：只在 widget 工程上做（模拟宿主由 extension-tools 的 Vite 插件提供）。
    let preview = null;
    if (!args["no-preview"] && types.includes("widget") && widgetProject !== null) {
      log("");
      log("[widget] 启动 npm run dev -- --port <free>，轮询 /__lull__/ready ...");
      const startedAt = Date.now();
      try {
        preview = await checkPreview(widgetProject, join(tempRoot, "preview.log"));
      } catch (error) {
        preview = { ok: false, problem: error instanceof Error ? error.message : String(error) };
      }
      if (preview.ok) {
        log(
          `[widget] 预览就绪：kind=${preview.ready.kind}，port=${preview.port}，` +
            `preview ${preview.previewBytes} B（${Date.now() - startedAt} ms）`,
        );
      } else {
        warn(`[widget] 预览探活失败：${preview.problem}`);
        if (preview.log) warn(preview.log);
        exitCode = 1;
      }
    } else if (args["no-preview"]) {
      log("");
      log("已跳过预览探活（--no-preview）。");
    }

    log("");
    printTable(["类型", "创建", "installed", "verified", "npm run check", "耗时"], rows);
    if (preview) {
      log("");
      log(
        `预览：${preview.ok ? `PASS（/__lull__/ready kind=${preview.ready.kind}，HTTP ${preview.port}）` : "FAIL"}`,
      );
    }
    if (exitCode === 0) {
      log(`smoke 通过：${types.length} 个工程全部创建成功、独立校验通过。`);
    }
  } finally {
    if (args.keep) {
      log(`保留临时目录：${tempRoot}`);
    } else {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }
  return exitCode;
}

process.exitCode = await main(process.argv.slice(2));