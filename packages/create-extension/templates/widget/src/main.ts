/**
 * Lull Widget 模板入口（原生 TypeScript，无框架）。
 *
 * - 通过 `@lull-ext/widget-sdk` 的 postMessage 桥连接宿主；
 * - 主题、视口、可见性、语言都由宿主下发，这里只做即时反映；
 * - 计数存宿主 KV（`getState` / `setState` / `removeState`），关窗重开仍在。
 *
 * 直接打开本页（不在宿主 iframe 里）时 SDK 抛 `not-embedded`，
 * 这里展示离线提示而不是白屏。
 */
import {
  connectLullWidget,
  type LullWidgetClient,
  LullWidgetError,
  type WidgetTheme,
} from "@lull-ext/widget-sdk";

const STATE_KEY = "count";

/** 查元素：缺失直接抛错，避免后续一堆 `?.` 掩盖模板问题。 */
function must<T extends Element>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`缺少元素：${selector}`);
  return node;
}

const els = {
  app: must<HTMLElement>("#app"),
  card: must<HTMLElement>("#card"),
  fallback: must<HTMLElement>("#fallback"),
  fallbackTitle: must<HTMLElement>("#fallback-title"),
  fallbackDetail: must<HTMLElement>("#fallback-detail"),
  pending: must<HTMLElement>("#pending"),
  status: must<HTMLElement>("#status"),
  count: must<HTMLOutputElement>("#count"),
  inc: must<HTMLButtonElement>("#inc"),
  reset: must<HTMLButtonElement>("#reset"),
  viewport: must<HTMLElement>("#meta-viewport"),
  visibility: must<HTMLElement>("#meta-visibility"),
  locale: must<HTMLElement>("#meta-locale"),
};

let client: LullWidgetClient | null = null;
let count = 0;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function setStatus(text: string): void {
  els.status.textContent = text;
}

function setCount(next: number): void {
  count = Number.isFinite(next) ? Math.max(0, Math.floor(next)) : 0;
  els.count.textContent = String(count);
}

/**
 * 宿主主题令牌直接写到 `<html>` 的 CSS 变量上：`tokens` 是宿主白名单变量
 * （`--paper`、`--ink` 等），`colors` 映射成本模板自己的 `--accent` 等别名。
 */
function applyTheme(theme: WidgetTheme | null): void {
  if (!theme) return;
  const root = document.documentElement;
  root.dataset.theme = theme.id || "custom";
  for (const [name, value] of Object.entries(theme.tokens ?? {})) {
    if (name.startsWith("--")) root.style.setProperty(name, value);
  }
  const { colors } = theme;
  root.style.setProperty("--accent", colors.accentLight);
  root.style.setProperty("--accent-strong", colors.accentDark);
  root.style.setProperty("--flow-a", colors.a);
  root.style.setProperty("--flow-b", colors.b);
  root.style.setProperty("--flow-c", colors.c);
  root.style.setProperty("--on-accent", colors.onAccentLight);
}

async function persist(): Promise<void> {
  if (!client) return;
  try {
    await client.setState(STATE_KEY, count);
    setStatus("已连接");
  } catch (error) {
    setStatus(`已连接 · 状态保存失败：${messageOf(error)}`);
  }
}

async function increment(): Promise<void> {
  setCount(count + 1);
  await persist();
}

async function resetCount(): Promise<void> {
  setCount(0);
  if (!client) return;
  try {
    await client.removeState(STATE_KEY);
    setStatus("已连接");
  } catch (error) {
    setStatus(`已连接 · 状态清除失败：${messageOf(error)}`);
  }
}

function bindEvents(): void {
  els.inc.addEventListener("click", () => {
    void increment();
  });
  els.reset.addEventListener("click", () => {
    void resetCount();
  });
  window.addEventListener("keydown", (event) => {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      void increment();
    } else if (event.key === "r" || event.key === "R" || event.key === "0") {
      event.preventDefault();
      void resetCount();
    }
  });
}

function showFallback(error: unknown): void {
  const notEmbedded =
    error instanceof LullWidgetError && error.code === "not-embedded";
  els.pending.hidden = true;
  els.card.hidden = true;
  els.fallback.hidden = false;
  els.app.dataset.state = notEmbedded ? "offline" : "error";
  els.fallbackTitle.textContent = notEmbedded
    ? "未在宿主中运行"
    : "连接 Lull 宿主失败";
  if (!notEmbedded) els.fallbackDetail.textContent = messageOf(error);
}

async function main(): Promise<void> {
  const lull = await connectLullWidget();
  client = lull;
  applyTheme(lull.theme);

  lull.onTheme(applyTheme);
  lull.onViewport((viewport) => {
    els.viewport.textContent = `${viewport.width}×${viewport.height} @${viewport.dpr}x`;
  });
  lull.onVisibility((visible) => {
    els.app.dataset.visible = String(visible);
    els.visibility.textContent = visible ? "可见" : "已隐藏";
  });
  lull.onLocale((locale) => {
    document.documentElement.lang = locale;
    els.locale.textContent = locale;
  });

  let stored: number | null = null;
  try {
    stored = await lull.getState<number | null>(STATE_KEY, null);
  } catch (error) {
    setStatus(`已连接 · 状态读取失败：${messageOf(error)}`);
  }
  setCount(stored ?? 0);

  els.pending.hidden = true;
  els.card.hidden = false;
  els.app.dataset.state = "ready";
  if (els.status.textContent === "正在连接…") setStatus("已连接");
  bindEvents();
  lull.log(`widget ${lull.id} 已连接（hostApi ${lull.hostApi}）`);
}

void main().catch(showFallback);
