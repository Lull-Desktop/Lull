/**
 * 包内控制器入口（`controllers/panel`）。
 *
 * 宿主用 `/game-controller` 壳加载本页，注入 `init`（含 context 与首份快照）。
 * 控制器只能读快照、发命令，不能写状态；游戏未运行时显示「游戏未运行」。
 */
import type { GameSnapshot } from "@lull-ext/game-sdk";
import {
  connectLullGameController,
  type LullGameControllerClient,
} from "@lull-ext/game-sdk/controller";

const SEED_COMMAND = "seed.plant";
const WATER_COMMAND = "water.plant";

function main(): void {
  const seedButton = document.getElementById("seed");
  const waterButton = document.getElementById("water");
  const statusLine = document.getElementById("status");
  const resultLine = document.getElementById("result");
  const revisionLine = document.getElementById("revision");
  if (
    !(seedButton instanceof HTMLButtonElement) ||
    !(waterButton instanceof HTMLButtonElement) ||
    !(statusLine instanceof HTMLParagraphElement) ||
    !(resultLine instanceof HTMLParagraphElement) ||
    !(revisionLine instanceof HTMLParagraphElement)
  ) {
    return;
  }

  let client: LullGameControllerClient | null = null;
  let busy = false;

  const setStatus = (text: string): void => {
    statusLine.textContent = text;
  };
  const setResult = (text: string): void => {
    resultLine.textContent = text;
  };
  const setRevision = (revision: number): void => {
    revisionLine.textContent = `revision r${revision}`;
  };
  const setButtons = (enabled: boolean): void => {
    seedButton.disabled = !enabled;
    waterButton.disabled = !enabled;
  };

  async function send(type: string): Promise<void> {
    const active = client;
    if (!active || busy) return;
    busy = true;
    setButtons(false);
    setResult(`发送 ${type}…`);
    try {
      const result = await active.command(type);
      if (result.ok) {
        setResult(`已完成 ${type}`);
      } else {
        setResult(`失败 ${type}：${result.error ?? "未知错误"}`);
      }
      setRevision(
        typeof result.revision === "number"
          ? result.revision
          : active.context.revision,
      );
      setButtons(true);
    } catch (error) {
      setResult(
        `失败 ${type}：${error instanceof Error ? error.message : String(error)}`,
      );
      setStatus("游戏未运行");
      client = null;
      setButtons(false);
    } finally {
      busy = false;
    }
  }

  seedButton.addEventListener("click", () => {
    void send(SEED_COMMAND);
  });
  waterButton.addEventListener("click", () => {
    void send(WATER_COMMAND);
  });

  async function connect(): Promise<void> {
    // 顶层页面（浏览器直接打开控制器页）没有宿主壳，直接提示未运行。
    if (window.parent === window) {
      setStatus("游戏未运行");
      setResult("请在 Lull 中启动游戏后打开控制器");
      setButtons(false);
      return;
    }
    setStatus("正在连接游戏…");
    setButtons(false);
    let active: LullGameControllerClient | null = null;
    try {
      active = await connectLullGameController();
    } catch (error) {
      setStatus("游戏未运行");
      setResult(
        `连接失败：${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    if (!active) return;
    client = active;
    setStatus("已连接游戏");
    setButtons(true);

    active.onSnapshot((snapshot: GameSnapshot) => {
      setRevision(snapshot.revision);
      setStatus(`已连接游戏 · r${snapshot.revision}`);
    });
    active.onLifecycle((event) => {
      if (event.state === "stopped" || event.state === "failed") {
        setStatus("游戏未运行");
        client = null;
        setButtons(false);
      } else if (event.state === "resumed") {
        setStatus("已连接游戏");
        setButtons(true);
      }
    });

    try {
      const snapshot = await active.getSnapshot<unknown>();
      setRevision(snapshot ? snapshot.revision : active.context.revision);
    } catch {
      setRevision(active.context.revision);
    }
    setButtons(client !== null);
  }

  void connect();
}

main();
