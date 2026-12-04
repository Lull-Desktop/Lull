/**
 * game 模拟宿主：在顶层页面里同时扮演 authority / replica / controller 三个宿主壳。
 *
 * 协议来源：`@lull-ext/game-sdk` 的 protocol v1（authority、replica、controller 三套
 * 方法表）。这里维护一份纯内存的游戏实例（gameId / instanceId / authorityId /
 * revision / simulationTimeMs / state / events / renderState），并用 iframe 的
 * 入口 URL 把窗口映射到角色：
 *
 * - authority：收到 `ready` 后下发 init + 空快照，按 `runtime.tickMs` 推 tick；
 *   `state.commit` 校验 authorityEpoch / baseRevision 后推进 revision 并广播。
 * - replica：收到 `game.ready` 后下发 `game.init`（含 render 几何与当前快照），
 *   支持 `game.requestSnapshot`、`game.reportError`、`game.detach`。
 * - controller：收到 `ready` 后下发 init（role=controller），把 `command.send`
 *   转成 authority 的 `command`，用 `command.result` 回包（8s 超时）。
 *
 * 纯内存仿真：没有 Tauri、没有媒体库、没有文件系统。
 */
import type { MockEntry, MockGameConfig } from "./config.js";
import {
  byteLength,
  clamp,
  createFrame,
  formatJson,
  GAME_PROTOCOL,
  isRecord,
  numberOr,
  post,
  randomHex,
  stringOr,
  viewportOf,
} from "./shared.js";
import type { LogPanel } from "./ui.js";
import {
  button,
  clearNode,
  el,
  kv,
  muted,
  pre,
  row,
  sectionTitle,
} from "./ui.js";

const GAME_HOST_API = 1;
const COMMAND_TIMEOUT_MS = 8000;

interface GameLimits {
  maxStateBytes: number;
  maxEventBytes: number;
  maxEventsPerCommit: number;
  maxRenderStateBytes: number;
  maxReplicas: number;
  tickMs: number;
}

interface GameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface GameRenderContext {
  protocol: 1;
  displayId: string;
  mode: "mirror" | "span";
  canvas: GameRect;
  view: GameRect;
  viewport: { width: number; height: number; dpr: number };
}

interface GameContext {
  protocol: 1;
  hostApi: number;
  role: "authority" | "replica" | "controller";
  gameId: string;
  instanceId: string;
  authorityId: string;
  authorityEpoch: number;
  revision: number;
  simulationTimeMs: number;
  render?: GameRenderContext | null;
  controllerId?: string | null;
  limits: GameLimits;
  locale: string;
}

interface GameSnapshot {
  protocol: 1;
  gameId: string;
  instanceId: string;
  revision: number;
  authorityEpoch: number;
  simulationTimeMs: number;
  state: unknown;
}

interface GameEvent {
  protocol: 1;
  gameId: string;
  instanceId: string;
  eventId: string;
  revision: number;
  authorityEpoch: number;
  type: string;
  payload: unknown;
  simulationTimeMs: number;
}

interface GameRenderState {
  protocol: 1;
  gameId: string;
  instanceId: string;
  revision: number;
  authorityEpoch: number;
  state: unknown;
  publishedAt: number;
}

interface GameCommandResult {
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  revision?: number;
}

interface PendingCommand {
  frame: HTMLIFrameElement | null;
  messageId: number | null;
  timer: number;
}

interface EventDraft {
  type: string;
  payload: unknown;
}

export interface GameMounts {
  stage: HTMLElement;
  controls: HTMLElement;
}

function readLimits(manifest: Record<string, unknown>): GameLimits {
  const runtime = isRecord(manifest.runtime) ? manifest.runtime : {};
  const stateDecl = isRecord(manifest.state) ? manifest.state : {};
  return {
    maxStateBytes: Math.max(
      1,
      Math.round(numberOr(stateDecl.maxSizeBytes, 1_048_576)),
    ),
    maxEventBytes: 16_384,
    maxEventsPerCommit: 32,
    maxRenderStateBytes: 65_536,
    maxReplicas: Math.round(clamp(numberOr(runtime.maxReplicas, 8), 1, 16)),
    tickMs: Math.round(clamp(numberOr(runtime.tickMs, 1000), 200, 60_000)),
  };
}

function readCommandKeys(manifest: Record<string, unknown>): string[] {
  const commands = manifest.commands;
  if (!isRecord(commands)) return [];
  return Object.keys(commands).filter((key) => key !== "");
}

function readEventDrafts(value: unknown): EventDraft[] {
  if (!Array.isArray(value)) return [];
  const drafts: EventDraft[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const type = stringOr(item.type, "");
    if (type === "") continue;
    drafts.push({
      type,
      payload: item.payload === undefined ? null : item.payload,
    });
  }
  return drafts;
}

function readControllerHeight(
  manifest: Record<string, unknown>,
  controllerId: string,
): number {
  const controllers = manifest.controllers;
  if (!Array.isArray(controllers)) return 320;
  for (const item of controllers) {
    if (!isRecord(item) || item.id !== controllerId) continue;
    const windowDecl = isRecord(item.window) ? item.window : {};
    return Math.round(clamp(numberOr(windowDecl.height, 320), 200, 640));
  }
  return 320;
}

export function runGameMock(
  config: MockGameConfig,
  mounts: GameMounts,
  log: LogPanel,
): void {
  const manifest = config.manifest;
  const limits = readLimits(manifest);
  const commandKeys = readCommandKeys(manifest);

  const gameId = config.id;
  const instanceId = randomHex(16);
  const authorityId = randomHex(16);
  const authorityEpoch = 1;

  let revision = 0;
  let simulationTimeMs = 0;
  let state: unknown = {};
  let lastEvent: GameEvent | null = null;
  let lastCommandResult: GameCommandResult | null = null;
  let eventSequence = 0;
  let authorityReady = false;
  let paused = false;
  let lastTickWall = Date.now();

  let authorityFrame: HTMLIFrameElement | null = null;
  let replicaFrame: HTMLIFrameElement | null = null;
  const controllerFrames = new Map<string, HTMLIFrameElement>();
  const pendingCommands = new Map<string, PendingCommand>();

  // ---- iframe 舞台 --------------------------------------------------------
  clearNode(mounts.stage);
  mounts.stage.classList.add("lull-stage-game");
  const stageGrid = el("div", "lull-game-stage");
  const replicaSlot = el("div", "lull-game-replica");
  const replicaLabel = el("div", "lull-slot-label");
  replicaLabel.append(
    el(
      "span",
      undefined,
      config.replica
        ? `replica · ${config.replica.entry}`
        : "replica（清单未声明 entry.replica）",
    ),
    el("span", "lull-muted", "game.* bridge"),
  );
  replicaSlot.append(replicaLabel);
  if (config.replica) {
    replicaFrame = createFrame(
      config.replica.url,
      `Lull Game Replica · ${gameId}`,
    );
    replicaFrame.style.width = "100%";
    replicaFrame.style.height = "100%";
    replicaSlot.append(replicaFrame);
  } else {
    muted(
      replicaSlot,
      "该游戏包没有 replica 入口；仍然可以在下方控制面板观察权威状态。",
    );
  }

  const side = el("div", "lull-game-side");
  const authoritySlot = el("div", "lull-game-slot");
  const authorityLabel = el("div", "lull-slot-label");
  authorityLabel.append(
    el("span", undefined, `authority · ${config.authority.entry}`),
    el("span", "lull-muted", "隐藏窗口"),
  );
  authoritySlot.append(authorityLabel);
  authorityFrame = createFrame(
    config.authority.url,
    `Lull Game Authority · ${gameId}`,
  );
  authorityFrame.style.height = "150px";
  authoritySlot.append(authorityFrame);
  side.append(authoritySlot);

  const controllerEntries: MockEntry[] = config.controllers;
  if (controllerEntries.length === 0) {
    const note = el("div", "lull-game-slot");
    muted(
      note,
      "清单未声明带 entry 的控制器页面（widgetId 控制器由宿主另行承载）。",
    );
    side.append(note);
  }
  for (const controller of controllerEntries) {
    const slot = el("div", "lull-game-slot");
    const label = el("div", "lull-slot-label");
    label.append(
      el("span", undefined, `controller · ${controller.id}`),
      el("span", "lull-muted", controller.entry),
    );
    const controllerFrame = createFrame(
      controller.url,
      `Lull Game Controller · ${controller.id}`,
    );
    controllerFrame.style.height = `${readControllerHeight(manifest, controller.id)}px`;
    controllerFrame.style.width = "100%";
    slot.append(label, controllerFrame);
    controllerFrames.set(controller.id, controllerFrame);
    side.append(slot);
  }
  stageGrid.append(replicaSlot, side);
  mounts.stage.append(stageGrid);

  // ---- 实例与消息 ---------------------------------------------------------
  function snapshot(): GameSnapshot {
    return {
      protocol: GAME_PROTOCOL,
      gameId,
      instanceId,
      revision,
      authorityEpoch,
      simulationTimeMs,
      state,
    };
  }

  function limitsFor(): GameLimits {
    return { ...limits };
  }

  function authorityContext(): GameContext {
    return {
      protocol: GAME_PROTOCOL,
      hostApi: GAME_HOST_API,
      role: "authority",
      gameId,
      instanceId,
      authorityId,
      authorityEpoch,
      revision,
      simulationTimeMs,
      limits: limitsFor(),
      locale: "zh-CN",
    };
  }

  function renderContextFor(
    frame: HTMLIFrameElement | null,
  ): GameRenderContext {
    const size = viewportOf(frame, 1280, 720);
    const rect: GameRect = { x: 0, y: 0, w: size.width, h: size.height };
    return {
      protocol: GAME_PROTOCOL,
      displayId: "mock-display",
      mode: "mirror",
      canvas: { ...rect },
      view: { ...rect },
      viewport: { width: size.width, height: size.height, dpr: size.dpr },
    };
  }

  function replicaContext(): GameContext {
    return {
      protocol: GAME_PROTOCOL,
      hostApi: GAME_HOST_API,
      role: "replica",
      gameId,
      instanceId,
      authorityId,
      authorityEpoch,
      revision,
      simulationTimeMs,
      render: renderContextFor(replicaFrame),
      limits: limitsFor(),
      locale: "zh-CN",
    };
  }

  function controllerContext(controllerId: string): GameContext {
    return {
      protocol: GAME_PROTOCOL,
      hostApi: GAME_HOST_API,
      role: "controller",
      gameId,
      instanceId,
      authorityId,
      authorityEpoch,
      revision,
      simulationTimeMs,
      controllerId,
      limits: limitsFor(),
      locale: "zh-CN",
    };
  }

  function sendAuthorityInit(): void {
    if (!authorityFrame) return;
    post(authorityFrame.contentWindow, {
      v: GAME_PROTOCOL,
      type: "init",
      context: authorityContext(),
      snapshot: snapshot(),
    });
    log.add(
      "host",
      `→ authority init（epoch ${authorityEpoch}，revision ${revision}）`,
      "info",
    );
  }

  function sendReplicaInit(): void {
    if (!replicaFrame) return;
    post(replicaFrame.contentWindow, {
      v: GAME_PROTOCOL,
      type: "game.init",
      context: replicaContext(),
      snapshot: snapshot(),
    });
    log.add("host", "→ replica game.init（render 几何 + 当前快照）", "info");
  }

  function sendControllerInit(
    controllerId: string,
    frame: HTMLIFrameElement,
  ): void {
    post(frame.contentWindow, {
      v: GAME_PROTOCOL,
      type: "init",
      context: controllerContext(controllerId),
      snapshot: snapshot(),
    });
    log.add("host", `→ controller init（${controllerId}）`, "info");
  }

  function respondAuthority(id: number, ok: boolean, result?: unknown): void {
    if (!authorityFrame) return;
    const message: Record<string, unknown> = {
      v: GAME_PROTOCOL,
      type: "response",
      id,
      ok,
    };
    if (result !== undefined) message.result = result;
    post(authorityFrame.contentWindow, message);
  }

  function respondAuthorityError(
    id: number,
    code: string,
    message: string,
  ): void {
    if (!authorityFrame) return;
    post(authorityFrame.contentWindow, {
      v: GAME_PROTOCOL,
      type: "response",
      id,
      ok: false,
      error: { code, message },
    });
  }

  function respondFrame(
    frame: HTMLIFrameElement,
    id: number,
    ok: boolean,
    result?: unknown,
    error?: { code: string; message: string },
  ): void {
    const message: Record<string, unknown> = {
      v: GAME_PROTOCOL,
      type: "response",
      id,
      ok,
    };
    if (result !== undefined) message.result = result;
    if (error) message.error = error;
    post(frame.contentWindow, message);
  }

  function broadcastSnapshot(): void {
    const next = snapshot();
    if (replicaFrame) {
      post(replicaFrame.contentWindow, {
        v: GAME_PROTOCOL,
        type: "game.snapshot",
        snapshot: next,
      });
    }
    for (const frame of controllerFrames.values()) {
      post(frame.contentWindow, {
        v: GAME_PROTOCOL,
        type: "snapshot",
        snapshot: next,
      });
    }
  }

  function broadcastEvent(event: GameEvent): void {
    lastEvent = event;
    if (replicaFrame) {
      post(replicaFrame.contentWindow, {
        v: GAME_PROTOCOL,
        type: "game.event",
        event,
      });
    }
    for (const frame of controllerFrames.values()) {
      post(frame.contentWindow, { v: GAME_PROTOCOL, type: "event", event });
    }
  }

  function appendEvents(drafts: EventDraft[], atRevision: number): number {
    const accepted = drafts.slice(0, limits.maxEventsPerCommit);
    let delivered = 0;
    for (const draft of accepted) {
      const event: GameEvent = {
        protocol: GAME_PROTOCOL,
        gameId,
        instanceId,
        eventId: `${instanceId}:${atRevision}:${eventSequence}`,
        revision: atRevision,
        authorityEpoch,
        type: draft.type,
        payload: draft.payload,
        simulationTimeMs,
      };
      eventSequence += 1;
      if (byteLength(draft.payload) > limits.maxEventBytes) {
        log.add(
          "host",
          `事件 ${draft.type} 超过 maxEventBytes，已丢弃`,
          "warn",
        );
        continue;
      }
      broadcastEvent(event);
      delivered += 1;
    }
    return delivered;
  }

  function publishRenderState(renderState: unknown, atRevision: number): void {
    const bytes = byteLength(renderState);
    if (bytes > limits.maxRenderStateBytes) {
      log.add(
        "host",
        `renderState ${bytes} B 超过上限 ${limits.maxRenderStateBytes} B，已丢弃`,
        "warn",
      );
      return;
    }
    const renderStateMessage: GameRenderState = {
      protocol: GAME_PROTOCOL,
      gameId,
      instanceId,
      revision: atRevision,
      authorityEpoch,
      state: renderState,
      publishedAt: Date.now(),
    };
    if (replicaFrame) {
      post(replicaFrame.contentWindow, {
        v: GAME_PROTOCOL,
        type: "game.render",
        renderState: renderStateMessage,
      });
    }
  }

  function sendCommand(
    requestId: string,
    type: string,
    payload: unknown,
    expectedRevision?: number,
  ): boolean {
    if (!authorityFrame || !authorityReady) return false;
    const command: Record<string, unknown> = {
      protocol: GAME_PROTOCOL,
      requestId,
      type,
      payload: payload === undefined ? null : payload,
    };
    if (typeof expectedRevision === "number")
      command.expectedRevision = expectedRevision;
    post(authorityFrame.contentWindow, {
      v: GAME_PROTOCOL,
      type: "command",
      command,
    });
    return true;
  }

  function settleCommand(
    requestId: string,
    result: GameCommandResult,
    pending: PendingCommand | undefined,
  ): void {
    lastCommandResult = result;
    if (pending) {
      window.clearTimeout(pending.timer);
      pendingCommands.delete(requestId);
      if (pending.frame && pending.messageId !== null) {
        respondFrame(pending.frame, pending.messageId, true, result);
      }
    }
    updateStatus();
    const detail = result.ok ? "ok" : `error=${result.error ?? "unknown"}`;
    log.add(
      "authority",
      `command.result ${requestId} → ${detail}`,
      result.ok ? "info" : "warn",
    );
  }

  function handleCommit(id: number, params: Record<string, unknown>): void {
    const epoch = numberOr(params.authorityEpoch, Number.NaN);
    const baseRevision = numberOr(params.baseRevision, Number.NaN);
    if (epoch !== authorityEpoch) {
      respondAuthorityError(
        id,
        "revision-mismatch",
        `authorityEpoch 不匹配：当前 ${authorityEpoch}，提交 ${epoch}`,
      );
      return;
    }
    if (baseRevision !== revision) {
      respondAuthorityError(
        id,
        "revision-mismatch",
        `baseRevision 不匹配：当前 ${revision}，提交 ${baseRevision}`,
      );
      return;
    }
    if (params.state === undefined) {
      respondAuthorityError(id, "invalid-state", "state.commit 缺少 state");
      return;
    }
    const stateBytes = byteLength(params.state);
    if (stateBytes > limits.maxStateBytes) {
      respondAuthorityError(
        id,
        "state-too-large",
        `state ${stateBytes} B 超过上限 ${limits.maxStateBytes} B`,
      );
      return;
    }
    revision += 1;
    state = params.state;
    simulationTimeMs = Math.max(
      simulationTimeMs,
      numberOr(params.simulationTimeMs, simulationTimeMs),
    );
    appendEvents(readEventDrafts(params.events), revision);
    if (params.renderState !== undefined)
      publishRenderState(params.renderState, revision);
    broadcastSnapshot();
    respondAuthority(id, true, { ok: true, revision });
    updateStatus();
    log.add(
      "authority",
      `state.commit → r${revision}（${stateBytes} B）`,
      "info",
    );
  }

  function handleEventPublish(
    id: number,
    params: Record<string, unknown>,
  ): void {
    const accepted = appendEvents(readEventDrafts(params.events), revision);
    respondAuthority(id, true, { accepted });
    updateStatus();
  }

  function handleRenderPublish(
    id: number,
    params: Record<string, unknown>,
  ): void {
    const atRevision = Math.max(
      revision,
      Math.round(numberOr(params.revision, revision)),
    );
    publishRenderState(params.state, atRevision);
    respondAuthority(id, true, { revision: atRevision });
    log.add("authority", `render.publish（r${atRevision}）`, "info");
  }

  function handleCommandResult(
    id: number,
    params: Record<string, unknown>,
  ): void {
    const requestId = stringOr(params.requestId, "");
    const result: GameCommandResult = {
      requestId,
      ok: params.ok === true,
      ...(params.result === undefined ? {} : { result: params.result }),
      ...(typeof params.error === "string" ? { error: params.error } : {}),
      ...(typeof params.revision === "number"
        ? { revision: params.revision }
        : {}),
    };
    settleCommand(requestId, result, pendingCommands.get(requestId));
    respondAuthority(id, true, null);
  }

  function handleAuthorityRequest(message: Record<string, unknown>): void {
    const id = message.id;
    if (typeof id !== "number") return;
    const method = stringOr(message.method, "");
    const params = isRecord(message.params) ? message.params : {};
    switch (method) {
      case "ready":
        authorityReady = true;
        lastTickWall = Date.now();
        respondAuthority(id, true, null);
        updateStatus();
        log.add("authority", "ready（开始 host-tick）", "info");
        return;
      case "snapshot.get":
        respondAuthority(id, true, snapshot());
        return;
      case "state.commit":
        handleCommit(id, params);
        return;
      case "event.publish":
        handleEventPublish(id, params);
        return;
      case "render.publish":
        handleRenderPublish(id, params);
        return;
      case "command.result":
        handleCommandResult(id, params);
        return;
      case "error.report":
        respondAuthority(id, true, null);
        log.add(
          "authority",
          `error.report scope=${stringOr(params.scope, "authority")} code=${stringOr(params.code, "")}：${stringOr(params.message, "")}`,
          "error",
        );
        return;
      default:
        respondAuthorityError(
          id,
          "method-unsupported",
          `不支持的桥方法：${method}`,
        );
    }
  }

  function handleAuthorityMessage(data: unknown): void {
    if (!isRecord(data) || data.v !== GAME_PROTOCOL) return;
    if (data.type === "ready") {
      authorityReady = true;
      lastTickWall = Date.now();
      updateStatus();
      log.add("authority", "ready", "info");
      return;
    }
    if (data.type === "request") handleAuthorityRequest(data);
  }

  function handleReplicaMessage(data: unknown): void {
    if (!isRecord(data) || data.v !== GAME_PROTOCOL) return;
    switch (data.type) {
      case "game.ready":
        log.add("replica", "game.ready", "info");
        sendReplicaInit();
        return;
      case "game.requestSnapshot":
        if (replicaFrame) {
          post(replicaFrame.contentWindow, {
            v: GAME_PROTOCOL,
            type: "game.snapshot",
            snapshot: snapshot(),
          });
        }
        return;
      case "game.reportError":
        log.add(
          "replica",
          `reportError code=${stringOr(data.code, "")}：${stringOr(data.message, "")}`,
          "error",
        );
        return;
      case "game.detach":
        log.add("replica", "game.detach", "info");
        return;
      default:
        return;
    }
  }

  function handleControllerRequest(
    controllerId: string,
    frame: HTMLIFrameElement,
    message: Record<string, unknown>,
  ): void {
    const id = message.id;
    if (typeof id !== "number") return;
    const method = stringOr(message.method, "");
    const params = isRecord(message.params) ? message.params : {};
    switch (method) {
      case "snapshot.get":
        respondFrame(frame, id, true, snapshot());
        return;
      case "command.send": {
        const requestId = stringOr(params.requestId, "");
        const type = stringOr(params.type, "");
        if (requestId === "" || type === "") {
          respondFrame(frame, id, false, undefined, {
            code: "invalid-command",
            message: "command.send 缺少 requestId 或 type",
          });
          return;
        }
        const expectedRevision =
          typeof params.expectedRevision === "number"
            ? params.expectedRevision
            : undefined;
        if (!sendCommand(requestId, type, params.payload, expectedRevision)) {
          respondFrame(frame, id, true, {
            requestId,
            ok: false,
            error: "game-not-ready",
          });
          return;
        }
        log.add("controller", `→ command ${type}（${requestId}）`, "info");
        const timer = window.setTimeout(() => {
          if (!pendingCommands.has(requestId)) return;
          settleCommand(
            requestId,
            { requestId, ok: false, error: "command-timeout" },
            pendingCommands.get(requestId),
          );
        }, COMMAND_TIMEOUT_MS);
        pendingCommands.set(requestId, { frame, messageId: id, timer });
        return;
      }
      case "error.report":
        respondFrame(frame, id, true, null);
        log.add(
          "controller",
          `error.report code=${stringOr(params.code, "")}：${stringOr(params.message, "")}`,
          "error",
        );
        return;
      case "disconnect": {
        controllerFrames.delete(controllerId);
        for (const [requestId, pending] of pendingCommands) {
          if (pending.frame !== frame) continue;
          window.clearTimeout(pending.timer);
          pendingCommands.delete(requestId);
        }
        respondFrame(frame, id, true, { disconnected: true });
        log.add("controller", `${controllerId} disconnect`, "info");
        return;
      }
      default:
        respondFrame(frame, id, false, undefined, {
          code: "method-unsupported",
          message: `不支持的桥方法：${method}`,
        });
    }
  }

  function handleControllerMessage(
    controllerId: string,
    frame: HTMLIFrameElement,
    data: unknown,
  ): void {
    if (!isRecord(data) || data.v !== GAME_PROTOCOL) return;
    if (data.type === "ready") {
      sendControllerInit(controllerId, frame);
      log.add("controller", `${controllerId} ready`, "info");
      return;
    }
    if (data.type === "request")
      handleControllerRequest(controllerId, frame, data);
  }

  window.addEventListener("message", (event) => {
    const source = event.source;
    if (!source) return;
    if (authorityFrame && source === authorityFrame.contentWindow) {
      handleAuthorityMessage(event.data);
      return;
    }
    if (replicaFrame && source === replicaFrame.contentWindow) {
      handleReplicaMessage(event.data);
      return;
    }
    for (const [controllerId, frame] of controllerFrames) {
      if (source === frame.contentWindow) {
        handleControllerMessage(controllerId, frame, event.data);
        return;
      }
    }
  });

  // ---- tick 循环 ----------------------------------------------------------
  function tick(): void {
    if (paused || !authorityReady || !authorityFrame) return;
    const now = Date.now();
    const deltaMs = Math.max(
      1,
      Math.min(limits.tickMs * 2, now - lastTickWall),
    );
    lastTickWall = now;
    simulationTimeMs += deltaMs;
    post(authorityFrame.contentWindow, {
      v: GAME_PROTOCOL,
      type: "tick",
      tick: { simulationTimeMs, deltaMs, wallClockMs: now },
    });
    updateStatus();
  }

  window.setInterval(tick, limits.tickMs);
  lastTickWall = Date.now();

  authorityFrame.addEventListener("load", () => {
    authorityReady = false;
    sendAuthorityInit();
  });
  if (replicaFrame) {
    replicaFrame.addEventListener("load", () => sendReplicaInit());
  }
  for (const [controllerId, frame] of controllerFrames) {
    frame.addEventListener("load", () =>
      sendControllerInit(controllerId, frame),
    );
  }

  // ---- 控制面板 -----------------------------------------------------------
  clearNode(mounts.controls);
  mounts.controls.append(el("h2", undefined, "控制面板"));
  const info = el("div", "lull-kv");
  kv(info, "gameId", gameId);
  kv(info, "instanceId", `${instanceId.slice(0, 8)}…${instanceId.slice(-4)}`);
  kv(
    info,
    "authorityId",
    `${authorityId.slice(0, 8)}…${authorityId.slice(-4)}`,
  );
  kv(info, "tick", `${limits.tickMs} ms（clamp 200–60000）`);
  const revisionLine = kv(info, "revision", String(revision));
  const timeLine = kv(info, "simulationTime", `${simulationTimeMs} ms`);
  const eventLine = kv(info, "last event", "—");
  const commandLine = kv(info, "last command", "—");
  const stateLine = kv(info, "state", "—");
  mounts.controls.append(info);

  sectionTitle(mounts.controls, "游戏实例");
  const pauseButton = button("暂停 tick", () => {
    paused = !paused;
    if (!paused) lastTickWall = Date.now();
    pauseButton.textContent = paused ? "恢复 tick" : "暂停 tick";
    log.add("host", paused ? "暂停 tick" : "恢复 tick", "info");
    updateStatus();
  });
  const sampleButton = button(
    commandKeys[0] ? `发送示例命令 ${commandKeys[0]}` : "清单未声明 commands",
    () => sendSampleCommand(),
    true,
  );
  sampleButton.disabled = commandKeys.length === 0;
  row(
    mounts.controls,
    pauseButton,
    button("重载全部 iframe", () => {
      reloadAll();
    }),
  );
  row(mounts.controls, sampleButton);

  sectionTitle(mounts.controls, "state（快照）");
  const statePre = pre(mounts.controls);

  sectionTitle(mounts.controls, "最近事件");
  const eventPre = pre(mounts.controls);

  sectionTitle(mounts.controls, "最近命令结果");
  const commandPre = pre(mounts.controls);

  function sendSampleCommand(): void {
    const type = commandKeys[0];
    if (!type) return;
    if (!authorityReady) {
      log.add("host", "authority 尚未 ready，无法发送示例命令", "warn");
      return;
    }
    const requestId = `mock-ui-${randomHex(4)}`;
    if (!sendCommand(requestId, type, {})) return;
    log.add("host", `→ 示例命令 ${type}（${requestId}）`, "info");
    const timer = window.setTimeout(() => {
      if (!pendingCommands.has(requestId)) return;
      settleCommand(
        requestId,
        { requestId, ok: false, error: "command-timeout" },
        pendingCommands.get(requestId),
      );
    }, COMMAND_TIMEOUT_MS);
    pendingCommands.set(requestId, { frame: null, messageId: null, timer });
  }

  function reloadAll(): void {
    authorityReady = false;
    for (const pending of pendingCommands.values())
      window.clearTimeout(pending.timer);
    pendingCommands.clear();
    const frames: HTMLIFrameElement[] = [];
    if (authorityFrame) frames.push(authorityFrame);
    if (replicaFrame) frames.push(replicaFrame);
    for (const frame of controllerFrames.values()) frames.push(frame);
    for (const frame of frames) {
      const url = new URL(frame.src, window.location.href);
      url.searchParams.set("__lull_reload", String(Date.now()));
      frame.src = url.toString();
    }
    log.add("host", "reload 全部 iframe", "info");
  }

  function updateStatus(): void {
    revisionLine.textContent = "";
    revisionLine.append(
      el("span", undefined, "revision "),
      el("b", undefined, `r${revision}`),
    );
    timeLine.textContent = "";
    timeLine.append(
      el("span", undefined, "simulationTime "),
      el("b", undefined, `${simulationTimeMs} ms`),
    );
    eventLine.textContent = "";
    eventLine.append(
      el("span", undefined, "last event "),
      el(
        "b",
        undefined,
        lastEvent ? `${lastEvent.type}（r${lastEvent.revision}）` : "—",
      ),
    );
    commandLine.textContent = "";
    commandLine.append(
      el("span", undefined, "last command "),
      el(
        "b",
        undefined,
        lastCommandResult
          ? `${lastCommandResult.ok ? "ok" : "fail"}${lastCommandResult.error ? `（${lastCommandResult.error}）` : ""}`
          : "—",
      ),
    );
    stateLine.textContent = "";
    const stateBytes = byteLength(state);
    stateLine.append(
      el("span", undefined, "state "),
      el("b", undefined, `${stateBytes} B / ${limits.maxStateBytes} B`),
    );
    statePre.textContent = formatJson(state);
    eventPre.textContent = lastEvent ? formatJson(lastEvent) : "（暂无事件）";
    commandPre.textContent = lastCommandResult
      ? formatJson(lastCommandResult)
      : "（暂无命令结果）";
  }

  updateStatus();
  log.add(
    "host",
    `game 模拟宿主已启动：tickMs=${limits.tickMs}，authority / replica / ${controllerFrames.size} 个 controller`,
    "info",
  );
}
