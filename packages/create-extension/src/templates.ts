/**
 * 模板展开：把 `templates/<type>/` 递归复制到目标目录，并替换占位符令牌。
 *
 * 约束：
 * - 模板目录只读，创建器不修改它；所有替换都发生在目标目录的副本上；
 * - 二进制安全：含 NUL 或非法 UTF-8 的文件按字节原样复制，只对文本做替换；
 * - scene 模板的 `__SLUG__` 目录段同时参与路径重命名（`scenes/__SLUG__` → `scenes/<slug>`）。
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ExtensionType } from "./types.js";

/** 创建工作目录时需要的全部替换值（由 CLI 从版本矩阵与命名规则算出）。 */
export interface TemplateValues {
  type: ExtensionType;
  /** 扩展 id，例如 `demo.garden` */
  id: string;
  /** 展示名，例如 `Demo Garden` */
  name: string;
  /** 扩展版本（初始 `0.1.0`） */
  version: string;
  /** 场景 slug（scene 专用，其他类型也计算但模板里不使用） */
  slug: string;
  /** npm 包名，例如 `lull-game-demo` */
  packageName: string;
  sdkVersion: string;
  toolsVersion: string;
  viteVersion: string;
  typescriptVersion: string;
}

/** 模板里出现的全部占位符令牌（测试用它检查没有残留）。 */
export const PLACEHOLDER_TOKENS: readonly string[] = [
  "__PKG_NAME__",
  "__EXT_ID__",
  "__EXT_NAME__",
  "__EXT_VERSION__",
  "__SLUG__",
  "__SDK_VERSION__",
  "__TOOLS_VERSION__",
  "__VITE_VERSION__",
  "__TYPESCRIPT_VERSION__",
];

/**
 * 包内 `templates/` 目录的绝对路径。
 *
 * `src/` 与 `dist/` 同层，所以从本文件所在目录往上再进 `templates/` 两种运行形态都成立。
 * 不使用 `new URL("../templates/", import.meta.url)`：Vite/vitest 的 asset 插件会把它
 * 改写成浏览器相对 URL，在 jsdom 环境里解析成 http://localhost。
 */
export function defaultTemplatesDir(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "templates");
}

/** 令牌 → 值；顺序不影响结果，因为没有任何令牌是另一个的前缀。 */
export function tokenMap(values: TemplateValues): Record<string, string> {
  return {
    __PKG_NAME__: values.packageName,
    __EXT_ID__: values.id,
    __EXT_NAME__: values.name,
    __EXT_VERSION__: values.version,
    __SLUG__: values.slug,
    __SDK_VERSION__: values.sdkVersion,
    __TOOLS_VERSION__: values.toolsVersion,
    __VITE_VERSION__: values.viteVersion,
    __TYPESCRIPT_VERSION__: values.typescriptVersion,
  };
}

/** 替换文本里的全部令牌（split/join，避免正则元字符问题）。 */
export function substitutePlaceholders(
  text: string,
  values: TemplateValues,
): string {
  let output = text;
  for (const [token, value] of Object.entries(tokenMap(values))) {
    output = output.split(token).join(value);
  }
  return output;
}

/** 逐段替换相对路径里的令牌；`scenes/__SLUG__/index.html` → `scenes/<slug>/index.html`。 */
export function mapRelativePath(
  relativePath: string,
  values: TemplateValues,
): string {
  const map = tokenMap(values);
  return relativePath
    .split("/")
    .map((segment) => {
      let mapped = segment;
      for (const [token, value] of Object.entries(map)) {
        mapped = mapped.split(token).join(value);
      }
      return mapped;
    })
    .join("/");
}

/** 尝试把文件解码为 UTF-8 文本；二进制文件返回 null（保持字节不变）。 */
function decodeText(buffer: Buffer): string | null {
  if (buffer.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
}

export interface CreateProjectOptions {
  /** 目标目录（不存在时递归创建）。 */
  targetDir: string;
  /** 模板根目录；省略时用包内 `templates/`（测试可注入假模板）。 */
  templatesDir?: string;
}

export interface CreatedProject {
  directory: string;
  templateDir: string;
  /** 写入的文件（posix 相对路径，按字典序排序）。 */
  files: string[];
}

/**
 * 展开模板。
 *
 * 失败（模板缺失、IO 错误）直接抛错，由 CLI 统一转成 E_GENERATE。
 */
export function createProjectFiles(
  values: TemplateValues,
  options: CreateProjectOptions,
): CreatedProject {
  const templatesDir = resolve(options.templatesDir ?? defaultTemplatesDir());
  const templateDir = join(templatesDir, values.type);
  const targetDir = resolve(options.targetDir);
  if (!existsSync(templateDir)) {
    throw new Error(`模板目录不存在：${templateDir}`);
  }

  const files: string[] = [];
  const walk = (sourceDir: string, relativeDir: string): void => {
    const entries = readdirSync(sourceDir, { withFileTypes: true }).sort(
      (left, right) => left.name.localeCompare(right.name),
    );
    for (const entry of entries) {
      const relativePath =
        relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      const mappedPath = mapRelativePath(relativePath, values);
      const destination = join(targetDir, ...mappedPath.split("/"));
      if (entry.isDirectory()) {
        mkdirSync(destination, { recursive: true });
        walk(join(sourceDir, entry.name), relativePath);
        continue;
      }
      if (!entry.isFile()) continue; // 符号链接等一律跳过，避免逃出模板目录
      mkdirSync(dirname(destination), { recursive: true });
      const buffer = readFileSync(join(sourceDir, entry.name));
      const text = decodeText(buffer);
      if (text === null) {
        writeFileSync(destination, buffer);
      } else {
        writeFileSync(
          destination,
          substitutePlaceholders(text, values),
          "utf8",
        );
      }
      files.push(mappedPath);
    }
  };

  mkdirSync(targetDir, { recursive: true });
  walk(templateDir, "");
  return { directory: targetDir, templateDir, files: files.sort() };
}
