/**
 * 模拟宿主入口（`/__lull__/mock/index.js`）。
 *
 * 预览页静态 HTML 只提供骨架（顶栏徽标、iframe 区、控制面板、日志区），
 * 这里读取注入的工程配置，按类型启动 widget / scene / game 三个模拟宿主。
 * 所有逻辑都在这个模块里，预览页本身没有内联脚本。
 */
import { parseMockConfig } from "./config.js";
import { runGameMock } from "./game.js";
import { runSceneMock } from "./scene.js";
import { el, LogPanel } from "./ui.js";
import { runWidgetMock } from "./widget.js";

function fatal(
  mounts: { stage: HTMLElement; controls: HTMLElement },
  error: unknown,
): void {
  const message =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  mounts.stage.replaceChildren(
    el("pre", "lull-muted", `模拟宿主启动失败：\n${message}`),
  );
  mounts.controls.replaceChildren(
    el("h2", undefined, "控制面板"),
    el("p", "lull-muted", "请检查 Vite 终端输出。"),
  );
  console.error("[lull-mock]", error);
}

function main(): void {
  const stage = document.getElementById("lull-stage");
  const controls = document.getElementById("lull-controls");
  const logLines = document.getElementById("lull-log-lines");
  if (!stage || !controls || !logLines) {
    throw new Error(
      "预览页 DOM 不完整：缺少 #lull-stage / #lull-controls / #lull-log-lines",
    );
  }
  const mounts = { stage, controls };
  try {
    const configElement = document.getElementById("lull-mock-config");
    const config = parseMockConfig(configElement?.textContent ?? null);
    const log = new LogPanel(logLines);
    document
      .getElementById("lull-clear-log")
      ?.addEventListener("click", () => log.clear());
    log.add(
      "host",
      `模拟宿主加载 ${config.kind}：${config.id} ${config.version}`,
      "info",
    );

    if (config.kind === "widget") {
      runWidgetMock(config, mounts, log);
    } else if (config.kind === "scene") {
      runSceneMock(config, mounts, log);
    } else {
      runGameMock(config, mounts, log);
    }
  } catch (error) {
    fatal(mounts, error);
  }
}

main();
