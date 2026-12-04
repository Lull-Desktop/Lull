/**
 * widget 模拟宿主：在顶层页面里扮演 `widget-plugin-shell`。
 *
 * 扩展页面在 `sandbox="allow-scripts"` 的 iframe 里，只通过 postMessage 说话；
 * 这里完整实现宿主侧协议（`@lull-ext/widget-sdk` 的 protocol v1）：init / theme /
 * visibility / locale / viewport / response，以及状态 KV、窗口尺寸、窗口控制等
 * 方法。媒体与音频能力在纯浏览器里没有对应实现，返回明确错误。
 */
import type { MockWidgetConfig } from "./config.js";
import {
  clamp,
  createFrame,
  isRecord,
  type MockViewport,
  numberOr,
  post,
  randomHex,
  safeJson,
  stringOr,
  viewportOf,
  WIDGET_PROTOCOL,
} from "./shared.js";
import type { LogPanel } from "./ui.js";
import {
  button,
  clearNode,
  el,
  field,
  kv,
  muted,
  row,
  sectionTitle,
} from "./ui.js";

const HOST_API = 1;
/** 与宿主 `widget_state_set` 的单值上限一致：32 KiB。 */
const MAX_STATE_VALUE_BYTES = 32 * 1024;

interface ThemePreset {
  id: string;
  colors: {
    a: string;
    b: string;
    c: string;
    accentLight: string;
    accentDark: string;
    onAccentLight: string;
    onAccentDark: string;
  };
  tokens: Record<string, string>;
}

/** 前三套配色沿用宿主「主题流光」色值，第一套 id 固定为 `mock`。 */
const THEME_PRESETS: readonly ThemePreset[] = [
  {
    id: "mock",
    colors: {
      a: "#ffe0a0",
      b: "#8fe4ff",
      c: "#b8a4ff",
      accentLight: "#2f7c93",
      accentDark: "#8fe4ff",
      onAccentLight: "#ffffff",
      onAccentDark: "#062126",
    },
    tokens: {
      "--paper": "#f6f3ec",
      "--paper-warm": "#efe9db",
      "--paper-deep": "#e5ddcc",
      "--ink": "#2b2a26",
      "--ink-soft": "#5c574c",
      "--bamboo": "#2f7c93",
      "--bamboo-light": "#8fe4ff",
      "--flow-accent": "#2f7c93",
      "--font-body": '"Noto Sans SC", system-ui, sans-serif',
    },
  },
  {
    id: "mock-jade",
    colors: {
      a: "#e8ffb8",
      b: "#8df0c1",
      c: "#8fe4ff",
      accentLight: "#2f7d5b",
      accentDark: "#8df0c1",
      onAccentLight: "#ffffff",
      onAccentDark: "#062117",
    },
    tokens: {
      "--paper": "#f2f6ee",
      "--paper-warm": "#e8efe2",
      "--ink": "#22302a",
      "--bamboo": "#2f7d5b",
      "--flow-accent": "#2f7d5b",
    },
  },
  {
    id: "mock-amber",
    colors: {
      a: "#ffd179",
      b: "#ff9d63",
      c: "#ffe7c0",
      accentLight: "#986229",
      accentDark: "#ffd179",
      onAccentLight: "#ffffff",
      onAccentDark: "#2a1606",
    },
    tokens: {
      "--paper": "#f8f2e6",
      "--paper-warm": "#f1e6d2",
      "--ink": "#33291d",
      "--bamboo": "#986229",
      "--flow-accent": "#986229",
    },
  },
];

export interface WidgetMounts {
  stage: HTMLElement;
  controls: HTMLElement;
}

interface WidgetWindowSpec {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  resizable: boolean;
  transparent: boolean;
  chrome: "host" | "custom";
  fit: "none" | "content";
}

function readWindowSpec(manifest: Record<string, unknown>): WidgetWindowSpec {
  const windowDecl = isRecord(manifest.window) ? manifest.window : {};
  const width = Math.round(clamp(numberOr(windowDecl.width, 420), 320, 1600));
  const height = Math.round(clamp(numberOr(windowDecl.height, 360), 240, 1200));
  return {
    width,
    height,
    minWidth: Math.round(clamp(numberOr(windowDecl.minWidth, 320), 320, width)),
    minHeight: Math.round(
      clamp(numberOr(windowDecl.minHeight, 240), 240, height),
    ),
    resizable: false,
    transparent: windowDecl.transparent === true,
    chrome: windowDecl.chrome === "custom" ? "custom" : "host",
    fit: windowDecl.fit === "content" ? "content" : "none",
  };
}

function readCapabilities(manifest: Record<string, unknown>): string[] {
  const value = manifest.capabilities;
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function runWidgetMock(
  config: MockWidgetConfig,
  mounts: WidgetMounts,
  log: LogPanel,
): void {
  const spec = readWindowSpec(config.manifest);
  const capabilities = readCapabilities(config.manifest);
  const state = new Map<string, unknown>();
  const toolWindows = new Map<string, boolean>();

  const token = randomHex(16);
  let ready = false;
  let visible = true;
  let locale = "zh-CN";
  let themeIndex = 0;
  let currentWidth = spec.width;
  let currentHeight = spec.height;

  clearNode(mounts.stage);
  const windowEl = el("div", "lull-window");
  windowEl.style.width = `${currentWidth}px`;
  windowEl.style.height = `${currentHeight}px`;
  const bar = el("div", "lull-window-bar");
  bar.append(
    el("span", undefined, `widget · ${config.id} ${config.version}`),
    el("span", "lull-muted", config.entry),
  );
  const frame = createFrame(
    config.url,
    `Lull Widget · ${config.id}`,
    "lull-widget-frame",
  );
  frame.style.width = "100%";
  frame.style.flex = "1";
  frame.style.minHeight = "0";
  const overlay = el("div", "lull-window-overlay");
  overlay.hidden = true;
  overlay.append(el("p", undefined, "模拟宿主：窗口已关闭（close）"));
  overlay.append(
    button("重新打开", () => {
      overlay.hidden = true;
      windowEl.style.opacity = "1";
      log.add("widget", "reopen（模拟宿主重新显示窗口）", "info");
    }),
  );
  windowEl.append(bar, frame, overlay);
  mounts.stage.append(windowEl);

  function activeTheme(): ThemePreset {
    const preset = THEME_PRESETS[themeIndex];
    const fallback = THEME_PRESETS[0];
    if (preset) return preset;
    if (fallback) return fallback;
    throw new Error("模拟宿主主题预设为空");
  }

  function measure(): MockViewport {
    return viewportOf(frame, currentWidth, currentHeight);
  }

  function respond(
    id: number,
    ok: boolean,
    result?: unknown,
    error?: string,
  ): void {
    const message: Record<string, unknown> = {
      v: WIDGET_PROTOCOL,
      type: "response",
      id,
      ok,
      token,
    };
    if (result !== undefined) message.result = result;
    if (error !== undefined) message.error = error;
    post(frame.contentWindow, message);
  }

  function sendInit(): void {
    const viewport = measure();
    post(frame.contentWindow, {
      v: WIDGET_PROTOCOL,
      type: "init",
      protocol: WIDGET_PROTOCOL,
      hostApi: HOST_API,
      id: config.id,
      name: config.name,
      version: config.version,
      requested: capabilities,
      granted: capabilities,
      locale,
      minimizable: true,
      window: spec,
      theme: activeTheme(),
      viewport,
      token,
    });
    log.add(
      "host",
      `→ init（${viewport.width}×${viewport.height}@${viewport.dpr}x，token ${token.slice(0, 8)}…）`,
      "info",
    );
  }

  function sendViewport(): void {
    if (!ready) return;
    post(frame.contentWindow, {
      v: WIDGET_PROTOCOL,
      type: "viewport",
      viewport: measure(),
    });
  }

  function applySize(width: number, height: number): void {
    currentWidth = width;
    currentHeight = height;
    windowEl.style.width = `${width}px`;
    windowEl.style.height = `${height}px`;
  }

  function handleStateGet(id: number, params: Record<string, unknown>): void {
    const key = stringOr(params.key, "");
    respond(id, true, { value: state.has(key) ? state.get(key) : null });
  }

  function handleStateSet(id: number, params: Record<string, unknown>): void {
    const key = stringOr(params.key, "");
    if (key === "") {
      respond(id, false, undefined, "state.set 缺少 key");
      return;
    }
    const json = safeJson(params.value);
    if (json === null) {
      respond(id, false, undefined, "state.set 的值无法序列化为 JSON");
      return;
    }
    const bytes = new TextEncoder().encode(json).length;
    if (bytes > MAX_STATE_VALUE_BYTES) {
      respond(
        id,
        false,
        undefined,
        `state.set 的值 ${bytes} 字节，超过 32 KiB 上限`,
      );
      return;
    }
    state.set(key, JSON.parse(json) as unknown);
    updateStatus();
    respond(id, true, { saved: true });
  }

  function handleStateRemove(
    id: number,
    params: Record<string, unknown>,
  ): void {
    const key = stringOr(params.key, "");
    const removed = state.delete(key);
    updateStatus();
    respond(id, true, { removed });
  }

  function handleResize(id: number, params: Record<string, unknown>): void {
    const requestedWidth = numberOr(params.width, currentWidth);
    const requestedHeight = numberOr(params.height, currentHeight);
    const nextWidth = Math.round(
      clamp(requestedWidth, spec.minWidth, spec.width),
    );
    const nextHeight =
      spec.fit === "content"
        ? Math.round(clamp(requestedHeight, spec.minHeight, spec.height))
        : currentHeight;
    const applied = nextWidth !== currentWidth || nextHeight !== currentHeight;
    if (applied) applySize(nextWidth, nextHeight);
    requestAnimationFrame(() => {
      const viewport = measure();
      if (applied) sendViewport();
      respond(id, true, { ...viewport, applied });
    });
  }

  function handleWindowState(
    id: number,
    method: string,
    params: Record<string, unknown>,
  ): void {
    const kind = stringOr(params.kind, "library");
    switch (method) {
      case "window.open":
        toolWindows.set(kind, true);
        log.add("host", `window.open(${kind})（模拟）`, "info");
        respond(id, true, { opened: true });
        return;
      case "window.close":
        toolWindows.set(kind, false);
        log.add("host", `window.close(${kind})（模拟）`, "info");
        respond(id, true, { closed: true });
        return;
      case "window.isOpen":
        respond(id, true, { visible: toolWindows.get(kind) === true });
        return;
      default:
        respond(id, false, undefined, `不支持的桥方法：${method}`);
    }
  }

  function handleRequest(message: Record<string, unknown>): void {
    const id = message.id;
    if (typeof id !== "number" || message.token !== token) return;
    const method = stringOr(message.method, "");
    const params = isRecord(message.params) ? message.params : {};
    try {
      switch (method) {
        case "state.get":
          handleStateGet(id, params);
          return;
        case "state.set":
          handleStateSet(id, params);
          return;
        case "state.remove":
          handleStateRemove(id, params);
          return;
        case "audio.request":
          log.add("widget", "audio.request → mock host: not available", "warn");
          respond(id, false, undefined, "mock host: not available");
          return;
        case "media.call":
        case "media.connect":
        case "media.disconnect":
          log.add("widget", `${method} → mock host: not available`, "warn");
          respond(id, false, undefined, "mock host: not available");
          return;
        case "game.connect":
          respond(id, true, { context: null, replicaId: null });
          return;
        case "game.snapshot":
          respond(id, true, null);
          return;
        case "game.command":
          respond(id, true, null);
          return;
        case "game.disconnect":
          respond(id, true, { disconnected: true });
          return;
        case "resize.request":
          handleResize(id, params);
          return;
        case "window.startDrag":
          log.add("host", "window.startDrag（模拟）", "info");
          respond(id, true, { dragging: true });
          return;
        case "window.minimize":
          log.add("host", "window.minimize（模拟）", "info");
          respond(id, true, { minimized: true });
          return;
        case "window.setTransparent": {
          const transparent = params.transparent !== false;
          windowEl.style.background = transparent ? "transparent" : "#f6f3ec";
          respond(id, true, { transparent });
          return;
        }
        case "window.alignPlayer": {
          const width = Math.round(
            clamp(
              numberOr(params.width, currentWidth),
              spec.minWidth,
              spec.width,
            ),
          );
          applySize(width, currentHeight);
          requestAnimationFrame(() => {
            respond(id, true, { ...measure(), applied: true });
          });
          return;
        }
        case "window.open":
        case "window.close":
        case "window.isOpen":
          handleWindowState(id, method, params);
          return;
        case "close":
          overlay.hidden = false;
          windowEl.style.opacity = "0.35";
          log.add("host", "close（模拟宿主隐藏窗口）", "info");
          respond(id, true, { closed: true });
          return;
        case "log": {
          const level =
            params.level === "error"
              ? "error"
              : params.level === "warn"
                ? "warn"
                : "log";
          log.add(config.id, stringOr(params.message, ""), level);
          respond(id, true, { logged: true });
          return;
        }
        default:
          respond(id, false, undefined, `不支持的桥方法：${method}`);
      }
    } catch (error) {
      respond(id, false, undefined, errorMessage(error));
    }
  }

  frame.addEventListener("load", () => sendInit());
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => sendViewport());
    observer.observe(frame);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data: unknown = event.data;
    if (!isRecord(data) || data.v !== WIDGET_PROTOCOL) return;
    if (data.type === "ready") {
      ready = true;
      log.add("widget", "ready", "info");
      sendInit();
      return;
    }
    if (data.type === "request") handleRequest(data);
  });

  // ---- 控制面板 -----------------------------------------------------------
  clearNode(mounts.controls);
  mounts.controls.append(el("h2", undefined, "控制面板"));
  const info = el("div", "lull-kv");
  kv(info, "id", config.id);
  const readyLine = kv(info, "bridge", "等待 ready…");
  kv(info, "token", `${token.slice(0, 8)}…`);
  const stateLine = kv(info, "state", "0 个键");
  mounts.controls.append(info);

  sectionTitle(mounts.controls, "宿主事件");
  row(
    mounts.controls,
    button("切换主题预设", () => {
      themeIndex = (themeIndex + 1) % THEME_PRESETS.length;
      const theme = activeTheme();
      post(frame.contentWindow, { v: WIDGET_PROTOCOL, type: "theme", theme });
      log.add("host", `→ theme ${theme.id}`, "info");
    }),
    button("切换可见性", () => {
      visible = !visible;
      post(frame.contentWindow, {
        v: WIDGET_PROTOCOL,
        type: "visibility",
        visible,
      });
      windowEl.style.opacity = visible ? "1" : "0.4";
      log.add("host", `→ visibility ${String(visible)}`, "info");
    }),
  );
  row(
    mounts.controls,
    button("切换语言", () => {
      locale = locale === "zh-CN" ? "en-US" : "zh-CN";
      post(frame.contentWindow, { v: WIDGET_PROTOCOL, type: "locale", locale });
      log.add("host", `→ locale ${locale}`, "info");
    }),
  );

  sectionTitle(mounts.controls, "iframe");
  row(
    mounts.controls,
    button("重载 iframe", () => {
      ready = false;
      const url = new URL(frame.src, window.location.href);
      url.searchParams.set("__lull_reload", String(Date.now()));
      frame.src = url.toString();
      log.add("host", "reload iframe", "info");
    }),
    button("重置状态", () => {
      state.clear();
      updateStatus();
      log.add("host", "清空内存状态（下一次 state.get 返回 null）", "info");
    }),
  );

  sectionTitle(mounts.controls, "窗口");
  field(
    mounts.controls,
    "当前尺寸",
    el("output", "lull-value", `${currentWidth} × ${currentHeight}`),
  );
  muted(
    mounts.controls,
    `清单约束：宽 ${spec.minWidth}–${spec.width}，高 ${spec.minHeight}–${spec.height}，fit=${spec.fit}；扩展可用 resize.request 调整。`,
  );

  function updateStatus(): void {
    readyLine.textContent = "";
    readyLine.append(
      el("span", undefined, "bridge "),
      el("b", undefined, ready ? "ready（已握手）" : "等待 ready…"),
    );
    stateLine.textContent = "";
    stateLine.append(
      el("span", undefined, "state "),
      el("b", undefined, `${state.size} 个键`),
    );
  }

  updateStatus();
  log.add("host", `widget 模拟宿主已启动（entry ${config.entry}）`, "info");
}
