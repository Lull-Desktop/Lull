#!/usr/bin/env node
/**
 * 发布清单校验：独立重算 release manifest 里每个 tarball 的摘要，拒绝任何不一致。
 *
 *   node scripts/check-release-manifests.mjs [--dir artifacts/release] [--allow-partial] [--json]
 *
 * 校验内容（全部为硬失败）：
 * 1. manifest 存在、schemaVersion = 1、units 非空；
 * 2. 每个发布单元恰好出现一次，没有重复 name / 重复 tarball 文件名；
 * 3. tarball 存在、字节数、sha256、integrity（sha512-base64）与文件重新计算的结果一致；
 * 4. 文件命名符合 `<name-without-scope>-<version>.tgz`；
 * 5. 版本与 `packages/<name>/package.json` 一致；
 * 6. manifest 自带 `publishOrder`（发布顺序数据），覆盖全部单元且与
 *    release-lib 的 PUBLISH_ORDER 一致（SDK → extension-tools → create-extension）；
 * 7. 默认要求 10 个发布单元齐全（与 `extension-compat.json` 对齐）；子集 manifest 需显式
 *    `--allow-partial`。
 */
import { join } from "node:path";
import {
  DEFAULT_RELEASE_DIR,
  displayPath,
  log,
  parseArgs,
  RELEASE_MANIFEST,
  validateReleaseManifest,
  warn,
} from "./release-lib.mjs";

const HELP = `发布清单校验

用法
  node scripts/check-release-manifests.mjs [选项]

选项
  --dir <dir>         release 目录（manifest.json 所在目录），默认 artifacts/release
  --allow-partial     允许校验 --only 产出的子集 manifest
  --json              以 JSON 输出校验结果（供 CI / 其他脚本消费）
  --help              显示本帮助

退出码：0 全部通过；1 存在不一致；2 参数错误。
`;

function main(argv) {
  const args = parseArgs(argv, {
    dir: "string",
    "allow-partial": "boolean",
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

  const dir = args.dir ?? DEFAULT_RELEASE_DIR;
  const allowPartial = Boolean(args["allow-partial"]);
  const result = validateReleaseManifest(dir, { allowPartial });

  if (args.json) {
    const payload = {
      ok: result.ok,
      directory: displayPath(dir),
      manifest: result.manifest
        ? {
            schemaVersion: result.manifest.schemaVersion,
            generatedAt: result.manifest.generatedAt,
            partial: result.manifest.partial === true,
            publishOrder: result.manifest.publishOrder,
          }
        : null,
      units: (result.manifest?.units ?? []).map((unit) => ({
        name: unit.name,
        version: unit.version,
        file: unit.file,
        bytes: unit.bytes,
        sha256: unit.sha256,
        integrity: unit.integrity,
        kind: unit.kind ?? undefined,
      })),
      problems: result.problems,
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }

  if (!result.ok) {
    warn(`发布清单校验失败（${result.problems.length} 项）：`);
    for (const problem of result.problems) warn(`  - ${problem}`);
    return 1;
  }

  const unitCount = result.manifest.units.length;
  log(
    `发布清单校验通过：${displayPath(join(dir, RELEASE_MANIFEST))}，${unitCount} 个发布单元，` +
      `全部 tarball 的 sha256/integrity/版本一致`,
  );
  if (result.manifest.partial === true) {
    log("注意：这是 --only 产出的子集 manifest（partial: true）。");
  }
  log(`发布顺序：${result.manifest.publishOrder.join(" → ")}`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));