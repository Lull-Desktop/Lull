/**
 * 校验入口：识别类型（严格三选一）并分派到对应校验器。
 *
 * 一个目录只允许出现一种扩展清单；同时存在多份清单说明工程类型混乱，
 * 直接报错，不猜测。
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import type { ExtensionType, Issue, ValidationReport } from "../types.js";
import { CONTRACTS, EXTENSION_TYPES } from "./constants.js";
import { validateGame } from "./game.js";
import { validateScene } from "./scene.js";
import { validateWidget } from "./widget.js";

export interface ValidateOptions {
  /** 强制指定类型；省略则按清单探测。 */
  kind?: ExtensionType;
  /** warnings 也视为失败（发布前使用）。 */
  strict?: boolean;
  /** widget 目录名校验（安装目录必须等于 id）；打包前的 dist 目录不要打开。 */
  expectDirName?: boolean;
}

export { CONTRACTS, EXTENSION_TYPES } from "./constants.js";
export { GAME_CAPABILITIES, validateGame } from "./game.js";
export {
  SCENE_CAPABILITIES,
  SCENE_PARAM_TYPES,
  SCENE_PLATFORMS,
  validateScene,
} from "./scene.js";
export { validateWidget, WIDGET_CAPABILITIES, WIDGET_SLOTS } from "./widget.js";

/** 探测目录属于哪种扩展；多份清单或无清单返回 null 并给出原因。 */
export function detectKind(target: string): {
  kind: ExtensionType | null;
  found: ExtensionType[];
  reason?: string;
} {
  if (!existsSync(target))
    return { kind: null, found: [], reason: `目录不存在：${target}` };
  if (!statSync(target).isDirectory())
    return { kind: null, found: [], reason: `不是目录：${target}` };
  const found: ExtensionType[] = [];
  for (const kind of EXTENSION_TYPES) {
    if (existsSync(join(target, CONTRACTS[kind].manifestFile)))
      found.push(kind);
  }
  const files = readdirSync(target).filter((name) =>
    name.toLowerCase().endsWith(".json"),
  );
  if (found.length === 0) {
    return {
      kind: null,
      found,
      reason: `未找到扩展清单（${EXTENSION_TYPES.map((kind) => CONTRACTS[kind].manifestFile).join(" / ")}）；目录内 JSON：${files.join(", ") || "无"}`,
    };
  }
  if (found.length > 1) {
    return {
      kind: null,
      found,
      reason: `目录内同时存在多种扩展清单：${found.map((kind) => CONTRACTS[kind].manifestFile).join(", ")}`,
    };
  }
  return { kind: found[0] ?? null, found };
}

export function validatePackage(
  target: string,
  options: ValidateOptions = {},
): ValidationReport {
  const root = resolve(target);
  const detected = options.kind
    ? { kind: options.kind, found: [options.kind as ExtensionType] }
    : detectKind(root);
  if (!detected.kind) {
    const message = detected.reason ?? "无法确定扩展类型";
    const issue: Issue = { code: "P-KIND", severity: "error", message };
    return {
      ok: false,
      kind: null,
      target: root,
      errors: [issue],
      warnings: [],
      info: [],
      summary: {},
    };
  }
  const kind = detected.kind;
  const strict = options.strict ?? false;
  if (kind === "widget")
    return validateWidget(root, {
      strict,
      expectDirName: options.expectDirName,
    });
  if (kind === "scene") return validateScene(root, { strict });
  return validateGame(root, { strict });
}

/** 人类可读的报告；JSON 模式直接序列化 `ValidationReport`。 */
export function formatReport(report: ValidationReport): string {
  const lines: string[] = [];
  const kind = report.kind ?? "unknown";
  lines.push(`target  ${report.target}`);
  lines.push(`kind    ${kind}`);
  const summary = Object.entries(report.summary)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${String(value)}`);
  if (summary.length > 0) lines.push(`summary ${summary.join("  ")}`);
  lines.push("");
  for (const issue of report.info)
    lines.push(
      `info  ${issue.code.padEnd(24)} ${issue.message}${issue.path ? `  (${issue.path})` : ""}`,
    );
  for (const issue of report.warnings)
    lines.push(
      `warn  ${issue.code.padEnd(24)} ${issue.message}${issue.path ? `  (${issue.path})` : ""}`,
    );
  for (const issue of report.errors)
    lines.push(
      `error ${issue.code.padEnd(24)} ${issue.message}${issue.path ? `  (${issue.path})` : ""}`,
    );
  if (report.info.length + report.warnings.length + report.errors.length === 0)
    lines.push("ok    no issues");
  lines.push("");
  lines.push(
    report.ok
      ? `result  PASS (${report.warnings.length} warnings, ${report.info.length} infos)`
      : `result  FAIL (${report.errors.length} errors, ${report.warnings.length} warnings)`,
  );
  return lines.join("\n");
}

/** 供 CLI/JSON 输出使用：精简的问题列表。 */
export function summarizeIssues(
  report: ValidationReport,
): Array<Pick<Issue, "code" | "severity" | "message" | "path">> {
  return [...report.errors, ...report.warnings, ...report.info];
}
