/**
 * 命名规则：工程名 → 扩展 id → 场景 slug / 包名 / 展示名。
 *
 * 纯函数、无文件系统访问，便于单元测试；CLI 只在确认阶段调用一次。
 */
import type { ExtensionType } from "./types.js";

/** 三类扩展的 id 契约（与宿主安装器一致，见 extension-compat.json 的清单 schema）。 */
export const ID_PATTERNS: Record<ExtensionType, RegExp> = {
  widget: /^[a-z][a-z0-9-]{1,31}$/,
  scene: /^[a-z0-9][a-z0-9._-]{2,63}$/,
  game: /^[a-z0-9][a-z0-9._-]{2,63}$/,
};

/** npm 包名的最大长度（npm 规范 214，留一点余量给 scope 前缀）。 */
export const MAX_PACKAGE_NAME_LENGTH = 214;

/**
 * 交互提示的形状：`games / scenes / widgets` 三个标签，
 * 接受 1/2/3 或对应单词（大小写、单复数、中文名都兼容）。
 */
export const TYPE_CHOICES: readonly { label: string; type: ExtensionType }[] = [
  { label: "games", type: "game" },
  { label: "scenes", type: "scene" },
  { label: "widgets", type: "widget" },
];

function collapseSeparators(value: string): string {
  return value.replace(/-{2,}/g, "-");
}

function trimEdge(value: string, edge: string): string {
  return value.replace(new RegExp(`^[${edge}]+|[${edge}]+$`, "g"), "");
}

/** 判断字符串是否为合法扩展类型字面量。 */
export function isExtensionType(value: unknown): value is ExtensionType {
  return value === "game" || value === "scene" || value === "widget";
}

/**
 * 解析 `--type` 与交互输入。
 *
 * 接受 `game|scene|widget`、复数 `games|scenes|widgets`、序号 `1|2|3`（大小写不敏感），
 * WAI 之外的值返回 undefined，由调用方转成 E_ARGS。
 */
export function parseTypeToken(value: string): ExtensionType | undefined {
  const token = value.trim().toLowerCase();
  if (token === "1" || token === "game" || token === "games") return "game";
  if (token === "2" || token === "scene" || token === "scenes") return "scene";
  if (token === "3" || token === "widget" || token === "widgets")
    return "widget";
  return undefined;
}

/**
 * 由工程目录名派生默认扩展 id：小写，`[a-z0-9._-]` 之外的字符替换为 `-`，
 * 去掉首尾的 `-`。结果仍可能不满足某类的 id 契约，交给 validate / suggest 处理。
 */
export function deriveIdFromProjectName(projectName: string): string {
  return trimEdge(
    projectName.toLowerCase().replace(/[^a-z0-9._-]+/g, "-"),
    "-",
  );
}

/** 按类型校验扩展 id（不做任何自动修正）。 */
export function validateExtensionId(id: string, type: ExtensionType): boolean {
  return ID_PATTERNS[type].test(id);
}

/**
 * 生成一个满足当前类型契约的候选 id（用于错误提示里的 `suggestedId`）。
 *
 * 规则：小写、非法字符段折叠为单个 `-`、去掉首尾分隔符；widget 额外把 `.`/`_`
 * 折成 `-`（widget id 不允许点与下划线），首字符不是字母时加 `ext-` 前缀，
 * 长度不足时补齐；scene/game 允许点与下划线，长度补齐到 3。
 */
export function suggestExtensionId(raw: string, type: ExtensionType): string {
  const fallback = "demo";
  let value = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  if (type === "widget") value = value.replace(/[._]/g, "-");
  value = trimEdge(collapseSeparators(value), "-._");
  if (value === "") value = fallback;

  if (type === "widget") {
    if (!/^[a-z]/.test(value)) value = `ext-${value}`;
    value = trimEdge(value.slice(0, 32), "-");
    if (value.length < 2) value = `${value || "ext"}x`;
  } else {
    if (!/^[a-z0-9]/.test(value)) value = `ext-${value}`;
    value = trimEdge(value.slice(0, 64), "-._");
    while (value.length < 3) value += "x";
  }
  return validateExtensionId(value, type) ? value : fallback;
}

/**
 * 场景 slug：取 id 最后一个 `.`/`-` 分段并清洗为 `^[a-z0-9-]+$`。
 *
 * 这个值同时决定 `scenes/<slug>/` 目录名与清单里的 `entry`；
 * 清洗后为空时回落到 `"scene"`。
 */
export function sceneSlug(id: string): string {
  const segments = id.split(/[.-]/);
  const last = segments[segments.length - 1] ?? "";
  const slug = trimEdge(
    collapseSeparators(last.toLowerCase().replace(/[^a-z0-9-]+/g, "-")),
    "-",
  );
  return slug === "" ? "scene" : slug;
}

/** 展示名：按 `.`/`-`/`_` 切段后逐段首字母大写（如 `demo.garden` → `Demo Garden`）。 */
export function humanizeExtensionName(id: string): string {
  const segments = id.split(/[._-]+/).filter((segment) => segment !== "");
  const name = segments
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(" ");
  return name === "" ? "Lull Extension" : name;
}

/**
 * 包名 slug：取 id 首个 `.` 分段（保留连字符）再清洗为 `^[a-z0-9-]+$`。
 *
 * 契约示例：`demo.garden` → `lull-game-demo`、`my-tool` → `lull-widget-my-tool`。
 */
export function packageSlugFor(id: string): string {
  const first = id.split(".")[0] ?? id;
  const slug = trimEdge(
    collapseSeparators(first.toLowerCase().replace(/[^a-z0-9-]+/g, "-")),
    "-",
  );
  return slug === "" ? sceneSlug(id) : slug;
}

/** 生成 npm 包名 `lull-<type>-<slug>`（超长时截断，但仍保证非空且合法）。 */
export function packageNameFor(type: ExtensionType, id: string): string {
  const prefix = `lull-${type}-`;
  const maxSlug = Math.max(1, MAX_PACKAGE_NAME_LENGTH - prefix.length);
  const truncated = trimEdge(packageSlugFor(id).slice(0, maxSlug), "-");
  return `${prefix}${truncated === "" ? "extension" : truncated}`;
}
