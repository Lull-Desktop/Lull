/**
 * 从构建产物目录生成可安装 ZIP。
 *
 * - scene：`catalog.json` 按入口目录重算 `integrity` 后写入 zip（zip 根目录 +
 *   `scenes/<slug>/…`），其余根目录文件不进入安装包；
 * - widget/game：包根全部文件（跳过点号路径）并注入 `.lull-integrity.json`；
 * - 所有条目使用正斜杠、无 `..`，由内置 zip 写入器生成（Windows `Compress-Archive`
 *   的产物会被安装器拒绝）。
 */
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  collectFiles,
  contentPackageDigest,
  INTEGRITY_FILE,
  integrityBytes,
  type PackageFile,
  packageRootDigest,
} from "./digest.js";
import type { ExtensionType, PackResult, ValidationReport } from "./types.js";
import { CONTRACTS } from "./validate/constants.js";
import { validatePackage } from "./validate/index.js";
import { writeZip } from "./zip.js";

export interface PackOptions {
  /** 输出目录；默认 `<包目录的父目录>/artifacts`。 */
  out?: string;
  /** 已指定类型时跳过探测。 */
  kind?: ExtensionType;
  /** 生成 zip 的时间戳；测试/可复现构建可固定。 */
  timestamp?: Date;
  /** 非空时直接使用该报告，避免重复校验。 */
  report?: ValidationReport;
  /** 打包前是否强校验（默认 true）。 */
  check?: boolean;
  /** 允许 warnings（默认 false：安装包按 strict 处理）。 */
  allowWarnings?: boolean;
}

export class PackError extends Error {
  readonly report?: ValidationReport;

  constructor(message: string, report?: ValidationReport) {
    super(message);
    this.name = "PackError";
    this.report = report;
  }
}

interface ManifestSummary {
  manifest: Record<string, unknown>;
  id: string;
  version: string;
}

function readManifestSummary(
  root: string,
  kind: ExtensionType,
): ManifestSummary {
  const file = join(root, CONTRACTS[kind].manifestFile);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    unknown
  >;
  if (kind === "scene") {
    const scenes = parsed.scenes;
    const scene = Array.isArray(scenes)
      ? (scenes[0] as Record<string, unknown> | undefined)
      : undefined;
    return {
      manifest: parsed,
      id: typeof scene?.id === "string" ? scene.id : "",
      version: typeof scene?.version === "string" ? scene.version : "",
    };
  }
  return {
    manifest: parsed,
    id: typeof parsed.id === "string" ? parsed.id : "",
    version: typeof parsed.version === "string" ? parsed.version : "",
  };
}

function artifactName(
  kind: ExtensionType,
  id: string,
  version: string,
): string {
  return `${id}-${version}${CONTRACTS[kind].artifactSuffix}`;
}

function sortByPath(files: readonly PackageFile[]): PackageFile[] {
  return [...files].sort((left, right) =>
    Buffer.compare(
      Buffer.from(left.name, "utf8"),
      Buffer.from(right.name, "utf8"),
    ),
  );
}

export function packExtension(
  target: string,
  options: PackOptions = {},
): PackResult {
  const root = resolve(target);
  const report =
    options.report ??
    validatePackage(root, {
      kind: options.kind,
      strict: (options.check ?? true) && !options.allowWarnings,
    });
  if (!report.kind) throw new PackError("无法确定扩展类型，拒绝打包", report);
  if (!report.ok)
    throw new PackError(
      `校验未通过，拒绝打包（${report.errors.length} errors）`,
      report,
    );

  const kind = report.kind;
  const { id, version } = readManifestSummary(root, kind);
  if (!id || !version)
    throw new PackError("清单缺少 id/version，无法命名安装包", report);

  let entries: PackageFile[];
  let digest: string;
  if (kind === "scene") {
    entries = buildSceneEntries(root, id, version);
    digest = contentPackageDigest({
      root,
      entry: extractSceneEntry(root),
      id,
      version,
    }).digest;
  } else {
    const collected = packageRootDigest({ root, kind, id, version });
    digest = collected.digest;
    entries = sortByPath([
      ...collected.files,
      { name: INTEGRITY_FILE, data: integrityBytes(digest) },
    ]);
  }

  const outDir = options.out ?? join(dirname(root), "artifacts");
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, artifactName(kind, id, version));
  const bytes = writeZip(
    file,
    entries.map((entry) => ({ name: entry.name, data: entry.data })),
    { timestamp: options.timestamp },
  );

  return { kind, id, version, file, bytes, digest, files: entries.length };
}

function extractSceneEntry(root: string): string {
  const catalog = JSON.parse(
    readFileSync(join(root, "catalog.json"), "utf8"),
  ) as {
    scenes?: Array<Record<string, unknown>>;
  };
  const entry = catalog.scenes?.[0]?.entry;
  if (typeof entry !== "string")
    throw new PackError("catalog.json 缺少 scenes[0].entry");
  return entry;
}

/**
 * scene 打包：catalog.json（重算后的 integrity）+ 入口目录下的全部文件。
 *
 * 入口目录之外的资源不属于摘要范围，也不进入安装包——否则会出现"资源跟着走
 * 但摘要不覆盖"的缺口。
 */
function buildSceneEntries(
  root: string,
  id: string,
  version: string,
): PackageFile[] {
  const entry = extractSceneEntry(root);
  const catalogPath = join(root, "catalog.json");
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as {
    scenes?: Array<Record<string, unknown>>;
  };
  const scene = catalog.scenes?.[0];
  if (!scene) throw new PackError("catalog.json 缺少 scenes[0]");
  const digest = contentPackageDigest({ root, entry, id, version }).digest;
  scene.integrity = { algorithm: "sha256", scope: "package", digest };
  const catalogBytes = Buffer.from(
    `${JSON.stringify(catalog, null, 2)}\n`,
    "utf8",
  );

  const entryDir = join(root, ...entry.split("/").slice(0, -1));
  const entryFiles = sortByPath(
    collectFiles(entryDir, "", { includeDot: true }),
  );
  const prefix = entry.split("/").slice(0, -1).join("/");
  const renamed = entryFiles.map((file) => ({
    name: `${prefix}/${file.name}`,
    data: file.data,
  }));
  return [{ name: "catalog.json", data: catalogBytes }, ...renamed];
}

/** 安装包体积统计（用于报告/日志）。 */
export function packSize(result: PackResult): number {
  return statSync(result.file).size;
}

/** 重新计算并写入包目录的完整性信息（供构建脚本使用）。 */
export { writeIntegrity } from "./digest.js";
