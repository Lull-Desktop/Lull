#!/usr/bin/env node
/**
 * SDK 发布单元构建、打包与仓库外消费验证。
 *
 *   node scripts/sdk-packages.mjs build     # 清空 dist 后逐包 tsc 构建
 *   node scripts/sdk-packages.mjs pack      # npm pack 到 artifacts/sdk，并记录摘要
 *   node scripts/sdk-packages.mjs verify    # 在仓库外临时目录安装真实 tarball 并验证
 *   node scripts/sdk-packages.mjs all       # build -> pack -> verify
 *
 * verify 是发布前的硬门槛：它证明包能脱离主仓被 Node 与 TypeScript 消费。
 * 验证目录使用系统临时目录，绝不落在仓库内，避免 workspace 解析掩盖问题。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(root, "packages");
const artifactsDir = join(root, "artifacts", "sdk");
const tarballIndex = join(artifactsDir, "tarballs.json");
const tscBin = join(root, "node_modules", "typescript", "bin", "tsc");

/** 每个发布单元都需要官方宿主可用的 peer（可选 peer 装齐才能验证框架入口）。 */
const VERIFY_PEERS = ["react@^19", "vue@^3", "@types/react@^19", "@tauri-apps/api@^2"];

function log(message) {
  process.stdout.write(`${message}\n`);
}

function fail(message, details) {
  process.stderr.write(`[sdk-packages] ${message}\n`);
  if (details) process.stderr.write(`${details}\n`);
  process.exitCode = 1;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    shell: options.shell ?? false,
  });
  if (result.error) throw result.error;
  return result;
}

/**
 * 调用 npm。Windows 上 `.cmd` 必须经 shell 启动（Node 对 .cmd 直接 spawn 会 EINVAL），
 * 因此统一由 shell 执行，并对含空白/引号的参数自行加引号。
 */
function runNpm(args, options = {}) {
  const stdio = options.capture ? ["ignore", "pipe", "pipe"] : "inherit";
  if (process.platform === "win32") {
    const quoted = args.map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg));
    return spawnSync(`npm ${quoted.join(" ")}`, { cwd: options.cwd ?? root, encoding: "utf8", stdio, shell: true });
  }
  return spawnSync("npm", args, { cwd: options.cwd ?? root, encoding: "utf8", stdio });
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** 读取 packages/ 下所有 @lull-ext/* 发布单元。 */
function discoverPackages() {
  const packages = [];
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(packagesDir, entry.name);
    const manifestPath = join(dir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath);
    if (typeof manifest.name !== "string" || !manifest.name.startsWith("@lull-ext/")) continue;
    packages.push({ dir, dirName: entry.name, manifest });
  }
  packages.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  return packages;
}

function tarballName(manifest) {
  return `${manifest.name.slice(1).replace("/", "-")}-${manifest.version}.tgz`;
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function ensureDist(pkg) {
  const main = pkg.manifest.main ?? "./dist/index.js";
  return existsSync(join(pkg.dir, main)) && existsSync(join(pkg.dir, "dist"));
}

function buildPackage(pkg) {
  rmSync(join(pkg.dir, "dist"), { recursive: true, force: true });
  const result = run(process.execPath, [tscBin, "-p", "tsconfig.json"], { cwd: pkg.dir, capture: true });
  if (result.status !== 0) {
    fail(`构建失败：${pkg.manifest.name}`, `${result.stdout}\n${result.stderr}`);
    return false;
  }
  if (!ensureDist(pkg)) {
    fail(`构建后缺少 main 入口：${pkg.manifest.name}`);
    return false;
  }
  return true;
}

function commandBuild(packages) {
  let built = 0;
  for (const pkg of packages) {
    if (!buildPackage(pkg)) continue;
    built += 1;
    log(`  built  ${pkg.manifest.name}@${pkg.manifest.version}`);
  }
  log(`构建完成：${built}/${packages.length}`);
  return built === packages.length;
}

function commandPack(packages) {
  rmSync(artifactsDir, { recursive: true, force: true });
  mkdirSync(artifactsDir, { recursive: true });
  const entries = [];
  let packed = 0;
  for (const pkg of packages) {
    if (!ensureDist(pkg)) {
      fail(`未构建，拒绝打包：${pkg.manifest.name}（先执行 build）`);
      continue;
    }
    const result = runNpm(["pack", "--silent", "--pack-destination", artifactsDir], {
      cwd: pkg.dir,
      capture: true,
    });
    if (result.status !== 0) {
      fail(`npm pack 失败：${pkg.manifest.name}`, `${result.stdout}\n${result.stderr}`);
      continue;
    }
    const file = join(artifactsDir, tarballName(pkg.manifest));
    if (!existsSync(file)) {
      fail(`npm pack 产物缺失：${pkg.manifest.name}`, `expected ${file}\nstdout: ${result.stdout}`);
      continue;
    }
    entries.push({
      name: pkg.manifest.name,
      version: pkg.manifest.version,
      file: basename(file),
      bytes: statSync(file).size,
      sha256: sha256File(file),
    });
    packed += 1;
    log(`  packed ${pkg.manifest.name}@${pkg.manifest.version} (${statSync(file).size} B)`);
  }
  writeFileSync(
    tarballIndex,
    `${JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), tarballs: entries }, null, 2)}\n`,
    "utf8",
  );
  log(`打包完成：${packed}/${packages.length}，摘要写入 ${relative(root, tarballIndex)}`);
  return packed === packages.length;
}

/** 递归列出目录下所有文件（posix 相对路径，排序稳定）。 */
function walk(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else out.push(relative(base, full).split("\\").join("/"));
  }
  return out.sort();
}

/** 读取已发布包 manifest 的 exports 子路径，映射为可 import 的说明符。 */
function exportSpecifiers(manifest) {
  const specs = [manifest.name];
  const exportsField = manifest.exports ?? {};
  for (const key of Object.keys(exportsField)) {
    if (key === "." || key === "./package.json") continue;
    specs.push(`${manifest.name}/${key.replace(/^\.\//, "")}`);
  }
  return specs;
}

function exportTargets(manifest) {
  const targets = [];
  const exportsField = manifest.exports ?? {};
  for (const [key, value] of Object.entries(exportsField)) {
    if (typeof value === "string") targets.push({ key, value });
    else if (value && typeof value === "object") {
      for (const [condition, target] of Object.entries(value)) {
        if (typeof target === "string") targets.push({ key, condition, value: target });
      }
    }
  }
  return targets;
}

function readInstalledManifest(tmpDir, name) {
  return readJson(join(tmpDir, "node_modules", name, "package.json"));
}

function verifyInstalledTree(tmpDir, pkg) {
  const installedDir = join(tmpDir, "node_modules", pkg.manifest.name);
  const problems = [];

  for (const required of ["LICENSE", "README.md"]) {
    if (!existsSync(join(installedDir, required))) {
      problems.push(`${pkg.manifest.name}: tarball 缺少 ${required}`);
    }
  }

  const installed = readInstalledManifest(tmpDir, pkg.manifest.name);
  for (const target of exportTargets(installed)) {
    const file = join(installedDir, target.value);
    if (!existsSync(file)) {
      problems.push(`${pkg.manifest.name}: exports["${target.key}"] 指向的文件缺失 (${target.value})`);
    }
  }

  // 陈旧产物检查：dist 里每个 .js 必须有同路径的 src/.ts(x) 来源（含子目录），
  // 否则说明 dist 没清理干净（例如源码已删除、旧产物仍会被发布）。
  const srcBases = new Set();
  const walkSrc = (dir, base = "") => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = base ? `${base}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walkSrc(join(dir, entry.name), rel);
        continue;
      }
      if (/\.(ts|tsx|mts|cts)$/.test(entry.name)) srcBases.add(rel.replace(/\.(ts|tsx|mts|cts)$/, ""));
    }
  };
  walkSrc(join(pkg.dir, "src"));
  for (const file of walk(join(installedDir, "dist"))) {
    if (!file.endsWith(".js")) continue;
    if (!srcBases.has(file.replace(/\.js$/, ""))) {
      problems.push(`${pkg.manifest.name}: dist/${file} 没有对应源码，疑似陈旧产物`);
    }
  }
  return problems;
}

/** 通过真实 Node ESM 解析器验证每个公共入口。 */
function verifyRuntimeImports(tmpDir, specs) {
  const problems = [];
  for (const spec of specs) {
    const result = run(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(spec)});`], {
      cwd: tmpDir,
      capture: true,
    });
    if (result.status !== 0) {
      const message = `${result.stderr}`.trim().split("\n").slice(0, 4).join(" ");
      problems.push(`Node 无法导入 ${spec}: ${message}`);
    }
  }
  return problems;
}

/** 用仓库自带 tsc 对仓库外消费者做类型检查，验证 .d.ts 与条件导出。 */
function verifyTypecheck(tmpDir, specs) {
  const consumer = join(tmpDir, "consumer.ts");
  const lines = specs.map((spec, index) => `import type * as entry${index} from ${JSON.stringify(spec)};`);
  lines.push("");
  for (let index = 0; index < specs.length; index += 1) {
    lines.push(`export type Entry${index} = typeof entry${index};`);
  }
  writeFileSync(consumer, `${lines.join("\n")}\n`, "utf8");
  writeFileSync(
    join(tmpDir, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          lib: ["ES2022", "DOM", "DOM.Iterable"],
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          types: [],
        },
        include: ["consumer.ts"],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const result = run(process.execPath, [tscBin, "-p", "tsconfig.json"], { cwd: tmpDir, capture: true });
  if (result.status === 0) return [];
  return [`TypeScript 消费者检查失败：\n${result.stdout}${result.stderr}`];
}

/** 生产产物不得泄漏主仓绝对路径。 */
function verifyNoRepoPaths(tmpDir, packages) {
  const problems = [];
  const repoPaths = [root, "F:\\TK\\GameProjects\\lull-app", "F:/TK/GameProjects/lull-app"].filter(Boolean);
  for (const pkg of packages) {
    const distDir = join(tmpDir, "node_modules", pkg.manifest.name, "dist");
    for (const file of walk(distDir)) {
      if (!/\.(js|d\.ts|json)$/.test(file)) continue;
      const text = readFileSync(join(distDir, file), "utf8");
      for (const repoPath of repoPaths) {
        if (text.includes(repoPath)) {
          problems.push(`${pkg.manifest.name}: dist/${file} 含主仓绝对路径 ${repoPath}`);
          break;
        }
      }
    }
  }
  return problems;
}

function commandVerify(packages) {
  if (!existsSync(tarballIndex)) {
    fail("缺少 artifacts/sdk/tarballs.json，先执行 pack");
    return false;
  }
  const index = readJson(tarballIndex);
  const byName = new Map(index.tarballs.map((entry) => [entry.name, entry]));
  const tarballs = [];
  for (const pkg of packages) {
    const recorded = byName.get(pkg.manifest.name);
    if (!recorded) {
      fail(`tarball 索引缺少 ${pkg.manifest.name}`);
      return false;
    }
    const file = join(artifactsDir, recorded.file);
    if (!existsSync(file)) {
      fail(`tarball 不存在：${file}`);
      return false;
    }
    if (sha256File(file) !== recorded.sha256) {
      fail(`tarball 摘要与索引不一致：${recorded.file}`);
      return false;
    }
    tarballs.push(file);
  }

  const tmpDir = mkdtempSync(join(tmpdir(), "lull-sdk-verify-"));
  if (resolve(tmpDir).startsWith(root)) {
    fail(`验证目录必须位于仓库外：${tmpDir}`);
    return false;
  }
  log(`仓库外验证目录：${tmpDir}`);

  try {
    writeFileSync(
      join(tmpDir, "package.json"),
      `${JSON.stringify({ name: "lull-sdk-consumer", private: true, type: "module" }, null, 2)}\n`,
      "utf8",
    );
    const install = runNpm(
      ["install", "--no-save", "--no-package-lock", "--ignore-scripts", "--no-audit", "--no-fund", ...VERIFY_PEERS, ...tarballs],
      { cwd: tmpDir, capture: true },
    );
    if (install.status !== 0) {
      fail("仓库外安装 tarball 失败", `${install.stdout}\n${install.stderr}`);
      return false;
    }
    log(`  安装完成：${packages.length} 个 tarball + ${VERIFY_PEERS.length} 个 peer`);

    const problems = [];
    for (const pkg of packages) {
      problems.push(...verifyInstalledTree(tmpDir, pkg));
    }

    const specs = packages.flatMap((pkg) => exportSpecifiers(pkg.manifest));
    log(`  运行时入口验证：${specs.length} 个导出子路径`);
    problems.push(...verifyRuntimeImports(tmpDir, specs));

    log("  类型声明验证：仓库自带 tsc 检查全部导出子路径");
    problems.push(...verifyTypecheck(tmpDir, specs));

    problems.push(...verifyNoRepoPaths(tmpDir, packages));

    if (problems.length > 0) {
      fail(`仓库外消费验证失败（${problems.length} 项）`, problems.join("\n"));
      return false;
    }
    log(`仓库外消费验证通过：${packages.length} 个发布单元，${specs.length} 个入口`);
    return true;
  } finally {
    if (!process.env.LULL_KEEP_SDK_VERIFY) {
      rmSync(tmpDir, { recursive: true, force: true });
    } else {
      log(`保留验证目录：${tmpDir}`);
    }
  }
}

function main(argv) {
  const command = argv[2] ?? "all";
  const packages = discoverPackages();
  if (packages.length === 0) {
    fail("packages/ 下没有 @lull-ext/* 发布单元");
    return;
  }
  log(`发布单元：${packages.map((pkg) => `${pkg.manifest.name}@${pkg.manifest.version}`).join(", ")}`);
  let ok = true;
  if (command === "build" || command === "all") ok = commandBuild(packages) && ok;
  if (command === "pack" || command === "all") ok = commandPack(packages) && ok;
  if (command === "verify" || command === "all") ok = commandVerify(packages) && ok;
  if (!["build", "pack", "verify", "all"].includes(command)) {
    fail(`未知命令：${command}（可用：build / pack / verify / all）`);
    return;
  }
  if (!ok) process.exitCode = 1;
}

main(process.argv);