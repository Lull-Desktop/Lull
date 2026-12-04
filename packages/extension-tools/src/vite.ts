/**
 * `@lull-ext/extension-tools/vite`：扩展开发工程的 Vite 插件。
 *
 * 职责：
 * 1. 探测工程类型（`widget.json` / `catalog.json` / `game.json`）与入口；
 * 2. 开发服务器默认只监听 loopback、固定端口、`strictPort`，并挂上模拟宿主
 *    （`/__lull__/ready`、`/__lull__/preview`、`/__lull__/mock/*.js`）；
 * 3. 生产构建按类型产出可安装布局：widget 根入口、scene 入口目录内聚、
 *    game 多页入口；构建结束后复制清单并调用 `writeIntegrity`。
 *
 * 模拟宿主只存在于开发服务器，不会进入扩展的生产构建产物。
 */
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { basename, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  Plugin,
  RenderBuiltAssetUrl,
  ResolvedConfig,
  UserConfig,
  ViteDevServer,
} from "vite";

import { writeIntegrity } from "./digest.js";
import {
  encodeMockConfig,
  type MockConfig,
  type MockEntry,
} from "./mock-host/config.js";
import type { ExtensionType } from "./types.js";
import { CONTRACTS } from "./validate/constants.js";

/** 预览页路径（就绪探测返回同一个值）。 */
export const PREVIEW_PATH = "/__lull__/preview";
/** 就绪探测端点。 */
export const READY_PATH = "/__lull__/ready";
/** 模拟宿主模块前缀：`/__lull__/mock/index.js` 等。 */
export const MOCK_PREFIX = "/__lull__/mock/";

/** 模拟宿主入口模块（必须与 `dist/mock-host/index.js` 对应）。 */
export const MOCK_ENTRY = `${MOCK_PREFIX}index.js`;

const MANIFEST_KINDS: readonly ExtensionType[] = ["widget", "scene", "game"];

export interface LullExtensionOptions {
  /** 强制扩展类型；省略时按根目录清单探测。 */
  kind?: ExtensionType;
  /** 开发服务器 host，默认 `127.0.0.1`。 */
  host?: string;
  /** 开发服务器端口，默认 `5173`（strictPort，被占用直接失败）。 */
  port?: number;
  /** 启动后是否自动打开预览页；默认 true，false 关闭。 */
  open?: boolean;
}

export interface WidgetProject {
  kind: "widget";
  root: string;
  manifestFile: string;
  manifest: Record<string, unknown>;
  id: string;
  name: string;
  version: string;
  entry: string;
}

export interface SceneProject {
  kind: "scene";
  root: string;
  manifestFile: string;
  manifest: Record<string, unknown>;
  id: string;
  name: string;
  version: string;
  entry: string;
  /** 入口目录（`scenes/<slug>`）：scene 摘要只覆盖这个目录。 */
  slug: string;
}

export interface GameControllerEntry {
  id: string;
  label: string;
  entry: string;
}

export interface GameProject {
  kind: "game";
  root: string;
  manifestFile: string;
  manifest: Record<string, unknown>;
  id: string;
  name: string;
  version: string;
  authority: string;
  replica: string | null;
  controllers: GameControllerEntry[];
}

export type LullProject = WidgetProject | SceneProject | GameProject;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function textOf(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

function readManifestJson(
  root: string,
  kind: ExtensionType,
): {
  manifest: Record<string, unknown>;
  manifestFile: string;
} {
  const manifestFile = CONTRACTS[kind].manifestFile;
  const path = join(root, manifestFile);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(
      `读取 ${manifestFile} 失败：${errorMessage(error)}（项目根 ${root}）`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`解析 ${manifestFile} 失败：${errorMessage(error)}`);
  }
  if (!isRecord(parsed)) throw new Error(`${manifestFile} 必须是 JSON 对象`);
  return { manifest: parsed, manifestFile };
}

/**
 * 探测工程根目录属于哪种扩展并解析入口。
 *
 * 未找到清单时抛错并列出三个期望文件名；同时存在多份清单时也不猜测。
 */
export function detectProject(
  root: string,
  options: { kind?: ExtensionType } = {},
): LullProject {
  const rootDir = resolve(root);
  const expected = MANIFEST_KINDS.map(
    (kind) => CONTRACTS[kind].manifestFile,
  ).join(" / ");
  const candidates = options.kind
    ? [options.kind]
    : MANIFEST_KINDS.filter((kind) =>
        existsSync(join(rootDir, CONTRACTS[kind].manifestFile)),
      );
  const kind = candidates[0];
  if (candidates.length === 0 || kind === undefined) {
    throw new Error(`未找到扩展清单：项目根 ${rootDir} 需要 ${expected} 之一`);
  }
  if (candidates.length > 1) {
    throw new Error(
      `项目根 ${rootDir} 同时存在多种扩展清单（${candidates
        .map((candidate) => CONTRACTS[candidate].manifestFile)
        .join(", ")}）；请删除多余清单或显式传入 kind`,
    );
  }
  const { manifest, manifestFile } = readManifestJson(rootDir, kind);
  const id = textOf(manifest.id, basename(rootDir));
  const name = textOf(manifest.name, id);
  const version = textOf(manifest.version, "0.0.0");

  if (kind === "widget") {
    const entry = textOf(manifest.entry, "index.html");
    return {
      kind,
      root: rootDir,
      manifestFile,
      manifest,
      id,
      name,
      version,
      entry,
    };
  }

  if (kind === "scene") {
    const scenes = manifest.scenes;
    if (!Array.isArray(scenes) || scenes.length === 0) {
      throw new Error(
        `${manifestFile} 缺少 scenes[0]：scene 包必须恰好声明一个场景`,
      );
    }
    const scene = scenes[0];
    if (!isRecord(scene))
      throw new Error(`${manifestFile} 的 scenes[0] 必须是对象`);
    const entry = typeof scene.entry === "string" ? scene.entry : "";
    if (entry === "")
      throw new Error(`${manifestFile} 的 scenes[0].entry 缺失`);
    const sceneId = textOf(scene.id, id);
    return {
      kind,
      root: rootDir,
      manifestFile,
      manifest,
      id: sceneId,
      name: textOf(scene.name, name),
      version: textOf(scene.version, version),
      entry,
      slug: posix.dirname(entry),
    };
  }

  const entryDecl = manifest.entry;
  if (!isRecord(entryDecl))
    throw new Error(
      `${manifestFile} 缺少 entry 对象（至少包含 entry.authority）`,
    );
  const authority =
    typeof entryDecl.authority === "string" ? entryDecl.authority : "";
  if (authority === "") throw new Error(`${manifestFile} 缺少 entry.authority`);
  const replica =
    typeof entryDecl.replica === "string" && entryDecl.replica !== ""
      ? entryDecl.replica
      : null;
  const controllers: GameControllerEntry[] = [];
  if (Array.isArray(manifest.controllers)) {
    for (const controller of manifest.controllers) {
      if (!isRecord(controller)) continue;
      const entry =
        typeof controller.entry === "string" ? controller.entry : "";
      if (entry === "") continue; // widgetId 控制器没有包内页面，构建与模拟宿主都跳过。
      const controllerId = textOf(
        controller.id,
        `controller-${controllers.length + 1}`,
      );
      controllers.push({
        id: controllerId,
        label: textOf(controller.label, controllerId),
        entry,
      });
    }
  }
  return {
    kind,
    root: rootDir,
    manifestFile,
    manifest,
    id,
    name,
    version,
    authority,
    replica,
    controllers,
  };
}

/** 包内入口 → 开发服务器 URL（逐段编码，避免空格等字符破坏路径）。 */
export function urlPath(entry: string): string {
  return `/${entry
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
}

/** 构造注入预览页的模拟宿主配置。 */
export function mockConfigFor(project: LullProject): MockConfig {
  const hostApi = CONTRACTS[project.kind].hostApi;
  const base = {
    id: project.id,
    name: project.name,
    version: project.version,
    hostApi,
    manifest: project.manifest,
  };
  if (project.kind === "widget") {
    return {
      ...base,
      kind: "widget",
      entry: project.entry,
      url: urlPath(project.entry),
    };
  }
  if (project.kind === "scene") {
    return {
      ...base,
      kind: "scene",
      entry: project.entry,
      url: urlPath(project.entry),
      slug: project.slug,
    };
  }
  const entry = (id: string, label: string, path: string): MockEntry => ({
    id,
    label,
    entry: path,
    url: urlPath(path),
  });
  return {
    ...base,
    kind: "game",
    authority: entry("authority", "authority", project.authority),
    replica: project.replica
      ? entry("replica", "replica", project.replica)
      : null,
    controllers: project.controllers.map((controller) =>
      entry(controller.id, controller.label, controller.entry),
    ),
  };
}

/** 构建输入：widget/scene 是单个 HTML；game 是多页入口表。 */
export function buildInputFor(
  project: LullProject,
): string | Record<string, string> {
  if (project.kind === "widget") return resolve(project.root, project.entry);
  if (project.kind === "scene") return resolve(project.root, project.entry);
  const input: Record<string, string> = {
    authority: resolve(project.root, project.authority),
  };
  if (project.replica) input.replica = resolve(project.root, project.replica);
  for (const controller of project.controllers) {
    input[`controller-${controller.id}`] = resolve(
      project.root,
      controller.entry,
    );
  }
  return input;
}

/**
 * 按扩展类型生成 Vite `build` 配置。
 *
 * - widget：默认 Vite 布局（`index.html` + `assets/`）；
 * - scene：入口 HTML 保持相对路径输出，资产收进入口目录 `assetsDir`，保证
 *   scene 摘要（只覆盖入口目录）与产物一致；
 * - game：多页输入天然输出 `authority/`、`replica/`、`controllers/<id>/`。
 */
export function buildConfigFor(
  project: LullProject,
  userBuild: NonNullable<UserConfig["build"]> = {},
): NonNullable<UserConfig["build"]> {
  const assetsDir =
    project.kind === "scene"
      ? `${project.slug}/assets`
      : (userBuild.assetsDir ?? "assets");
  return {
    ...userBuild,
    outDir: userBuild.outDir ?? "dist",
    assetsDir,
    // scene 摘要只覆盖入口目录：public/ 会被复制到产物根，破坏安装布局。
    ...(project.kind === "scene" ? { copyPublicDir: false } : {}),
    rollupOptions: {
      ...(userBuild.rollupOptions ?? {}),
      input: buildInputFor(project),
    },
  };
}

/**
 * scene 构建的资产 URL 策略。
 *
 * scene 的资产必须落在 `dist/scenes/<slug>/` 内（安装摘要只覆盖入口目录）。
 * 因为 `assetsDir` 是相对构建根目录的，Vite 默认把 HTML 里的引用写成
 * `../../scenes/<slug>/assets/x.js`；运行时能解析，但安装校验器按入口目录
 * 解析 HTML 引用会判定资源缺失。这里只改写 HTML：输出相对 HTML 自身目录的
 * `assets/x.js`。CSS / JS 交给 Vite 的默认相对逻辑（它们以自身输出位置为
 * 基准，已经落在入口目录内）。
 */
export const sceneRenderBuiltUrl: RenderBuiltAssetUrl = (filename, context) => {
  if (
    context.type === "public" ||
    context.hostType !== "html" ||
    context.hostId === ""
  )
    return undefined;
  const relative = posix.relative(posix.dirname(context.hostId), filename);
  return relative === "" ? undefined : relative;
};

/** 合并用户自定义的 renderBuiltUrl（用户返回值优先，未处理时回落到 scene 策略）。 */
function sceneRenderBuiltUrlWithFallback(
  user: RenderBuiltAssetUrl | undefined,
): RenderBuiltAssetUrl {
  return (filename, context) => {
    if (user) {
      const result = user(filename, context);
      if (result !== undefined) return result;
    }
    return sceneRenderBuiltUrl(filename, context);
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 模拟宿主预览页的静态 HTML。
 *
 * 只包含骨架与样式；所有模拟逻辑都在 `/__lull__/mock/index.js` 里。工程信息
 * 通过 `<script type="application/json" id="lull-mock-config">` 注入，既不需要
 * 内联脚本，也不会污染扩展自身的 HTML。
 */
export function previewHtml(config: MockConfig): string {
  const title = `Lull 预览 · ${config.kind} · ${config.name || config.id}`;
  const configJson = encodeMockConfig(config);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  font-family: "Segoe UI", "Noto Sans SC", "PingFang SC", system-ui, sans-serif;
  background: #14161a;
  color: #e8e4da;
  overflow: hidden;
}
.lull-shell { display: flex; flex-direction: column; height: 100vh; }
.lull-header {
  display: flex; align-items: center; gap: 12px;
  padding: 8px 14px; background: #1d2026; border-bottom: 1px solid #2c3038;
}
.lull-badge {
  background: #2f7c93; color: #fff; padding: 3px 10px; border-radius: 999px;
  font-size: 12px; font-weight: 600; letter-spacing: .02em; white-space: nowrap;
}
.lull-project { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: #a9d7e8; }
.lull-hint { margin-left: auto; font-size: 12px; color: #8d8a80; }
.lull-body { flex: 1; min-height: 0; display: flex; }
.lull-stage {
  flex: 1; min-width: 0; display: flex; align-items: center; justify-content: center;
  padding: 18px; overflow: auto;
  background: radial-gradient(circle at 30% 20%, #232830 0%, #14161a 60%);
}
.lull-stage-game { align-items: stretch; justify-content: stretch; padding: 10px; }
.lull-controls {
  width: 360px; flex-shrink: 0; overflow: auto;
  border-left: 1px solid #2c3038; background: #1a1d22; padding: 14px;
}
.lull-controls h2 { margin: 0 0 10px; font-size: 12px; color: #cfc9bb; letter-spacing: .1em; text-transform: uppercase; }
.lull-controls h3 { margin: 18px 0 8px; font-size: 12px; color: #a9d7e8; letter-spacing: .04em; }
.lull-field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 10px; }
.lull-field > label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #b9b3a6; }
.lull-field input[type="text"], .lull-field input[type="number"], .lull-field select {
  background: #22262d; border: 1px solid #343a44; color: #e8e4da;
  border-radius: 6px; padding: 5px 8px; font-size: 12px;
}
.lull-field input[type="color"] {
  width: 100%; height: 30px; padding: 0; background: none;
  border: 1px solid #343a44; border-radius: 6px;
}
.lull-field input[type="checkbox"] { width: 16px; height: 16px; }
.lull-param-line { display: flex; align-items: center; gap: 8px; }
.lull-param-line input[type="range"] { flex: 1; min-width: 0; }
.lull-value {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px; color: #8fe4ff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.lull-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
.lull-btn {
  background: #2a303a; color: #e8e4da; border: 1px solid #3a414d; border-radius: 7px;
  padding: 6px 10px; font-size: 12px; cursor: pointer;
}
.lull-btn:hover { background: #333b47; }
.lull-btn:disabled { opacity: .45; cursor: not-allowed; }
.lull-btn-primary { background: #2f7c93; border-color: #3b90aa; }
.lull-btn-primary:hover { background: #368aa3; }
.lull-muted { color: #8d8a80; font-size: 12px; line-height: 1.55; margin: 6px 0; }
.lull-kv {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px; color: #cfc9bb; line-height: 1.7; word-break: break-all;
}
.lull-kv b { color: #8fe4ff; font-weight: 600; }
.lull-pre {
  max-height: 220px; overflow: auto; margin: 0;
  background: #14171c; border: 1px solid #2c3038; border-radius: 8px; padding: 8px;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px; line-height: 1.5; color: #b9d8c9;
  white-space: pre-wrap; word-break: break-word;
}
.lull-window {
  position: relative; display: flex; flex-direction: column;
  border: 1px solid #3a414d; border-radius: 12px; overflow: hidden;
  background: #0b0d10; box-shadow: 0 18px 60px rgba(0, 0, 0, .55);
}
.lull-window-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 10px; background: #22262d; border-bottom: 1px solid #343a44;
  font-size: 11px; color: #b9b3a6;
}
.lull-window iframe { border: 0; background: #f6f3ec; }
.lull-window-overlay {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 10px;
  background: rgba(12, 14, 17, .92); color: #e8e4da; font-size: 13px;
}
.lull-window-overlay[hidden] { display: none; }
.lull-scene-window {
  display: flex; align-items: center; justify-content: center;
  border: 1px solid #343a44; border-radius: 10px; overflow: hidden;
  background: #0b0d10; box-shadow: 0 18px 60px rgba(0, 0, 0, .45);
}
.lull-game-stage { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 12px; width: 100%; height: 100%; min-height: 0; }
.lull-game-replica {
  display: flex; flex-direction: column; min-height: 0; overflow: hidden;
  border: 1px solid #343a44; border-radius: 10px; background: #0b0d10;
}
.lull-game-replica iframe { flex: 1; min-height: 0; width: 100%; border: 0; }
.lull-game-side { display: flex; flex-direction: column; gap: 10px; min-height: 0; overflow: auto; }
.lull-game-slot {
  display: flex; flex-direction: column; flex-shrink: 0; overflow: hidden;
  border: 1px solid #343a44; border-radius: 10px; background: #0b0d10;
}
.lull-slot-label {
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
  padding: 4px 8px; font-size: 10px; letter-spacing: .06em; text-transform: uppercase;
  color: #8d8a80; background: #1d2026; border-bottom: 1px solid #2c3038;
}
.lull-log {
  height: 168px; flex-shrink: 0; display: flex; flex-direction: column;
  border-top: 1px solid #2c3038; background: #101216;
}
.lull-log-head {
  display: flex; align-items: center; gap: 10px; padding: 6px 12px;
  border-bottom: 1px solid #24282f; font-size: 11px; letter-spacing: .08em;
  text-transform: uppercase; color: #8d8a80;
}
.lull-log-head .lull-btn { margin-left: auto; padding: 2px 8px; font-size: 11px; }
.lull-log-lines {
  flex: 1; overflow: auto; padding: 6px 12px;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11.5px; line-height: 1.55;
}
.lull-log-row { white-space: pre-wrap; word-break: break-word; }
.lull-log-info { color: #8fe4ff; }
.lull-log-warn { color: #ffd179; }
.lull-log-error { color: #ff9d9d; }
@media (max-width: 900px) {
  .lull-body { flex-direction: column; }
  .lull-controls { width: auto; max-height: 38vh; border-left: 0; border-top: 1px solid #2c3038; }
  .lull-log { height: 120px; }
  .lull-hint { display: none; }
}
</style>
</head>
<body>
<div class="lull-shell">
  <header class="lull-header">
    <span class="lull-badge">模拟宿主 / Mock host</span>
    <span class="lull-project">${escapeHtml(config.kind)} · ${escapeHtml(config.id)} ${escapeHtml(config.version)}</span>
    <span class="lull-hint">扩展内容运行在 sandbox iframe 中，通过真实 SDK 协议与模拟宿主通信</span>
  </header>
  <main class="lull-body">
    <section id="lull-stage" class="lull-stage" aria-label="扩展 iframe 预览区"></section>
    <aside id="lull-controls" class="lull-controls" aria-label="模拟宿主控制面板">
      <h2>控制面板</h2>
      <p class="lull-muted">正在加载模拟宿主…</p>
    </aside>
  </main>
  <section class="lull-log" aria-label="桥日志">
    <header class="lull-log-head">
      <span>日志 / Bridge log</span>
      <button id="lull-clear-log" class="lull-btn" type="button">清空</button>
    </header>
    <div id="lull-log-lines" class="lull-log-lines"></div>
  </section>
</div>
<script type="application/json" id="lull-mock-config">${configJson}</script>
<script type="module" src="${MOCK_ENTRY}"></script>
</body>
</html>
`;
}

/** `dist/mock-host/` 的绝对路径；构建产物与源码目录结构一一对应。 */
function mockHostDir(): string {
  return fileURLToPath(new URL("./mock-host/", import.meta.url));
}

function decodePathname(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

/** 把 `/__lull__/mock/<relative>.js` 解析为 `dist/mock-host/` 内的安全文件。 */
function mockModuleFile(relative: string): string | null {
  if (!relative.endsWith(".js")) return null;
  if (relative.includes("\\") || relative.includes("%")) return null;
  const segments = relative.split("/");
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  )
    return null;
  return join(mockHostDir(), ...segments);
}

function sendJson(response: ServerResponse, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.statusCode = 200;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(body);
}

function sendHtml(response: ServerResponse, html: string): void {
  response.statusCode = 200;
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(html);
}

function sendText(
  response: ServerResponse,
  statusCode: number,
  body: string,
  contentType = "text/plain; charset=utf-8",
): void {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", contentType);
  response.setHeader("Cache-Control", "no-store");
  response.end(body);
}

/**
 * Lull 扩展开发插件。
 *
 * ```ts
 * // vite.config.ts
 * import { defineConfig } from "vite";
 * import { lullExtension } from "@lull-ext/extension-tools/vite";
 * export default defineConfig({ plugins: [lullExtension()] });
 * ```
 */
export function lullExtension(options: LullExtensionOptions = {}): Plugin[] {
  let project: LullProject | null = null;
  let resolvedConfig: ResolvedConfig | null = null;

  function ensureProject(root: string): LullProject {
    if (!project) project = detectProject(root, { kind: options.kind });
    return project;
  }

  const devPlugin: Plugin = {
    name: "lull:extension:dev",
    apply: "serve",
    config(userConfig) {
      const root = resolve(userConfig.root ?? process.cwd());
      ensureProject(root);
      const server = userConfig.server ?? {};
      const open =
        server.open ?? (options.open === false ? false : PREVIEW_PATH);
      return {
        root,
        server: {
          ...server,
          host: server.host ?? options.host ?? "127.0.0.1",
          port: server.port ?? options.port ?? 5173,
          strictPort: server.strictPort ?? true,
          // 扩展 iframe 是 sandbox="allow-scripts" 的不透明源，模块脚本的
          // Origin 是 "null"；只放行 loopback origin 会把模块全部挡掉。
          cors: server.cors ?? true,
          open,
        },
      };
    },
    configureServer(server: ViteDevServer) {
      const detected = ensureProject(server.config.root);
      const preview = previewHtml(mockConfigFor(detected));
      server.config.logger.info(
        `\n  Lull 模拟宿主：${PREVIEW_PATH}（${detected.kind}: ${detected.id}）`,
      );
      if (!existsSync(mockHostDir())) {
        server.config.logger.warn(
          `  [lull] 未找到模拟宿主产物 ${mockHostDir()}；请先执行 pnpm --filter @lull-ext/extension-tools build`,
        );
      }
      server.middlewares.use((request, response, next) => {
        if (request.method !== "GET") {
          next();
          return;
        }
        const rawUrl = request.url ?? "";
        const pathname = decodePathname(rawUrl.split("?")[0] ?? "");
        if (pathname === null) {
          next();
          return;
        }
        if (pathname === READY_PATH || pathname === `${READY_PATH}/`) {
          sendJson(response, {
            ok: true,
            kind: detected.kind,
            preview: PREVIEW_PATH,
            manifest: detected.manifest,
          });
          return;
        }
        if (pathname === PREVIEW_PATH || pathname === `${PREVIEW_PATH}/`) {
          sendHtml(response, preview);
          return;
        }
        if (pathname.startsWith(MOCK_PREFIX)) {
          const file = mockModuleFile(pathname.slice(MOCK_PREFIX.length));
          if (!file) {
            sendText(response, 404, "Not found");
            return;
          }
          try {
            const source = readFileSync(file);
            response.statusCode = 200;
            response.setHeader(
              "Content-Type",
              "text/javascript; charset=utf-8",
            );
            response.setHeader("Cache-Control", "no-store");
            response.end(source);
          } catch {
            sendText(response, 404, "Not found");
          }
          return;
        }
        next();
      });
    },
  };

  const buildPlugin: Plugin = {
    name: "lull:extension:build",
    apply: "build",
    config(userConfig) {
      const root = resolve(userConfig.root ?? process.cwd());
      const detected = ensureProject(root);
      return {
        root,
        base: userConfig.base ?? "./",
        build: buildConfigFor(detected, userConfig.build ?? {}),
        ...(detected.kind === "scene"
          ? {
              experimental: {
                ...userConfig.experimental,
                renderBuiltUrl: sceneRenderBuiltUrlWithFallback(
                  userConfig.experimental?.renderBuiltUrl,
                ),
              },
            }
          : {}),
      };
    },
    configResolved(config: ResolvedConfig) {
      resolvedConfig = config;
    },
    closeBundle() {
      const detected = project;
      const config = resolvedConfig;
      if (!detected || !config) return;
      const outDir = resolve(config.root, config.build.outDir);
      const entry =
        detected.kind === "game" ? detected.authority : detected.entry;
      if (!existsSync(join(outDir, entry))) {
        config.logger.warn(
          `[lull] 产物缺少入口 ${entry}，跳过清单复制与摘要计算（是否构建失败？）`,
        );
        return;
      }
      copyFileSync(
        join(config.root, detected.manifestFile),
        join(outDir, detected.manifestFile),
      );
      const integrity = writeIntegrity(outDir, detected.kind);
      config.logger.info(`\n[lull] ${detected.kind} 产物已生成：${outDir}`);
      config.logger.info(`[lull] ${detected.manifestFile} 已复制到产物根目录`);
      config.logger.info(
        `[lull] 完整性摘要（${detected.kind}）：${integrity.digest}`,
      );
    },
  };

  return [devPlugin, buildPlugin];
}
