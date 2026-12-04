import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

import {
  collectFiles,
  computeDigest,
  contentPackageDigest,
  integrityBytes,
  packageRootDigest,
  writeIntegrity,
} from "./index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const paramsDemo = join(repoRoot, "examples", "scenes", "param-demo");
const paramCatalog = JSON.parse(
  readFileSync(join(paramsDemo, "catalog.json"), "utf8"),
) as {
  scenes: Array<{
    id: string;
    version: string;
    entry: string;
    integrity: { digest: string };
  }>;
};
const minimalClock = join(
  repoRoot,
  "src-tauri",
  "tests",
  "fixtures",
  "minimal-clock",
);
const clockManifest = JSON.parse(
  readFileSync(join(minimalClock, "widget.json"), "utf8"),
) as {
  id: string;
  version: string;
};
const clockIntegrity = JSON.parse(
  readFileSync(join(minimalClock, ".lull-integrity.json"), "utf8"),
) as {
  digest: string;
};

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lull-digest-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("场景摘要", () => {
  test("与宿主 Rust 实现一致（param-demo 已入库摘要）", () => {
    const scene = paramCatalog
      .scenes[0] as (typeof paramCatalog.scenes)[number];
    const { digest } = contentPackageDigest({
      root: paramsDemo,
      entry: scene.entry,
      id: scene.id,
      version: scene.version,
    });
    expect(digest).toBe(scene.integrity.digest);
  });

  test("摘要覆盖入口目录且与目录外文件无关", () => {
    const root = tempDir();
    const entryDir = join(root, "scenes", "demo");
    mkdirSync(entryDir, { recursive: true });
    writeFileSync(join(entryDir, "index.html"), "<!doctype html>");
    const first = contentPackageDigest({
      root,
      entry: "scenes/demo/index.html",
      id: "demo.scene",
      version: "1.0.0",
    });
    writeFileSync(join(root, "catalog.json"), "{}");
    writeFileSync(join(root, "notes.txt"), "outside the entry dir");
    const second = contentPackageDigest({
      root,
      entry: "scenes/demo/index.html",
      id: "demo.scene",
      version: "1.0.0",
    });
    expect(second.digest).toBe(first.digest);
  });
});

describe("widget 摘要", () => {
  test("与宿主一致并跳过点号路径（minimal-clock 已入库摘要）", () => {
    const { digest } = packageRootDigest({
      root: minimalClock,
      kind: "widget",
      id: clockManifest.id,
      version: clockManifest.version,
    });
    expect(digest).toBe(clockIntegrity.digest);
  });

  test("符号链接或点号路径不会进入摘要", () => {
    const files = collectFiles(minimalClock, "", { includeDot: false });
    expect(files.some((file) => file.name.startsWith("."))).toBe(false);
    expect(files.some((file) => file.name === "index.html")).toBe(true);
  });

  test("改动入口文件会改变摘要", () => {
    const root = tempDir();
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "index.html"), "<!doctype html>");
    writeFileSync(join(root, "widget.json"), "{}");
    const before = packageRootDigest({
      root,
      kind: "widget",
      id: "demo-widget",
      version: "1.0.0",
    }).digest;
    writeFileSync(join(root, "index.html"), "<!doctype html><body>x");
    const after = packageRootDigest({
      root,
      kind: "widget",
      id: "demo-widget",
      version: "1.0.0",
    }).digest;
    expect(after).not.toBe(before);
  });

  test("writeIntegrity 写出的摘要与重算结果一致", () => {
    const root = tempDir();
    cpSync(minimalClock, root, { recursive: true });
    const written = writeIntegrity(root, "widget");
    expect(
      JSON.parse(readFileSync(join(root, ".lull-integrity.json"), "utf8")),
    ).toMatchObject({
      digest: written.digest,
      algorithm: "sha256",
      scope: "package",
    });
  });
});

describe("摘要算法拼装", () => {
  test("相同文件顺序无关，路径与内容参与摘要", () => {
    const left = [
      { name: "b.txt", data: Buffer.from("b") },
      { name: "a.txt", data: Buffer.from("a") },
    ];
    const right = [
      { name: "a.txt", data: Buffer.from("a") },
      { name: "b.txt", data: Buffer.from("b") },
    ];
    expect(computeDigest(left, "widget", "demo-widget", "1.0.0")).toBe(
      computeDigest(right, "widget", "demo-widget", "1.0.0"),
    );
  });

  test("integrity 记录字段与宿主一致", () => {
    const record = JSON.parse(integrityBytes("a".repeat(64)).toString("utf8"));
    expect(record).toEqual({
      schemaVersion: 1,
      algorithm: "sha256",
      scope: "package",
      digest: "a".repeat(64),
      source: "declared",
    });
  });
});
