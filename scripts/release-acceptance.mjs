#!/usr/bin/env node
/**
 * 公开链路验收：用本地 registry 冒充已发布的 `@lull-ext` scope，跑真实的
 * `npx @lull-ext/create-extension@latest . --type <type> --json`，并独立复核产物。
 *
 *   node scripts/release-acceptance.mjs [--dir artifacts/release]
 *                                       [--types game,scene,widget]
 *                                       [--keep] [--no-preview]
 *
 * 与 `release-smoke.mjs` 的区别：smoke 用 `--deps <tarball 目录>` 把依赖改写成
 * `file:`，只能证明「本地 tarball 能装」；本脚本走的是**发布后真实链路**：
 * - registry 里 `@lull-ext/*` 由 manifest 的 tarball 提供（metadata + integrity 实算）；
 * - vite / typescript / esbuild 等来自上游 registry 的透明代理；
 * - 生成工程的 package.json 必须是 registry 版本号（不是 `file:`），证明解析成功。
 *
 * 步骤
 * 1. release 目录没有 manifest.json 时先跑 `scripts/release-pack.mjs --out <dir>`；
 * 2. 进程内启动 `scripts/release-registry.mjs`（临时端口）；
 * 3. 在系统临时目录（仓库外）为每个类型跑真实的 npx 创建命令；
 * 4. 校验 creator JSON 契约（ok/installed/verified）与工程依赖版本；
 * 5. 每个工程独立跑 `npm run check` / `npm run pack`，核对安装包文件；
 * 6. （默认）在 widget 工程起 dev server，探活 `/__lull__/ready` 后杀掉进程树；
 * 7. 打印表格 + registry 请求证据；默认清理临时目录，退出码非 0 表示失败。
 *
 * 注意：`scripts/release-pack.mjs` 的目录参数是 `--out`（不是 `--dir`）；本脚本按它的
 * 真实接口调用，同时接受 `--dir` 作为 release 目录（与 smoke 保持一致）。
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import {
  DEFAULT_RELEASE_DIR,
  ROOT,
  displayPath,
  formatBytes,
  log,
  parseArgs,
  printTable,
  readJson,
  validateReleaseManifest,
  warn,
} from "./release-lib.mjs";
import { DEFAULT_PROXY_REGISTRY, startRegistry } from "./release-registry.mjs";

const HELP = `公开链路验收（本地 registry → 真实 npx create → 独立 check/pack → 可选预览探活）

用法
  node scripts/release-acceptance.mjs [选项]

选项
  --dir <dir>          release 目录（manifest.json + tarball），默认 artifacts/release
  --types <list>       只测指定类型，逗号分隔（game,scene,widget），默认三类全测
  --no-preview         跳过 widget 工程的 dev server / __lull__/ready 探活
  --keep               保留临时目录（默认结束后删除；目录始终在仓库之外）
  --help               显示本帮助

退出码：0 全部通过；1 任一步失败；2 参数错误。
`;

const ALL_TYPES = ["game", "scene", "widget"];
const CREATE_TIMEOUT_MS = 15 * 60 * 1000;
const SCRIPT_TIMEOUT_MS = 10 * 60 * 1000;
const TOOLS_TIMEOUT_MS = 5 * 60 * 1000;
const PREVIEW_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// 进程 / 环境工具（Windows 上 npm / npx 是 .cmd，必须经 shell）
// ---------------------------------------------------------------------------

function quoteShellArg(argument) {
  return /[\s"]/.test(argument) ? `"${argument.replace(/"/g, '""')}"` : argument;
}

/** 同步执行任务的替换：异步 spawn + 收集输出。
 *
 * 关键：registry 跑在本进程内，**不能用 spawnSync** —— 它会阻塞事件循环，
 * 子进程向本地 registry 发 metadata 请求时永远等不到响应（npm FETCH_ERROR 超时）。
 */
function collectStream(stream, cap = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  stream?.on("data", (chunk) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(buffer);
    size += buffer.length;
    while (size > cap && chunks.length > 1) size -= chunks.shift().length;
  });
  return {
    text: () => Buffer.concat(chunks).toString("utf8"),
  };
}

/** 等子进程结束（含超时杀进程树）；永不 reject。 */
function waitForChild(child, timeoutMs) {
  return new Promise((resolvePromise) => {
    const stdout = collectStream(child.stdout);
    const stderr = collectStream(child.stderr);
    let settled = false;
    let timedOut = false;
    let timer = null;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolvePromise({
        status: result.status ?? null,
        signal: result.signal ?? null,
        stdout: stdout.text(),
        stderr: stderr.text(),
        error: result.error,
        timedOut,
      });
    };
    timer = setTimeout(() => {
      timedOut = true;
      void killTree(child);
    }, timeoutMs);
    child.on("error", (error) => settle({ error }));
    child.on("close", (status, signal) => settle({ status, signal }));
  });
}

/** 异步执行 npx/npm（Windows 上经 shell 以找到 .cmd）。返回 {status, stdout, stderr, …}。 */
function runCliAsync(command, args, options = {}) {
  const env = { ...process.env, ...(options.env ?? {}) };
  const stdio = ["ignore", "pipe", "pipe"];
  const child =
    process.platform === "win32"
      ? spawn(`${command} ${args.map(quoteShellArg).join(" ")}`, {
          cwd: options.cwd ?? ROOT,
          env,
          shell: true,
          stdio,
          windowsHide: true,
        })
      : spawn(command, args, { cwd: options.cwd ?? ROOT, env, stdio, detached: true });
  return waitForChild(child, options.timeoutMs ?? SCRIPT_TIMEOUT_MS);
}

/** 异步用当前 Node 执行一个脚本（不经过 shell，路径带空格也安全）。 */
function runNodeAsync(args, options = {}) {
  const child = spawn(process.execPath, args, {
    cwd: options.cwd ?? ROOT,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  return waitForChild(child, options.timeoutMs ?? SCRIPT_TIMEOUT_MS);
}

/** npm 子进程环境：全部指向本地 registry，并禁用 audit/fund、隔离缓存。 */
function buildNpmEnv(registryUrl, npmCacheDir) {
  return {
    CI: "1",
    BROWSER: "none",
    NO_COLOR: "1",
    npm_config_registry: registryUrl,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_cache: npmCacheDir,
    npm_config_prefer_online: "true",
    npm_config_update_notifier: "false",
    npm_config_fetch_retries: "2",
    npm_config_fetch_timeout: "180000",
  };
}

/** 异步启动 `npm run dev`（独立进程组，方便整树杀掉）。 */
function spawnNpmDetached(args, options) {
  const env = { ...process.env, ...(options.env ?? {}) };
  if (process.platform === "win32") {
    return spawn(`npm ${args.map(quoteShellArg).join(" ")}`, {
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

function tail(text, lines = 20) {
  return `${text ?? ""}`
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-lines)
    .join("\n");
}

function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && !rel.startsWith("..") && !rel.includes(":");
}

/** 临时目录在 Windows 上可能被杀掉的进程短暂占用，删除失败时重试。 */
async function removeTree(dir) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch (error) {
      if (attempt === 2) {
        warn(`清理临时目录失败（可手动删除）：${dir}（${error instanceof Error ? error.message : String(error)}）`);
        return false;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 400));
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// creator JSON / 工程产物校验
// ---------------------------------------------------------------------------

function parseCreatorPayload(stdout) {
  const text = `${stdout ?? ""}`.trim();
  if (text === "") return { ok: false, problem: "creator stdout 为空，未返回 JSON" };
  try {
    return { ok: true, payload: JSON.parse(text) };
  } catch {
    // npx 偶尔会在 stdout 前置一行提示；退化为截取第一个 { 到最后一个 } 再解析。
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return { ok: true, payload: JSON.parse(text.slice(start, end + 1)) };
      } catch {
        // fallthrough
      }
    }
    return { ok: false, problem: "creator stdout 不是单个 JSON 对象" };
  }
}

function sameDirectory(left, right) {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** 模板里应该写入的 @lull-ext/* 精确版本（以 extension-compat.json 为准）。 */
function expectedDependencies(type, compat) {
  const expected = new Map();
  const sdkName = `@lull-ext/${type}-sdk`;
  if (typeof compat.sdk?.[sdkName] === "string") {
    expected.set(sdkName, compat.sdk[sdkName]);
  }
  const toolsVersion = compat.tools?.["@lull-ext/extension-tools"];
  if (typeof toolsVersion === "string") {
    expected.set("@lull-ext/extension-tools", toolsVersion);
  }
  return expected;
}

/**
 * 证明依赖是「registry 解析」而不是 `file:`：
 * 1. package.json 里每个 @lull-ext/* 必须是兼容矩阵里的精确版本；
 * 2. node_modules 里实际安装的版本必须一致（说明 tarball 真的来自 registry）。
 */
function auditRegistryResolution(projectDir, type, compat) {
  const problems = [];
  const manifestPath = join(projectDir, "package.json");
  if (!existsSync(manifestPath)) {
    return [`缺少生成的 package.json：${manifestPath}`];
  }
  const manifest = readJson(manifestPath);
  const expected = expectedDependencies(type, compat);
  const found = new Map();
  for (const section of ["dependencies", "devDependencies"]) {
    const dependencies = manifest[section];
    if (dependencies === undefined || dependencies === null) continue;
    for (const [name, spec] of Object.entries(dependencies)) {
      if (!name.startsWith("@lull-ext/")) continue;
      if (typeof spec !== "string") {
        problems.push(`${name} 的版本不是字符串：${JSON.stringify(spec)}`);
        continue;
      }
      if (spec.startsWith("file:") || spec.includes(":\\") || spec.includes(".tgz")) {
        problems.push(`${name} 仍是本地 tarball 规格：${spec}（没有走 registry）`);
        continue;
      }
      const want = expected.get(name);
      if (want === undefined) {
        problems.push(`出现兼容矩阵之外的 @lull-ext/* 依赖：${name}@${spec}`);
        continue;
      }
      found.set(name, spec);
      if (spec !== want) {
        problems.push(`${name} 版本 ${spec}，期望 ${want}`);
      }
    }
  }
  for (const [name, want] of expected) {
    const spec = found.get(name);
    if (spec === undefined) {
      problems.push(`package.json 缺少依赖 ${name}@${want}`);
      continue;
    }
    const installedManifest = join(projectDir, "node_modules", ...name.split("/"), "package.json");
    if (!existsSync(installedManifest)) {
      problems.push(`node_modules 中缺少 ${name}（npm install 未从 registry 解析）`);
      continue;
    }
    const installed = readJson(installedManifest);
    if (installed.version !== want) {
      problems.push(`已安装 ${name} 版本 ${String(installed.version)}，期望 ${want}`);
    }
  }
  return problems;
}

/** 从生成的工程清单里读 id / version，推导 `npm run pack` 的预期产物名。 */
function readExtensionIdentity(projectDir, type, compat) {
  const manifestFile = compat.contracts?.[type]?.manifestFile;
  if (typeof manifestFile !== "string") {
    return { problem: `extension-compat.json 缺少 contracts.${type}.manifestFile` };
  }
  const manifestPath = join(projectDir, manifestFile);
  if (!existsSync(manifestPath)) {
    return { problem: `缺少工程清单 ${manifestFile}` };
  }
  const manifest = readJson(manifestPath);
  if (type === "scene") {
    const scene = Array.isArray(manifest.scenes) ? manifest.scenes[0] : undefined;
    if (typeof scene?.id !== "string" || typeof scene?.version !== "string") {
      return { problem: "catalog.json 缺少 scenes[0].id / version" };
    }
    return { id: scene.id, version: scene.version };
  }
  if (typeof manifest.id !== "string" || typeof manifest.version !== "string") {
    return { problem: `${manifestFile} 缺少 id / version` };
  }
  return { id: manifest.id, version: manifest.version };
}

/** 独立用已安装的 @lull-ext/extension-tools 复核 dist（不依赖工程 scripts）。 */
async function checkInstalledTools(projectDir, type) {
  const bin = join(projectDir, "node_modules", "@lull-ext", "extension-tools", "bin", "lull-ext-tools.mjs");
  if (!existsSync(bin)) {
    return { ok: false, problem: "缺少已安装的 @lull-ext/extension-tools bin，无法复核 dist" };
  }
  const result = await runNodeAsync(
    [bin, "check", "dist", "--kind", type, "--strict", "--json"],
    { cwd: projectDir, timeoutMs: TOOLS_TIMEOUT_MS },
  );
  if (result.timedOut) {
    return { ok: false, problem: "lull-ext-tools check 超时" };
  }
  if (result.status !== 0) {
    return {
      ok: false,
      problem: `lull-ext-tools check 失败（exit ${String(result.status)}）：${tail(result.stderr, 10)}`,
    };
  }
  try {
    const payload = JSON.parse(`${result.stdout ?? ""}`.trim());
    if (payload.ok !== true) {
      return { ok: false, problem: "lull-ext-tools check JSON 不是 ok:true" };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, problem: "lull-ext-tools check stdout 不是 JSON" };
  }
}

// ---------------------------------------------------------------------------
// 预览探活
// ---------------------------------------------------------------------------

async function waitForReady(port, expectedKind, timeoutMs = PREVIEW_TIMEOUT_MS) {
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

async function checkPreview(projectDir, env, logPath) {
  const port = await freePort();
  const child = spawnNpmDetached(["run", "dev", "--", "--port", String(port)], {
    cwd: projectDir,
    env,
  });
  const chunks = [];
  const collect = (chunk) => {
    chunks.push(`${chunk}`);
    if (chunks.length > 400) chunks.splice(0, chunks.length - 400);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  try {
    const ready = await waitForReady(port, "widget");
    if (!ready.ok) {
      return {
        ok: false,
        problem: `${PREVIEW_TIMEOUT_MS / 1000}s 内 /__lull__/ready 未就绪：${ready.error}`,
        output: tail(chunks.join(""), 25),
      };
    }
    return { ok: true, port, ready: ready.payload };
  } finally {
    try {
      writeFileSync(logPath, chunks.join(""), "utf8");
    } catch {
      // 日志写失败不影响结论
    }
    await killTree(child);
  }
}

// ---------------------------------------------------------------------------
// registry 请求证据
// ---------------------------------------------------------------------------

function proxyNameFromPath(pathAndSearch) {
  const pathname = `${pathAndSearch ?? "/"}`.split("?")[0];
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return "/";
  let first;
  try {
    first = decodeURIComponent(segments[0]);
  } catch {
    first = segments[0];
  }
  if (first.startsWith("@") && segments[1] !== undefined && !segments[1].startsWith("-")) {
    return `${first}/${segments[1]}`;
  }
  return first;
}

function addCount(map, key, amount = 1) {
  map.set(key, (map.get(key) ?? 0) + amount);
}

function summarizeRegistryRequests(requests) {
  const lullMetadata = new Map();
  const lullTarballs = new Map();
  const proxied = new Map();
  let cacheHits = 0;
  for (const entry of requests) {
    if (entry.kind === "metadata" && typeof entry.name === "string") {
      addCount(lullMetadata, entry.name);
    } else if (entry.kind === "tarball" && typeof entry.name === "string") {
      addCount(lullTarballs, entry.name);
    } else if (entry.kind === "proxy") {
      addCount(proxied, proxyNameFromPath(entry.path));
      if (entry.source === "cache") cacheHits += 1;
    }
  }
  return { lullMetadata, lullTarballs, proxied, cacheHits, total: requests.length };
}

function formatCounts(map, limit = 12) {
  const entries = [...map.entries()].sort((left, right) => right[1] - left[1]);
  const shown = entries.slice(0, limit).map(([name, count]) => `${name}×${count}`);
  if (entries.length > limit) shown.push(`…(+${entries.length - limit})`);
  return shown.join(", ");
}

function buildRegistryEvidence(summary, requiredUnits) {
  const problems = [];
  for (const name of requiredUnits) {
    if (!summary.lullMetadata.has(name)) {
      problems.push(`registry 没有收到 ${name} 的 metadata 请求（依赖可能没走 registry）`);
    }
  }
  if (summary.lullTarballs.size === 0) {
    problems.push("registry 没有收到任何 @lull-ext/* tarball 请求");
  }
  for (const name of ["vite", "typescript"]) {
    if (!summary.proxied.has(name)) {
      problems.push(`registry 没有代理到 ${name} 的 metadata 请求`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main(argv) {
  const args = parseArgs(argv, {
    dir: "string",
    types: "string",
    keep: "boolean",
    "no-preview": "boolean",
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

  const types =
    typeof args.types === "string"
      ? args.types
          .split(",")
          .map((type) => type.trim())
          .filter(Boolean)
      : ALL_TYPES;
  const badTypes = types.filter((type) => !ALL_TYPES.includes(type));
  if (badTypes.length > 0) {
    warn(`--types 只支持 game,scene,widget，实际包含 ${badTypes.join(", ")}`);
    return 2;
  }
  if (types.length === 0) {
    warn("--types 至少需要一个类型");
    return 2;
  }

  const startedAt = Date.now();
  const releaseDir = resolve(args.dir ?? DEFAULT_RELEASE_DIR);

  // 1) release 目录：没有 manifest 就先生成（release-pack 的参数是 --out）。
  const manifestPath = join(releaseDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    log(`release 目录没有 manifest.json：${displayPath(releaseDir)}`);
    log(`先运行 node scripts/release-pack.mjs --out ${displayPath(releaseDir)} ...`);
    const pack = await runNodeAsync(
      [join(ROOT, "scripts", "release-pack.mjs"), "--out", releaseDir],
      { timeoutMs: CREATE_TIMEOUT_MS },
    );
    if (pack.status !== 0) {
      warn(`release-pack 失败（exit ${String(pack.status)}）：`);
      warn(tail(`${pack.stdout ?? ""}${pack.stderr ?? ""}`, 25));
      return 1;
    }
    log("release-pack 完成。");
  }

  // 2) manifest 校验 + 必需发布单元。
  const manifestCheck = validateReleaseManifest(releaseDir, { allowPartial: true });
  if (!manifestCheck.ok) {
    warn(`release manifest 校验失败（${manifestCheck.problems.length} 项）：`);
    for (const problem of manifestCheck.problems) warn(`  - ${problem}`);
    return 1;
  }
  const availableUnits = new Set(manifestCheck.units.map((unit) => unit.name));
  const requiredUnits = [
    "@lull-ext/create-extension",
    "@lull-ext/extension-tools",
    ...types.map((type) => `@lull-ext/${type}-sdk`),
  ];
  const missingUnits = requiredUnits.filter((name) => !availableUnits.has(name));
  if (missingUnits.length > 0) {
    warn(`release manifest 缺少发布单元：${missingUnits.join(", ")}`);
    warn("请先运行 node scripts/release-pack.mjs（完整打包 10 个单元）后重试。");
    return 1;
  }
  const compat = readJson(join(ROOT, "extension-compat.json"));
  log(
    `release 目录：${displayPath(releaseDir)}（${manifestCheck.units.length} 个发布单元，` +
      `${formatBytes(manifestCheck.units.reduce((sum, unit) => sum + unit.bytes, 0))}）`,
  );

  // 3) 临时根目录：必须在系统临时目录下、且不在仓库内。
  // 同 release-smoke：临时目录必须是真实长路径，避免 Windows 8.3 短名触发 Vite
  // html-inline-proxy 的模块 id 不匹配（game 模板有三个 HTML 入口）。
  const tempBase = realpathSync.native(tmpdir());
  const tempRoot = realpathSync.native(
    mkdtempSync(join(tmpdir(), "lull-acceptance-")),
  );
  if (!isInside(tempBase, tempRoot)) {
    warn(`临时目录异常（不在系统临时目录下）：${tempRoot}`);
    return 1;
  }
  if (isInside(ROOT, tempRoot)) {
    warn(`临时目录不能位于仓库内：${tempRoot}`);
    return 1;
  }
  const npmCacheDir = join(tempRoot, "npm-cache");
  mkdirSync(npmCacheDir, { recursive: true });
  log(`临时目录：${tempRoot}（仓库之外）；npm cache：${npmCacheDir}`);

  const rows = [];
  const results = [];
  const registryRequests = [];
  let exitCode = 0;
  let registry = null;
  let previewState = "skipped";

  try {
    // 4) 进程内启动 registry（临时端口）。
    try {
      registry = await startRegistry({
        dir: releaseDir,
        port: 0,
        proxyRegistry: DEFAULT_PROXY_REGISTRY,
        log: false,
        onRequest: (entry) => registryRequests.push(entry),
      });
    } catch (error) {
      warn(`本地 registry 启动失败：${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    log(`本地 registry：${registry.registry}（上游代理 ${DEFAULT_PROXY_REGISTRY}）`);
    const registryUrl = registry.registry;
    const npmEnv = buildNpmEnv(registryUrl, npmCacheDir);

    for (const type of types) {
      const startedTypeAt = Date.now();
      const projectDir = join(tempRoot, "projects", type);
      mkdirSync(projectDir, { recursive: true });
      const result = {
        type,
        createOk: false,
        installed: false,
        verified: false,
        checkOk: false,
        packOk: false,
        artifact: null,
        artifactBytes: 0,
        problem: "",
        totalMs: 0,
      };
      results.push(result);

      log("");
      log(
        `[${type}] npx --yes --registry ${registryUrl} @lull-ext/create-extension@latest . ` +
          `--type ${type} --json`,
      );
      const created = await runCliAsync(
        "npx",
        [
          "--yes",
          "--registry",
          registryUrl,
          "@lull-ext/create-extension@latest",
          ".",
          "--type",
          type,
          "--json",
        ],
        { cwd: projectDir, env: npmEnv, timeoutMs: CREATE_TIMEOUT_MS },
      );

      let payload = null;
      if (created.error) {
        result.problem = `npx 启动/执行失败：${created.error.message}`;
      } else if (created.status !== 0) {
        result.problem = `npx 退出码 ${String(created.status)}：${tail(created.stderr, 15)}`;
      } else {
        const parsed = parseCreatorPayload(created.stdout);
        if (!parsed.ok) {
          result.problem = parsed.problem;
        } else {
          payload = parsed.payload;
          if (payload.ok !== true || payload.installed !== true || payload.verified !== true) {
            result.problem =
              `creator JSON 契约不符：ok=${String(payload.ok)} installed=${String(payload.installed)} ` +
              `verified=${String(payload.verified)}`;
          } else if (payload.type !== type) {
            result.problem = `creator JSON type=${String(payload.type)}，期望 ${type}`;
          } else if (typeof payload.directory !== "string" || !sameDirectory(payload.directory, projectDir)) {
            result.problem = `creator JSON directory=${String(payload.directory)}，期望 ${projectDir}`;
          } else {
            result.createOk = true;
            result.installed = true;
            result.verified = true;
          }
        }
      }

      if (type === "game" && payload !== null) {
        // 需求：game 的原始 JSON 逐字打印，作为公开链路契约的证据。
        log(`[game] creator stdout（原样 JSON）：`);
        log(`${created.stdout ?? ""}`.trimEnd());
      }

      if (!result.createOk) {
        warn(`[${type}] 创建失败：${result.problem}`);
        exitCode = 1;
        result.totalMs = Date.now() - startedTypeAt;
        rows.push([
          type,
          "FAIL",
          String(result.installed),
          String(result.verified),
          "-",
          "-",
          `${result.totalMs} ms`,
        ]);
        continue;
      }

      // 依赖必须是 registry 版本，而不是 file:。
      const dependencyProblems = auditRegistryResolution(projectDir, type, compat);
      if (dependencyProblems.length > 0) {
        for (const problem of dependencyProblems) warn(`[${type}] 依赖解析问题：${problem}`);
        result.problem = "依赖不是 registry 解析";
        exitCode = 1;
      } else {
        log(`[${type}] 依赖解析：全部为 registry 版本（无 file: 规格）`);
      }

      // 5) 独立 npm run check / npm run pack。
      const checkStartedAt = Date.now();
      const checked = await runCliAsync("npm", ["run", "check"], {
        cwd: projectDir,
        env: npmEnv,
        timeoutMs: SCRIPT_TIMEOUT_MS,
      });
      result.checkOk = checked.status === 0;
      if (!result.checkOk) {
        warn(`[${type}] 独立 npm run check 失败（exit ${String(checked.status)}）：`);
        warn(tail(`${checked.stdout ?? ""}${checked.stderr ?? ""}`, 25));
        exitCode = 1;
      } else {
        log(`[${type}] 独立 npm run check：PASS（${Date.now() - checkStartedAt} ms）`);
      }

      if (result.checkOk) {
        const packed = await runCliAsync("npm", ["run", "pack"], {
          cwd: projectDir,
          env: npmEnv,
          timeoutMs: SCRIPT_TIMEOUT_MS,
        });
        result.packOk = packed.status === 0;
        if (!result.packOk) {
          warn(`[${type}] 独立 npm run pack 失败（exit ${String(packed.status)}）：`);
          warn(tail(`${packed.stdout ?? ""}${packed.stderr ?? ""}`, 25));
          exitCode = 1;
        } else {
          const identity = readExtensionIdentity(projectDir, type, compat);
          if (identity.problem !== undefined) {
            warn(`[${type}] 无法推导预期安装包：${identity.problem}`);
            result.packOk = false;
            exitCode = 1;
          } else {
            const suffix = compat.contracts[type].artifactSuffix;
            const artifactPath = join(
              projectDir,
              "artifacts",
              `${identity.id}-${identity.version}${suffix}`,
            );
            if (!existsSync(artifactPath)) {
              const produced = existsSync(join(projectDir, "artifacts"))
                ? readdirSync(join(projectDir, "artifacts")).join(", ")
                : "无 artifacts 目录";
              warn(`[${type}] 缺少预期安装包 ${basename(artifactPath)}（实际：${produced}）`);
              result.packOk = false;
              exitCode = 1;
            } else {
              result.artifact = basename(artifactPath);
              result.artifactBytes = statSync(artifactPath).size;
              log(
                `[${type}] 安装包：artifacts/${result.artifact}（${formatBytes(result.artifactBytes)}）`,
              );
            }
          }
        }
      }

      // 用已安装的 @lull-ext/extension-tools 再独立复核一次 dist（不经工程 scripts）。
      if (result.packOk) {
        const toolsCheck = await checkInstalledTools(projectDir, type);
        if (!toolsCheck.ok) {
          warn(`[${type}] 已安装 @lull-ext/extension-tools 复核失败：${toolsCheck.problem}`);
          exitCode = 1;
        } else {
          log(`[${type}] 已安装 @lull-ext/extension-tools check dist：PASS`);
        }
      }

      result.totalMs = Date.now() - startedTypeAt;
      rows.push([
        type,
        "PASS",
        String(result.installed),
        String(result.verified),
        result.checkOk ? "PASS" : "FAIL",
        result.packOk && result.artifact !== null ? result.artifact : "FAIL",
        `${result.totalMs} ms`,
      ]);
    }

    // 6) 预览探活（仅 widget）。
    const widgetResult = results.find((result) => result.type === "widget");
    if (!args["no-preview"] && types.includes("widget")) {
      if (widgetResult === undefined || !widgetResult.createOk || !widgetResult.checkOk) {
        warn("[widget] 工程未创建/未校验通过，跳过预览探活。");
        exitCode = 1;
      } else {
        log("");
        log("[widget] 启动 npm run dev -- --port <free>，轮询 /__lull__/ready ...");
        const previewStartedAt = Date.now();
        let preview;
        try {
          preview = await checkPreview(
            join(tempRoot, "projects", "widget"),
            { ...process.env, ...npmEnv, CI: "", BROWSER: "none" },
            join(tempRoot, "preview-widget.log"),
          );
        } catch (error) {
          preview = { ok: false, problem: error instanceof Error ? error.message : String(error) };
        }
        if (preview.ok) {
          previewState = "passed";
          log(
            `[widget] 预览就绪：kind=${preview.ready.kind}，port=${preview.port}` +
              `（${Date.now() - previewStartedAt} ms）`,
          );
        } else {
          previewState = "failed";
          warn(`[widget] 预览探活失败：${preview.problem}`);
          if (preview.output) warn(preview.output);
          exitCode = 1;
        }
      }
    } else if (args["no-preview"]) {
      log("");
      log("已跳过预览探活（--no-preview）。");
    }

    // 7) registry 请求证据：必须真的解析了 @lull-ext/*，并且代理过 vite/typescript。
    const summary = summarizeRegistryRequests(registryRequests);
    log("");
    log("registry 请求证据：");
    log(`  共 ${summary.total} 个请求（其中上游 metadata 缓存命中 ${summary.cacheHits} 次）`);
    log(`  @lull-ext metadata：${formatCounts(summary.lullMetadata)}`);
    log(`  @lull-ext tarball：${formatCounts(summary.lullTarballs)}`);
    log(`  代理上游 metadata：${formatCounts(summary.proxied)}`);
    log(
      `  上游关键包：` +
        `vite×${summary.proxied.get("vite") ?? 0}, ` +
        `typescript×${summary.proxied.get("typescript") ?? 0}`,
    );
    const evidenceProblems = buildRegistryEvidence(summary, requiredUnits);
    for (const problem of evidenceProblems) warn(`registry 证据不足：${problem}`);
    if (evidenceProblems.length > 0) exitCode = 1;

    log("");
    printTable(
      ["类型", "npx create", "installed", "verified", "npm run check", "pack artifact", "耗时"],
      rows,
    );
    const passed = results.filter(
      (result) => result.createOk && result.checkOk && result.packOk,
    ).length;
    log("");
    if (exitCode === 0) {
      log(
        `acceptance 通过：${passed}/${types.length} 个类型全部经 registry 解析创建、独立 check/pack 通过` +
          `${previewState === "passed" ? "，widget 预览探活通过" : ""}` +
          `（${((Date.now() - startedAt) / 1000).toFixed(1)}s）`,
      );
    } else {
      warn(
        `acceptance 失败：${passed}/${types.length} 个类型通过（${((Date.now() - startedAt) / 1000).toFixed(1)}s）`,
      );
    }
  } finally {
    // 先停 registry（释放端口），再清临时目录。
    if (registry !== null) {
      await registry.close();
      log("本地 registry 已关闭。");
    }
    if (args.keep) {
      log(`保留临时目录：${tempRoot}`);
    } else {
      const removed = await removeTree(tempRoot);
      log(removed ? `临时目录已清理：${tempRoot}` : `临时目录保留（清理失败）：${tempRoot}`);
    }
  }
  return exitCode;
}

process.exitCode = await main(process.argv.slice(2));