/**
 * 预览页的 DOM 工具与桥日志面板。
 *
 * 预览页的骨架（顶栏、iframe 区、控制面板、日志区）由插件生成的静态 HTML
 * 提供；这里只负责填充控制面板与日志，不注入任何内联逻辑到扩展页面。
 */

export type LogLevel = "log" | "info" | "warn" | "error";

const MAX_LOG_LINES = 400;

export class LogPanel {
  private readonly container: HTMLElement;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  add(source: string, message: string, level: LogLevel = "log"): void {
    const row = document.createElement("div");
    row.className = `lull-log-row lull-log-${level}`;
    const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    row.textContent = `${time} [${source}] ${message}`;
    this.container.append(row);
    while (this.container.childElementCount > MAX_LOG_LINES) {
      this.container.firstElementChild?.remove();
    }
    this.container.scrollTop = this.container.scrollHeight;
  }

  clear(): void {
    this.container.replaceChildren();
  }
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function clearNode(node: HTMLElement): void {
  node.replaceChildren();
}

export function button(
  label: string,
  onClick: () => void,
  primary = false,
): HTMLButtonElement {
  const node = el(
    "button",
    primary ? "lull-btn lull-btn-primary" : "lull-btn",
    label,
  );
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

export function sectionTitle(parent: HTMLElement, title: string): HTMLElement {
  const node = el("h3", undefined, title);
  parent.append(node);
  return node;
}

export function row(
  parent: HTMLElement,
  ...children: HTMLElement[]
): HTMLElement {
  const node = el("div", "lull-row");
  node.append(...children);
  parent.append(node);
  return node;
}

export function muted(parent: HTMLElement, text: string): HTMLElement {
  const node = el("p", "lull-muted", text);
  parent.append(node);
  return node;
}

/** 键值行；`value` 用 `textContent` 写入，避免清单内容被当成 HTML。 */
export function kv(
  parent: HTMLElement,
  label: string,
  value: string,
): HTMLElement {
  const node = el("div", "lull-kv");
  const key = el("span", undefined, `${label} `);
  const val = el("b", undefined, value);
  node.append(key, val);
  parent.append(node);
  return node;
}

/** 一组控件字段：标签 + 控件 + 可选提示。 */
export function field(
  parent: HTMLElement,
  label: string,
  control: HTMLElement,
  hint?: string,
): HTMLElement {
  const node = el("div", "lull-field");
  const labelNode = el("label");
  labelNode.append(el("span", undefined, label));
  if (hint) labelNode.append(el("span", "lull-muted", hint));
  labelNode.append(control);
  node.append(labelNode);
  parent.append(node);
  return node;
}

/** 数字/文本参数里的当前值展示。 */
export function valueOutput(parent: HTMLElement, text: string): HTMLElement {
  const node = el("output", "lull-value", text);
  parent.append(node);
  return node;
}

export function pre(parent: HTMLElement): HTMLElement {
  const node = el("pre", "lull-pre");
  parent.append(node);
  return node;
}
