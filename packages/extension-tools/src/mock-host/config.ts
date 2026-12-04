/**
 * Vite 插件与浏览器模拟宿主共用的预览配置。
 *
 * 这层是纯数据：Node 侧的 `../vite.ts` 负责探测工程并构造配置，浏览器侧的
 * `index.ts` 只负责解析与渲染。两边共用同一份类型，避免字段漂移。
 *
 * 配置通过预览页里的 `<script type="application/json" id="lull-mock-config">`
 * 注入；`encodeMockConfig` 负责把 `</script>` 之类的字符转义成 JSON 转义序列。
 */
import type { ExtensionType } from "../types.js";

/** 一个入口（authority / replica / controller）在开发服务器上的位置。 */
export interface MockEntry {
  /** 角色名或控制器 id。 */
  id: string;
  label: string;
  /** 包内相对入口，如 `controllers/pad/index.html`。 */
  entry: string;
  /** 开发服务器上的绝对路径，如 `/controllers/pad/index.html`。 */
  url: string;
}

interface MockConfigBase {
  id: string;
  name: string;
  version: string;
  hostApi: number;
  /** 原始清单（已解析的 JSON 对象），模拟宿主据此生成 init 上下文。 */
  manifest: Record<string, unknown>;
}

export interface MockWidgetConfig extends MockConfigBase {
  kind: "widget";
  entry: string;
  url: string;
}

export interface MockSceneConfig extends MockConfigBase {
  kind: "scene";
  entry: string;
  url: string;
  /** 场景入口目录（`scenes/<slug>`），构建时资产必须落在这个目录内。 */
  slug: string;
}

export interface MockGameConfig extends MockConfigBase {
  kind: "game";
  authority: MockEntry;
  replica: MockEntry | null;
  controllers: MockEntry[];
}

export type MockConfig = MockWidgetConfig | MockSceneConfig | MockGameConfig;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 序列化为可安全内嵌进 `<script type="application/json">` 的文本。 */
export function encodeMockConfig(config: MockConfig): string {
  return JSON.stringify(config)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const KINDS: readonly ExtensionType[] = ["widget", "scene", "game"];

/** 解析预览页里注入的配置；坏数据直接抛错，让页面显示可诊断的提示。 */
export function parseMockConfig(text: string | null | undefined): MockConfig {
  if (typeof text !== "string" || text.trim() === "") {
    throw new Error("预览页缺少 #lull-mock-config 配置");
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(
      `解析 #lull-mock-config 失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(value)) throw new Error("#lull-mock-config 必须是 JSON 对象");
  const kind = value.kind;
  if (typeof kind !== "string" || !KINDS.includes(kind as ExtensionType)) {
    throw new Error(`#lull-mock-config.kind 非法：${String(kind)}`);
  }
  if (typeof value.id !== "string" || value.id === "") {
    throw new Error("#lull-mock-config.id 缺失");
  }
  if (!isRecord(value.manifest)) {
    throw new Error("#lull-mock-config.manifest 必须是对象");
  }
  return value as unknown as MockConfig;
}
