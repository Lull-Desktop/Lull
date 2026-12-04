/**
 * scene 模拟宿主：在顶层页面里扮演 `external-scene.tsx` 的脚本桥。
 *
 * 按 `@lull-ext/scene-sdk` 的 protocol v1 下发 init / frame / visibility：
 * - frame 约 30fps 推送（manifest 声明 `performance.targetFps` 时按它限速）；
 * - 参数面板由 `catalog.json.scenes[0].params` 生成，改值后下一帧生效；
 * - 暂停时下发 `visibility(false)` 并停止推帧，恢复时补一帧。
 */
import type { MockSceneConfig } from "./config.js";
import {
  booleanOr,
  clamp,
  createFrame,
  isRecord,
  numberOr,
  post,
  SCENE_PROTOCOL,
  stringOr,
  viewportOf,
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

type SceneParamValue = string | number | boolean;
type SceneParamType =
  | "number"
  | "boolean"
  | "string"
  | "color"
  | "enum"
  | "text";

const PARAM_TYPES: readonly SceneParamType[] = [
  "number",
  "boolean",
  "string",
  "color",
  "enum",
  "text",
];

interface ParamOption {
  value: string;
  label: string;
}

interface ParamDecl {
  key: string;
  type: SceneParamType;
  label: string;
  value: SceneParamValue;
  min: number;
  max: number;
  step: number;
  options: ParamOption[];
}

interface SceneFrame {
  mode: "mirror";
  layout: "viewport";
  sync: { enabled: boolean; epochMs: number };
  viewport: { w: number; h: number; dpr: number };
  canvas: null;
  view: null;
  dpr: number;
  params: Record<string, SceneParamValue>;
  reducedMotion: boolean;
  performance: { tier: "low" | "medium" | "high"; targetFps?: number } | null;
}

export interface SceneMounts {
  stage: HTMLElement;
  controls: HTMLElement;
}

const VIEWPORT_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  width: number | null;
  height: number | null;
}> = [
  { id: "fit", label: "跟随窗口", width: null, height: null },
  { id: "1280x720", label: "1280 × 720", width: 1280, height: 720 },
  { id: "1920x1080", label: "1920 × 1080", width: 1920, height: 1080 },
  { id: "960x540", label: "960 × 540", width: 960, height: 540 },
];

/** scene 清单有两种可能形态：catalog.json（scenes[0]）或单个场景对象。 */
function sceneManifest(
  manifest: Record<string, unknown>,
): Record<string, unknown> {
  const scenes = manifest.scenes;
  if (Array.isArray(scenes)) {
    const first = scenes[0];
    if (isRecord(first)) return first;
  }
  return manifest;
}

function readPerformance(
  manifest: Record<string, unknown>,
): SceneFrame["performance"] {
  const value = manifest.performance;
  if (!isRecord(value)) return null;
  const tier = value.tier;
  if (tier !== "low" && tier !== "medium" && tier !== "high") return null;
  const targetFps = numberOr(value.targetFps, 0);
  return targetFps > 0 ? { tier, targetFps } : { tier };
}

function readParamDecls(manifest: Record<string, unknown>): ParamDecl[] {
  const raw = manifest.params;
  if (!Array.isArray(raw)) return [];
  const decls: ParamDecl[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const key = stringOr(item.key, "");
    if (key === "") continue;
    const label = stringOr(item.label, key);
    const rawType = stringOr(item.type, "text");
    const type = (PARAM_TYPES as readonly string[]).includes(rawType)
      ? (rawType as SceneParamType)
      : "text";
    const options: ParamOption[] = [];
    if (Array.isArray(item.options)) {
      for (const option of item.options) {
        if (!isRecord(option)) continue;
        const optionValue = stringOr(option.value, "");
        if (optionValue === "") continue;
        options.push({
          value: optionValue,
          label: stringOr(option.label, optionValue),
        });
      }
    }
    const min = numberOr(item.min, 0);
    const max = numberOr(item.max, 1);
    const step = numberOr(item.step, 0.01);
    let value: SceneParamValue;
    if (type === "number") {
      value = clamp(numberOr(item.default, min), min, max);
    } else if (type === "boolean") {
      value = booleanOr(item.default, false);
    } else if (type === "color") {
      const fallback = stringOr(item.default, "#2f7c93");
      value = /^#[0-9a-f]{6}$/i.test(fallback) ? fallback : "#2f7c93";
    } else if (type === "enum") {
      const preferred = stringOr(item.default, "");
      value = options.some((option) => option.value === preferred)
        ? preferred
        : (options[0]?.value ?? "");
    } else {
      value = stringOr(item.default, "");
    }
    decls.push({ key, type, label, value, min, max, step, options });
  }
  return decls;
}

export function runSceneMock(
  config: MockSceneConfig,
  mounts: SceneMounts,
  log: LogPanel,
): void {
  const scene = sceneManifest(config.manifest);
  const performance = readPerformance(scene);
  const decls = readParamDecls(scene);
  const params: Record<string, SceneParamValue> = {};
  for (const decl of decls) params[decl.key] = decl.value;
  const epochMs = Date.now();

  let ready = false;
  let paused = false;
  let visible = true;
  let timer: number | null = null;
  let presetId = "fit";

  clearNode(mounts.stage);
  const wrapper = el("div", "lull-scene-window");
  wrapper.style.width = "100%";
  wrapper.style.height = "100%";
  wrapper.style.flex = "1 1 auto";
  const frame = createFrame(
    config.url,
    `Lull Scene · ${config.id}`,
    "lull-scene-frame",
  );
  frame.style.width = "100%";
  frame.style.height = "100%";
  frame.style.border = "0";
  frame.style.display = "block";
  wrapper.append(frame);
  mounts.stage.append(wrapper);

  function measured() {
    return viewportOf(frame, 1280, 720);
  }

  function currentFrame(): SceneFrame {
    const size = measured();
    return {
      mode: "mirror",
      layout: "viewport",
      sync: { enabled: true, epochMs },
      viewport: { w: size.width, h: size.height, dpr: size.dpr },
      canvas: null,
      view: null,
      dpr: size.dpr,
      params: { ...params },
      reducedMotion: false,
      performance,
    };
  }

  function sendFrame(): void {
    if (!ready) return;
    post(frame.contentWindow, {
      v: SCENE_PROTOCOL,
      type: "frame",
      frame: currentFrame(),
    });
  }

  function sendInit(): void {
    const viewport = measured();
    post(frame.contentWindow, {
      v: SCENE_PROTOCOL,
      type: "init",
      protocol: SCENE_PROTOCOL,
      hostApi: config.hostApi,
      id: config.id,
      frame: currentFrame(),
      visible: ready ? visible : true,
    });
    log.add(
      "host",
      `→ init（${viewport.width}×${viewport.height}，${decls.length} 个参数）`,
      "info",
    );
  }

  function sendVisibility(next: boolean): void {
    visible = next;
    if (!ready) return;
    post(frame.contentWindow, {
      v: SCENE_PROTOCOL,
      type: "visibility",
      visible: next,
    });
  }

  function frameInterval(): number {
    const targetFps = performance?.targetFps ?? 30;
    return Math.round(1000 / clamp(targetFps, 1, 60));
  }

  function startLoop(): void {
    stopLoop();
    timer = window.setInterval(() => {
      if (!ready || paused) return;
      sendFrame();
    }, frameInterval());
  }

  function stopLoop(): void {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  }

  frame.addEventListener("load", () => sendInit());
  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data: unknown = event.data;
    if (!isRecord(data) || data.v !== SCENE_PROTOCOL) return;
    if (data.type === "ready") {
      ready = true;
      visible = true;
      log.add("scene", "ready", "info");
      sendInit();
      startLoop();
      return;
    }
    if (data.type === "log") {
      const level =
        data.level === "error"
          ? "error"
          : data.level === "warn"
            ? "warn"
            : "log";
      log.add(config.id, stringOr(data.message, ""), level);
    }
  });

  // ---- 控制面板 -----------------------------------------------------------
  clearNode(mounts.controls);
  mounts.controls.append(el("h2", undefined, "控制面板"));
  const info = el("div", "lull-kv");
  kv(info, "id", config.id);
  const readyLine = kv(info, "bridge", "等待 ready…");
  const viewportLine = kv(info, "viewport", "—");
  const paramsLine = kv(info, "params", `${decls.length} 个`);
  mounts.controls.append(info);

  sectionTitle(mounts.controls, "播放控制");
  row(
    mounts.controls,
    button("暂停 / 恢复帧推送", () => {
      paused = !paused;
      if (paused) {
        sendVisibility(false);
        log.add("host", "暂停：→ visibility false，停止 frame", "info");
      } else {
        sendVisibility(true);
        sendFrame();
        log.add("host", "恢复：→ visibility true，补发一帧", "info");
      }
      updateStatus();
    }),
    button("重载 iframe", () => {
      ready = false;
      stopLoop();
      const url = new URL(frame.src, window.location.href);
      url.searchParams.set("__lull_reload", String(Date.now()));
      frame.src = url.toString();
      log.add("host", "reload iframe", "info");
    }),
  );

  sectionTitle(mounts.controls, "视口");
  const presetSelect = el("select");
  for (const preset of VIEWPORT_PRESETS) {
    const option = el("option", undefined, preset.label);
    option.value = preset.id;
    presetSelect.append(option);
  }
  presetSelect.value = presetId;
  presetSelect.addEventListener("change", () => {
    presetId = presetSelect.value;
    const preset =
      VIEWPORT_PRESETS.find((candidate) => candidate.id === presetId) ??
      VIEWPORT_PRESETS[0];
    if (!preset) return;
    if (preset.width === null || preset.height === null) {
      wrapper.style.width = "100%";
      wrapper.style.height = "100%";
      wrapper.style.flex = "1 1 auto";
    } else {
      wrapper.style.width = `${preset.width}px`;
      wrapper.style.height = `${preset.height}px`;
      // 不要被弹性的 iframe 舞台压扁：固定尺寸时按清单值精确测量。
      wrapper.style.flex = "0 0 auto";
    }
    requestAnimationFrame(() => {
      sendFrame();
      updateStatus();
    });
    log.add("host", `viewport → ${preset.label}`, "info");
  });
  field(mounts.controls, "画布尺寸", presetSelect);

  if (decls.length > 0) {
    sectionTitle(mounts.controls, "参数（来自 catalog.json）");
    for (const decl of decls) {
      const control = createParamControl(decl);
      field(mounts.controls, decl.label, control, decl.key);
    }
  } else {
    muted(
      mounts.controls,
      "catalog.json 未声明 params，帧里 params 为空对象。",
    );
  }

  function createParamControl(decl: ParamDecl): HTMLElement {
    if (decl.type === "number") {
      const line = el("div", "lull-param-line");
      const input = el("input");
      input.type = "range";
      input.min = String(decl.min);
      input.max = String(decl.max);
      input.step = String(decl.step > 0 ? decl.step : 0.01);
      input.value = String(numberOr(params[decl.key], decl.min));
      const output = el("output", "lull-value", String(params[decl.key]));
      input.addEventListener("input", () => {
        const next = clamp(Number(input.value), decl.min, decl.max);
        params[decl.key] = next;
        output.textContent = String(next);
        sendFrame();
        updateStatus();
      });
      line.append(input, output);
      return line;
    }
    if (decl.type === "boolean") {
      const input = el("input");
      input.type = "checkbox";
      input.checked = params[decl.key] === true;
      input.addEventListener("change", () => {
        params[decl.key] = input.checked;
        sendFrame();
        updateStatus();
        log.add("host", `param ${decl.key} = ${String(input.checked)}`, "info");
      });
      return input;
    }
    if (decl.type === "color") {
      const input = el("input");
      input.type = "color";
      const current = String(params[decl.key] ?? "#2f7c93");
      input.value = /^#[0-9a-f]{6}$/i.test(current) ? current : "#2f7c93";
      input.addEventListener("input", () => {
        params[decl.key] = input.value;
        sendFrame();
        updateStatus();
      });
      return input;
    }
    if (decl.type === "enum") {
      const select = el("select");
      for (const option of decl.options) {
        const optionNode = el("option", undefined, option.label);
        optionNode.value = option.value;
        select.append(optionNode);
      }
      select.value = String(params[decl.key] ?? "");
      select.addEventListener("change", () => {
        params[decl.key] = select.value;
        sendFrame();
        updateStatus();
        log.add("host", `param ${decl.key} = ${select.value}`, "info");
      });
      return select;
    }
    const input = el("input");
    input.type = "text";
    input.value = String(params[decl.key] ?? "");
    input.addEventListener("input", () => {
      params[decl.key] = input.value;
      sendFrame();
      updateStatus();
    });
    return input;
  }

  function updateStatus(): void {
    readyLine.textContent = "";
    readyLine.append(
      el("span", undefined, "bridge "),
      el(
        "b",
        undefined,
        ready
          ? paused
            ? "ready（已暂停）"
            : "ready（推帧中）"
          : "等待 ready…",
      ),
    );
    const size = measured();
    viewportLine.textContent = "";
    viewportLine.append(
      el("span", undefined, "viewport "),
      el("b", undefined, `${size.width}×${size.height}@${size.dpr}x`),
    );
    paramsLine.textContent = "";
    paramsLine.append(
      el("span", undefined, "params "),
      el("b", undefined, formatParams()),
    );
  }

  function formatParams(): string {
    const keys = Object.keys(params);
    if (keys.length === 0) return "（空）";
    return keys.map((key) => `${key}=${String(params[key])}`).join("  ");
  }

  updateStatus();
  startLoop();
  log.add("host", `scene 模拟宿主已启动（entry ${config.entry}）`, "info");
}
