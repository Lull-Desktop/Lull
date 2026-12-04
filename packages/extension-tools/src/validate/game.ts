/**
 * game（游戏包）校验：`game.json` schemaVersion 1 + `hostApi` 1。
 *
 * 规则与宿主 `src-tauri/src/game_package/manifest.rs` 以及仓库
 * `scripts/lib/game-package.mjs` 保持一致：`deny_unknown_fields`、控制器
 * entry/widgetId 二选一、runtime/tick 范围、state 预算、网络源限制。
 */
import { join } from "node:path";

import {
  collectFiles,
  INTEGRITY_FILE,
  type PackageFile,
  packageRootDigest,
} from "../digest.js";
import type { ValidationReport } from "../types.js";
import {
  checkBudget,
  checkUnknownFields,
  entryExists,
  ID_PATTERNS,
  isRecord,
  isSafeEntryPath,
  Report,
  readJsonFile,
  readManifest,
  scanAssets,
} from "./shared.js";

const MANIFEST_FILE = "game.json";
const MAX_CONTROLLERS = 8;

const KNOWN_KEYS = new Set([
  "schemaVersion",
  "type",
  "id",
  "name",
  "version",
  "description",
  "author",
  "license",
  "hostApi",
  "entry",
  "engine",
  "runtime",
  "display",
  "capabilities",
  "commands",
  "events",
  "state",
  "controller",
  "controllers",
  "network",
]);

const CONTROLLER_KEYS = new Set([
  "id",
  "label",
  "entry",
  "widgetId",
  "commands",
  "events",
  "window",
  "autoOpen",
]);
const CONTROLLER_WINDOW_KEYS = new Set([
  "width",
  "height",
  "minWidth",
  "minHeight",
  "resizable",
  "alwaysOnTop",
]);

/** 与宿主 `game_package::manifest::CAPABILITIES` 一致；`game.authority.*` 等保留能力不在其列。 */
export const GAME_CAPABILITIES = new Set([
  "game.state.read",
  "game.state.write",
  "game.command.receive",
  "game.event.publish",
  "game.event.read",
  "game.render.publish",
  "game.network",
]);

const RENDER_MODES = new Set(["canvas2d", "webgl", "webgpu", "dom", "custom"]);

export function validateGame(
  root: string,
  options: { strict?: boolean } = {},
): ValidationReport {
  const report = new Report("game", root);
  const manifest = readManifest(root, MANIFEST_FILE, report);
  if (!manifest) return report.finish(options.strict ?? false);

  checkUnknownFields(manifest, KNOWN_KEYS, "game.json", "error", report);

  if (manifest.schemaVersion !== 1) {
    report.error(
      "G-SCHEMA",
      `schemaVersion 必须为 1（实际 ${String(manifest.schemaVersion)}）`,
      "schemaVersion",
    );
  }
  if (manifest.type !== "game") {
    report.error(
      "G-TYPE",
      `type 必须为 "game"（实际 ${String(manifest.type)}）`,
      "type",
    );
  }
  const id = typeof manifest.id === "string" ? manifest.id : "";
  if (!ID_PATTERNS.package.test(id)) {
    report.error(
      "G-ID",
      `id 非法：${String(manifest.id)}（小写字母/数字开头，3–64 位 [a-z0-9._-]）`,
      "id",
    );
  }
  const name = manifest.name;
  if (typeof name !== "string" || name.trim() === "") {
    report.error("G-NAME", "name 必须是非空字符串", "name");
  }
  const version = typeof manifest.version === "string" ? manifest.version : "";
  if (!ID_PATTERNS.version.test(version)) {
    report.error(
      "G-VERSION",
      `version 必须是 MAJOR.MINOR.PATCH（实际 ${String(manifest.version)}）`,
      "version",
    );
  }
  const license = manifest.license;
  if (typeof license !== "string" || license.trim() === "") {
    report.error("G-LICENSE", "license 必填", "license");
  }
  if (!Number.isInteger(manifest.hostApi) || (manifest.hostApi as number) < 1) {
    report.error("G-HOSTAPI", "hostApi 必须是正整数", "hostApi");
  } else if ((manifest.hostApi as number) > 1) {
    report.error(
      "G-HOSTAPI",
      `hostApi ${String(manifest.hostApi)} 超出宿主 game hostApi=1`,
      "hostApi",
    );
  }

  validateEntry(manifest.entry, root, report);
  const capabilities = validateCapabilities(manifest.capabilities, report);
  validateEngine(manifest.engine, report);
  validateRuntime(manifest.runtime, report);
  validateDisplay(manifest.display, report);
  const { commandKeys, eventKeys } = validateCommandsAndEvents(
    manifest,
    report,
  );
  validateControllers(manifest, root, { commandKeys, eventKeys }, report);
  validateState(manifest.state, report);
  validateNetwork(manifest.network, capabilities, report);

  let files: PackageFile[] = [];
  try {
    files = collectFiles(root, "", { includeDot: false });
  } catch (error) {
    report.error(
      "G-SYMLINK",
      error instanceof Error ? error.message : String(error),
    );
  }
  if (files.length === 0) {
    report.error("G-EMPTY", "包目录为空");
  } else {
    checkBudget(files, "game", report);
    scanAssets(files, report);
    verifyIntegrity(root, id, version, report);
  }

  report.summary.id = id || undefined;
  report.summary.name = typeof name === "string" ? name : undefined;
  report.summary.version = version || undefined;
  report.summary.license = typeof license === "string" ? license : undefined;
  return report.finish(options.strict ?? false);
}

function validateEntry(value: unknown, root: string, report: Report): void {
  if (!isRecord(value)) {
    report.error(
      "G-ENTRY-SHAPE",
      "entry 必须是对象（至少包含 authority）",
      "entry",
    );
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== "authority" && key !== "replica") {
      report.error("G-ENTRY-FIELD", `entry 含未知字段 ${key}`, "entry");
    }
  }
  const authority = value.authority;
  if (authority === undefined) {
    report.error(
      "G-ENTRY-AUTHORITY",
      "entry.authority 必填",
      "entry.authority",
    );
  } else if (!isSafeEntryPath(authority, { maxLength: 256 })) {
    report.error(
      "G-ENTRY-SAFE",
      `entry.authority 必须是包内相对 .html：${String(authority)}`,
      "entry.authority",
    );
  } else if (!entryExists(root, authority)) {
    report.error(
      "G-ENTRY-MISSING",
      `entry.authority 不存在：${authority}`,
      "entry.authority",
    );
  }
  const replica = value.replica;
  if (replica !== undefined) {
    if (!isSafeEntryPath(replica, { maxLength: 256 })) {
      report.error(
        "G-ENTRY-SAFE",
        `entry.replica 必须是包内相对 .html：${String(replica)}`,
        "entry.replica",
      );
    } else if (!entryExists(root, replica)) {
      report.error(
        "G-ENTRY-MISSING",
        `entry.replica 不存在：${replica}`,
        "entry.replica",
      );
    }
  }
}

function validateCapabilities(value: unknown, report: Report): Set<string> {
  const capabilities = new Set<string>();
  if (!Array.isArray(value) || value.length === 0) {
    report.error("G-CAPS-EMPTY", "capabilities 必须是非空数组", "capabilities");
    return capabilities;
  }
  for (const capability of value) {
    if (typeof capability !== "string" || !GAME_CAPABILITIES.has(capability)) {
      report.error(
        "G-CAPS-UNKNOWN",
        `未知或宿主保留能力：${String(capability)}`,
        "capabilities",
      );
      continue;
    }
    if (capabilities.has(capability)) {
      report.error("G-CAPS-DUP", `能力重复：${capability}`, "capabilities");
      continue;
    }
    capabilities.add(capability);
  }
  return capabilities;
}

function validateEngine(value: unknown, report: Report): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    report.error("G-ENGINE-SHAPE", "engine 必须是对象", "engine");
    return;
  }
  for (const key of Object.keys(value)) {
    if (!["id", "version", "adapter", "renderMode"].includes(key)) {
      report.error("G-ENGINE-FIELD", `engine 含未知字段 ${key}`, "engine");
    }
  }
  if (
    value.renderMode !== undefined &&
    !RENDER_MODES.has(String(value.renderMode))
  ) {
    report.error(
      "G-ENGINE-RENDER",
      `未知 engine.renderMode：${String(value.renderMode)}`,
      "engine.renderMode",
    );
  }
}

function validateRuntime(value: unknown, report: Report): void {
  if (!isRecord(value)) {
    report.error("G-RUNTIME-SHAPE", "runtime 必须是对象", "runtime");
    return;
  }
  for (const key of Object.keys(value)) {
    if (
      !["authority", "tickMs", "replicas", "maxReplicas", "commit"].includes(
        key,
      )
    ) {
      report.error("G-RUNTIME-FIELD", `runtime 含未知字段 ${key}`, "runtime");
    }
  }
  if (value.authority !== "host-tick" && value.authority !== "self-loop") {
    report.error(
      "G-RUNTIME-AUTHORITY",
      `runtime.authority 非法：${String(value.authority)}`,
      "runtime.authority",
    );
  }
  if (value.tickMs !== undefined) {
    if (
      !Number.isInteger(value.tickMs) ||
      (value.tickMs as number) < 200 ||
      (value.tickMs as number) > 60000
    ) {
      report.error(
        "G-RUNTIME-TICK",
        "runtime.tickMs 必须是 200–60000 的整数",
        "runtime.tickMs",
      );
    }
  }
  if (value.replicas !== undefined && typeof value.replicas !== "boolean") {
    report.error(
      "G-RUNTIME-REPLICAS",
      "runtime.replicas 必须是布尔值",
      "runtime.replicas",
    );
  }
  if (value.maxReplicas !== undefined) {
    if (
      !Number.isInteger(value.maxReplicas) ||
      (value.maxReplicas as number) < 1 ||
      (value.maxReplicas as number) > 16
    ) {
      report.error(
        "G-RUNTIME-MAX-REPLICAS",
        "runtime.maxReplicas 必须是 1–16 的整数",
        "runtime.maxReplicas",
      );
    }
  }
  if (value.commit !== undefined) {
    if (!isRecord(value.commit)) {
      report.error(
        "G-RUNTIME-COMMIT",
        "runtime.commit 必须是对象",
        "runtime.commit",
      );
      return;
    }
    for (const key of Object.keys(value.commit)) {
      if (key !== "flushMs")
        report.error(
          "G-RUNTIME-COMMIT",
          `runtime.commit 含未知字段 ${key}`,
          "runtime.commit",
        );
    }
    if (
      value.commit.flushMs !== undefined &&
      (!Number.isInteger(value.commit.flushMs) ||
        (value.commit.flushMs as number) < 250 ||
        (value.commit.flushMs as number) > 10000)
    ) {
      report.error(
        "G-RUNTIME-FLUSH",
        "runtime.commit.flushMs 必须是 250–10000 的整数",
        "runtime.commit.flushMs",
      );
    }
  }
}

function validateDisplay(value: unknown, report: Report): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    report.error("G-DISPLAY-SHAPE", "display 必须是对象", "display");
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== "policy" && key !== "modes") {
      report.error("G-DISPLAY-FIELD", `display 含未知字段 ${key}`, "display");
    }
  }
  if (value.policy !== undefined && value.policy !== "shared") {
    report.error(
      "G-DISPLAY-POLICY",
      "display.policy 只支持 shared",
      "display.policy",
    );
  }
  if (value.modes !== undefined) {
    if (!Array.isArray(value.modes)) {
      report.error(
        "G-DISPLAY-MODES",
        "display.modes 必须是数组",
        "display.modes",
      );
      return;
    }
    for (const mode of value.modes) {
      if (mode !== "mirror" && mode !== "span") {
        report.error(
          "G-DISPLAY-MODE",
          `display.modes 含未知值：${String(mode)}`,
          "display.modes",
        );
      }
    }
  }
}

function validateCommandsAndEvents(
  manifest: Record<string, unknown>,
  report: Report,
): { commandKeys: Set<string>; eventKeys: Set<string> } {
  if (!Object.hasOwn(manifest, "commands")) {
    report.error(
      "G-COMMANDS",
      '缺少 commands：无命令时也必须写 "commands": {}',
      "commands",
    );
  }
  const commandKeys = new Set<string>();
  const eventKeys = new Set<string>();
  for (const section of ["commands", "events"] as const) {
    const value = manifest[section] ?? {};
    if (!isRecord(value)) {
      report.error(
        `${section === "commands" ? "G-COMMANDS" : "G-EVENTS"}`,
        `${section} 必须是对象`,
        section,
      );
      continue;
    }
    for (const [key, declaration] of Object.entries(value)) {
      if (!ID_PATTERNS.command.test(key)) {
        report.error("G-COMMAND-KEY", `${section} 含非法键：${key}`, section);
      }
      if (!isRecord(declaration)) {
        report.error(
          "G-COMMAND-SHAPE",
          `${section}.${key} 必须是对象`,
          `${section}.${key}`,
        );
      } else if (section === "commands") {
        commandKeys.add(key);
      } else {
        eventKeys.add(key);
      }
    }
  }
  return { commandKeys, eventKeys };
}

function validateControllers(
  manifest: Record<string, unknown>,
  root: string,
  declared: { commandKeys: Set<string>; eventKeys: Set<string> },
  report: Report,
): void {
  const { commandKeys, eventKeys } = declared;

  if (manifest.controllers !== undefined) {
    if (
      !Array.isArray(manifest.controllers) ||
      manifest.controllers.length === 0
    ) {
      report.error(
        "G-CONTROLLERS",
        "controllers 必须是非空数组",
        "controllers",
      );
      return;
    }
    if (manifest.controllers.length > MAX_CONTROLLERS) {
      report.error(
        "G-CONTROLLERS",
        `controllers 最多声明 ${MAX_CONTROLLERS} 个`,
        "controllers",
      );
    }
    if (manifest.controller !== undefined) {
      report.error(
        "G-CONTROLLERS",
        "controller 与 controllers 不能同时声明",
        "controllers",
      );
    }
    const ids = new Set<string>();
    const widgets = new Set<string>();
    manifest.controllers.forEach((controller, index) => {
      validateController(controller, {
        label: `controllers[${index}]`,
        root,
        commandKeys,
        eventKeys,
        report,
      });
      if (!isRecord(controller)) return;
      if (typeof controller.id === "string") {
        if (ids.has(controller.id))
          report.error(
            "G-CONTROLLER-DUP",
            `controllers.id 重复：${controller.id}`,
            "controllers",
          );
        ids.add(controller.id);
      }
      if (typeof controller.widgetId === "string") {
        if (widgets.has(controller.widgetId)) {
          report.error(
            "G-CONTROLLER-WIDGET-DUP",
            `同一个游戏不能重复声明控制器 Widget：${controller.widgetId}`,
            "controllers",
          );
        }
        widgets.add(controller.widgetId);
      }
    });
  }

  if (manifest.controller !== undefined) {
    const controller = manifest.controller;
    if (!isRecord(controller)) {
      report.error("G-CONTROLLER-SHAPE", "controller 必须是对象", "controller");
      return;
    }
    for (const key of Object.keys(controller)) {
      if (key !== "widgetId" && key !== "label") {
        report.error(
          "G-CONTROLLER-FIELD",
          `controller 含未知字段 ${key}`,
          "controller",
        );
      }
    }
    if (
      typeof controller.widgetId !== "string" ||
      !ID_PATTERNS.widget.test(controller.widgetId)
    ) {
      report.error(
        "G-CONTROLLER-WIDGET",
        `controller.widgetId 非法：${String(controller.widgetId)}`,
        "controller.widgetId",
      );
    }
    if (
      controller.label !== undefined &&
      (typeof controller.label !== "string" ||
        controller.label.trim() === "" ||
        controller.label.length > 64)
    ) {
      report.error(
        "G-CONTROLLER-LABEL",
        "controller.label 必须是 1–64 字符",
        "controller.label",
      );
    }
  }
}

function validateController(
  controller: unknown,
  options: {
    label: string;
    root: string;
    commandKeys: Set<string>;
    eventKeys: Set<string>;
    report: Report;
  },
): void {
  const { label, root, commandKeys, eventKeys, report } = options;
  if (!isRecord(controller)) {
    report.error("G-CONTROLLER-SHAPE", `${label} 必须是对象`, label);
    return;
  }
  checkUnknownFields(controller, CONTROLLER_KEYS, label, "error", report);
  if (
    typeof controller.id !== "string" ||
    !ID_PATTERNS.controller.test(controller.id)
  ) {
    report.error(
      "G-CONTROLLER-ID",
      `${label}.id 非法：${String(controller.id)}`,
      `${label}.id`,
    );
  }
  const hasEntry = controller.entry !== undefined;
  const hasWidget = controller.widgetId !== undefined;
  if (hasEntry === hasWidget) {
    report.error(
      "G-CONTROLLER-BINDING",
      `${label} 必须且只能声明 entry 或 widgetId 之一`,
      label,
    );
  }
  if (hasEntry) {
    if (
      !isSafeEntryPath(controller.entry) ||
      !String(controller.entry).startsWith("controllers/")
    ) {
      report.error(
        "G-CONTROLLER-ENTRY",
        `${label}.entry 必须是 controllers/ 下的包内相对 .html`,
        `${label}.entry`,
      );
    } else if (!entryExists(root, controller.entry)) {
      report.error(
        "G-CONTROLLER-ENTRY",
        `${label}.entry 不存在：${controller.entry}`,
        `${label}.entry`,
      );
    }
  }
  if (
    hasWidget &&
    (typeof controller.widgetId !== "string" ||
      !ID_PATTERNS.widget.test(controller.widgetId))
  ) {
    report.error(
      "G-CONTROLLER-WIDGET",
      `${label}.widgetId 非法：${String(controller.widgetId)}`,
      `${label}.widgetId`,
    );
  }
  if (
    controller.label !== undefined &&
    (typeof controller.label !== "string" ||
      controller.label.trim() === "" ||
      controller.label.length > 64)
  ) {
    report.error(
      "G-CONTROLLER-LABEL",
      `${label}.label 必须是 1–64 字符`,
      `${label}.label`,
    );
  }
  for (const section of ["commands", "events"] as const) {
    const value = controller[section];
    if (value === undefined) continue;
    if (!Array.isArray(value)) {
      report.error(
        "G-CONTROLLER-LIST",
        `${label}.${section} 必须是数组`,
        `${label}.${section}`,
      );
      continue;
    }
    const declared = section === "commands" ? commandKeys : eventKeys;
    const seen = new Set<string>();
    for (const item of value) {
      if (typeof item !== "string" || !ID_PATTERNS.command.test(item)) {
        report.error(
          "G-CONTROLLER-KEY",
          `${label}.${section} 含非法键：${String(item)}`,
          `${label}.${section}`,
        );
        continue;
      }
      if (!declared.has(item)) {
        report.error(
          "G-CONTROLLER-UNDECLARED",
          `${label}.${section} 含未声明项：${item}`,
          `${label}.${section}`,
        );
      }
      if (seen.has(item))
        report.error(
          "G-CONTROLLER-DUP-KEY",
          `${label}.${section} 重复：${item}`,
          `${label}.${section}`,
        );
      seen.add(item);
    }
  }
  if (
    controller.autoOpen !== undefined &&
    typeof controller.autoOpen !== "boolean"
  ) {
    report.error(
      "G-CONTROLLER-AUTO-OPEN",
      `${label}.autoOpen 必须是布尔值`,
      `${label}.autoOpen`,
    );
  }
  if (controller.window !== undefined) {
    validateControllerWindow(controller.window, label, report);
  }
}

function validateControllerWindow(
  value: unknown,
  label: string,
  report: Report,
): void {
  if (!isRecord(value)) {
    report.error(
      "G-CONTROLLER-WINDOW",
      `${label}.window 必须是对象`,
      `${label}.window`,
    );
    return;
  }
  checkUnknownFields(
    value,
    CONTROLLER_WINDOW_KEYS,
    `${label}.window`,
    "error",
    report,
  );
  const width = value.width ?? 360;
  const height = value.height ?? 420;
  if (
    !Number.isFinite(width) ||
    (width as number) < 240 ||
    (width as number) > 1600
  ) {
    report.error(
      "G-CONTROLLER-WIDTH",
      `${label}.window.width 必须在 240–1600 之间`,
      `${label}.window.width`,
    );
  }
  if (
    !Number.isFinite(height) ||
    (height as number) < 200 ||
    (height as number) > 1200
  ) {
    report.error(
      "G-CONTROLLER-HEIGHT",
      `${label}.window.height 必须在 200–1200 之间`,
      `${label}.window.height`,
    );
  }
  if (
    value.minWidth !== undefined &&
    (!Number.isFinite(value.minWidth) ||
      (value.minWidth as number) < 240 ||
      (value.minWidth as number) > (width as number))
  ) {
    report.error(
      "G-CONTROLLER-MIN-WIDTH",
      `${label}.window.minWidth 必须在 240 到 width 之间`,
      `${label}.window.minWidth`,
    );
  }
  if (
    value.minHeight !== undefined &&
    (!Number.isFinite(value.minHeight) ||
      (value.minHeight as number) < 200 ||
      (value.minHeight as number) > (height as number))
  ) {
    report.error(
      "G-CONTROLLER-MIN-HEIGHT",
      `${label}.window.minHeight 必须在 200 到 height 之间`,
      `${label}.window.minHeight`,
    );
  }
  for (const key of ["resizable", "alwaysOnTop"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "boolean") {
      report.error(
        "G-CONTROLLER-FLAG",
        `${label}.window.${key} 必须是布尔值`,
        `${label}.window.${key}`,
      );
    }
  }
}

function validateState(value: unknown, report: Report): void {
  if (!isRecord(value)) {
    report.error(
      "G-STATE-SHAPE",
      "state 必须是对象（至少声明 schemaVersion）",
      "state",
    );
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== "schemaVersion" && key !== "maxSizeBytes") {
      report.error("G-STATE-FIELD", `state 含未知字段 ${key}`, "state");
    }
  }
  if (
    !Number.isInteger(value.schemaVersion) ||
    (value.schemaVersion as number) < 1
  ) {
    report.error(
      "G-STATE-SCHEMA",
      "state.schemaVersion 必须是正整数",
      "state.schemaVersion",
    );
  }
  if (
    value.maxSizeBytes !== undefined &&
    (!Number.isInteger(value.maxSizeBytes) ||
      (value.maxSizeBytes as number) < 1 ||
      (value.maxSizeBytes as number) > 8 * 1024 * 1024)
  ) {
    report.error(
      "G-STATE-SIZE",
      "state.maxSizeBytes 必须是 1–8 MiB 的整数",
      "state.maxSizeBytes",
    );
  }
}

function validateNetwork(
  value: unknown,
  capabilities: Set<string>,
  report: Report,
): void {
  if (value === undefined) {
    if (capabilities.has("game.network")) {
      report.error(
        "G-NET-CAP",
        "申请 game.network 时必须声明非空 network 源",
        "network",
      );
    }
    return;
  }
  if (!Array.isArray(value)) {
    report.error("G-NET-SOURCE", "network 必须是数组", "network");
    return;
  }
  for (const origin of value) {
    if (typeof origin !== "string" || !/^(https|wss):\/\//.test(origin)) {
      report.error(
        "G-NET-SOURCE",
        `network 只允许 https:// / wss:// 源：${String(origin)}`,
        "network",
      );
    }
  }
  if (value.length > 0 && !capabilities.has("game.network")) {
    report.error(
      "G-NET-CAP",
      "声明了 network 源就必须申请 game.network 能力",
      "network",
    );
  }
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
      "G-INTEGRITY-SHAPE",
      ".lull-integrity.json 字段不合法",
      INTEGRITY_FILE,
    );
    return;
  }
  if (!ID_PATTERNS.package.test(id) || !ID_PATTERNS.version.test(version))
    return;
  try {
    const { digest } = packageRootDigest({ root, kind: "game", id, version });
    if (digest !== record.digest) {
      report.error(
        "G-INTEGRITY-MISMATCH",
        `摘要不匹配：声明 ${String(record.digest).slice(0, 12)}…，实际 ${digest.slice(0, 12)}…（文件已改动）`,
        INTEGRITY_FILE,
      );
    }
  } catch (error) {
    report.error(
      "G-INTEGRITY-COMPUTE",
      error instanceof Error ? error.message : String(error),
      INTEGRITY_FILE,
    );
  }
}
