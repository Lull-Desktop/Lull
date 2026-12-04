/**
 * 校验公共设施：问题收集、清单读取、路径安全、资源扫描与安装预算。
 *
 * 校验码是稳定契约（`W-*` widget / `S-*` scene / `G-*` game / `P-*` 包内资源），
 * Agent 按码分支，不要匹配 message 文案。
 */
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import type { PackageFile } from "../digest.js";
import type {
  ExtensionType,
  Issue,
  IssueSeverity,
  ValidationReport,
} from "../types.js";

export class Report {
  readonly errors: Issue[] = [];
  readonly warnings: Issue[] = [];
  readonly info: Issue[] = [];
  readonly summary: ValidationReport["summary"] = {};

  constructor(
    readonly kind: ExtensionType | null,
    readonly target: string,
  ) {}

  add(
    severity: IssueSeverity,
    code: string,
    message: string,
    path?: string,
  ): void {
    const issue: Issue = { code, severity, message };
    if (path !== undefined) issue.path = path;
    if (severity === "error") this.errors.push(issue);
    else if (severity === "warning") this.warnings.push(issue);
    else this.info.push(issue);
  }

  error(code: string, message: string, path?: string): void {
    this.add("error", code, message, path);
  }

  warn(code: string, message: string, path?: string): void {
    this.add("warning", code, message, path);
  }

  info_(code: string, message: string, path?: string): void {
    this.add("info", code, message, path);
  }

  finish(strict: boolean): ValidationReport {
    // strict：warning 升级为 error。升级后从 warnings 移除，避免报告重复计数。
    const promoted = strict
      ? this.warnings.map((issue) => ({
          ...issue,
          severity: "error" as const,
          code: `${issue.code} (strict)`,
        }))
      : [];
    const errors = [...this.errors, ...promoted];
    return {
      ok: errors.length === 0,
      kind: this.kind,
      target: this.target,
      errors,
      warnings: strict ? [] : this.warnings,
      info: this.info,
      summary: this.summary,
    };
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readJsonFile(path: string): {
  value?: unknown;
  error?: string;
} {
  try {
    return { value: JSON.parse(readFileSync(path, "utf8")) as unknown };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export const ID_PATTERNS = {
  /** widget id：小写字母开头，2–32 位，只允许小写数字与连字符。 */
  widget: /^[a-z][a-z0-9-]{1,31}$/,
  /** scene/game id：小写字母或数字开头，3–64 位，允许 `.` `_` `-`。 */
  package: /^[a-z0-9][a-z0-9._-]{2,63}$/,
  /** controller 槽位 id。 */
  controller: /^[a-z][a-z0-9-]{0,31}$/,
  /** command / event 键。 */
  command: /^[a-z][a-z0-9._-]{0,63}$/,
  /** widget 版本：恰好三段数字。 */
  widgetVersion: /^\d+\.\d+\.\d+$/,
  /** scene/game 版本：三段数字，可带预发布后缀。 */
  version: /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
} as const;

const ENTRY_HTML = /^[A-Za-z0-9][A-Za-z0-9._/-]*\.html$/;

/**
 * 包内相对路径安全规则（与安装器一致）：正斜杠、无 `..` 段、无绝对路径、
 * 无反斜杠、无 `%`；entry 还必须是包内 `.html`。
 */
export function isSafeEntryPath(
  entry: unknown,
  options: { minSegments?: number; maxLength?: number } = {},
): entry is string {
  if (typeof entry !== "string" || entry.length === 0) return false;
  if (options.maxLength !== undefined && entry.length > options.maxLength)
    return false;
  if (entry.includes("\\") || entry.includes("%")) return false;
  if (entry.startsWith("/")) return false;
  if (!ENTRY_HTML.test(entry)) return false;
  const segments = entry.split("/");
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  )
    return false;
  if (/^[A-Za-z]:/.test(entry)) return false;
  if (
    options.minSegments !== undefined &&
    segments.length < options.minSegments
  )
    return false;
  return true;
}

/** 通用相对资源路径（css/js/图片等）：允许任意扩展名，但同样禁止逃逸。 */
export function isSafeRelativePath(path: unknown): path is string {
  if (typeof path !== "string" || path.length === 0) return false;
  if (path.includes("\\") || path.includes("%")) return false;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return false;
  const segments = path.split("/");
  return segments.every(
    (segment) => segment !== "" && segment !== "." && segment !== "..",
  );
}

export interface Budget {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

/** 安装器解包预算；game 有独立（更大）的预算。 */
export const BUDGETS: Record<ExtensionType, Budget> = {
  widget: {
    maxFiles: 512,
    maxFileBytes: 8 * 1024 * 1024,
    maxTotalBytes: 64 * 1024 * 1024,
  },
  scene: {
    maxFiles: 512,
    maxFileBytes: 8 * 1024 * 1024,
    maxTotalBytes: 64 * 1024 * 1024,
  },
  game: {
    maxFiles: 1024,
    maxFileBytes: 16 * 1024 * 1024,
    maxTotalBytes: 128 * 1024 * 1024,
  },
};

const CODE_PREFIX: Record<ExtensionType, string> = {
  widget: "W",
  scene: "S",
  game: "G",
};

export function checkBudget(
  files: readonly PackageFile[],
  kind: ExtensionType,
  report: Report,
): void {
  const budget = BUDGETS[kind];
  const prefix = CODE_PREFIX[kind];
  let total = 0;
  for (const file of files) {
    total += file.data.length;
    if (file.data.length > budget.maxFileBytes) {
      report.error(
        `${prefix}-FILE-TOO-LARGE`,
        `文件超过单文件上限 ${(budget.maxFileBytes / 1024 / 1024).toFixed(0)} MiB（实际 ${(file.data.length / 1024 / 1024).toFixed(1)} MiB）`,
        file.name,
      );
    }
  }
  if (files.length > budget.maxFiles) {
    report.error(
      `${prefix}-TOO-MANY-FILES`,
      `文件数 ${files.length} 超过上限 ${budget.maxFiles}`,
    );
  }
  if (total > budget.maxTotalBytes) {
    report.error(
      `${prefix}-TOO-LARGE`,
      `整包 ${(total / 1024 / 1024).toFixed(1)} MiB 超过上限 ${budget.maxTotalBytes / 1024 / 1024} MiB`,
    );
  }
  report.summary.files = files.length;
  report.summary.bytes = total;
}

/** 读包根清单；清单缺失/解析失败时记录错误并返回 null。 */
export function readManifest(
  root: string,
  fileName: string,
  report: Report,
): Record<string, unknown> | null {
  const path = join(root, fileName);
  if (!existsSync(path)) {
    report.error(
      `${CODE_PREFIX[report.kind ?? "widget"]}-MANIFEST-MISSING`,
      `缺少 ${fileName}`,
      fileName,
    );
    return null;
  }
  const parsed = readJsonFile(path);
  if (parsed.error) {
    report.error(
      `${CODE_PREFIX[report.kind ?? "widget"]}-MANIFEST-JSON`,
      `解析 ${fileName} 失败：${parsed.error}`,
      fileName,
    );
    return null;
  }
  if (!isRecord(parsed.value)) {
    report.error(
      `${CODE_PREFIX[report.kind ?? "widget"]}-MANIFEST-SHAPE`,
      `${fileName} 必须是 JSON 对象`,
      fileName,
    );
    return null;
  }
  return parsed.value;
}

/** 记录未知字段：widget 仅提示，scene/game 与宿主一致按错误处理。 */
export function checkUnknownFields(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
  severity: "error" | "warning",
  report: Report,
): void {
  const prefix = CODE_PREFIX[report.kind ?? "widget"];
  for (const key of Object.keys(record)) {
    if (allowed.has(key)) continue;
    const message = `${label} 含未知字段：${key}`;
    if (severity === "error")
      report.error(`${prefix}-UNKNOWN-FIELD`, message, `${label}.${key}`);
    else report.warn(`${prefix}-UNKNOWN-FIELD`, message, `${label}.${key}`);
  }
}

const TEXT_EXTENSIONS = /\.(html?|css|m?js|jsx|tsx?)$/;
const SCAN_EXCLUDES = ["vendor/", "node_modules/", "dist/"];

/**
 * 扫描包内 HTML/CSS/JS：
 * - 远程资源、绝对路径、内联事件处理器 → 错误（宿主 CSP 下必然失败）；
 * - `vendor/` 是 SDK 副本，不参与扫描（与既有校验工具一致）；
 * - 相对模块/脚本缺失 → 错误（白屏最常见原因）。
 */
export function scanAssets(
  files: readonly PackageFile[],
  report: Report,
  options: { excludePrefixes?: string[] } = {},
): void {
  const prefix = "P";
  const excludes = [...SCAN_EXCLUDES, ...(options.excludePrefixes ?? [])];
  const names = new Set(files.map((file) => file.name));

  for (const file of files) {
    if (!TEXT_EXTENSIONS.test(file.name)) continue;
    if (excludes.some((exclude) => file.name.startsWith(exclude))) continue;
    const text = file.data.toString("utf8");
    const isHtml = /\.html?$/.test(file.name);
    const isCss = file.name.endsWith(".css");
    const isJs = /\.m?js$/.test(file.name);

    const remote: RegExp[] = [];
    if (isHtml)
      remote.push(/(?:src|href|poster|data)\s*=\s*["'](?:https?:)?\/\//i);
    if (isHtml || isCss) remote.push(/url\(\s*["']?(?:https?:)?\/\//i);
    if (isCss) remote.push(/@import\s+(?:url\()?\s*["'](?:https?:)?\/\//i);
    if (isJs) remote.push(/(?:fetch|import)\s*\(\s*["'](?:https?:)?\/\//i);
    if (remote.some((pattern) => pattern.test(text))) {
      report.error(
        `${prefix}-REMOTE`,
        "禁止远程资源（CDN 脚本/字体/图片）：宿主 CSP 会拦截",
        file.name,
      );
    }

    if (isHtml && /(?:src|href)\s*=\s*["']\/(?!\/)/i.test(text)) {
      report.error(
        `${prefix}-ABS-PATH`,
        "禁止以 / 开头的绝对路径，生产构建必须使用相对路径",
        file.name,
      );
    }
    if (isCss && /url\(\s*["']?\/(?!\/)/i.test(text)) {
      report.error(
        `${prefix}-ABS-PATH`,
        "CSS 中使用绝对路径，资源在安装后无法解析",
        file.name,
      );
    }
    if (isHtml && /\son[a-z]+\s*=/i.test(text)) {
      report.error(
        `${prefix}-INLINE-HANDLER`,
        "禁止内联事件处理器（onclick 等），请用 addEventListener",
        file.name,
      );
    }
    if (/@tauri-apps\/|__TAURI_INTERNALS__/.test(text)) {
      report.error(
        `${prefix}-TAURI`,
        "扩展不得直接依赖 @tauri-apps/api：所有能力必须走 SDK 桥",
        file.name,
      );
    }
    if (
      /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|document\.cookie/.test(
        text,
      )
    ) {
      report.warn(
        `${prefix}-STORAGE`,
        "iframe 是不透明源，浏览器存储不可用；状态请存宿主 KV",
        file.name,
      );
    }
    if (/\beval\s*\(|new\s+Function\s*\(/.test(text)) {
      report.warn(
        `${prefix}-EVAL`,
        "eval / new Function 在宿主 CSP 下不可用",
        file.name,
      );
    }
    if (isCss && /color-scheme\s*:\s*dark/.test(text)) {
      report.warn(
        `${prefix}-DARK-SCHEME`,
        "color-scheme: dark 会让透明窗口被 WebView2 涂黑",
        file.name,
      );
    }
    if (file.name.endsWith(".map")) {
      report.info_(
        `${prefix}-SOURCEMAP`,
        "建议发布前移除 sourcemap",
        file.name,
      );
    }

    if (isHtml) {
      checkHtmlReferences(file.name, text, names, report, prefix);
    }
    if (isJs) {
      checkModuleReferences(file.name, text, names, report, prefix);
    }
  }
}

function resolveRelative(
  fromFile: string,
  specifier: string,
  names: Set<string>,
): boolean {
  const base = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const candidates = [
    base,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.css`,
    `${base}/index.js`,
    `${base}/index.ts`,
  ];
  return candidates.some((candidate) => names.has(candidate));
}

function checkHtmlReferences(
  file: string,
  text: string,
  names: Set<string>,
  report: Report,
  prefix: string,
): void {
  const pattern =
    /<(script|link|img|source|video|audio)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  for (const match of text.matchAll(pattern)) {
    const target = match[2];
    if (
      !target ||
      /^(?:https?:)?\/\//i.test(target) ||
      target.startsWith("data:")
    )
      continue;
    if (target.startsWith("/")) continue;
    const resolved = posix.normalize(posix.join(posix.dirname(file), target));
    if (!names.has(resolved)) {
      report.error(
        `${prefix}-MISSING-ASSET`,
        `引用的本地资源不存在：${target}`,
        file,
      );
    }
  }
}

function checkModuleReferences(
  file: string,
  text: string,
  names: Set<string>,
  report: Report,
  prefix: string,
): void {
  const pattern =
    /(?:from\s*|import\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g;
  for (const match of text.matchAll(pattern)) {
    const specifier = match[1];
    if (!specifier) continue;
    if (specifier.includes("{") || specifier.includes("}")) continue;
    if (!resolveRelative(file, specifier, names)) {
      report.error(
        `${prefix}-MODULE-MISSING`,
        `相对导入无法解析：${specifier}`,
        file,
      );
    }
  }
}

/** 包根目录名（用于 widget/scene 的目录名提示）。 */
export function directoryName(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? "";
}

/** entry 相对包根是否存在。 */
export function entryExists(root: string, entry: string): boolean {
  return existsSync(join(root, entry));
}
