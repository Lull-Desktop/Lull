import { describe, expect, test } from "vitest";

import {
  deriveIdFromProjectName,
  humanizeExtensionName,
  ID_PATTERNS,
  packageNameFor,
  packageSlugFor,
  parseTypeToken,
  sceneSlug,
  suggestExtensionId,
  validateExtensionId,
} from "./naming.js";

describe("工程名派生 id", () => {
  test("小写、非法字符替换为 -、去首尾连字符", () => {
    expect(deriveIdFromProjectName("My Tool")).toBe("my-tool");
    expect(deriveIdFromProjectName("  spaced   name  ")).toBe("spaced-name");
    expect(deriveIdFromProjectName("demo.garden")).toBe("demo.garden");
    expect(deriveIdFromProjectName("A_B.c-D")).toBe("a_b.c-d");
  });

  test("派生结果可能不满足某类契约，由校验/建议处理", () => {
    expect(
      validateExtensionId(deriveIdFromProjectName("demo.garden"), "widget"),
    ).toBe(false);
    expect(
      validateExtensionId(deriveIdFromProjectName("demo.garden"), "scene"),
    ).toBe(true);
    expect(
      validateExtensionId(deriveIdFromProjectName("demo.garden"), "game"),
    ).toBe(true);
  });
});

describe("id 校验", () => {
  test("widget 契约：字母开头，仅小写字母/数字/连字符，长度 2-32", () => {
    expect(validateExtensionId("my-tool", "widget")).toBe(true);
    expect(validateExtensionId("ab", "widget")).toBe(true);
    expect(validateExtensionId("a", "widget")).toBe(false);
    expect(validateExtensionId("my_tool", "widget")).toBe(false);
    expect(validateExtensionId("demo.garden", "widget")).toBe(false);
    expect(validateExtensionId("1tool", "widget")).toBe(false);
    expect(validateExtensionId("MyTool", "widget")).toBe(false);
    expect(validateExtensionId("a".repeat(32), "widget")).toBe(true);
    expect(validateExtensionId("a".repeat(33), "widget")).toBe(false);
  });

  test("scene/game 契约：字母或数字开头，允许 ._-，长度 3-64", () => {
    for (const type of ["scene", "game"] as const) {
      expect(validateExtensionId("demo.garden", type)).toBe(true);
      expect(validateExtensionId("my_demo", type)).toBe(true);
      expect(validateExtensionId("a1.b2-c3", type)).toBe(true);
      expect(validateExtensionId("ab", type)).toBe(false);
      expect(validateExtensionId("-abc", type)).toBe(false);
      expect(validateExtensionId("A1b", type)).toBe(false);
      expect(validateExtensionId("a".repeat(64), type)).toBe(true);
      expect(validateExtensionId("a".repeat(65), type)).toBe(false);
    }
  });

  test("契约模式与类型表一一对应", () => {
    expect(Object.keys(ID_PATTERNS).sort()).toEqual([
      "game",
      "scene",
      "widget",
    ]);
    expect(ID_PATTERNS.widget.source).toBe("^[a-z][a-z0-9-]{1,31}$");
    expect(ID_PATTERNS.scene.source).toBe("^[a-z0-9][a-z0-9._-]{2,63}$");
    expect(ID_PATTERNS.game.source).toBe("^[a-z0-9][a-z0-9._-]{2,63}$");
  });
});

describe("id 修正建议（suggestedId）", () => {
  test("下划线按类型折叠", () => {
    expect(suggestExtensionId("my_demo", "widget")).toBe("my-demo");
    expect(suggestExtensionId("my_demo", "scene")).toBe("my_demo");
    expect(suggestExtensionId("my_demo", "game")).toBe("my_demo");
  });

  test("空格、大写、标点都被清洗", () => {
    expect(suggestExtensionId("My Demo!", "scene")).toBe("my-demo");
    expect(suggestExtensionId("  A  ", "widget")).toBe("ax");
    expect(suggestExtensionId("demo.garden", "widget")).toBe("demo-garden");
  });

  test("首字符不合法时补前缀，过短时补齐", () => {
    expect(suggestExtensionId("3d", "widget")).toBe("ext-3d");
    expect(suggestExtensionId("1demo", "scene")).toBe("1demo");
    expect(suggestExtensionId(".hidden", "scene")).toBe("hidden");
  });

  test("空值回落到 demo，超长截断", () => {
    expect(suggestExtensionId("...", "scene")).toBe("demo");
    expect(suggestExtensionId("", "game")).toBe("demo");
    const long = suggestExtensionId("a".repeat(80), "game");
    expect(long.length).toBeLessThanOrEqual(64);
    expect(validateExtensionId(long, "game")).toBe(true);
    const longWidget = suggestExtensionId(`1${"a".repeat(80)}`, "widget");
    expect(longWidget.length).toBeLessThanOrEqual(32);
    expect(validateExtensionId(longWidget, "widget")).toBe(true);
  });

  test("所有建议值本身必须合法", () => {
    const samples = ["", "...", "A B!", "my_demo", "3d", "1demo", "---", "a"];
    for (const type of ["widget", "scene", "game"] as const) {
      for (const sample of samples) {
        const suggestion = suggestExtensionId(sample, type);
        expect(validateExtensionId(suggestion, type)).toBe(true);
      }
    }
  });
});

describe("场景 slug", () => {
  test("取最后一个 . 或 - 分段并清洗", () => {
    expect(sceneSlug("demo.garden")).toBe("garden");
    expect(sceneSlug("my-tool")).toBe("tool");
    expect(sceneSlug("demo")).toBe("demo");
    expect(sceneSlug("a1.b2-c3")).toBe("c3");
    expect(sceneSlug("demo.garden.v2")).toBe("v2");
  });

  test("清洗后为空时回落到 scene", () => {
    expect(sceneSlug(".")).toBe("scene");
    expect(sceneSlug("a--")).toBe("scene");
  });

  test("slug 始终满足 ^[a-z0-9-]+$", () => {
    for (const id of ["demo.garden", "my-tool", "a_b.c-d", "x.y_z"]) {
      expect(sceneSlug(id)).toMatch(/^[a-z0-9-]+$/);
    }
  });
});

describe("展示名与包名", () => {
  test("展示名逐段首字母大写", () => {
    expect(humanizeExtensionName("demo.garden")).toBe("Demo Garden");
    expect(humanizeExtensionName("my-tool")).toBe("My Tool");
    expect(humanizeExtensionName("a_b.c-d")).toBe("A B C D");
    expect(humanizeExtensionName("---")).toBe("Lull Extension");
  });

  test("包名取 id 首个点分段（契约示例）", () => {
    expect(packageNameFor("game", "demo.garden")).toBe("lull-game-demo");
    expect(packageNameFor("widget", "my-tool")).toBe("lull-widget-my-tool");
    expect(packageNameFor("scene", "demo")).toBe("lull-scene-demo");
    expect(packageNameFor("game", "garden")).toBe("lull-game-garden");
    expect(packageSlugFor("demo.garden")).toBe("demo");
  });

  test("包名清洗为 npm 合法 slug，且不会以分隔符结尾", () => {
    expect(packageNameFor("scene", "a_b-c")).toBe("lull-scene-a-b-c");
    const long = packageNameFor("widget", "a".repeat(64));
    expect(long.length).toBeLessThanOrEqual(214);
    expect(long).toMatch(/^lull-widget-[a-z0-9-]+$/);
    expect(long.endsWith("-")).toBe(false);
  });
});

describe("--type 解析", () => {
  test("接受序号、单数、复数（大小写不敏感）", () => {
    for (const token of ["1", "game", "games", "GAMES", " Game "]) {
      expect(parseTypeToken(token)).toBe("game");
    }
    for (const token of ["2", "scene", "scenes"]) {
      expect(parseTypeToken(token)).toBe("scene");
    }
    for (const token of ["3", "widget", "widgets"]) {
      expect(parseTypeToken(token)).toBe("widget");
    }
  });

  test("其它输入返回 undefined", () => {
    expect(parseTypeToken("4")).toBeUndefined();
    expect(parseTypeToken("foo")).toBeUndefined();
    expect(parseTypeToken("")).toBeUndefined();
  });
});
