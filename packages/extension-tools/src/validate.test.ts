import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, test } from "vitest";

import { CONTRACTS, detectKind, validatePackage } from "./index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const paramsDemo = join(repoRoot, "examples", "scenes", "param-demo");
const widgetDist = join(repoRoot, "examples", "widgets", "pomodoro-js", "dist");
const gameDist = join(repoRoot, "examples", "games", "living-world", "dist");
const clockFixture = join(
  repoRoot,
  "src-tauri",
  "tests",
  "fixtures",
  "minimal-clock",
);

const temps: string[] = [];

/**
 * `examples/widgets/<name>/dist` 与 `examples/games/<name>/dist` 是 gitignore 的构建产物，
 * 干净 checkout 和 CI 上并不存在。下面几个「真实示例」用例需要它们，缺失时按需构建一次，
 * 让 `pnpm test` 在本地、全新 clone 和 CI 上都自洽（构建脚本只写 gitignore 的 dist 目录）。
 */
function ensureExampleBuilt(script: string, outputDir: string): void {
  if (existsSync(outputDir)) return;
  try {
    execFileSync(process.execPath, [join(repoRoot, "scripts", script)], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const withStderr = error as { stderr?: unknown; stdout?: unknown };
    const detail =
      `${withStderr.stdout ?? ""}${withStderr.stderr ?? ""}`.trim();
    throw new Error(
      `构建示例产物失败（node scripts/${script}），无法校验真实示例：\n${
        detail === "" ? String(error) : detail
      }`,
    );
  }
}

beforeAll(() => {
  ensureExampleBuilt("build-widget-examples.mjs", widgetDist);
  ensureExampleBuilt("build-game-examples.mjs", gameDist);
}, 300_000);

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lull-validate-"));
  temps.push(dir);
  return dir;
}
function copyInto(source: string): string {
  const dir = join(tempDir(), "pkg");
  cpSync(source, dir, { recursive: true });
  return dir;
}
function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}
function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("真实示例通过校验", () => {
  test("scene: examples/scenes/param-demo", () => {
    const report = validatePackage(paramsDemo);
    expect(report.kind).toBe("scene");
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test("widget: examples/widgets/pomodoro-js/dist", () => {
    const report = validatePackage(widgetDist);
    expect(report.kind).toBe("widget");
    expect(report.errors).toEqual([]);
  });

  test("game: examples/games/living-world/dist", () => {
    const report = validatePackage(gameDist);
    expect(report.kind).toBe("game");
    expect(report.errors).toEqual([]);
  });

  test("widget: Rust 安装器测试夹具（含已入库摘要）", () => {
    const report = validatePackage(clockFixture);
    expect(report.errors).toEqual([]);
  });
});

describe("类型探测", () => {
  test("多份清单属于类型混乱，直接失败", () => {
    const dir = copyInto(clockFixture);
    writeJson(join(dir, "catalog.json"), { schemaVersion: 1, scenes: [] });
    const report = validatePackage(dir);
    expect(report.kind).toBeNull();
    expect(report.errors[0]?.code).toBe("P-KIND");
    expect(detectKind(dir).found).toEqual(["scene", "widget"]);
  });

  test("无清单给出可读原因", () => {
    const dir = tempDir();
    const report = validatePackage(dir);
    expect(report.ok).toBe(false);
    expect(report.errors[0]?.code).toBe("P-KIND");
  });
});

describe("scene 硬规则", () => {
  test("catalog 多场景被拒绝", () => {
    const dir = copyInto(paramsDemo);
    const catalog = readJson<{ scenes: unknown[] }>(join(dir, "catalog.json"));
    catalog.scenes.push(catalog.scenes[0]);
    writeJson(join(dir, "catalog.json"), catalog);
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain(
      "S-SINGLE-SCENE",
    );
  });

  test("越界 entry 被拒绝", () => {
    const dir = copyInto(paramsDemo);
    const catalog = readJson<{ scenes: Array<Record<string, unknown>> }>(
      join(dir, "catalog.json"),
    );
    const first = catalog.scenes[0] as Record<string, unknown>;
    first.entry = "../evil.html";
    writeJson(join(dir, "catalog.json"), catalog);
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain("S-ENTRY-SAFE");
  });

  test("缺失本地资源被拒绝", () => {
    const dir = copyInto(paramsDemo);
    const indexPath = join(dir, "scenes", "param-demo", "index.html");
    const html = readFileSync(indexPath, "utf8").replace(
      "</body>",
      '<img src="./missing.png" /></body>',
    );
    writeFileSync(indexPath, html, "utf8");
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain(
      "P-MISSING-ASSET",
    );
  });

  test("篡改入口文件导致摘要不匹配", () => {
    const dir = copyInto(paramsDemo);
    const scriptPath = join(dir, "scenes", "param-demo", "main.js");
    writeFileSync(
      scriptPath,
      `${readFileSync(scriptPath, "utf8")}\n// tampered\n`,
      "utf8",
    );
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain(
      "S-INTEGRITY-MISMATCH",
    );
  });

  test("缺少 integrity 视为错误（安装器要求声明值）", () => {
    const dir = copyInto(paramsDemo);
    const catalog = readJson<{ scenes: Array<Record<string, unknown>> }>(
      join(dir, "catalog.json"),
    );
    delete (catalog.scenes[0] as Record<string, unknown>).integrity;
    writeJson(join(dir, "catalog.json"), catalog);
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain(
      "S-INTEGRITY-ABSENT",
    );
  });
});

describe("widget 硬规则", () => {
  test("远程脚本被拒绝", () => {
    const dir = copyInto(clockFixture);
    const indexPath = join(dir, "index.html");
    const html = readFileSync(indexPath, "utf8").replace(
      "</body>",
      '<script src="https://cdn.example.com/x.js"></script></body>',
    );
    writeFileSync(indexPath, html, "utf8");
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain("P-REMOTE");
  });

  test("非法 id 与缺失 license 被拒绝", () => {
    const dir = copyInto(clockFixture);
    const manifest = readJson<Record<string, unknown>>(
      join(dir, "widget.json"),
    );
    manifest.id = "Community_Clock";
    delete manifest.license;
    writeJson(join(dir, "widget.json"), manifest);
    const report = validatePackage(dir);
    const codes = report.errors.map((issue) => issue.code);
    expect(codes).toContain("W-ID");
    expect(codes).toContain("W-LICENSE");
  });

  test("custom chrome 未申请能力被拒绝", () => {
    const dir = copyInto(clockFixture);
    const manifest = readJson<Record<string, unknown>>(
      join(dir, "widget.json"),
    );
    (manifest.window as Record<string, unknown>).chrome = "custom";
    writeJson(join(dir, "widget.json"), manifest);
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain("W-CHROME-CAP");
  });
});

describe("game 硬规则", () => {
  test("未知字段被拒绝（宿主 deny_unknown_fields）", () => {
    const dir = copyInto(gameDist);
    const manifest = readJson<Record<string, unknown>>(join(dir, "game.json"));
    manifest.unexpected = true;
    writeJson(join(dir, "game.json"), manifest);
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain(
      "G-UNKNOWN-FIELD",
    );
  });

  test("缺失 commands 被拒绝", () => {
    const dir = copyInto(gameDist);
    const manifest = readJson<Record<string, unknown>>(join(dir, "game.json"));
    delete manifest.commands;
    writeJson(join(dir, "game.json"), manifest);
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain("G-COMMANDS");
  });

  test("控制器 entry 越界被拒绝", () => {
    const dir = copyInto(gameDist);
    const manifest = readJson<Record<string, unknown>>(join(dir, "game.json"));
    const controllers = manifest.controllers as Array<Record<string, unknown>>;
    const controller = controllers[0] as Record<string, unknown>;
    controller.entry = "../escape.html";
    writeJson(join(dir, "game.json"), manifest);
    const report = validatePackage(dir);
    expect(report.errors.map((issue) => issue.code)).toContain(
      "G-CONTROLLER-ENTRY",
    );
  });

  test("strict 模式把 warning 升级为失败", () => {
    const dir = copyInto(clockFixture);
    rmSync(join(dir, ".lull-integrity.json"));
    const indexPath = join(dir, "index.html");
    const html = readFileSync(indexPath, "utf8").replace(
      "</body>",
      "<script>localStorage.setItem('a', 'b');</script></body>",
    );
    writeFileSync(indexPath, html, "utf8");
    const relaxed = validatePackage(dir, { strict: false });
    expect(relaxed.errors).toEqual([]);
    expect(relaxed.warnings.map((issue) => issue.code)).toContain("P-STORAGE");
    const strict = validatePackage(dir, { strict: true });
    expect(strict.ok).toBe(false);
  });
});

describe("辅助导出", () => {
  test("CONTRACTS 暴露三类清单与产物后缀", () => {
    expect(CONTRACTS.widget.manifestFile).toBe("widget.json");
    expect(CONTRACTS.scene.manifestFile).toBe("catalog.json");
    expect(CONTRACTS.game.artifactSuffix).toBe(".lull-game.zip");
  });
});
