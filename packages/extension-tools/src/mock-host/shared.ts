/**
 * 模拟宿主的浏览器侧公共工具：类型守卫、postMessage、随机 id、尺寸测量。
 *
 * 纯浏览器模块：不读写文件、不依赖 Node 与 SDK，保证能被 Vite 开发服务器
 * 以原生 ESM 直接送给 iframe 之外的顶层页面。
 */

/** 与 `@lull-ext/widget-sdk` 的 `WIDGET_PROTOCOL` 一致。 */
export const WIDGET_PROTOCOL = 1;
/** 与 `@lull-ext/scene-sdk` 的 `SCENE_PROTOCOL` 一致。 */
export const SCENE_PROTOCOL = 1;
/** 与 `@lull-ext/game-sdk` 的 `GAME_PROTOCOL` 一致。 */
export const GAME_PROTOCOL = 1;

export interface MockViewport {
  width: number;
  height: number;
  dpr: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function clamp(value: number, min: number, max: number): number {
  if (min > max) return min;
  return Math.min(max, Math.max(min, value));
}

/** 十六进制随机 id；`crypto.getRandomValues` 不可用时回落到 Math.random。 */
export function randomHex(bytes = 16): string {
  const data = new Uint8Array(bytes);
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    crypto.getRandomValues(data);
  } else {
    for (let index = 0; index < data.length; index += 1) {
      data[index] = Math.floor(Math.random() * 256);
    }
  }
  let out = "";
  for (const byte of data) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** 向 iframe 定向 postMessage；窗口已销毁时静默忽略。 */
export function post(
  target: Window | null | undefined,
  message: unknown,
): void {
  if (!target) return;
  try {
    target.postMessage(message, "*");
  } catch {
    // iframe 正在卸载时 postMessage 可能抛错；模拟宿主不需要因此中断。
  }
}

/** 量取 iframe 的 CSS 像素尺寸；不可见时回落到清单里的默认尺寸。 */
export function viewportOf(
  frame: HTMLIFrameElement | null,
  fallbackWidth = 1280,
  fallbackHeight = 720,
): MockViewport {
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  if (!frame) return { width: fallbackWidth, height: fallbackHeight, dpr };
  const width = Math.round(frame.getBoundingClientRect().width);
  const height = Math.round(frame.getBoundingClientRect().height);
  return {
    width: width > 0 ? width : fallbackWidth,
    height: height > 0 ? height : fallbackHeight,
    dpr,
  };
}

/** JSON 序列化；函数 / 循环引用等不可序列化值返回 null。 */
export function safeJson(value: unknown): string | null {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}

/** 近似字节数（UTF-8），用于模拟宿主的状态/事件大小限制。 */
export function byteLength(value: unknown): number {
  const text = safeJson(value);
  if (text === null) return Number.POSITIVE_INFINITY;
  return new TextEncoder().encode(text).length;
}

/** 展示用 JSON；不可序列化时回退为 String()。 */
export function formatJson(value: unknown): string {
  const text = safeJson(value);
  if (text === null) return String(value);
  try {
    return JSON.stringify(value, null, 2) ?? text;
  } catch {
    return text;
  }
}

/** 读取 iframe 内容窗口；`contentWindow` 可能为 null。 */
export function windowOf(frame: HTMLIFrameElement | null): Window | null {
  return frame ? frame.contentWindow : null;
}

/** 给 iframe 加时间戳参数强制重载（保留原始 URL 的查询参数）。 */
export function reloadFrame(frame: HTMLIFrameElement): void {
  const url = new URL(frame.src, window.location.href);
  url.searchParams.set("__lull_reload", String(Date.now()));
  frame.src = url.toString();
}

/** 创建项目 iframe：与宿主壳一致，使用 `sandbox="allow-scripts"` 的不透明源。 */
export function createFrame(
  url: string,
  title: string,
  className?: string,
): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.src = url;
  frame.title = title;
  frame.className = className ?? "";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("allow", "autoplay");
  frame.setAttribute("referrerpolicy", "no-referrer");
  return frame;
}
