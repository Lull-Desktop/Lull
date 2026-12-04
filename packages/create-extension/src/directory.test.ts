import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  ALLOWED_DIRECTORY_ENTRIES,
  canonicalDirectory,
  inspectTargetDirectory,
  MANIFEST_FILES,
} from "./directory.js";

const temps: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lull-create-dir-"));
  temps.push(dir);
  return dir;
}

function touch(path: string, content = ""): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("目标目录规则", () => {
  test("不存在的目录视为可创建", () => {
    expect(inspectTargetDirectory(join(tempDir(), "missing"))).toEqual({
      kind: "ok",
    });
  });

  test("空目录可创建", () => {
    expect(inspectTargetDirectory(tempDir())).toEqual({ kind: "ok" });
  });

  test("允许清单内的条目：.git / .gitignore / .DS_Store", () => {
    expect([...ALLOWED_DIRECTORY_ENTRIES].sort()).toEqual([
      ".DS_Store",
      ".git",
      ".gitignore",
    ]);
    const dir = tempDir();
    mkdirSync(join(dir, ".git"));
    touch(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    touch(join(dir, ".gitignore"), "node_modules\n");
    touch(join(dir, ".DS_Store"), "");
    expect(inspectTargetDirectory(dir)).toEqual({ kind: "ok" });
  });

  test("其他条目报 not-empty 并列出全部违规项", () => {
    const dir = tempDir();
    touch(join(dir, ".gitignore"), "");
    touch(join(dir, "package.json"), "{}");
    mkdirSync(join(dir, "src"));
    const inspection = inspectTargetDirectory(dir);
    expect(inspection.kind).toBe("not-empty");
    if (inspection.kind === "not-empty") {
      expect(inspection.entries).toEqual(["package.json", "src"]);
    }
  });

  test("普通文件路径报 not-directory", () => {
    const dir = tempDir();
    const file = join(dir, "not-a-dir");
    touch(file, "x");
    expect(inspectTargetDirectory(file)).toEqual({ kind: "not-directory" });
  });
});

describe("真实长路径规范化", () => {
  test("已存在目录返回 realpath（解析符号链接）", () => {
    const base = tempDir();
    const real = join(base, "real");
    mkdirSync(real);
    const link = join(base, "link");
    try {
      symlinkSync(real, link, "dir");
    } catch {
      // 无创建符号链接权限（Windows 默认策略）时只校验已存在目录的路径本身。
      expect(canonicalDirectory(base)).toBe(realpathSync.native(base));
      return;
    }
    expect(canonicalDirectory(link)).toBe(realpathSync.native(real));
  });

  test("尚不存在的嵌套目录按最近的已存在祖先解析后拼回剩余段", () => {
    const base = tempDir();
    const nested = join(base, "a", "b", "c");
    expect(canonicalDirectory(nested)).toBe(
      join(realpathSync.native(base), "a", "b", "c"),
    );
  });
});

describe("已有工程识别（优先于空目录规则）", () => {
  test("三类清单都能被识别，且清单类型正确", () => {
    expect(MANIFEST_FILES.map((entry) => entry.file).sort()).toEqual([
      "catalog.json",
      "game.json",
      "widget.json",
    ]);
    for (const manifest of MANIFEST_FILES) {
      const dir = tempDir();
      touch(join(dir, manifest.file), "{}");
      touch(join(dir, "leftover.txt"), "x");
      const inspection = inspectTargetDirectory(dir);
      expect(inspection.kind).toBe("exists");
      if (inspection.kind === "exists") {
        expect(inspection.manifestFile).toBe(manifest.file);
        expect(inspection.manifestType).toBe(manifest.type);
      }
    }
  });

  test("清单即使出现在非空目录里也报 exists（不是 not-empty）", () => {
    const dir = tempDir();
    touch(join(dir, "widget.json"), "{}");
    touch(join(dir, "node_modules", ".keep"), "");
    expect(inspectTargetDirectory(dir).kind).toBe("exists");
  });

  test("多份清单同时存在时仍识别为已有工程（按 widget/scene/game 顺序）", () => {
    const dir = tempDir();
    touch(join(dir, "widget.json"), "{}");
    touch(join(dir, "catalog.json"), "{}");
    touch(join(dir, "game.json"), "{}");
    const inspection = inspectTargetDirectory(dir);
    expect(inspection.kind).toBe("exists");
    if (inspection.kind === "exists") {
      expect(inspection.manifestFile).toBe("widget.json");
      expect(inspection.manifestType).toBe("widget");
    }
  });
});
