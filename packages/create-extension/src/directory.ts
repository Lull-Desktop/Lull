/**
 * 目标目录检查：是否可安全地把模板展开进去。
 *
 * 规则（与 docs/extension-create-flow.md 的创建契约一致）：
 * 1. 目录必须为空，或只包含 `.git` / `.gitignore` / `.DS_Store`；
 * 2. 如果目录里已经有扩展清单（`widget.json` / `catalog.json` / `game.json`），
 *    这是一个已有工程，创建器绝不删除或重建，直接报 E_EXISTS 交接给它的 AGENTS.md。
 */
import { readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import type { ExtensionType } from "./types.js";

/** 目录里允许预先存在的条目（.git 是空仓库，另外两个是常见忽略文件）。 */
export const ALLOWED_DIRECTORY_ENTRIES: readonly string[] = [
  ".git",
  ".gitignore",
  ".DS_Store",
];

/** 三类扩展的根清单；用于识别已有工程（先于空目录规则判断）。 */
export const MANIFEST_FILES: readonly {
  file: string;
  type: ExtensionType;
}[] = [
  { file: "widget.json", type: "widget" },
  { file: "catalog.json", type: "scene" },
  { file: "game.json", type: "game" },
];

export type DirectoryInspection =
  | { kind: "ok" }
  | { kind: "not-directory" }
  | { kind: "exists"; manifestFile: string; manifestType: ExtensionType }
  | { kind: "not-empty"; entries: string[] };

/**
 * 把目标目录规范化为真实长路径（解析符号链接与 Windows 8.3 短名）。
 *
 * 为什么必要：Windows 上 `%TEMP%` 可能是 8.3 短名（如 `C:\Users\RUNNER~1\...`），
 * 而 Vite 的 HTML inline proxy 按模块 id 精确匹配。生成工程时若把短名当作 Vite root，
 * 模块解析却返回长名，多入口 HTML 构建会报
 * `No matching HTML proxy module found`。把目标目录、`npm install` 与 `npm run check`
 * 的 cwd 统一成长路径即可避免。目录尚不存在时，从最近的已存在祖先解析后再拼回剩余段。
 */
export function canonicalDirectory(target: string): string {
  const suffix: string[] = [];
  let current = target;
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return suffix.length === 0 ? real : join(real, ...suffix.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return target;
      suffix.push(basename(current));
      current = parent;
    }
  }
}

/**
 * 检查目标目录。目录不存在视为可创建（返回 `ok`）；
 * 其他文件系统错误（权限等）向上抛出，由 CLI 映射为 E_GENERATE。
 */
export function inspectTargetDirectory(directory: string): DirectoryInspection {
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { kind: "ok" };
    throw error;
  }
  if (!stats.isDirectory()) return { kind: "not-directory" };

  const entries = readdirSync(directory).sort((a, b) => a.localeCompare(b));
  for (const manifest of MANIFEST_FILES) {
    if (entries.includes(manifest.file)) {
      return {
        kind: "exists",
        manifestFile: manifest.file,
        manifestType: manifest.type,
      };
    }
  }
  const blocking = entries.filter(
    (entry) => !ALLOWED_DIRECTORY_ENTRIES.includes(entry),
  );
  if (blocking.length > 0) return { kind: "not-empty", entries: blocking };
  return { kind: "ok" };
}
