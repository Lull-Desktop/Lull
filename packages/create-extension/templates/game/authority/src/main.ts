/**
 * Authority 入口：游戏逻辑权威（隐藏窗口，不渲染画面）。
 *
 * 只做三件事：
 * 1. 接收宿主 tick，推进模拟（植物生长、水分蒸发）；
 * 2. 接收控制器命令（`seed.plant` / `water.plant`）并回传 `commandResult`；
 * 3. 把整份状态通过 `commitState` 提交回宿主（附带 `forest.changed` 事件）。
 *
 * 约定：模拟只由 tick 与命令驱动，不使用定时器 / `Math.random()` / `Date.now()`
 * 推进游戏时间；不读写任何浏览器存储。
 */
import type {
  GameCommand,
  GameCommitResult,
  GameEventDraft,
  GameLifecycleEvent,
  GameTick,
  LullGameClient,
} from "@lull-ext/game-sdk";
import { connectLullGame } from "@lull-ext/game-sdk";

const MAX_WATER = 30;
const SEED_COST = 2;
const WATER_GAIN = 4;
/** 每株植物从 0 长到 1 需要的时间。 */
const GROWTH_MS = 90_000;
/** 每毫秒自然蒸发的水量。 */
const DECAY_PER_MS = 1 / 20_000;
/** 离线结算上限：7 天。 */
const MAX_OFFLINE_MS = 7 * 24 * 60 * 60 * 1000;

type Plant = { id: string; x: number; growth: number };
type GardenState = { plants: Plant[]; water: number; elapsedMs: number };

let client: LullGameClient | null = null;
let garden = createInitialState();
let suspended = false;
let ticking = false;
/** 串行化提交：宿主按 revision 校验，同一时刻只允许一个在途提交。 */
let commitChain: Promise<unknown> = Promise.resolve();

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function createInitialState(): GardenState {
  return { plants: [], water: 12, elapsedMs: 0 };
}

/** 首份快照可能是 `{}`（新实例）：逐字段校验，缺省值兜底。 */
function adoptState(value: unknown): GardenState {
  const next = createInitialState();
  if (typeof value !== "object" || value === null) return next;
  const record = value as Record<string, unknown>;
  if (
    typeof record.elapsedMs === "number" &&
    Number.isFinite(record.elapsedMs)
  ) {
    next.elapsedMs = Math.max(0, record.elapsedMs);
  }
  if (typeof record.water === "number" && Number.isFinite(record.water)) {
    next.water = round(clamp(record.water, 0, MAX_WATER), 2);
  }
  if (Array.isArray(record.plants)) {
    for (const item of record.plants) {
      if (typeof item !== "object" || item === null) continue;
      const plant = item as Record<string, unknown>;
      if (typeof plant.id !== "string") continue;
      next.plants.push({
        id: plant.id,
        x: round(
          clamp(typeof plant.x === "number" ? plant.x : 0.5, 0.05, 0.95),
          3,
        ),
        growth: round(
          clamp(typeof plant.growth === "number" ? plant.growth : 0, 0, 1),
          4,
        ),
      });
    }
  }
  return next;
}

function advance(current: GardenState, deltaMs: number): GardenState {
  if (!(deltaMs > 0)) return current;
  return {
    plants: current.plants.map((plant) => ({
      ...plant,
      growth: round(Math.min(1, plant.growth + deltaMs / GROWTH_MS), 4),
    })),
    water: round(
      clamp(current.water - deltaMs * DECAY_PER_MS, 0, MAX_WATER),
      2,
    ),
    elapsedMs: round(current.elapsedMs + deltaMs, 0),
  };
}

function setStatus(text: string): void {
  const line = document.getElementById("status");
  if (line) line.textContent = text;
}

function reportFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  setStatus(`错误：${message}`);
  const active = client;
  if (!active) return;
  void active
    .reportError({ code: "authority.error", message })
    .catch(() => undefined);
}

/** 提交整份状态；并发调用按顺序排队，避免 revision 冲突。 */
function commit(events?: GameEventDraft[]): Promise<GameCommitResult | null> {
  const active = client;
  if (!active) return Promise.resolve(null);
  const update = {
    state: garden,
    simulationTimeMs: garden.elapsedMs,
    ...(events ? { events } : {}),
  };
  const run = commitChain.then(() => active.commitState(update));
  commitChain = run.catch(() => undefined);
  return run;
}

async function seedPlant(command: GameCommand): Promise<void> {
  const active = client;
  if (!active) return;
  if (garden.water < SEED_COST) {
    await active.commandResult({
      requestId: command.requestId,
      ok: false,
      error: "not-enough-water",
      revision: active.context.revision,
    });
    setStatus("水量不足，无法种植");
    return;
  }
  const plant: Plant = {
    id: `plant-${garden.plants.length + 1}`,
    x: round(0.12 + ((garden.plants.length * 0.137) % 0.76), 3),
    growth: 0,
  };
  garden = {
    ...garden,
    water: round(garden.water - SEED_COST, 2),
    plants: [...garden.plants, plant],
  };
  let result: GameCommitResult | null = null;
  try {
    result = await commit([
      {
        type: "forest.changed",
        payload: { reason: "seed.plant", plantId: plant.id },
      },
    ]);
  } catch (error) {
    reportFailure(error);
  }
  await active.commandResult({
    requestId: command.requestId,
    ok: result?.ok ?? false,
    result: result?.ok ? { plantId: plant.id } : undefined,
    error: result?.ok ? undefined : "state-commit-failed",
    revision: result?.revision ?? active.context.revision,
  });
  setStatus(
    `已种下 ${plant.id} · 植物 ${garden.plants.length} · 水 ${garden.water}`,
  );
}

async function waterPlants(command: GameCommand): Promise<void> {
  const active = client;
  if (!active) return;
  garden = {
    ...garden,
    water: round(clamp(garden.water + WATER_GAIN, 0, MAX_WATER), 2),
  };
  let result: GameCommitResult | null = null;
  try {
    result = await commit([
      { type: "forest.changed", payload: { reason: "water.plant" } },
    ]);
  } catch (error) {
    reportFailure(error);
  }
  await active.commandResult({
    requestId: command.requestId,
    ok: result?.ok ?? false,
    result: result?.ok ? { water: garden.water } : undefined,
    error: result?.ok ? undefined : "state-commit-failed",
    revision: result?.revision ?? active.context.revision,
  });
  setStatus(`已浇水 · 水 ${garden.water}`);
}

async function handleTick(tick: GameTick): Promise<void> {
  if (ticking || suspended) return;
  ticking = true;
  try {
    const before = garden;
    const next = advance(garden, tick.deltaMs);
    garden = next;
    const grew = next.plants.some(
      (plant, index) => plant.growth !== before.plants[index]?.growth,
    );
    const waterMoved = next.water !== before.water;
    if (!grew && !waterMoved) return;
    const events: GameEventDraft[] | undefined = grew
      ? [
          {
            type: "forest.changed",
            payload: { reason: "tick", plants: next.plants.length },
          },
        ]
      : undefined;
    const result = await commit(events);
    if (result) {
      setStatus(
        `revision r${result.revision} · 植物 ${next.plants.length} · 水 ${next.water}`,
      );
    }
  } catch (error) {
    await recover(error);
  } finally {
    ticking = false;
  }
}

/** 提交失败（通常是基准 revision 过期）时重新同步快照，避免连续失败。 */
async function recover(error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  setStatus(`提交失败，正在重新同步：${message}`);
  const active = client;
  if (!active) return;
  try {
    const snapshot = await active.getSnapshot<unknown>();
    garden = adoptState(snapshot?.state);
    setStatus(`已重新同步 · revision r${active.context.revision}`);
  } catch {
    setStatus(`提交失败：${message}`);
  }
}

async function handleLifecycle(event: GameLifecycleEvent): Promise<void> {
  if (event.state === "suspended") {
    suspended = true;
    setStatus("游戏已挂起");
    return;
  }
  if (event.state === "stopped" || event.state === "failed") {
    suspended = true;
    setStatus("游戏已停止");
    return;
  }
  suspended = false;
  const offlineMs = Math.min(event.offlineMs ?? 0, MAX_OFFLINE_MS);
  if (offlineMs <= 0) {
    setStatus("游戏运行中");
    return;
  }
  garden = advance(garden, offlineMs);
  const result = await commit([
    { type: "forest.changed", payload: { reason: "offline", offlineMs } },
  ]);
  setStatus(
    `离线结算 ${Math.round(offlineMs / 1000)} 秒 · 水 ${garden.water}` +
      (result ? ` · r${result.revision}` : ""),
  );
}

async function bootstrap(): Promise<void> {
  setStatus("正在连接宿主…");
  const active = await connectLullGame();
  client = active;
  const snapshot = await active.getSnapshot<unknown>();
  garden = adoptState(snapshot?.state);

  active.onTick((tick) => {
    void handleTick(tick);
  });
  active.onCommand("seed.plant", (command) => {
    void seedPlant(command).catch(reportFailure);
  });
  active.onCommand("water.plant", (command) => {
    void waterPlants(command).catch(reportFailure);
  });
  active.onLifecycle((event) => {
    void handleLifecycle(event).catch(reportFailure);
  });

  // reportReady 之后宿主才会进入 running 并开始发 tick / 命令。
  await active.reportReady();
  if (!snapshot || snapshot.revision === 0) {
    const result = await commit();
    if (result) setStatus(`初始状态已提交 · r${result.revision}`);
  }
  setStatus(
    `revision r${active.context.revision} · 植物 ${garden.plants.length} · 水 ${garden.water}`,
  );
}

void bootstrap().catch(reportFailure);
