/**
 * Lull Scene 模板入口：一个由宿主参数驱动的 Canvas 光晕环。
 *
 * - `connectLullScene()` 通过 postMessage 桥接收 init / frame / visibility；
 * - 每帧用 `frame.viewport` + `frame.dpr` 设置画布尺寸，避免高分屏发虚；
 * - `params` 来自 catalog.json：glow 亮度、tint 颜色、speed 速度、paused 暂停；
 * - `reducedMotion` 时只画一帧静态画面，不做持续动画；
 * - 不在壁纸 iframe 里（直接打开页面）时展示提示而不是白屏。
 */
import {
  connectLullScene,
  LullSceneError,
  type SceneFrame,
} from "@lull-ext/scene-sdk";

import "./style.css";

const DEFAULT_GLOW = 0.6;
const DEFAULT_TINT = "#7fd6c2";
const DEFAULT_SPEED = 1;
const MAX_DPR = 2;
const PARTICLE_COUNT = 26;
const TAU = Math.PI * 2;

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface Particle {
  angle: number;
  orbit: number;
  speed: number;
  size: number;
  phase: number;
}

/** 查元素：缺失直接抛错，避免后续一堆 `?.` 掩盖模板问题。 */
function must<T extends Element>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`缺少元素：${selector}`);
  return node;
}

function context2d(element: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = element.getContext("2d");
  if (!context) throw new Error("无法获取 Canvas 2D 上下文，场景无法绘制");
  return context;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function hexToRgb(value: string): Rgb | null {
  const match = /^#([0-9a-f]{6})$/i.exec(value);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 16);
  return {
    r: (parsed >> 16) & 0xff,
    g: (parsed >> 8) & 0xff,
    b: parsed & 0xff,
  };
}

function rgba(color: Rgb, alpha: number): string {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${Math.max(0, Math.min(1, alpha))})`;
}

/** 固定种子的伪随机：重排粒子时形状稳定，不出现跳变。 */
function mulberry32(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const canvas = must<HTMLCanvasElement>("#scene");
const hint = must<HTMLElement>("#hint");
const hintTitle = must<HTMLElement>("#hint-title");
const hintDetail = must<HTMLElement>("#hint-detail");
const ctx = context2d(canvas);

let width = 1;
let height = 1;
let dpr = 1;
let particles: Particle[] = [];
let elapsed = 0;
let lastDrawnAt = 0;
let rafId = 0;
let visible = true;
let reducedMotion = false;
let paused = false;
let speed = DEFAULT_SPEED;
let glow = DEFAULT_GLOW;
let tint: Rgb = hexToRgb(DEFAULT_TINT) ?? { r: 127, g: 214, b: 194 };
let targetFps = 30;
let lastStaticKey = "";

function seedParticles(): void {
  const random = mulberry32(0x5eed1234);
  particles = Array.from({ length: PARTICLE_COUNT }, () => ({
    angle: random() * TAU,
    orbit: 0.12 + random() * 0.5,
    speed: 0.08 + random() * 0.22,
    size: 0.9 + random() * 2.4,
    phase: random() * TAU,
  }));
}

function sizeCanvas(
  nextWidth: number,
  nextHeight: number,
  nextDpr: number,
): void {
  width = Math.max(1, Math.round(nextWidth));
  height = Math.max(1, Math.round(nextHeight));
  dpr = Math.max(1, Math.min(nextDpr, MAX_DPR));
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  seedParticles();
}

/** 连接宿主之前（或失败后）用窗口尺寸画一帧默认画面，避免黑屏。 */
function fitCanvasToWindow(): void {
  sizeCanvas(
    window.innerWidth,
    window.innerHeight,
    window.devicePixelRatio || 1,
  );
  elapsed = 0;
}

function draw(): void {
  const cx = width / 2;
  const cy = height / 2;
  const minSide = Math.min(width, height);
  const breath = 0.5 + 0.5 * Math.sin(elapsed * 0.9);
  const ringRadius = minSide * (0.22 + glow * 0.1 + breath * 0.015);

  ctx.clearRect(0, 0, width, height);

  const backdrop = ctx.createRadialGradient(
    cx,
    cy,
    0,
    cx,
    cy,
    Math.max(width, height) * 0.75,
  );
  backdrop.addColorStop(0, "#0d211c");
  backdrop.addColorStop(1, "#06100d");
  ctx.fillStyle = backdrop;
  ctx.fillRect(0, 0, width, height);

  // 光晕：glow 同时控制亮度与可见半径。
  const halo = ctx.createRadialGradient(
    cx,
    cy,
    ringRadius * 0.05,
    cx,
    cy,
    ringRadius * 2.4,
  );
  halo.addColorStop(0, rgba(tint, 0.05 + glow * 0.45));
  halo.addColorStop(0.45, rgba(tint, 0.03 + glow * 0.16));
  halo.addColorStop(1, rgba(tint, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, width, height);

  // 光环。
  ctx.beginPath();
  ctx.arc(cx, cy, ringRadius, 0, TAU);
  ctx.lineWidth = Math.max(1, ringRadius * 0.012);
  ctx.strokeStyle = rgba({ r: 234, g: 255, b: 248 }, 0.08 + glow * 0.22);
  ctx.stroke();

  // 漂浮粒子：轨道随 glow 扩张；运动速度已在 elapsed 里乘过 speed。
  for (const particle of particles) {
    const angle = particle.angle + elapsed * particle.speed;
    const orbit = ringRadius * (1 + particle.orbit) * (0.85 + glow * 0.25);
    const fade = 0.35 + 0.65 * Math.sin(elapsed * 1.4 + particle.phase) ** 2;
    ctx.beginPath();
    ctx.arc(
      cx + Math.cos(angle) * orbit,
      cy + Math.sin(angle) * orbit * 0.72,
      particle.size * (0.8 + glow * 0.6),
      0,
      TAU,
    );
    ctx.fillStyle = rgba(tint, (0.08 + glow * 0.6) * fade);
    ctx.fill();
  }

  // 中心柔光。
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, ringRadius * 0.5);
  core.addColorStop(0, rgba({ r: 234, g: 255, b: 248 }, 0.06 + glow * 0.5));
  core.addColorStop(1, rgba(tint, 0));
  ctx.fillStyle = core;
  ctx.fillRect(
    cx - ringRadius,
    cy - ringRadius,
    ringRadius * 2,
    ringRadius * 2,
  );
}

function shouldAnimate(): boolean {
  return visible && !reducedMotion && !paused && speed > 0;
}

function stopFrame(): void {
  if (rafId === 0) return;
  window.cancelAnimationFrame(rafId);
  rafId = 0;
}

function requestFrame(): void {
  if (rafId !== 0 || !shouldAnimate()) return;
  rafId = window.requestAnimationFrame(tick);
}

/** 按帧率上限绘制；targetFps 来自清单 performance（默认 30）。 */
function tick(timestamp: number): void {
  rafId = 0;
  if (!shouldAnimate()) return;
  const interval = 1000 / targetFps;
  if (timestamp - lastDrawnAt >= interval) {
    const delta =
      lastDrawnAt === 0 ? interval / 1000 : (timestamp - lastDrawnAt) / 1000;
    elapsed += Math.min(delta, 0.25) * speed;
    lastDrawnAt = timestamp;
    draw();
  }
  requestFrame();
}

/** 静态画面的参数指纹：相同就不重复绘制（暂停时宿主仍会推帧）。 */
function staticKey(): string {
  return `${width}x${height}|${glow}|${tint.r},${tint.g},${tint.b}|${speed}|${paused}|${reducedMotion}`;
}

/** 暂停 / reducedMotion / 隐藏时停掉循环；只有画面参数变化时才补画一帧。 */
function syncLoop(): void {
  if (!shouldAnimate()) {
    stopFrame();
    const key = staticKey();
    if (key === lastStaticKey) return;
    lastStaticKey = key;
    draw();
    return;
  }
  requestFrame();
}

function applyParams(params: Record<string, string | number | boolean>): void {
  const nextGlow = Number(params.glow);
  glow = Number.isFinite(nextGlow) ? clamp(nextGlow, 0, 1) : DEFAULT_GLOW;
  const nextTint =
    typeof params.tint === "string" ? hexToRgb(params.tint) : null;
  tint = nextTint ?? tint;
  const nextSpeed = Number(params.speed);
  speed = Number.isFinite(nextSpeed) ? clamp(nextSpeed, 0, 3) : DEFAULT_SPEED;
  paused = params.paused === true;
}

function applyFrame(frame: SceneFrame): void {
  applyParams(frame.params);
  reducedMotion = frame.reducedMotion;
  if (typeof frame.performance?.targetFps === "number") {
    targetFps = clamp(Math.round(frame.performance.targetFps), 1, 240);
  }

  const viewport = frame.viewport;
  const nextWidth = viewport.w > 0 ? viewport.w : window.innerWidth;
  const nextHeight = viewport.h > 0 ? viewport.h : window.innerHeight;
  const nextDpr =
    viewport.dpr > 0 ? viewport.dpr : window.devicePixelRatio || 1;
  if (
    Math.round(nextWidth) !== width ||
    Math.round(nextHeight) !== height ||
    Math.min(nextDpr, MAX_DPR) !== dpr
  ) {
    sizeCanvas(nextWidth, nextHeight, nextDpr);
    elapsed = 0;
  }

  lastDrawnAt = 0;
  syncLoop();
}

function showHint(error: unknown): void {
  hint.hidden = false;
  const notEmbedded =
    error instanceof LullSceneError && error.code === "not-embedded";
  if (notEmbedded) return;
  hintTitle.textContent = "场景连接失败";
  hintDetail.textContent =
    error instanceof Error ? error.message : String(error);
}

async function main(): Promise<void> {
  const scene = await connectLullScene();
  hint.hidden = true;
  document.documentElement.dataset.embedded = "true";

  scene.onFrame(applyFrame);
  scene.onVisibility((nextVisible) => {
    visible = nextVisible;
    syncLoop();
  });
  scene.log(`scene ready: ${scene.id}（hostApi ${scene.hostApi}）`);
}

fitCanvasToWindow();
draw();
void main().catch(showHint);
