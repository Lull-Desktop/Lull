/**
 * Replica 入口：包内只读渲染器（可被宿主直接挂到壁纸/显示区）。
 *
 * 只消费宿主推送的快照、事件与生命周期消息，不提交状态、不发命令。
 * `connectLullGameRender()` 在浏览器预览、游戏未运行等场景返回 `null`，
 * 此时绘制静态回退画面，而不是报错。
 */
import type { GameSnapshot } from "@lull-ext/game-sdk";
import {
  connectLullGameRender,
  type LullGameRenderClient,
} from "@lull-ext/game-sdk/scene";

const MAX_WATER = 30;

type Plant = { id: string; x: number; growth: number };
type GardenState = { plants: Plant[]; water: number; elapsedMs: number };

/** 未连接宿主时展示的静态花园，保证页面在任何环境都有画面。 */
const FALLBACK_PLANTS: Plant[] = [
  { id: "fallback-1", x: 0.24, growth: 0.42 },
  { id: "fallback-2", x: 0.5, growth: 0.7 },
  { id: "fallback-3", x: 0.74, growth: 0.3 },
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function createInitialState(): GardenState {
  return { plants: [], water: 12, elapsedMs: 0 };
}

function adoptState(value: unknown): GardenState {
  const next = createInitialState();
  if (typeof value !== "object" || value === null) return next;
  const record = value as Record<string, unknown>;
  if (typeof record.water === "number" && Number.isFinite(record.water)) {
    next.water = clamp(record.water, 0, MAX_WATER);
  }
  if (
    typeof record.elapsedMs === "number" &&
    Number.isFinite(record.elapsedMs)
  ) {
    next.elapsedMs = Math.max(0, record.elapsedMs);
  }
  if (Array.isArray(record.plants)) {
    for (const item of record.plants) {
      if (typeof item !== "object" || item === null) continue;
      const plant = item as Record<string, unknown>;
      if (typeof plant.id !== "string") continue;
      next.plants.push({
        id: plant.id,
        x: clamp(typeof plant.x === "number" ? plant.x : 0.5, 0.05, 0.95),
        growth: clamp(
          typeof plant.growth === "number" ? plant.growth : 0,
          0,
          1,
        ),
      });
    }
  }
  return next;
}

const canvas = document.getElementById("stage");
const statusLine = document.getElementById("status");
const context2d =
  canvas instanceof HTMLCanvasElement ? canvas.getContext("2d") : null;

if (canvas instanceof HTMLCanvasElement && context2d) {
  start(canvas, context2d);
}

function start(
  canvasElement: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
): void {
  let client: LullGameRenderClient | null = null;
  let garden = createInitialState();
  let flash = 0;
  let viewWidth = 1;
  let viewHeight = 1;
  let frameHandle = 0;
  let statusText = "";

  const setStatus = (text: string): void => {
    if (text === statusText) return;
    statusText = text;
    if (statusLine) statusLine.textContent = text;
  };

  function resize(): void {
    const dpr = window.devicePixelRatio || 1;
    viewWidth = Math.max(1, canvasElement.clientWidth || window.innerWidth);
    viewHeight = Math.max(1, canvasElement.clientHeight || window.innerHeight);
    canvasElement.width = Math.round(viewWidth * dpr);
    canvasElement.height = Math.round(viewHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function drawPlant(
    baseY: number,
    plant: Plant,
    index: number,
    nowMs: number,
  ): void {
    const x = viewWidth * plant.x;
    const stem = 12 + plant.growth * viewHeight * 0.46;
    // 摇摆只影响画面相位，与权威状态无关。
    const sway = Math.sin(nowMs / 1400 + index) * 4;
    ctx.strokeStyle = "rgba(143, 216, 176, 0.9)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x, baseY);
    ctx.quadraticCurveTo(
      x + sway,
      baseY - stem * 0.6,
      x + sway * 1.4,
      baseY - stem,
    );
    ctx.stroke();
    ctx.fillStyle = "rgba(143, 216, 176, 0.78)";
    ctx.beginPath();
    ctx.arc(x + sway * 1.4, baseY - stem, 4 + plant.growth * 9, 0, Math.PI * 2);
    ctx.fill();
  }

  function draw(nowMs: number): void {
    const sky = ctx.createLinearGradient(0, 0, 0, viewHeight);
    sky.addColorStop(0, "#0d1f1a");
    sky.addColorStop(0.62, "#123027");
    sky.addColorStop(1, "#081411");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, viewWidth, viewHeight);

    const groundY = viewHeight * 0.82;
    ctx.fillStyle = "rgba(38, 74, 56, 0.5)";
    ctx.fillRect(0, groundY, viewWidth, viewHeight - groundY);

    const plants = client ? garden.plants : FALLBACK_PLANTS;
    plants.forEach((plant, index) => {
      drawPlant(groundY, plant, index, nowMs);
    });

    // 顶部横条 = 水量。
    ctx.fillStyle = "rgba(143, 216, 176, 0.18)";
    ctx.fillRect(0, 0, viewWidth, 4);
    ctx.fillStyle = "rgba(143, 216, 176, 0.85)";
    ctx.fillRect(0, 0, viewWidth * clamp(garden.water / MAX_WATER, 0, 1), 4);

    if (!client) {
      ctx.fillStyle = "rgba(207, 232, 223, 0.72)";
      ctx.font = "13px system-ui, sans-serif";
      ctx.fillText("花园预览 · 未连接宿主", 16, 28);
      ctx.fillStyle = "rgba(207, 232, 223, 0.45)";
      ctx.font = "11px system-ui, sans-serif";
      ctx.fillText("在 Lull 中运行游戏后显示实时画面", 16, 48);
    }

    if (flash > 0) {
      ctx.fillStyle = `rgba(143, 216, 176, ${flash * 0.16})`;
      ctx.fillRect(0, 0, viewWidth, viewHeight);
    }
  }

  function frame(nowMs: number): void {
    flash = Math.max(0, flash - 0.04);
    draw(nowMs);
    frameHandle = window.requestAnimationFrame(frame);
  }

  async function connect(): Promise<void> {
    const connected = await connectLullGameRender();
    if (!connected) {
      setStatus("未连接宿主 · 静态预览");
      return;
    }
    client = connected;
    connected.onSnapshot((snapshot: GameSnapshot) => {
      garden = adoptState(snapshot.state);
      setStatus(
        `revision r${snapshot.revision} · 植物 ${garden.plants.length} · 水 ${garden.water.toFixed(1)}`,
      );
    });
    connected.onEvent("*", (event) => {
      flash = 1;
      setStatus(`事件 ${event.type} · r${event.revision}`);
    });
    connected.onLifecycle((event) => {
      if (event.state === "stopped" || event.state === "failed") {
        setStatus("游戏已停止 · 静态预览");
      } else if (event.state === "suspended") {
        setStatus("游戏已挂起");
      } else if (event.state === "resumed") {
        setStatus(`已恢复 · r${event.revision}`);
      }
    });
    const snapshot = await connected.getSnapshot<unknown>();
    if (snapshot) garden = adoptState(snapshot.state);
    setStatus(
      `revision r${connected.context.revision} · 植物 ${garden.plants.length} · 水 ${garden.water.toFixed(1)}`,
    );
  }

  window.addEventListener("resize", resize);
  resize();
  frameHandle = window.requestAnimationFrame(frame);
  void connect().catch((error: unknown) => {
    setStatus(
      `渲染桥异常：${error instanceof Error ? error.message : String(error)}`,
    );
  });
  window.addEventListener(
    "pagehide",
    () => {
      if (frameHandle !== 0) window.cancelAnimationFrame(frameHandle);
      client?.destroy();
      client = null;
    },
    { once: true },
  );
}
