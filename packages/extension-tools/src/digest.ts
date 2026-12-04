/**
 * 扩展包摘要：与宿主 Rust 实现逐字节一致。
 *
 *   sha256( scheme + id + "\0" + version + "\0" +
 *           Σ(relPath + "\0" + decimalSize + "\0" + bytes + "\0") )
 *
 * - 文件按相对路径的 **UTF-8 字节序** 排序，不是 locale 排序；
 * - relPath 一律正斜杠、相对包根（scene 为入口目录）；
 * - scene 摘要覆盖入口目录且排除 `catalog.json`（摘要写回 catalog，不能自指）；
 * - widget/game 摘要覆盖包根并跳过所有点号路径（`.lull-integrity.json` 本身不参与）。
 *
 * 摘要即"安装锁定"：算出与声明不一致时安装器直接拒绝，所以打包前必须重算。
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import type { ExtensionType, IntegrityRecord } from "./types.js";

export const DIGEST_SCHEMES: Record<ExtensionType, string> = {
  scene: "lull-content-package\0",
  widget: "lull-widget-package\0",
  game: "lull-game-package\0",
};

export const INTEGRITY_FILE = ".lull-integrity.json";

export interface PackageFile {
  /** 包根相对路径，正斜杠。 */
  name: string;
  data: Buffer;
}

export interface CollectOptions {
  /** 是否收集点号开头的文件/目录；widget/game 摘要与安装扫描都跳过点路径。 */
  includeDot?: boolean;
  /** 额外忽略的包根相对路径（文件或目录）。 */
  ignore?: string[];
}

function isIgnored(
  name: string,
  path: string,
  options: CollectOptions,
): boolean {
  if (!options.includeDot && name.startsWith(".")) return true;
  if (!options.ignore) return false;
  return options.ignore.some(
    (entry) => entry === path || entry === name || path.startsWith(`${entry}/`),
  );
}

/**
 * 递归收集普通文件。符号链接直接报错：打包与摘要必须使用同一份解析结果，
 * 跟随链接会让不同平台算出不同摘要。
 */
export function collectFiles(
  dir: string,
  relativeDir = "",
  options: CollectOptions = {},
): PackageFile[] {
  const files: PackageFile[] = [];
  const entries = readdirSync(join(dir, relativeDir), {
    withFileTypes: true,
  }).sort((left, right) =>
    Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)),
  );
  for (const entry of entries) {
    const path = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    if (isIgnored(entry.name, path, options)) continue;
    const absolute = join(dir, path);
    if (entry.isSymbolicLink()) {
      throw new Error(`包内不允许符号链接：${path}`);
    }
    if (entry.isDirectory()) {
      files.push(...collectFiles(dir, path, options));
      continue;
    }
    if (entry.isFile()) {
      files.push({ name: path, data: readFileSync(absolute) });
    }
  }
  return files;
}

/** 按宿主顺序拼装摘要；`files` 可来自 `collectFiles` 或手动构造（例如注入清单）。 */
export function computeDigest(
  files: readonly PackageFile[],
  kind: ExtensionType,
  id: string,
  version: string,
): string {
  if (!id || !version) {
    throw new Error(`计算 ${kind} 摘要需要 id 与 version`);
  }
  const sorted = [...files].sort((left, right) =>
    Buffer.compare(
      Buffer.from(left.name, "utf8"),
      Buffer.from(right.name, "utf8"),
    ),
  );
  const hash = createHash("sha256");
  hash.update(DIGEST_SCHEMES[kind], "utf8");
  for (const part of [id, version]) {
    hash.update(part, "utf8");
    hash.update("\0");
  }
  for (const file of sorted) {
    hash.update(file.name, "utf8");
    hash.update("\0");
    hash.update(String(file.data.length), "utf8");
    hash.update("\0");
    hash.update(file.data);
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** scene 的摘要范围：入口所在目录（`scenes/<slug>/`），含点文件，排除 catalog.json。 */
export function scenePackageDir(entry: string, root: string): string {
  const segments = entry.split("/");
  if (segments.length < 2) {
    throw new Error(
      `场景入口必须位于自己的目录下（如 scenes/mist/index.html）：${entry}`,
    );
  }
  return join(root, ...segments.slice(0, -1));
}

export function contentPackageDigest(options: {
  root: string;
  entry: string;
  id: string;
  version: string;
}): { digest: string; dir: string; files: PackageFile[] } {
  const dir = scenePackageDir(options.entry, options.root);
  const files = collectFiles(dir, "", { includeDot: true });
  if (files.length === 0) throw new Error(`场景目录为空：${dir}`);
  return {
    digest: computeDigest(files, "scene", options.id, options.version),
    dir,
    files,
  };
}

/** widget/game 的摘要范围：包根，跳过点号路径。 */
export function packageRootDigest(options: {
  root: string;
  kind: "widget" | "game";
  id: string;
  version: string;
}): { digest: string; files: PackageFile[] } {
  const files = collectFiles(options.root, "", { includeDot: false });
  if (files.length === 0) throw new Error(`包目录为空：${options.root}`);
  return {
    digest: computeDigest(files, options.kind, options.id, options.version),
    files,
  };
}

export function integrityRecord(
  digest: string,
  source: "declared" | "computed" = "declared",
): IntegrityRecord {
  return {
    schemaVersion: 1,
    algorithm: "sha256",
    scope: "package",
    digest,
    source,
  };
}

export function integrityBytes(
  digest: string,
  source: "declared" | "computed" = "declared",
): Buffer {
  return Buffer.from(
    `${JSON.stringify(integrityRecord(digest, source), null, 2)}\n`,
    "utf8",
  );
}

/** 读取已有摘要（widget/game 的锁文件，或 scene 的 catalog.integrity）。 */
export function readDeclaredIntegrity(
  root: string,
  kind: ExtensionType,
  catalog?: Record<string, unknown>,
): string | null {
  if (kind === "scene" && catalog) {
    const scenes = catalog.scenes;
    const scene = Array.isArray(scenes)
      ? (scenes[0] as Record<string, unknown> | undefined)
      : undefined;
    const integrity = scene?.integrity as { digest?: unknown } | undefined;
    return typeof integrity?.digest === "string" ? integrity.digest : null;
  }
  try {
    const record = JSON.parse(
      readFileSync(join(root, INTEGRITY_FILE), "utf8"),
    ) as {
      digest?: unknown;
    };
    return typeof record.digest === "string" ? record.digest : null;
  } catch {
    return null;
  }
}

/**
 * 把完整性摘要写回包目录：scene 写入 catalog.json（保留其余字段），
 * widget/game 写入 `.lull-integrity.json`。构建流程用它生成安装锁定信息。
 */
export function writeIntegrity(
  root: string,
  kind: ExtensionType,
): { digest: string; file: string } {
  if (kind === "scene") {
    const catalogPath = join(root, "catalog.json");
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as {
      scenes?: Array<Record<string, unknown>>;
    };
    const scene = catalog.scenes?.[0];
    if (!scene) throw new Error(`${catalogPath} 缺少 scenes[0]`);
    const entry = typeof scene.entry === "string" ? scene.entry : null;
    if (!entry) throw new Error("scenes[0].entry 缺失，无法定位摘要目录");
    const { digest } = contentPackageDigest({
      root,
      entry,
      id: String(scene.id ?? ""),
      version: String(scene.version ?? ""),
    });
    scene.integrity = { algorithm: "sha256", scope: "package", digest };
    writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
    return { digest, file: catalogPath };
  }
  const manifestPath = join(
    root,
    kind === "widget" ? "widget.json" : "game.json",
  );
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    id?: unknown;
    version?: unknown;
  };
  const { digest } = packageRootDigest({
    root,
    kind,
    id: String(manifest.id ?? ""),
    version: String(manifest.version ?? ""),
  });
  const file = join(root, INTEGRITY_FILE);
  writeFileSync(file, integrityBytes(digest), "utf8");
  return { digest, file };
}

/** 计算目录里文件数与总字节数（安装器预算检查）。 */
export function directoryStats(files: readonly PackageFile[]): {
  files: number;
  bytes: number;
} {
  return {
    files: files.length,
    bytes: files.reduce((sum, file) => sum + file.data.length, 0),
  };
}

/** 相对路径展示（Windows 反斜杠统一为正斜杠）。 */
export function toPosixPath(path: string): string {
  return path.split("\\").join("/");
}

export function relativePathWithin(root: string, file: string): string {
  return toPosixPath(relative(root, file));
}

export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function parentDir(path: string): string {
  return dirname(path);
}
