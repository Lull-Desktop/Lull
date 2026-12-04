/**
 * widget（工具窗口）包校验：`widget.json` schemaVersion 2 + `hostApi` 1。
 *
 * 规则以宿主 `src-tauri/src/widget_package/manifest.rs` 与安装器为准：
 * id/版本/license/entry 的硬约束会让安装被直接拒绝，必须报错误；风格类问题
 * （体积、sourcemap、目录名不一致）只提示。
 */
import { join } from "node:path";

import { collectFiles, INTEGRITY_FILE, packageRootDigest } from "../digest.js";
import type { ValidationReport } from "../types.js";
import {
  BUDGETS,
  checkBudget,
  checkUnknownFields,
  directoryName,
  entryExists,
  ID_PATTERNS,
  isRecord,
  isSafeEntryPath,
  isSafeRelativePath,
  Report,
  readJsonFile,
  readManifest,
  scanAssets,
} from "./shared.js";

const MANIFEST_FILE = "widget.json";

const KNOWN_KEYS = new Set([
  "schemaVersion",
  "type",
  "id",
  "name",
  "version",
  "description",
  "author",
  "license",
  "builtin",
  "hostApi",
  "entry",
  "order",
  "icon",
  "lifecycle",
  "capabilities",
  "provides",
  "window",
  "network",
]);

const WINDOW_KEYS = new Set([
  "width",
  "height",
  "minWidth",
  "minHeight",
  "resizable",
  "transparent",
  "chrome",
  "fit",
]);

/** 与宿主 `PLUGIN_CAPABILITIES` 完全一致。 */
export const WIDGET_CAPABILITIES = new Set([
  "widget.ui",
  "widget.theme",
  "widget.state",
  "widget.audio",
  "widget.media",
  "widget.network",
  "widget.chrome",
  "media.noise.library.read",
  "media.noise.session.read",
  "media.noise.session.control",
  "media.noise.tracks.read",
  "media.noise.tracks.write",
  "media.noise.volume.write",
  "media.noise.presets.read",
  "media.noise.presets.write",
  "media.player.read",
  "media.player.control",
  "media.player.volume.write",
  "media.queue.read",
  "media.queue.write",
  "media.library.read",
  "media.library.directory.read",
  "media.library.favorites.write",
  "media.library.sources.write",
  "game.state.read",
  "game.command.send",
  "game.event.read",
]);

/** 只属于宿主、第三方不可申请。 */
const FORBIDDEN_CAPABILITIES = new Set(["widget.window", "widget.native"]);

export interface SlotDefinition {
  id: string;
  required: readonly string[];
  recommended: readonly string[];
}

/** 与宿主 `extension::slots::defs::SLOTS` 一致（v1）。 */
export const WIDGET_SLOTS: readonly SlotDefinition[] = [
  {
    id: "music-player",
    required: ["widget.media", "media.player.read", "media.player.control"],
    recommended: [
      "media.player.volume.write",
      "media.queue.read",
      "media.queue.write",
      "media.library.read",
      "media.library.directory.read",
      "media.library.favorites.write",
    ],
  },
  {
    id: "noise-controller",
    required: [
      "widget.media",
      "media.noise.session.read",
      "media.noise.session.control",
    ],
    recommended: [
      "media.noise.tracks.read",
      "media.noise.tracks.write",
      "media.noise.volume.write",
      "media.noise.presets.read",
      "media.noise.presets.write",
      "media.noise.library.read",
    ],
  },
];

const ICON_EXTENSIONS = /\.(png|jpe?g|webp)$/i;
const HOST_API = 1;
const SCHEMA_VERSION = 2;

export function validateWidget(
  root: string,
  options: { strict?: boolean; expectDirName?: boolean } = {},
): ValidationReport {
  const report = new Report("widget", root);
  const manifest = readManifest(root, MANIFEST_FILE, report);
  if (!manifest) return report.finish(options.strict ?? false);

  checkUnknownFields(manifest, KNOWN_KEYS, "widget.json", "warning", report);

  const schemaVersion = manifest.schemaVersion;
  if (schemaVersion !== SCHEMA_VERSION) {
    report.error(
      "W-SCHEMA",
      `schemaVersion 必须为 ${SCHEMA_VERSION}（实际 ${String(schemaVersion)}）`,
      "schemaVersion",
    );
  }
  if (manifest.type !== "widget") {
    report.error(
      "W-TYPE",
      `type 必须为 "widget"（实际 ${String(manifest.type)}）`,
      "type",
    );
  }

  const id = typeof manifest.id === "string" ? manifest.id : "";
  if (!ID_PATTERNS.widget.test(id)) {
    report.error(
      "W-ID",
      `id 非法：${String(manifest.id)}（小写字母开头，2–32 位 [a-z0-9-]）`,
      "id",
    );
  } else if (options.expectDirName === true && directoryName(root) !== id) {
    report.warn(
      "W-ID-DIR",
      `目录名 ${directoryName(root)} 与 id ${id} 不一致（安装后目录名必须是 id）`,
      "id",
    );
  }

  const name = manifest.name;
  if (typeof name !== "string" || name.trim() === "" || name.length > 64) {
    report.error("W-NAME", "name 必须是 1–64 字符的字符串", "name");
  }

  const version = typeof manifest.version === "string" ? manifest.version : "";
  if (!ID_PATTERNS.widgetVersion.test(version)) {
    report.error(
      "W-VERSION",
      `version 必须是 MAJOR.MINOR.PATCH（实际 ${String(manifest.version)}）`,
      "version",
    );
  }

  const license = manifest.license;
  if (typeof license !== "string" || license.trim() === "") {
    report.error(
      "W-LICENSE",
      "license 必填：安装器会拒绝缺少 license 的包",
      "license",
    );
  }

  if (manifest.builtin !== undefined && manifest.builtin !== false) {
    report.error(
      "W-BUILTIN",
      "第三方包 builtin 必须为 false（或不写）",
      "builtin",
    );
  }

  if (manifest.hostApi !== undefined) {
    if (
      !Number.isInteger(manifest.hostApi) ||
      (manifest.hostApi as number) < 1
    ) {
      report.error("W-HOSTAPI", "hostApi 必须是正整数", "hostApi");
    } else if ((manifest.hostApi as number) > HOST_API) {
      report.error(
        "W-HOSTAPI",
        `hostApi ${String(manifest.hostApi)} 超出宿主 widget hostApi=${HOST_API}`,
        "hostApi",
      );
    }
  }

  const entry = manifest.entry;
  if (!isSafeEntryPath(entry, { maxLength: 128 })) {
    report.error(
      "W-ENTRY-SAFE",
      `entry 必须是包内相对 .html（实际 ${String(entry)}）`,
      "entry",
    );
  } else if (!entryExists(root, entry)) {
    report.error("W-ENTRY-MISSING", `entry 不存在：${entry}`, "entry");
  }

  if (
    manifest.order !== undefined &&
    (!Number.isFinite(manifest.order) || (manifest.order as number) < 0)
  ) {
    report.error("W-ORDER", "order 必须是 ≥0 的有限数字", "order");
  }

  const capabilities = validateCapabilities(manifest.capabilities, report);

  validateNetwork(manifest.network, capabilities, report);
  validateWindow(manifest.window, capabilities, report);
  validateProvides(manifest.provides, capabilities, report);
  validateIconAndLifecycle(manifest, root, report);

  // 摘要与资源：widget 摘要跳过点号路径；锁文件缺失时宿主会在安装时本地封存。
  let files: ReturnType<typeof collectFiles> = [];
  try {
    files = collectFiles(root, "", { includeDot: false });
  } catch (error) {
    report.error(
      "W-SYMLINK",
      error instanceof Error ? error.message : String(error),
    );
  }
  if (files.length === 0) {
    report.error("W-EMPTY", "包目录为空");
  } else {
    checkBudget(files, "widget", report);
    scanAssets(files, report);
    verifyIntegrity(root, id, version, report);
    const sourceMaps = files.filter((file) => file.name.endsWith(".map"));
    if (sourceMaps.length > 0) {
      report.info_(
        "W-SOURCEMAP",
        `建议发布前移除 ${sourceMaps.length} 个 sourcemap`,
      );
    }
    if (files.some((file) => file.name === INTEGRITY_FILE)) {
      // 锁文件本身不参与摘要；此处仅确认它在包内，便于安装器直接核对。
      report.info_(
        "W-INTEGRITY",
        "包内包含 .lull-integrity.json，安装器会按声明值校验",
      );
    }
  }

  const budget = BUDGETS.widget;
  if (
    report.summary.bytes !== undefined &&
    report.summary.bytes > 5 * 1024 * 1024
  ) {
    report.warn(
      "W-SIZE",
      `包体积 ${(report.summary.bytes / 1024 / 1024).toFixed(1)} MiB 超过建议的 5 MiB`,
    );
  }
  void budget;

  report.summary.id = id || undefined;
  report.summary.name = typeof name === "string" ? name : undefined;
  report.summary.version = version || undefined;
  report.summary.license = typeof license === "string" ? license : undefined;
  report.summary.entry = typeof entry === "string" ? entry : undefined;
  return report.finish(options.strict ?? false);
}

function validateCapabilities(value: unknown, report: Report): Set<string> {
  const capabilities = new Set<string>();
  if (value === undefined) return capabilities;
  if (!Array.isArray(value)) {
    report.error("W-CAPS-TYPE", "capabilities 必须是数组", "capabilities");
    return capabilities;
  }
  for (const capability of value) {
    if (typeof capability !== "string") {
      report.error("W-CAPS-TYPE", "capability 必须是字符串", "capabilities");
      continue;
    }
    if (FORBIDDEN_CAPABILITIES.has(capability)) {
      report.error(
        "W-CAPS-FORBIDDEN",
        `能力 ${capability} 只属于宿主，第三方不可申请`,
        "capabilities",
      );
      continue;
    }
    if (!WIDGET_CAPABILITIES.has(capability)) {
      report.error("W-CAPS-UNKNOWN", `未知能力：${capability}`, "capabilities");
      continue;
    }
    if (capabilities.has(capability)) {
      report.error("W-CAPS-DUP", `能力重复：${capability}`, "capabilities");
      continue;
    }
    capabilities.add(capability);
  }
  return capabilities;
}

function validateNetwork(
  value: unknown,
  capabilities: Set<string>,
  report: Report,
): void {
  const network = value ?? [];
  if (!Array.isArray(network)) {
    report.error("W-NET-SOURCE", "network 必须是数组", "network");
    return;
  }
  for (const source of network) {
    if (
      typeof source !== "string" ||
      !/^(https:\/\/|http:\/\/localhost[:/])/.test(source)
    ) {
      report.error(
        "W-NET-SOURCE",
        `network 只允许 https:// 或 http://localhost:：${String(source)}`,
        "network",
      );
    } else if (source.length > 256 || /[\s"';]/.test(source)) {
      report.error(
        "W-NET-SOURCE",
        `network 源不合法（长度 ≤256、无引号/空白）：${source}`,
        "network",
      );
    }
  }
  if (network.length > 0 && !capabilities.has("widget.network")) {
    report.error(
      "W-NET-CAP",
      "声明了 network 源就必须申请 widget.network 能力",
      "network",
    );
  }
  if (network.length === 0 && capabilities.has("widget.network")) {
    report.error(
      "W-NET-CAP",
      "申请 widget.network 时必须声明非空 network 源",
      "network",
    );
  }
}

function validateWindow(
  value: unknown,
  capabilities: Set<string>,
  report: Report,
): void {
  if (!isRecord(value)) {
    report.error(
      "W-WINDOW",
      "window 必须是对象且必填（宽度/高度/尺寸约束都在这里）",
      "window",
    );
    return;
  }
  for (const key of Object.keys(value)) {
    if (!WINDOW_KEYS.has(key))
      report.warn("W-WINDOW", `window 含未知字段：${key}`, `window.${key}`);
  }
  const width = value.width;
  const height = value.height;
  if (
    !Number.isFinite(width) ||
    (width as number) < 320 ||
    (width as number) > 1600
  ) {
    report.error(
      "W-WINDOW-SIZE",
      "window.width 必须在 320–1600 之间",
      "window.width",
    );
  }
  if (
    !Number.isFinite(height) ||
    (height as number) < 240 ||
    (height as number) > 1200
  ) {
    report.error(
      "W-WINDOW-SIZE",
      "window.height 必须在 240–1200 之间",
      "window.height",
    );
  }
  if (value.minWidth !== undefined) {
    if (!Number.isFinite(value.minWidth) || (value.minWidth as number) < 320) {
      report.error(
        "W-WINDOW-MIN",
        "window.minWidth 必须 ≥320",
        "window.minWidth",
      );
    } else if (
      Number.isFinite(width) &&
      (value.minWidth as number) > (width as number)
    ) {
      report.error(
        "W-WINDOW-MIN",
        "window.minWidth 不能大于 window.width",
        "window.minWidth",
      );
    }
  }
  if (value.minHeight !== undefined) {
    if (
      !Number.isFinite(value.minHeight) ||
      (value.minHeight as number) < 240
    ) {
      report.error(
        "W-WINDOW-MIN",
        "window.minHeight 必须 ≥240",
        "window.minHeight",
      );
    } else if (
      Number.isFinite(height) &&
      (value.minHeight as number) > (height as number)
    ) {
      report.error(
        "W-WINDOW-MIN",
        "window.minHeight 不能大于 window.height",
        "window.minHeight",
      );
    }
  }
  if (value.resizable !== undefined && value.resizable !== false) {
    report.error(
      "W-WINDOW-RESIZABLE",
      "v1 固定尺寸：window.resizable 必须为 false",
      "window.resizable",
    );
  }
  if (
    value.transparent !== undefined &&
    typeof value.transparent !== "boolean"
  ) {
    report.error(
      "W-WINDOW",
      "window.transparent 必须是布尔值",
      "window.transparent",
    );
  }
  const chrome = value.chrome ?? "host";
  if (chrome !== "host" && chrome !== "custom") {
    report.error(
      "W-WINDOW-CHROME",
      `window.chrome 只能是 host 或 custom（实际 ${String(chrome)}）`,
      "window.chrome",
    );
  } else if (chrome === "custom" && !capabilities.has("widget.chrome")) {
    report.error(
      "W-CHROME-CAP",
      'window.chrome: "custom" 必须申请 widget.chrome 能力',
      "window.chrome",
    );
  }
  const fit = value.fit ?? "none";
  if (fit !== "none" && fit !== "content") {
    report.error(
      "W-WINDOW-FIT",
      `window.fit 只能是 none 或 content（实际 ${String(fit)}）`,
      "window.fit",
    );
  } else if (fit === "content" && !capabilities.has("widget.chrome")) {
    report.error(
      "W-FIT-CAP",
      'window.fit: "content" 必须申请 widget.chrome 能力',
      "window.fit",
    );
  }
}

function validateProvides(
  value: unknown,
  capabilities: Set<string>,
  report: Report,
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    report.error("W-PROVIDES-SHAPE", "provides 必须是数组", "provides");
    return;
  }
  if (value.length > 1) {
    report.error(
      "W-PROVIDES-MULTIPLE",
      "v1 一个扩展最多声明一个 provides 槽位",
      "provides",
    );
  }
  const seen = new Set<string>();
  for (const declaration of value) {
    if (!isRecord(declaration)) {
      report.error("W-PROVIDES-SHAPE", "provides 条目必须是对象", "provides");
      continue;
    }
    const slot = declaration.slot;
    const version = declaration.version;
    if (typeof slot !== "string" || !ID_PATTERNS.widget.test(slot)) {
      report.error(
        "W-PROVIDES-SLOT",
        `provides.slot 非法：${String(slot)}`,
        "provides.slot",
      );
      continue;
    }
    if (seen.has(slot))
      report.error(
        "W-PROVIDES-SLOT",
        `provides.slot 重复：${slot}`,
        "provides.slot",
      );
    seen.add(slot);
    if (!Number.isInteger(version) || (version as number) < 1) {
      report.error(
        "W-PROVIDES-VERSION",
        "provides.version 必须是正整数",
        "provides.version",
      );
    } else if ((version as number) > 1) {
      report.error(
        "W-PROVIDES-VERSION",
        `provides.version ${String(version)} 超出当前 slot API 版本 1`,
        "provides.version",
      );
    }
    const definition = WIDGET_SLOTS.find((candidate) => candidate.id === slot);
    if (!definition) {
      report.warn(
        "W-PROVIDES-UNKNOWN-SLOT",
        `未知槽位 ${slot}：宿主不会使用该声明`,
        "provides.slot",
      );
      continue;
    }
    for (const required of definition.required) {
      if (!capabilities.has(required)) {
        report.error(
          "W-PROVIDES-CAPS",
          `声明槽位 ${slot} 缺少必需能力 ${required}，安装会被拒绝`,
          "provides.slot",
        );
      }
    }
    for (const recommended of definition.recommended) {
      if (!capabilities.has(recommended)) {
        report.info_(
          "W-PROVIDES-RECOMMENDED",
          `槽位 ${slot} 建议同时申请 ${recommended}`,
          "provides.slot",
        );
      }
    }
  }
}

function validateIconAndLifecycle(
  manifest: Record<string, unknown>,
  root: string,
  report: Report,
): void {
  if (manifest.icon !== undefined) {
    const icon = manifest.icon;
    if (!isSafeRelativePath(icon) || !ICON_EXTENSIONS.test(icon)) {
      report.error(
        "W-ICON",
        "icon 必须是包内相对 png/jpg/jpeg/webp 路径",
        "icon",
      );
    } else if (!entryExists(root, icon)) {
      report.error("W-ICON-MISSING", `icon 不存在：${icon}`, "icon");
    }
  }
  if (
    manifest.lifecycle !== undefined &&
    manifest.lifecycle !== "background" &&
    manifest.lifecycle !== "suspend"
  ) {
    report.error(
      "W-LIFECYCLE",
      `lifecycle 只能是 background 或 suspend（实际 ${String(manifest.lifecycle)}）`,
      "lifecycle",
    );
  }
  void root;
}

function verifyIntegrity(
  root: string,
  id: string,
  version: string,
  report: Report,
): void {
  const declared = readJsonFile(join(root, INTEGRITY_FILE));
  if (declared.error || !isRecord(declared.value)) return;
  const record = declared.value;
  if (
    record.algorithm !== "sha256" ||
    record.scope !== "package" ||
    typeof record.digest !== "string"
  ) {
    report.error(
      "W-INTEGRITY-SHAPE",
      ".lull-integrity.json 字段不合法",
      INTEGRITY_FILE,
    );
    return;
  }
  if (!ID_PATTERNS.widget.test(id) || !ID_PATTERNS.widgetVersion.test(version))
    return;
  const { digest } = packageRootDigest({ root, kind: "widget", id, version });
  if (digest !== record.digest) {
    report.error(
      "W-INTEGRITY-MISMATCH",
      `摘要不匹配：声明 ${String(record.digest).slice(0, 12)}…，实际 ${digest.slice(0, 12)}…（文件已改动但未重算摘要）`,
      INTEGRITY_FILE,
    );
  }
}
