#!/usr/bin/env node
/**
 * 技能镜像同步（单向，事实源永远是本仓库）。
 *
 *   node scripts/sync-skill-mirror.mjs --target <dir> [--apply] [--check-installable]
 *                                      [--include-legacy] [--json]
 *
 * 规则：
 * - 方向固定：`仓库 skills/lull-ext-create` → `<target>/skills/lull-ext-create`；
 *   脚本只会读仓库、写 target，绝不把 target 的内容复制回仓库（target 落在仓库内会被拒绝）；
 * - `MIRROR.json` 记录 sourceRepo / sourceCommit（`git rev-parse HEAD`）/ syncedAt /
 *   每个技能的版本与确定性 sha256（排序后的相对路径 + 字节）；
 * - 默认 dry-run，只打印计划；`--apply` 才写入。
 * - 幂等：内容与 sourceCommit 都没变时第二次运行不会写任何文件；
 *   sourceCommit 变了但技能内容没变时只更新 MIRROR.json。
 * - `--check-installable`：先确认 `@lull-ext/create-extension@<pinned>` 能从 registry 安装，
 *   镜像仓首次公开同步必须等创建器可安装，否则装完技能也无法创建工程。
 * - `--include-legacy`：额外镜像旧技能 `Skill/lull-extension`（服务已有工程）。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join, relative, resolve } from "node:path";
import {
  COMPAT_FILE,
  displayPath,
  log,
  parseArgs,
  printTable,
  readJson,
  ROOT,
  runCommand,
  runNpm,
  walkFiles,
  warn,
} from "./release-lib.mjs";

const HELP = `技能镜像同步（单向：仓库 → 镜像目录）

用法
  node scripts/sync-skill-mirror.mjs --target <dir> [选项]

选项
  --target <dir>       镜像仓库根目录（必填；不能位于本仓库内）
  --apply              真正写入（默认 dry-run 只打印计划）
  --check-installable  先确认 @lull-ext/create-extension@<pinned> 已可从 registry 安装，否则拒绝同步
  --include-legacy     额外镜像旧技能 Skill/lull-extension
  --json               stdout 只输出单个 JSON 结果（日志走 stderr）
  --help               显示本帮助

退出码：0 成功/无变更；1 校验或写入失败（含 --check-installable 被拦截）；2 参数错误。
`;

const SOURCE_REPO = "Lull-Desktop/Lull";
const HASH_ALGORITHM = "sha256(sorted relative path + NUL + file bytes + NUL)";

/** 技能树确定性摘要：排序后的相对路径 + 字节，逐文件喂给 sha256。 */
function hashTree(dir) {
  const files = walkFiles(dir);
  const hash = createHash("sha256");
  for (const relPath of files) {
    hash.update(relPath, "utf8");
    hash.update(Buffer.from([0]));
    hash.update(readFileSync(join(dir, relPath)));
    hash.update(Buffer.from([0]));
  }
  return { files, sha256: hash.digest("hex") };
}

function readSkillMeta(dir) {
  const jsonPath = join(dir, "skill.json");
  if (existsSync(jsonPath)) {
    try {
      const meta = readJson(jsonPath);
      return {
        name: typeof meta.name === "string" && meta.name !== "" ? meta.name : basename(dir),
        version: typeof meta.version === "string" && meta.version !== "" ? meta.version : "0.0.0",
      };
    } catch (error) {
      warn(`skill.json 解析失败（${displayPath(jsonPath)}）：${error.message}`);
    }
  }
  // 兜底：从 SKILL.md frontmatter 的 metadata.version 取版本，否则 0.0.0。
  const skillPath = join(dir, "SKILL.md");
  let version = "0.0.0";
  if (existsSync(skillPath)) {
    const match = /metadata:\s*\n(?:.*\n)*?\s+version:\s*["']?([^"'\n]+)["']?/.exec(
      readFileSync(skillPath, "utf8"),
    );
    if (match) version = match[1].trim();
  }
  return { name: basename(dir), version };
}

function assertTarget(target) {
  const resolved = resolve(target);
  if (resolved === ROOT) throw new Error("--target 不能是本仓库根目录");
  const rel = relative(ROOT, resolved);
  if (rel !== "" && !rel.startsWith("..") && !rel.includes(":")) {
    throw new Error(`--target 位于本仓库内（${resolved}）；镜像必须写到仓库之外，保持单向`);
  }
  const backRel = relative(resolved, ROOT);
  if (backRel !== "" && !backRel.startsWith("..") && !backRel.includes(":")) {
    warn(`注意：仓库位于 --target 内部（${resolved}），请确认 target 是独立的镜像仓库检出`);
  }
  return resolved;
}

/** 计算某个技能目录相对目标的文件级计划。 */
function planSkill(sourceDir, targetSkillDir) {
  const source = hashTree(sourceDir);
  const sourceSet = new Set(source.files);
  const existing = existsSync(targetSkillDir) ? hashTree(targetSkillDir) : { files: [], sha256: null };
  const existingSet = new Set(existing.files);
  const added = source.files.filter((file) => !existingSet.has(file));
  const removed = existing.files.filter((file) => !sourceSet.has(file));
  const modified = source.files.filter((file) => {
    if (!existingSet.has(file)) return false;
    return (
      sha256File(join(sourceDir, file)) !== sha256File(join(targetSkillDir, file))
    );
  });
  return {
    source,
    existing,
    added,
    removed,
    modified,
    identical: added.length === 0 && removed.length === 0 && modified.length === 0,
  };
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function gitHead() {
  const result = runCommand("git", ["rev-parse", "HEAD"], { cwd: ROOT, capture: true });
  if (result.status !== 0) {
    throw new Error(
      `无法读取 git HEAD（MIRROR.json 必须记录 sourceCommit）：` +
        `${result.stderr ?? ""}`.trim().split("\n").slice(-2).join(" "),
    );
  }
  const sha = `${result.stdout ?? ""}`.trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`git rev-parse HEAD 返回异常：${sha}`);
  return sha;
}

/** `--check-installable`：创建器 pinned 版本必须已能从 registry 安装。 */
function checkInstallable(args, out) {
  const compat = readJson(COMPAT_FILE);
  const pinned = compat?.tools?.["@lull-ext/create-extension"];
  if (typeof pinned !== "string" || pinned === "") {
    throw new Error("extension-compat.json 的 tools[\"@lull-ext/create-extension\"] 缺失，无法判断 pinned 版本");
  }
  const manifestVersion = readJson(join(ROOT, "packages", "create-extension", "package.json")).version;
  if (manifestVersion !== pinned) {
    warn(
      `警告：extension-compat.json 的 pinned 版本 ${pinned} 与 packages/create-extension/package.json ` +
        `的 ${manifestVersion} 不一致（pnpm compat:check 应当失败）。`,
    );
  }
  const registryArgs = args.registry ? ["--registry", args.registry] : [];
  const result = runNpm(
    ["view", `@lull-ext/create-extension@${pinned}`, "version", "--json", ...registryArgs],
    { capture: true },
  );
  const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.status === 0) {
    const text = `${result.stdout ?? ""}`.trim();
    if (text.includes(pinned)) {
      out(`可安装性检查通过：@lull-ext/create-extension@${pinned} 已在 registry 上。`);
      return;
    }
    throw new Error(
      `registry 返回的版本与 pinned 版本不一致：期望 ${pinned}，实际 ${text || "(空)"}`,
    );
  }
  if (/\bE404\b/.test(combined) || /404 Not Found/i.test(combined)) {
    throw new Error(
      `拒绝同步：@lull-ext/create-extension@${pinned} 在 registry 上不存在（E404），镜像仓现在同步会导致` +
        `「装了技能但创建不了工程」。\n` +
        `缺失的包：@lull-ext/create-extension@${pinned}\n` +
        `请先发布创建器（node scripts/release-publish.mjs --dir artifacts/release --tag next --apply），` +
        `并确认 \`npm view @lull-ext/create-extension@${pinned} version\` 成功后再同步技能镜像。`,
    );
  }
  throw new Error(
    `拒绝同步：registry 查询失败，无法确认 @lull-ext/create-extension@${pinned} 是否可安装。\n` +
      `registry 错误：${combined.trim().split("\n").slice(-3).join(" | ")}\n` +
      `请检查 npm registry / 代理配置，或设置正确的 --registry 后重试。`,
  );
}

function main(argv) {
  const args = parseArgs(argv, {
    target: "string",
    apply: "boolean",
    "check-installable": "boolean",
    "include-legacy": "boolean",
    registry: "string",
    json: "boolean",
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
  if (typeof args.target !== "string" || args.target.trim() === "") {
    warn("缺少必填参数 --target <dir>");
    log(HELP);
    return 2;
  }
  const json = Boolean(args.json);
  const out = (line) => (json ? process.stderr.write(`${line}\n`) : log(line));
  const outWarn = (line) => warn(line);

  let target;
  try {
    target = assertTarget(args.target);
  } catch (error) {
    outWarn(error.message);
    return 1;
  }

  if (args["check-installable"]) {
    try {
      checkInstallable(args, out);
    } catch (error) {
      outWarn(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  const sources = [{ dir: join(ROOT, "skills", "lull-ext-create"), label: "skills/lull-ext-create" }];
  if (args["include-legacy"]) {
    sources.push({ dir: join(ROOT, "Skill", "lull-extension"), label: "Skill/lull-extension" });
  }

  const plannedSkills = [];
  let problems = 0;
  for (const source of sources) {
    if (!existsSync(join(source.dir, "SKILL.md"))) {
      outWarn(`技能源目录缺少 SKILL.md：${displayPath(source.dir)}`);
      problems += 1;
      continue;
    }
    const meta = readSkillMeta(source.dir);
    const targetSkillDir = join(target, "skills", meta.name);
    const plan = planSkill(source.dir, targetSkillDir);
    plannedSkills.push({ ...source, ...meta, targetSkillDir, plan });
  }
  if (problems > 0) return 1;

  let sourceCommit;
  try {
    sourceCommit = gitHead();
  } catch (error) {
    outWarn(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const mirrorPath = join(target, "MIRROR.json");
  const nextMirror = {
    schemaVersion: 1,
    sourceRepo: SOURCE_REPO,
    sourceCommit,
    syncedAt: new Date().toISOString(),
    hashAlgorithm: HASH_ALGORITHM,
    skills: plannedSkills.map((skill) => ({
      name: skill.name,
      version: skill.version,
      sha256: skill.plan.source.sha256,
    })),
  };
  let existingMirror = null;
  if (existsSync(mirrorPath)) {
    try {
      existingMirror = readJson(mirrorPath);
    } catch (error) {
      outWarn(`已有 MIRROR.json 解析失败（将被重写）：${error.message}`);
    }
  }
  const mirrorSameAsExisting =
    existingMirror !== null &&
    existingMirror.sourceRepo === nextMirror.sourceRepo &&
    existingMirror.sourceCommit === nextMirror.sourceCommit &&
    JSON.stringify(existingMirror.skills) === JSON.stringify(nextMirror.skills);
  const mirrorChanged = !mirrorSameAsExisting;

  const fileChanges = plannedSkills.reduce(
    (sum, skill) =>
      sum + skill.plan.added.length + skill.plan.modified.length + skill.plan.removed.length,
    0,
  );
  const nothingToDo = fileChanges === 0 && !mirrorChanged;

  out("");
  out(`镜像目标：${target}`);
  out(`源仓库提交：${sourceCommit}`);
  out(`模式：${args.apply ? "APPLY（会写文件）" : "DRY-RUN（只打印计划）"}`);
  out("");

  if (nothingToDo) {
    out("无变更（幂等）：技能内容与 sourceCommit 都与 MIRROR.json 记录一致。");
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ ok: true, changed: false, target, sourceCommit, skills: nextMirror.skills }, null, 2)}\n`,
      );
    }
    return 0;
  }

  const rows = plannedSkills.map((skill) => [
    skill.name,
    skill.version,
    String(skill.plan.source.files.length),
    skill.plan.source.sha256.slice(0, 16),
    `+${skill.plan.added.length} ~${skill.plan.modified.length} -${skill.plan.removed.length}`,
    displayPath(skill.targetSkillDir),
  ]);
  if (!json) {
    printTable(["技能", "版本", "文件数", "sha256", "变更(+ ~ -)", "目标"], rows);
    out("");
  }
  if (mirrorChanged) {
    if (existingMirror === null) {
      out(`将写入 MIRROR.json（新增${args["include-legacy"] ? "，含旧技能" : ""}）`);
    } else if (existingMirror.sourceCommit !== sourceCommit) {
      out(
        `将更新 MIRROR.json：sourceCommit ${String(existingMirror.sourceCommit).slice(0, 12)}… → ` +
          `${sourceCommit.slice(0, 12)}…`,
      );
    } else {
      out("将更新 MIRROR.json（技能集合或版本变化，sourceCommit 未变）");
    }
  }

  if (!args.apply) {
    out("");
    out("dry-run：未写入任何文件；加 --apply 执行镜像。");
    if (json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            ok: true,
            changed: true,
            applied: false,
            target,
            sourceCommit,
            fileChanges,
            skills: nextMirror.skills,
          },
          null,
          2,
        )}\n`,
      );
    }
    return 0;
  }

  for (const skill of plannedSkills) {
    if (skill.plan.identical) continue;
    rmSync(skill.targetSkillDir, { recursive: true, force: true });
    mkdirSync(join(target, "skills"), { recursive: true });
    cpSync(skill.dir, skill.targetSkillDir, { recursive: true });
  }
  writeFileSync(mirrorPath, `${JSON.stringify(nextMirror, null, 2)}\n`, "utf8");

  out("");
  out(
    `镜像完成：${plannedSkills.length} 个技能，${fileChanges} 个文件变更；` +
      `MIRROR.json → ${displayPath(mirrorPath)}`,
  );
  if (json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          changed: true,
          applied: true,
          target,
          sourceCommit,
          fileChanges,
          skills: nextMirror.skills,
        },
        null,
        2,
      )}\n`,
    );
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));