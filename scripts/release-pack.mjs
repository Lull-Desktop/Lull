#!/usr/bin/env node
/**
 * 发布打包：一次构建、一次 `npm pack`，产出可发布的 tarball + 摘要清单。
 *
 *   node scripts/release-pack.mjs [--out artifacts/release] [--only name,name]
 *                                 [--reuse] [--check-manifests]
 *
 * 约定（P4 契约）：
 * - 每个发布单元先 `clean`（删 dist/）再用仓库自带的 tsc 构建一次；构建完直接
 *   `npm pack --ignore-scripts`，不再触发各包的 `prepack`，保证「构建一次」。
 *   各包 `prepack` 的语义（clean + build）由 assertBuildContract 逐包核对；若哪天
 *   某个包的 prepack 多了别的步骤，这里会直接失败而不是悄悄漏掉。
 * - tarball 命名固定为 `<name-without-scope>-<version>.tgz`，与 npm pack 默认值一致，
 *   也正好是 `@lull-ext/create-extension --deps <dir>` 期望的文件名。
 * - manifest.json 记录 sha256 与 integrity（`sha512-<base64>`，与 registry 的
 *   `dist.integrity` 同格式），是 smoke / publish / 检查脚本的唯一事实源。
 * - 默认总是重新构建、重新打包；`--reuse` 仅在已有 manifest 的每个 tarball 摘要与
 *   版本都匹配时复用，否则完整重打。
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import {
  assertPublishOrder,
  assertSafeOutDir,
  DEFAULT_RELEASE_DIR,
  discoverUnits,
  displayPath,
  formatBytes,
  integrityFile,
  log,
  parseArgs,
  printTable,
  PUBLISH_ORDER,
  RELEASE_MANIFEST,
  ROOT,
  runNode,
  runNpm,
  sha256File,
  tarballFileName,
  TSC_BIN,
  unitKind,
  validateReleaseManifest,
  warn,
  writeJson,
} from "./release-lib.mjs";

const HELP = `发布打包（构建一次 + 打包一次 + 摘要）

用法
  node scripts/release-pack.mjs [选项]

选项
  --out <dir>          tarball 与 manifest 输出目录，默认 artifacts/release
  --only <a,b>         只打包指定发布单元（逗号分隔；产出的 manifest 标记 partial）
  --reuse              复用已有 manifest：每个 tarball 的 sha256/integrity/版本都匹配时跳过构建
  --check-manifests    打包后立刻调用 scripts/check-release-manifests.mjs 校验
  --help               显示本帮助

退出码：0 成功；1 构建/打包/校验失败；2 参数错误。
`;

function parse(argv) {
  return parseArgs(argv, {
    out: "string",
    only: "string",
    reuse: "boolean",
    "check-manifests": "boolean",
    help: "boolean",
  });
}

/** 校验每个包的构建契约：这里的构建步骤必须与各包 prepack 的语义完全一致。 */
function assertBuildContract(unit) {
  const scripts = unit.manifest.scripts ?? {};
  const problems = [];
  if (scripts.build !== "tsc -p tsconfig.json") {
    problems.push(`scripts.build 期望 "tsc -p tsconfig.json"，实际 ${JSON.stringify(scripts.build)}`);
  }
  if (typeof scripts.clean !== "string" || !scripts.clean.includes("rmSync('dist'")) {
    problems.push(`scripts.clean 期望删除 dist/，实际 ${JSON.stringify(scripts.clean)}`);
  }
  if (scripts.prepack !== "npm run clean && npm run build") {
    problems.push(
      `scripts.prepack 期望 "npm run clean && npm run build"，实际 ${JSON.stringify(scripts.prepack)}`,
    );
  }
  if (problems.length > 0) {
    throw new Error(
      `${unit.name} 的构建脚本不再符合 release-pack 的「构建一次」契约；` +
        `请更新本脚本（或恢复该包 scripts）：\n  - ${problems.join("\n  - ")}`,
    );
  }
}

/** 清掉输出目录里上一次的 tarball 与 manifest，但保留无关文件。 */
function cleanReleaseDir(outDir) {
  mkdirSync(outDir, { recursive: true });
  for (const entry of readdirSync(outDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (entry.name === RELEASE_MANIFEST || entry.name.endsWith(".tgz")) {
      rmSync(join(outDir, entry.name), { force: true });
    }
  }
}

function cleanBuild(unit) {
  rmSync(join(unit.dir, "dist"), { recursive: true, force: true });
  const result = runNode([TSC_BIN, "-p", "tsconfig.json"], {
    cwd: unit.dir,
    capture: true,
  });
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    throw new Error(
      `构建失败：${unit.name}@${unit.version}\n${detail.split("\n").slice(-30).join("\n")}`,
    );
  }
  const main = unit.manifest.main ?? "./dist/index.js";
  if (!existsSync(join(unit.dir, main))) {
    throw new Error(`构建后缺少入口：${unit.name} → ${main}`);
  }
}

function npmPack(unit, outDir) {
  const expected = tarballFileName(unit.name, unit.version);
  const expectedPath = join(outDir, expected);
  const result = runNpm(["pack", "--silent", "--ignore-scripts", "--pack-destination", outDir], {
    cwd: unit.dir,
    capture: true,
  });
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    throw new Error(`npm pack 失败：${unit.name}\n${detail}`);
  }
  if (!existsSync(expectedPath)) {
    const produced = readdirSync(outDir).filter((file) => file.endsWith(".tgz"));
    throw new Error(
      `npm pack 产物不是预期的 ${expected}（目录现有：${produced.join(", ") || "无"}）`,
    );
  }
  return expectedPath;
}

function makeEntry(unit, file) {
  return {
    name: unit.name,
    version: unit.version,
    kind: unitKind(unit.name),
    file: basename(file),
    bytes: statSync(file).size,
    sha256: sha256File(file),
    integrity: integrityFile(file),
  };
}

function printUnits(units) {
  printTable(
    ["发布单元", "版本", "类型", "体积", "sha256", "tarball"],
    units.map((unit) => [
      unit.name,
      unit.version,
      unit.kind,
      formatBytes(unit.bytes),
      unit.sha256.slice(0, 16),
      unit.file,
    ]),
  );
}

/** --reuse：已有 manifest 中每个 tarball 都存在且摘要/版本/命名全部匹配时复用。 */
function tryReuse(outDir, units, partial) {
  const manifestPath = join(outDir, RELEASE_MANIFEST);
  if (!existsSync(manifestPath)) {
    warn(`--reuse：${displayPath(manifestPath)} 不存在，改为完整重新打包`);
    return null;
  }
  const check = validateReleaseManifest(outDir, { allowPartial: partial });
  if (!check.ok) {
    warn("--reuse：已有 manifest 校验失败，改为完整重新打包：");
    for (const problem of check.problems) warn(`  - ${problem}`);
    return null;
  }
  const selected = new Set(units.map((unit) => unit.name));
  const manifestNames = new Set(check.manifest.units.map((entry) => entry.name));
  const sameSet =
    manifestNames.size === selected.size && [...selected].every((name) => manifestNames.has(name));
  if (!sameSet) {
    warn("--reuse：manifest 的发布单元集合与本次 --only 不一致，改为完整重新打包");
    return null;
  }
  return check.manifest;
}

function runChecker(outDir, partial) {
  log("");
  log("运行 scripts/check-release-manifests.mjs ...");
  const args = [join(ROOT, "scripts", "check-release-manifests.mjs"), "--dir", outDir];
  if (partial) args.push("--allow-partial");
  const result = runNode(args);
  return result.status ?? 1;
}

function main(argv) {
  const args = parse(argv);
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

  const units = discoverUnits();
  assertPublishOrder(units);

  let selected = units;
  if (typeof args.only === "string") {
    const names = args.only
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    const byName = new Map(units.map((unit) => [unit.name, unit]));
    const unknownNames = names.filter((name) => !byName.has(name));
    if (unknownNames.length > 0) {
      warn(`--only 含未知发布单元：${unknownNames.join(", ")}`);
      return 2;
    }
    selected = names.map((name) => byName.get(name));
  }
  const partial = selected.length !== units.length;
  const outDir = assertSafeOutDir(args.out ?? DEFAULT_RELEASE_DIR);

  if (args.reuse) {
    const reused = tryReuse(outDir, selected, partial);
    if (reused) {
      log(`复用 ${displayPath(outDir)} 中已有 tarball（每个文件的 sha256/integrity/版本均匹配）`);
      printUnits(reused.units);
      return args["check-manifests"] ? runChecker(outDir, partial) : 0;
    }
  }

  log(`发布单元：${selected.length}/${units.length}${partial ? "（子集）" : ""}`);
  log(`输出目录：${displayPath(outDir)}`);
  cleanReleaseDir(outDir);

  const entries = [];
  const failures = [];
  for (const unit of selected) {
    const startedAt = Date.now();
    try {
      assertBuildContract(unit);
      cleanBuild(unit);
      const file = npmPack(unit, outDir);
      const entry = makeEntry(unit, file);
      entries.push(entry);
      log(
        `  packed ${unit.name}@${unit.version}  ${formatBytes(entry.bytes)}  ` +
          `${entry.sha256.slice(0, 12)}…  (${Date.now() - startedAt} ms)`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${unit.name}: ${message}`);
      warn(message);
    }
  }

  if (failures.length > 0) {
    warn(`打包失败 ${failures.length} 项：`);
    for (const failure of failures) warn(`  - ${failure}`);
    return 1;
  }

  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    publishOrder: PUBLISH_ORDER.filter((name) => selected.some((unit) => unit.name === name)),
    units: entries,
  };
  if (partial) manifest.partial = true;
  writeJson(join(outDir, RELEASE_MANIFEST), manifest);

  // 落盘后再独立重算一遍，确保 manifest 记录的就是文件真实摘要。
  const check = validateReleaseManifest(outDir, { allowPartial: partial });
  if (!check.ok) {
    warn("打包后复核失败：");
    for (const problem of check.problems) warn(`  - ${problem}`);
    return 1;
  }

  log("");
  printUnits(entries);
  log("");
  log(`manifest：${displayPath(join(outDir, RELEASE_MANIFEST))}（${entries.length} 个发布单元）`);
  return args["check-manifests"] ? runChecker(outDir, partial) : 0;
}

process.exitCode = main(process.argv.slice(2));