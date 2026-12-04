import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";

import {
  contentPackageDigest,
  PackError,
  packExtension,
  validatePackage,
} from "./index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const paramsDemo = join(repoRoot, "examples", "scenes", "param-demo");
const clockFixture = join(
  repoRoot,
  "src-tauri",
  "tests",
  "fixtures",
  "minimal-clock",
);

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lull-pack-"));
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

/** 极简 zip 读取器：只处理本包写出的本地文件头（无数据描述符）。 */
function readZipEntries(buffer: Buffer): Array<{ name: string; data: Buffer }> {
  const entries: Array<{ name: string; data: Buffer }> = [];
  let offset = 0;
  while (
    offset + 30 <= buffer.length &&
    buffer.readUInt32LE(offset) === 0x04034b50
  ) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer
      .subarray(offset + 30, offset + 30 + nameLength)
      .toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    const payload = buffer.subarray(start, start + compressedSize);
    entries.push({
      name,
      data: method === 8 ? inflateRawSync(payload) : Buffer.from(payload),
    });
    offset = start + compressedSize;
  }
  return entries;
}

afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("widget 打包", () => {
  test("生成 zip、注入摘要且条目使用正斜杠", () => {
    const out = tempDir();
    const result = packExtension(clockFixture, { out, allowWarnings: true });
    expect(result.kind).toBe("widget");
    expect(result.file.endsWith("community-clock-1.0.0.lull-widget.zip")).toBe(
      true,
    );

    const entries = readZipEntries(readFileSync(result.file));
    const names = entries.map((entry) => entry.name);
    expect(names).toContain("widget.json");
    expect(names).toContain("index.html");
    expect(names).toContain(".lull-integrity.json");
    expect(
      names.every((name) => !name.includes("\\") && !name.startsWith("/")),
    ).toBe(true);

    const lockEntry = entries.find(
      (entry) => entry.name === ".lull-integrity.json",
    );
    expect(lockEntry).toBeDefined();
    const lock = JSON.parse(lockEntry?.data.toString("utf8") ?? "{}");
    expect(lock.digest).toBe(result.digest);
    expect(lock).toMatchObject({
      schemaVersion: 1,
      algorithm: "sha256",
      scope: "package",
    });
  });

  test("包内清单被改动后拒绝打包", () => {
    const dir = copyInto(clockFixture);
    const manifest = readJson<Record<string, unknown>>(
      join(dir, "widget.json"),
    );
    manifest.id = "Bad_ID";
    writeJson(join(dir, "widget.json"), manifest);
    let caught: unknown;
    try {
      packExtension(dir, { out: tempDir() });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PackError);
    expect(
      (caught as PackError).report?.errors.some(
        (issue) => issue.code === "W-ID",
      ),
    ).toBe(true);
  });
});

describe("scene 打包", () => {
  test("catalog.json 在首位、只包含入口目录资源、摘要可重算", () => {
    const out = tempDir();
    const result = packExtension(paramsDemo, { out });
    expect(result.kind).toBe("scene");
    expect(result.file.endsWith("demo.param-scene-1.1.0.zip")).toBe(true);

    const entries = readZipEntries(readFileSync(result.file));
    expect(entries[0]?.name).toBe("catalog.json");
    expect(
      entries
        .slice(1)
        .every((entry) => entry.name.startsWith("scenes/param-demo/")),
    ).toBe(true);
    // 根目录的 src/ 与 item.json 不属于安装包
    expect(entries.some((entry) => entry.name.startsWith("src/"))).toBe(false);
    expect(entries.some((entry) => entry.name === "item.json")).toBe(false);

    const catalogEntry = entries[0];
    expect(catalogEntry).toBeDefined();
    const catalog = JSON.parse(catalogEntry?.data.toString("utf8") ?? "{}") as {
      scenes: Array<{
        id: string;
        version: string;
        entry: string;
        integrity: { digest: string };
      }>;
    };
    const scene = catalog.scenes[0] as (typeof catalog.scenes)[number];
    const { digest } = contentPackageDigest({
      root: paramsDemo,
      entry: scene.entry,
      id: scene.id,
      version: scene.version,
    });
    expect(scene.integrity.digest).toBe(digest);
    expect(result.digest).toBe(digest);
  });

  test("篡改后的场景拒绝打包并给出摘要错误", () => {
    const dir = copyInto(paramsDemo);
    const scriptPath = join(dir, "scenes", "param-demo", "main.js");
    writeFileSync(
      scriptPath,
      `${readFileSync(scriptPath, "utf8")}\n// tampered\n`,
      "utf8",
    );
    const report = validatePackage(dir);
    expect(report.ok).toBe(false);
    let caught: unknown;
    try {
      packExtension(dir, { out: tempDir() });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PackError);
    expect(
      (caught as PackError).report?.errors.some(
        (issue) => issue.code === "S-INTEGRITY-MISMATCH",
      ),
    ).toBe(true);
  });
});

describe("自动推断输出目录", () => {
  test("未指定 out 时写到包目录同级的 artifacts/", () => {
    const parent = tempDir();
    const root = join(parent, "build-dist");
    cpSync(clockFixture, root, { recursive: true });
    const result = packExtension(root, { allowWarnings: true });
    expect(dirname(result.file)).toBe(join(parent, "artifacts"));
  });
});
