#!/usr/bin/env node
/**
 * 发布流水线共用工具（P4）。
 *
 * 这里集中放四件事，避免四个脚本各写一份、慢慢漂移：
 * 1. 发布单元发现：`packages/*` 里所有 `@lull-ext/*` 包，期望集合以 `extension-compat.json` 为准；
 * 2. 发布顺序：硬编码、文档化的 `PUBLISH_ORDER`（8 个 SDK → extension-tools → create-extension）；
 * 3. npm / node 子进程调用：Windows 上 `npm.cmd` 必须经 shell，统一在这里处理；
 * 4. release manifest 的读取与校验：`artifacts/release/manifest.json` 是打包与发布的唯一事实源。
 *
 * 本文件不出现在 `package.json` 的 scripts 里，只被 release-*.mjs 引用。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 仓库根目录（本文件位于 `<root>/scripts/`）。 */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const PACKAGES_DIR = join(ROOT, "packages");
export const COMPAT_FILE = join(ROOT, "extension-compat.json");
export const DEFAULT_RELEASE_DIR = join(ROOT, "artifacts", "release");
export const RELEASE_MANIFEST = "manifest.json";
export const TSC_BIN = join(ROOT, "node_modules", "typescript", "bin", "tsc");

/**
 * 发布顺序：**必须与文档 `docs/release-pipeline.md` 保持一致**。
 *
 * - 先发 8 个 SDK：宿主/扩展工程生成时 `@lull-ext/extension-tools` 与模板都会引用这些版本，
 *   SDK 缺失时后发的工具包即使发布成功，`npm install` 也会失败；
 * - 再发 `@lull-ext/extension-tools`：创建器模板把它写进 devDependencies；
 * - 最后发 `@lull-ext/create-extension`：它没有运行时依赖，但 `npx @lull-ext/create-extension`
 *   会安装模板依赖，必须等上面两层都可安装后再发。
 */
export const PUBLISH_ORDER = [
  "@lull-ext/game-sdk",
  "@lull-ext/scene-sdk",
  "@lull-ext/widget-sdk",
  "@lull-ext/media-sdk",
  "@lull-ext/game-adapter-canvas",
  "@lull-ext/game-adapter-phaser",
  "@lull-ext/game-adapter-pixi",
  "@lull-ext/game-adapter-three",
  "@lull-ext/extension-tools",
  "@lull-ext/create-extension",
];

/** 工具链发布单元（非 SDK），发布顺序里必须排在 SDK 之后。 */
export const TOOL_UNITS = new Set(["@lull-ext/extension-tools", "@lull-ext/create-extension"]);

/** 发布单元在 manifest 里的分类标签。 */
export function unitKind(name) {
  return TOOL_UNITS.has(name) ? "tools" : "sdk";
}

export function log(message) {
  process.stdout.write(`${message}\n`);
}

export function warn(message) {
  process.stderr.write(`[release] ${message}\n`);
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/** 文件 sha256（hex）：manifest 的 `sha256` 字段。 */
export function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** 文件 sha512（`sha512-<base64>`）：与 npm registry 的 `dist.integrity` 同格式。 */
export function integrityFile(file) {
  return `sha512-${createHash("sha512").update(readFileSync(file)).digest("base64")}`;
}

/** `@lull-ext/game-sdk` + `0.1.0` → `lull-ext-game-sdk-0.1.0.tgz`（npm pack 的默认命名）。 */
export function tarballFileName(name, version) {
  return `${name.slice(1).replace(/\//g, "-")}-${version}.tgz`;
}

/** 读取 `packages/*` 下所有 `@lull-ext/*` 发布单元，按发布顺序返回。 */
export function discoverUnits() {
  const units = [];
  for (const entry of readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(PACKAGES_DIR, entry.name);
    const manifestPath = join(dir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath);
    if (typeof manifest.name !== "string" || !manifest.name.startsWith("@lull-ext/")) {
      continue;
    }
    units.push({
      name: manifest.name,
      version: manifest.version,
      dir,
      dirName: entry.name,
      manifest,
    });
  }
  const orderIndex = new Map(PUBLISH_ORDER.map((name, index) => [name, index]));
  units.sort((left, right) => {
    const leftIndex = orderIndex.get(left.name) ?? Number.MAX_SAFE_INTEGER;
    const rightIndex = orderIndex.get(right.name) ?? Number.MAX_SAFE_INTEGER;
    if (leftIndex !== rightIndex) return leftIndex - rightIndex;
    return left.name.localeCompare(right.name);
  });
  return units;
}

/** `extension-compat.json` 登记的发布单元集合（不含技能，技能不通过 npm 发布）。 */
export function expectedUnitNames() {
  const compat = readJson(COMPAT_FILE);
  return new Set([...Object.keys(compat.sdk ?? {}), ...Object.keys(compat.tools ?? {})]);
}

/**
 * 校验 packages/ 与发布顺序常量都和 `extension-compat.json` 一致。
 * 任何一处漂移都直接抛错：少发一个包、顺序写错、compat 登记漏项都会在这里暴露。
 */
export function assertPublishOrder(units = discoverUnits()) {
  const expected = expectedUnitNames();
  const actual = new Set(units.map((unit) => unit.name));
  const missing = [...expected].filter((name) => !actual.has(name));
  const extra = [...actual].filter((name) => !expected.has(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `发布单元与 extension-compat.json 不一致：缺少 [${missing.join(", ")}]，多出 [${extra.join(", ")}]`,
    );
  }
  const orderSet = new Set(PUBLISH_ORDER);
  if (orderSet.size !== expected.size || [...expected].some((name) => !orderSet.has(name))) {
    throw new Error(
      `PUBLISH_ORDER 与 extension-compat.json 不一致：顺序 [${PUBLISH_ORDER.join(", ")}]`,
    );
  }
  return units;
}

/** 把单位列表转成 name → unit 映射。 */
export function unitMap(units = discoverUnits()) {
  return new Map(units.map((unit) => [unit.name, unit]));
}

/**
 * 调用 npm。Windows 上 `.cmd` 不能直接 spawn（EINVAL），统一经 shell 并自行加引号。
 *
 * @param {string[]} args
 * @param {{cwd?: string, capture?: boolean, env?: NodeJS.ProcessEnv}} [options]
 */
export function runNpm(args, options = {}) {
  const stdio = options.capture ? ["ignore", "pipe", "pipe"] : "inherit";
  const env = { ...process.env, ...(options.env ?? {}) };
  if (process.platform === "win32") {
    const quoted = args.map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg));
    return spawnSync(`npm ${quoted.join(" ")}`, {
      cwd: options.cwd ?? ROOT,
      encoding: "utf8",
      stdio,
      shell: true,
      env,
    });
  }
  return spawnSync("npm", args, {
    cwd: options.cwd ?? ROOT,
    encoding: "utf8",
    stdio,
    env,
  });
}

/** 用当前 Node 执行一个 .js/.mjs 文件（跨平台，不依赖 shell）。 */
export function runNode(args, options = {}) {
  return spawnSync(process.execPath, args, {
    cwd: options.cwd ?? ROOT,
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    env: { ...process.env, ...(options.env ?? {}) },
    timeout: options.timeout,
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
  });
}

/** 执行任意命令（git / tar 等；Windows 下同样需要 shell 才找得到 .cmd）。 */
export function runCommand(command, args, options = {}) {
  if (process.platform === "win32" && options.shell !== false) {
    const quoted = args.map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg));
    return spawnSync(`${command} ${quoted.join(" ")}`, {
      cwd: options.cwd ?? ROOT,
      encoding: "utf8",
      stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
      shell: true,
      env: { ...process.env, ...(options.env ?? {}) },
      timeout: options.timeout,
      maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    });
  }
  return spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    env: { ...process.env, ...(options.env ?? {}) },
    timeout: options.timeout,
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
  });
}

/** 递归列出目录下所有文件（posix 相对路径，排序稳定）。 */
export function walkFiles(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, base, out);
    else out.push(relative(base, full).split("\\").join("/"));
  }
  return out.sort();
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

/** 校验路径不落在仓库根/仓库之外的危险位置（发布目录不得是仓库根本身）。 */
export function assertSafeOutDir(outDir, label = "发布目录") {
  const target = resolve(outDir);
  if (target === ROOT) throw new Error(`${label}不能是仓库根目录：${target}`);
  const relativeToRoot = relative(ROOT, target);
  if (relativeToRoot.startsWith("..")) {
    // 允许从外部传入目录（CI 的 absolute release_dir），但拒绝明显的系统根。
    if (dirname(target) === target) throw new Error(`${label}不能是文件系统根：${target}`);
  }
  return target;
}

/**
 * 读取并校验 release manifest。
 *
 * @param {string} dir release 目录（manifest.json 所在目录）
 * @param {{allowPartial?: boolean}} [options]
 * @returns {{ok: boolean, problems: string[], manifest: any|null, units: any[]}}
 */
export function validateReleaseManifest(dir, options = {}) {
  const problems = [];
  const releaseDir = resolve(dir);
  const manifestPath = join(releaseDir, RELEASE_MANIFEST);
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      problems: [`缺少 ${relative(ROOT, manifestPath)}`],
      manifest: null,
      units: [],
    };
  }
  let manifest;
  try {
    manifest = readJson(manifestPath);
  } catch (error) {
    return {
      ok: false,
      problems: [`manifest.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`],
      manifest: null,
      units: [],
    };
  }
  if (manifest.schemaVersion !== 1) {
    problems.push(`manifest.schemaVersion 必须是 1，实际 ${String(manifest.schemaVersion)}`);
  }
  if (!Array.isArray(manifest.units) || manifest.units.length === 0) {
    problems.push("manifest.units 必须是非空数组");
    return { ok: false, problems, manifest, units: [] };
  }

  const packageByName = unitMap();
  const seenNames = new Set();
  const seenFiles = new Set();
  const resolvedUnits = [];

  for (const [index, entry] of manifest.units.entries()) {
    const label = `units[${index}]`;
    for (const field of ["name", "version", "file", "sha256", "integrity"]) {
      if (typeof entry?.[field] !== "string" || entry[field] === "") {
        problems.push(`${label}.${field} 缺失或不是字符串`);
      }
    }
    if (typeof entry?.bytes !== "number" || !Number.isInteger(entry.bytes) || entry.bytes < 0) {
      problems.push(`${label}.bytes 必须是非负整数`);
    }
    if (typeof entry?.name !== "string") continue;

    if (seenNames.has(entry.name)) problems.push(`发布单元重复：${entry.name}`);
    seenNames.add(entry.name);

    const pkg = packageByName.get(entry.name);
    if (!pkg) {
      problems.push(`${entry.name} 不是 packages/ 下的 @lull-ext/* 发布单元`);
      continue;
    }
    if (entry.version !== pkg.version) {
      problems.push(`${entry.name} 版本与 package.json 不一致：manifest=${entry.version} package=${pkg.version}`);
    }

    const expectedFile = tarballFileName(entry.name, entry.version);
    if (typeof entry.file === "string") {
      if (entry.file.includes("/") || entry.file.includes("\\")) {
        problems.push(`${entry.name} 的 file 必须是文件名而不是路径：${entry.file}`);
      }
      if (entry.file !== expectedFile) {
        problems.push(`${entry.name} 的 file 命名不符：期望 ${expectedFile}，实际 ${entry.file}`);
      }
      if (seenFiles.has(entry.file)) problems.push(`tarball 文件名重复：${entry.file}`);
      seenFiles.add(entry.file);
    }

    const file = join(releaseDir, String(entry.file ?? ""));
    if (!existsSync(file)) {
      problems.push(`${entry.name} 的 tarball 不存在：${relative(ROOT, file)}`);
      resolvedUnits.push({ ...entry, absFile: file, packageDir: pkg.dir });
      continue;
    }
    const stat = statSync(file);
    if (typeof entry.bytes === "number" && entry.bytes !== stat.size) {
      problems.push(`${entry.name} bytes 不符：manifest=${entry.bytes} actual=${stat.size}`);
    }
    const actualSha = sha256File(file);
    if (entry.sha256 !== actualSha) {
      problems.push(`${entry.name} sha256 不符：manifest=${entry.sha256} actual=${actualSha}`);
    }
    const actualIntegrity = integrityFile(file);
    if (entry.integrity !== actualIntegrity) {
      problems.push(`${entry.name} integrity 不符：manifest=${entry.integrity} actual=${actualIntegrity}`);
    }
    if (typeof entry.kind === "string" && entry.kind !== unitKind(entry.name)) {
      problems.push(`${entry.name} kind 不符：manifest=${entry.kind} expected=${unitKind(entry.name)}`);
    }
    resolvedUnits.push({ ...entry, absFile: file, packageDir: pkg.dir });
  }

  // 发布顺序：manifest 必须自带 publishOrder，且与硬编码顺序一致。
  if (!Array.isArray(manifest.publishOrder)) {
    problems.push("manifest.publishOrder 缺失：发布脚本需要它确定 SDK → 工具链顺序");
  } else {
    const order = manifest.publishOrder;
    if (new Set(order).size !== order.length) problems.push("manifest.publishOrder 含重复项");
    const orderSet = new Set(order);
    for (const name of seenNames) {
      if (!orderSet.has(name)) problems.push(`manifest.publishOrder 缺少 ${name}`);
    }
    for (const name of order) {
      if (!seenNames.has(name)) problems.push(`manifest.publishOrder 含未打包的单元 ${name}`);
    }
    const canonical = PUBLISH_ORDER.filter((name) => orderSet.has(name));
    if (canonical.length !== order.length || canonical.some((name, index) => name !== order[index])) {
      problems.push(`manifest.publishOrder 与文档顺序不一致：期望 [${canonical.join(", ")}]`);
    }
    // SDK 必须排在 extension-tools 之前、extension-tools 排在 create-extension 之前。
    const sdkIndices = order
      .map((name, index) => ({ name, index }))
      .filter(({ name }) => unitKind(name) === "sdk")
      .map(({ index }) => index);
    const toolsIndex = order.indexOf("@lull-ext/extension-tools");
    const creatorIndex = order.indexOf("@lull-ext/create-extension");
    if (toolsIndex !== -1 && sdkIndices.some((index) => index > toolsIndex)) {
      problems.push("manifest.publishOrder 顺序错误：SDK 必须在 @lull-ext/extension-tools 之前");
    }
    if (creatorIndex !== -1 && toolsIndex !== -1 && creatorIndex < toolsIndex) {
      problems.push("manifest.publishOrder 顺序错误：@lull-ext/create-extension 必须在 @lull-ext/extension-tools 之后");
    }
  }

  const partial = manifest.partial === true;
  if (partial && !options.allowPartial) {
    problems.push("manifest 标记为 partial（子集打包），完整校验请使用 --allow-partial");
  }
  if (!partial) {
    const expected = expectedUnitNames();
    const missing = [...expected].filter((name) => !seenNames.has(name));
    const extra = [...seenNames].filter((name) => !expected.has(name));
    if (missing.length > 0) problems.push(`manifest 缺少发布单元：${missing.join(", ")}`);
    if (extra.length > 0) problems.push(`manifest 含未知发布单元：${extra.join(", ")}`);
  }

  return { ok: problems.length === 0, problems, manifest, units: resolvedUnits };
}

/** 极简参数解析：只支持 `--flag`、`--key value`、`--key=value`。 */
export function parseArgs(argv, spec = {}) {
  const result = { _: [] };
  const aliases = spec.aliases ?? {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("-")) {
      result._.push(argument);
      continue;
    }
    const body = argument.replace(/^-+/, "");
    const separator = body.indexOf("=");
    const rawKey = separator === -1 ? body : body.slice(0, separator);
    const key = aliases[rawKey] ?? rawKey;
    const inline = separator === -1 ? undefined : body.slice(separator + 1);
    if (!(key in spec)) {
      result[`unknown:${rawKey}`] = true;
      continue;
    }
    const kind = spec[key];
    if (kind === "boolean") {
      result[key] = true;
      continue;
    }
    if (inline !== undefined) {
      result[key] = inline;
      continue;
    }
    const candidate = argv[index + 1];
    if (candidate === undefined || candidate.startsWith("-")) {
      result[`missing:${key}`] = true;
      continue;
    }
    result[key] = candidate;
    index += 1;
  }
  return result;
}

/** 把绝对路径转成相对仓库的展示形式（仓库外的路径原样返回）。 */
export function displayPath(target) {
  const resolved = resolve(target);
  const rel = relative(ROOT, resolved);
  if (rel === "") return ".";
  if (rel.startsWith("..")) return resolved;
  return rel.split("\\").join("/");
}

/** 输出对齐的表格（中英文混排按显示宽度粗略对齐）。 */
export function printTable(headers, rows) {
  const widths = headers.map((header, column) => {
    const cells = [header, ...rows.map((row) => row[column] ?? "")];
    return Math.max(...cells.map((cell) => displayWidth(cell)));
  });
  const line = (cells) =>
    cells
      .map((cell, column) => {
        const padding = " ".repeat(Math.max(0, widths[column] - displayWidth(cell)));
        return `${cell}${padding}`;
      })
      .join("  ");
  log(line(headers));
  log(widths.map((width) => "-".repeat(width)).join("  "));
  for (const row of rows) log(line(row));
}

function displayWidth(text) {
  let width = 0;
  for (const character of String(text)) {
    const code = character.codePointAt(0) ?? 0;
    // CJK / 全角字符按 2 列近似；表格只用于人读。
    width +=
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
        ? 2
        : 1;
  }
  return width;
}

/** 判断脚本是否被直接执行（被 import 时不跑 main）。 */
export function isMain(metaUrl) {
  return process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(metaUrl);
}