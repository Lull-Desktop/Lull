/**
 * scene（壁纸内容包）校验：`catalog.json` schemaVersion 1，恰好一个场景。
 *
 * 宿主侧的硬规则：scene 安装要求声明 `integrity` 且匹配，`compatibility.hostApi`
 * 必须是正整数（当前宿主 API 为 6）；声明 params / sync / pointer / audio /
 * environment 之一时必须有 `wallpaper.script` 桥——没有脚本桥这些值到不了场景。
 */
import { join } from "node:path";

import {
  collectFiles,
  contentPackageDigest,
  type PackageFile,
} from "../digest.js";
import type { ValidationReport } from "../types.js";
import { SCENE_HOST_API } from "./constants.js";
import {
  checkBudget,
  checkUnknownFields,
  ID_PATTERNS,
  isRecord,
  isSafeEntryPath,
  Report,
  readJsonFile,
  readManifest,
  scanAssets,
} from "./shared.js";

const MANIFEST_FILE = "catalog.json";

const CATALOG_KNOWN_KEYS = new Set(["schemaVersion", "scenes"]);
const SCENE_KNOWN_KEYS = new Set([
  "schemaVersion",
  "type",
  "id",
  "name",
  "version",
  "description",
  "author",
  "license",
  "capabilities",
  "entry",
  "theme",
  "params",
  "performance",
  "compatibility",
  "audio",
  "integrity",
]);

/** 与宿主 `content_package::manifest::CAPABILITIES` / `SCENE_CAPABILITIES` 一致。 */
export const SCENE_CAPABILITIES = new Set([
  "wallpaper.viewport",
  "wallpaper.canvas",
  "wallpaper.sync",
  "wallpaper.params",
  "wallpaper.script",
  "wallpaper.pointer",
  "wallpaper.audio",
  "wallpaper.environment",
]);

export const SCENE_PLATFORMS = new Set(["windows", "macos", "linux"]);
export const SCENE_PARAM_TYPES = new Set([
  "number",
  "boolean",
  "string",
  "color",
  "enum",
  "text",
]);
export const AUDIO_SOURCES = new Set(["music", "noise", "mix", "master"]);
export const AUDIO_FEATURES = new Set([
  "level",
  "bands",
  "spectrum",
  "waveform",
]);

const PARAM_KEY = /^[a-z][a-z0-9._-]{0,31}$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;

export function validateScene(
  root: string,
  options: { strict?: boolean } = {},
): ValidationReport {
  const report = new Report("scene", root);
  const catalog = readManifest(root, MANIFEST_FILE, report);
  if (!catalog) return report.finish(options.strict ?? false);

  checkUnknownFields(
    catalog,
    CATALOG_KNOWN_KEYS,
    "catalog.json",
    "error",
    report,
  );
  if (catalog.schemaVersion !== 1) {
    report.error(
      "S-CATALOG-SCHEMA",
      `catalog schemaVersion 必须为 1（实际 ${String(catalog.schemaVersion)}）`,
      "schemaVersion",
    );
  }
  const scenes = catalog.scenes;
  if (!Array.isArray(scenes)) {
    report.error(
      "S-CATALOG-SHAPE",
      "catalog.json 必须包含 scenes 数组",
      "scenes",
    );
    return report.finish(options.strict ?? false);
  }
  if (scenes.length !== 1) {
    report.error(
      "S-SINGLE-SCENE",
      `catalog.json 必须恰好包含一个场景（实际 ${scenes.length} 个）`,
      "scenes",
    );
  }
  if (scenes.length === 0) return report.finish(options.strict ?? false);

  const scene = scenes[0];
  if (!isRecord(scene)) {
    report.error("S-SCENE-SHAPE", "scenes[0] 必须是对象", "scenes[0]");
    return report.finish(options.strict ?? false);
  }
  checkUnknownFields(scene, SCENE_KNOWN_KEYS, "scenes[0]", "error", report);

  if (scene.schemaVersion !== 1) {
    report.error(
      "S-SCHEMA",
      `场景 schemaVersion 必须为 1（实际 ${String(scene.schemaVersion)}）`,
      "scenes[0].schemaVersion",
    );
  }
  if (scene.type !== "scene") {
    report.error(
      "S-TYPE",
      `场景 type 必须为 "scene"（实际 ${String(scene.type)}）`,
      "scenes[0].type",
    );
  }
  const id = typeof scene.id === "string" ? scene.id : "";
  if (!ID_PATTERNS.package.test(id)) {
    report.error(
      "S-ID",
      `id 非法：${String(scene.id)}（小写字母/数字开头，3–64 位 [a-z0-9._-]）`,
      "scenes[0].id",
    );
  }
  const name = scene.name;
  if (typeof name !== "string" || name.trim() === "" || name.length > 80) {
    report.error("S-NAME", "name 必须是 1–80 字符的字符串", "scenes[0].name");
  }
  const version = typeof scene.version === "string" ? scene.version : "";
  if (!ID_PATTERNS.version.test(version)) {
    report.error(
      "S-VERSION",
      `version 必须是 MAJOR.MINOR.PATCH（实际 ${String(scene.version)}）`,
      "scenes[0].version",
    );
  }
  const license = scene.license;
  if (typeof license !== "string" || license.trim() === "") {
    report.error("S-LICENSE", "license 必填", "scenes[0].license");
  }

  const capabilities = validateCapabilities(scene.capabilities, report);
  const entry = scene.entry;
  let entryFiles: PackageFile[] = [];
  if (!isSafeEntryPath(entry, { minSegments: 2 })) {
    report.error(
      "S-ENTRY-SAFE",
      `entry 必须是至少两段路径的包内相对 .html（如 scenes/<slug>/index.html）：${String(entry)}`,
      "scenes[0].entry",
    );
  } else {
    try {
      entryFiles = collectFiles(
        join(root, ...entry.split("/").slice(0, -1)),
        "",
        { includeDot: true },
      );
      if (entryFiles.length === 0) {
        report.error(
          "S-ENTRY-EMPTY",
          `场景入口目录为空：${entry}`,
          "scenes[0].entry",
        );
      }
    } catch (error) {
      report.error(
        "S-SYMLINK",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  validateParams(scene.params, capabilities, report);
  validateTheme(scene.theme, report);
  validatePerformance(scene.performance, report);
  validateCompatibility(scene.compatibility, capabilities, report);
  validateAudio(scene.audio, capabilities, report);
  validateScriptCapability(capabilities, entryFiles, report);

  // 安装预算按整个内容包计算：catalog.json + 入口目录（以及 dist 里其余文件）。
  let packageFiles: PackageFile[] = [];
  try {
    packageFiles = collectFiles(root, "", { includeDot: true });
  } catch (error) {
    report.error(
      "S-SYMLINK",
      error instanceof Error ? error.message : String(error),
    );
  }
  checkBudget(packageFiles, "scene", report);

  scanAssets(entryFiles, report);

  if (
    isSafeEntryPath(entry, { minSegments: 2 }) &&
    ID_PATTERNS.package.test(id) &&
    ID_PATTERNS.version.test(version)
  ) {
    verifyIntegrity(root, entry, id, version, scene, report);
  }

  report.summary.id = id || undefined;
  report.summary.name = typeof name === "string" ? name : undefined;
  report.summary.version = version || undefined;
  report.summary.license = typeof license === "string" ? license : undefined;
  report.summary.entry = typeof entry === "string" ? entry : undefined;
  return report.finish(options.strict ?? false);
}

function validateCapabilities(value: unknown, report: Report): Set<string> {
  const capabilities = new Set<string>();
  if (!Array.isArray(value) || value.length === 0) {
    report.error(
      "S-CAPS-EMPTY",
      "capabilities 必须是非空数组",
      "scenes[0].capabilities",
    );
    return capabilities;
  }
  for (const capability of value) {
    if (typeof capability !== "string" || !SCENE_CAPABILITIES.has(capability)) {
      report.error(
        "S-CAPS-UNKNOWN",
        `未知能力：${String(capability)}`,
        "scenes[0].capabilities",
      );
      continue;
    }
    if (capabilities.has(capability)) {
      report.error(
        "S-CAPS-DUP",
        `能力重复：${capability}`,
        "scenes[0].capabilities",
      );
      continue;
    }
    capabilities.add(capability);
  }
  return capabilities;
}

function validateParams(
  value: unknown,
  capabilities: Set<string>,
  report: Report,
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    report.error("S-PARAMS-SHAPE", "params 必须是数组", "scenes[0].params");
    return;
  }
  if (value.length > 0 && !capabilities.has("wallpaper.params")) {
    report.error(
      "S-CAPS-PARAMS",
      "声明 params 必须同时申请 wallpaper.params 能力",
      "scenes[0].params",
    );
  }
  const allowed = new Set([
    "key",
    "type",
    "label",
    "description",
    "default",
    "min",
    "max",
    "step",
    "options",
  ]);
  const seen = new Set<string>();
  value.forEach((param, index) => {
    const at = `scenes[0].params[${index}]`;
    if (!isRecord(param)) {
      report.error("S-PARAM-SHAPE", `${at} 必须是对象`, at);
      return;
    }
    for (const field of Object.keys(param)) {
      if (!allowed.has(field))
        report.error("S-PARAM-FIELD", `${at} 含未知字段 ${field}`, at);
    }
    const key = param.key;
    if (typeof key !== "string" || !PARAM_KEY.test(key)) {
      report.error(
        "S-PARAM-KEY",
        `${at}.key 必须匹配 ^[a-z][a-z0-9._-]{0,31}$`,
        at,
      );
      return;
    }
    if (seen.has(key))
      report.error("S-PARAM-DUP", `${at}.key 重复：${key}`, at);
    seen.add(key);

    const type = param.type;
    if (typeof type !== "string" || !SCENE_PARAM_TYPES.has(type)) {
      report.error("S-PARAM-TYPE", `${at}.type 未知：${String(type)}`, at);
      return;
    }
    if (typeof param.label !== "string" || param.label.trim() === "") {
      report.error("S-PARAM-LABEL", `${at}.label 必须是非空字符串`, at);
    }
    if (!("default" in param)) {
      report.error("S-PARAM-DEFAULT", `${at} 缺少 default`, at);
      return;
    }
    const default_ = param.default;
    const hasRange = "min" in param || "max" in param || "step" in param;

    if (type === "number") {
      if (typeof default_ !== "number" || !Number.isFinite(default_)) {
        report.error("S-PARAM-DEFAULT", `${at}.default 必须是有限数字`, at);
      } else {
        if (typeof param.min === "number" && default_ < param.min) {
          report.warn(
            "S-PARAM-DEFAULT-RANGE",
            `${at}.default 小于 min，宿主会钳到 min`,
            at,
          );
        }
        if (typeof param.max === "number" && default_ > param.max) {
          report.warn(
            "S-PARAM-DEFAULT-RANGE",
            `${at}.default 大于 max，宿主会钳到 max`,
            at,
          );
        }
      }
      if (
        typeof param.min === "number" &&
        typeof param.max === "number" &&
        param.min > param.max
      ) {
        report.error("S-PARAM-RANGE", `${at}.min 不能大于 max`, at);
      }
      if (
        "step" in param &&
        !(typeof param.step === "number" && param.step > 0)
      ) {
        report.error("S-PARAM-STEP", `${at}.step 必须大于 0`, at);
      }
    } else if (type === "boolean") {
      if (typeof default_ !== "boolean")
        report.error("S-PARAM-DEFAULT", `${at}.default 必须是布尔值`, at);
    } else if (type === "color") {
      if (typeof default_ !== "string" || !COLOR.test(default_)) {
        report.error("S-PARAM-DEFAULT", `${at}.default 必须是 #RRGGBB`, at);
      }
    } else if (type === "enum") {
      if (!Array.isArray(param.options) || param.options.length === 0) {
        report.error("S-PARAM-OPTIONS", `${at}.options 必须是非空数组`, at);
      } else {
        const values = new Set<string>();
        param.options.forEach((option, optionIndex) => {
          const optionAt = `${at}.options[${optionIndex}]`;
          if (!isRecord(option)) {
            report.error(
              "S-PARAM-OPTION-SHAPE",
              `${optionAt} 必须是对象`,
              optionAt,
            );
            return;
          }
          for (const field of Object.keys(option)) {
            if (field !== "value" && field !== "label") {
              report.error(
                "S-PARAM-OPTION-FIELD",
                `${optionAt} 含未知字段 ${field}`,
                optionAt,
              );
            }
          }
          if (typeof option.value !== "string" || option.value.trim() === "") {
            report.error(
              "S-PARAM-OPTION-VALUE",
              `${optionAt}.value 必须是非空字符串`,
              optionAt,
            );
          } else {
            if (values.has(option.value))
              report.error(
                "S-PARAM-OPTION-DUP",
                `${optionAt}.value 重复`,
                optionAt,
              );
            values.add(option.value);
          }
          if (typeof option.label !== "string" || option.label.trim() === "") {
            report.error(
              "S-PARAM-OPTION-LABEL",
              `${optionAt}.label 必须是非空字符串`,
              optionAt,
            );
          }
        });
        if (typeof default_ !== "string" || !values.has(default_)) {
          report.error(
            "S-PARAM-DEFAULT",
            `${at}.default 必须匹配某个 options.value`,
            at,
          );
        }
      }
    } else if (typeof default_ !== "string") {
      report.error("S-PARAM-DEFAULT", `${at}.default 必须是字符串`, at);
    }

    if (type !== "number" && hasRange) {
      report.error(
        "S-PARAM-RANGE-TYPE",
        `${at}: min/max/step 只适用于 number`,
        at,
      );
    }
    if (type !== "enum" && "options" in param) {
      report.error("S-PARAM-OPTIONS-TYPE", `${at}: options 只适用于 enum`, at);
    }
  });
}

function validateTheme(value: unknown, report: Report): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    report.error("S-THEME-SHAPE", "theme 必须是对象", "scenes[0].theme");
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== "background" && key !== "accent") {
      report.error(
        "S-THEME-FIELD",
        `theme 含未知字段 ${key}`,
        "scenes[0].theme",
      );
    }
  }
  for (const key of ["background", "accent"]) {
    const color = value[key];
    if (
      color !== undefined &&
      (typeof color !== "string" || !COLOR.test(color))
    ) {
      report.error(
        "S-THEME-COLOR",
        `theme.${key} 必须是 #RRGGBB`,
        `scenes[0].theme.${key}`,
      );
    }
  }
  if (value.background === undefined) {
    report.info_(
      "S-THEME-BG",
      "声明 theme.background 可避免首帧前的白闪",
      "scenes[0].theme",
    );
  }
}

function validatePerformance(value: unknown, report: Report): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    report.error(
      "S-PERF-SHAPE",
      "performance 必须是对象",
      "scenes[0].performance",
    );
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== "tier" && key !== "targetFps") {
      report.error(
        "S-PERF-FIELD",
        `performance 含未知字段 ${key}`,
        "scenes[0].performance",
      );
    }
  }
  if (!["low", "medium", "high"].includes(String(value.tier))) {
    report.error(
      "S-PERF-TIER",
      'performance.tier 必须是 "low" / "medium" / "high"',
      "scenes[0].performance.tier",
    );
  }
  if (value.targetFps !== undefined) {
    const fps = value.targetFps;
    if (
      !Number.isInteger(fps) ||
      (fps as number) < 1 ||
      (fps as number) > 240
    ) {
      report.error(
        "S-PERF-FPS",
        "performance.targetFps 必须是 1–240 的整数",
        "scenes[0].performance.targetFps",
      );
    }
  }
}

function validateCompatibility(
  value: unknown,
  capabilities: Set<string>,
  report: Report,
): void {
  if (!isRecord(value)) {
    report.error(
      "S-COMPAT-SHAPE",
      "compatibility 必须是对象（至少声明 hostApi）",
      "scenes[0].compatibility",
    );
    return;
  }
  for (const key of Object.keys(value)) {
    if (!["hostApi", "maxHostApi", "platforms"].includes(key)) {
      report.error(
        "S-COMPAT-FIELD",
        `compatibility 含未知字段 ${key}`,
        "scenes[0].compatibility",
      );
    }
  }
  const hostApi = value.hostApi;
  if (!Number.isInteger(hostApi) || (hostApi as number) < 1) {
    report.error(
      "S-COMPAT-HOSTAPI",
      "compatibility.hostApi 必须是正整数",
      "scenes[0].compatibility.hostApi",
    );
  } else if ((hostApi as number) > SCENE_HOST_API) {
    report.warn(
      "S-COMPAT-FUTURE",
      `hostApi ${String(hostApi)} 高于当前宿主 ${SCENE_HOST_API}，目录层会过滤掉该场景`,
      "scenes[0].compatibility.hostApi",
    );
  }
  if (value.maxHostApi !== undefined) {
    if (
      !Number.isInteger(value.maxHostApi) ||
      (Number.isInteger(hostApi) &&
        (value.maxHostApi as number) < (hostApi as number))
    ) {
      report.error(
        "S-COMPAT-MAX",
        "maxHostApi 必须是 ≥hostApi 的整数",
        "scenes[0].compatibility.maxHostApi",
      );
    }
  }
  if (value.platforms !== undefined) {
    if (!Array.isArray(value.platforms) || value.platforms.length === 0) {
      report.error(
        "S-COMPAT-PLATFORMS",
        "platforms 必须是非空数组或省略",
        "scenes[0].compatibility.platforms",
      );
    } else {
      const seen = new Set<string>();
      for (const platform of value.platforms) {
        if (typeof platform !== "string" || !SCENE_PLATFORMS.has(platform)) {
          report.error(
            "S-COMPAT-PLATFORM",
            `未知平台：${String(platform)}`,
            "scenes[0].compatibility.platforms",
          );
        } else if (seen.has(platform)) {
          report.error(
            "S-COMPAT-PLATFORM-DUP",
            `平台重复：${platform}`,
            "scenes[0].compatibility.platforms",
          );
        }
        if (typeof platform === "string") seen.add(platform);
      }
    }
  }

  const numericHostApi = Number.isInteger(hostApi) ? (hostApi as number) : 0;
  if (
    capabilities.has("wallpaper.pointer") &&
    numericHostApi > 0 &&
    numericHostApi < 3
  ) {
    report.error(
      "S-COMPAT-POINTER",
      "wallpaper.pointer 需要 compatibility.hostApi ≥ 3",
      "scenes[0].compatibility",
    );
  }
  if (
    capabilities.has("wallpaper.audio") &&
    numericHostApi > 0 &&
    numericHostApi < 5
  ) {
    report.error(
      "S-COMPAT-AUDIO",
      "wallpaper.audio 需要 compatibility.hostApi ≥ 5",
      "scenes[0].compatibility",
    );
  }
  if (
    capabilities.has("wallpaper.environment") &&
    numericHostApi > 0 &&
    numericHostApi < 6
  ) {
    report.error(
      "S-COMPAT-ENV",
      "wallpaper.environment 需要 compatibility.hostApi ≥ 6",
      "scenes[0].compatibility",
    );
  }
}

function validateAudio(
  value: unknown,
  capabilities: Set<string>,
  report: Report,
): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    report.error("S-AUDIO-SHAPE", "audio 必须是对象", "scenes[0].audio");
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== "sources" && key !== "features") {
      report.error(
        "S-AUDIO-FIELD",
        `audio 含未知字段 ${key}`,
        "scenes[0].audio",
      );
    }
  }
  for (const [field, allowed] of [
    ["sources", AUDIO_SOURCES],
    ["features", AUDIO_FEATURES],
  ] as const) {
    const list = value[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length === 0) {
      report.error(
        "S-AUDIO-LIST",
        `audio.${field} 必须是非空数组`,
        `scenes[0].audio.${field}`,
      );
      continue;
    }
    const seen = new Set<string>();
    for (const item of list) {
      if (typeof item !== "string" || !allowed.has(item)) {
        report.error(
          "S-AUDIO-VALUE",
          `audio.${field} 含未知值：${String(item)}`,
          `scenes[0].audio.${field}`,
        );
      } else if (seen.has(item)) {
        report.error(
          "S-AUDIO-DUP",
          `audio.${field} 重复：${item}`,
          `scenes[0].audio.${field}`,
        );
      } else {
        seen.add(item);
      }
    }
  }
  if (!capabilities.has("wallpaper.audio")) {
    report.error(
      "S-AUDIO-CAP",
      "声明 audio 必须同时申请 wallpaper.audio 能力",
      "scenes[0].audio",
    );
  }
}

function validateScriptCapability(
  capabilities: Set<string>,
  files: readonly PackageFile[],
  report: Report,
): void {
  const hasScript = capabilities.has("wallpaper.script");
  const scriptFiles = files.filter((file) => /\.m?js$/.test(file.name));
  const htmlWithScript = files.filter(
    (file) =>
      /\.html?$/.test(file.name) &&
      /<script\b/i.test(file.data.toString("utf8")),
  );
  if (!hasScript && htmlWithScript.length > 0) {
    report.error(
      "S-STATIC-SCRIPT",
      "未声明 wallpaper.script 的静态包处于空 sandbox，HTML 不得包含 <script>",
      htmlWithScript[0]?.name,
    );
  }
  if (hasScript && scriptFiles.length === 0) {
    report.warn(
      "S-NO-SCRIPT-FILE",
      "声明了 wallpaper.script 但入口目录没有 JS 文件",
      "scenes[0].capabilities",
    );
  }
}

function verifyIntegrity(
  root: string,
  entry: string,
  id: string,
  version: string,
  scene: Record<string, unknown>,
  report: Report,
): void {
  const integrity = scene.integrity;
  if (!isRecord(integrity)) {
    report.error(
      "S-INTEGRITY-ABSENT",
      "缺少 integrity：scene 安装要求声明摘要，请运行 integrity 命令重新生成",
      "scenes[0].integrity",
    );
    return;
  }
  if (integrity.algorithm !== "sha256" || integrity.scope !== "package") {
    report.error(
      "S-INTEGRITY-SHAPE",
      'integrity 必须是 { algorithm: "sha256", scope: "package", digest }',
      "scenes[0].integrity",
    );
    return;
  }
  if (
    typeof integrity.digest !== "string" ||
    !/^[0-9a-f]{64}$/.test(integrity.digest)
  ) {
    report.error(
      "S-INTEGRITY-SHAPE",
      "integrity.digest 必须是 64 位小写 hex",
      "scenes[0].integrity",
    );
    return;
  }
  try {
    const { digest } = contentPackageDigest({ root, entry, id, version });
    if (digest !== integrity.digest) {
      report.error(
        "S-INTEGRITY-MISMATCH",
        `摘要不匹配：声明 ${integrity.digest.slice(0, 12)}…，实际 ${digest.slice(0, 12)}…（入口目录文件已改动）`,
        "scenes[0].integrity",
      );
    }
  } catch (error) {
    report.error(
      "S-INTEGRITY-COMPUTE",
      error instanceof Error ? error.message : String(error),
      "scenes[0].integrity",
    );
  }
}

/** 供打包流程使用：读取 catalog 场景条目（已校验后调用）。 */
export function readSceneEntry(root: string): Record<string, unknown> | null {
  const parsed = readJsonFile(join(root, MANIFEST_FILE));
  if (!isRecord(parsed.value)) return null;
  const scenes = parsed.value.scenes;
  if (!Array.isArray(scenes) || scenes.length !== 1) return null;
  const scene = scenes[0];
  return isRecord(scene) ? scene : null;
}
