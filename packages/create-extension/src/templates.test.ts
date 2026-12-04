import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { humanizeExtensionName, packageNameFor, sceneSlug } from "./naming.js";
import {
  createProjectFiles,
  defaultTemplatesDir,
  mapRelativePath,
  PLACEHOLDER_TOKENS,
  substitutePlaceholders,
  type TemplateValues,
} from "./templates.js";
import type { ExtensionType } from "./types.js";
import {
  EXTENSION_TOOLS_VERSION,
  INITIAL_EXTENSION_VERSION,
  SDK_VERSIONS,
  TYPESCRIPT_VERSION,
  VITE_VERSION,
} from "./versions.js";

const temps: string[] = [];

function tempDir(prefix = "lull-create-tpl-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFile(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function valuesFor(
  type: ExtensionType,
  projectName: string,
  id = projectName,
  name = humanizeExtensionName(id),
): TemplateValues {
  return {
    type,
    id,
    name,
    version: INITIAL_EXTENSION_VERSION,
    slug: sceneSlug(id),
    packageName: packageNameFor(type, id),
    sdkVersion: SDK_VERSIONS[type],
    toolsVersion: EXTENSION_TOOLS_VERSION,
    viteVersion: VITE_VERSION,
    typescriptVersion: TYPESCRIPT_VERSION,
  };
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function readAll(files: readonly string[], directory: string): string[] {
  return files.map((file) =>
    readFileSync(join(directory, ...file.split("/")), "utf8"),
  );
}

function expectNoPlaceholders(
  files: readonly string[],
  directory: string,
): void {
  for (const [index, text] of readAll(files, directory).entries()) {
    for (const token of PLACEHOLDER_TOKENS) {
      expect(text.includes(token), `${files[index]} 残留占位符 ${token}`).toBe(
        false,
      );
    }
  }
}

interface GeneratedPackageJson {
  name?: string;
  version?: string;
  private?: boolean;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface GeneratedManifest {
  id?: string;
  name?: string;
  version?: string;
  entry?: unknown;
  type?: string;
  scenes?: { id?: string; entry?: string; name?: string }[];
  controllers?: { id?: string; entry?: string }[];
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("包内模板目录", () => {
  test("默认模板目录位于包根 templates/，三类模板都存在", () => {
    const templatesDir = defaultTemplatesDir();
    expect(templatesDir.replace(/\\/g, "/")).toMatch(
      /packages\/create-extension\/templates\/?$/,
    );
    for (const type of ["widget", "scene", "game"] as const) {
      expect(readJson(join(templatesDir, type, "package.json")).name).toBe(
        "__PKG_NAME__",
      );
    }
  });

  test("令牌替换与路径替换是纯函数", () => {
    const values = valuesFor("scene", "demo.garden");
    expect(
      substitutePlaceholders("__EXT_ID__/__SLUG__/__SDK_VERSION__", values),
    ).toBe("demo.garden/garden/0.4.0");
    expect(mapRelativePath("scenes/__SLUG__/index.html", values)).toBe(
      "scenes/garden/index.html",
    );
    expect(mapRelativePath("__PKG_NAME__.json", values)).toBe(
      "lull-scene-demo.json",
    );
  });
});

describe("widget 模板展开", () => {
  test("生成 npm 工程、清单与全部占位符替换", () => {
    const target = join(tempDir(), "my-tool");
    const values = valuesFor("widget", "my-tool");
    const created = createProjectFiles(values, { targetDir: target });

    for (const file of [
      "package.json",
      "widget.json",
      "index.html",
      "src/main.ts",
      "src/style.css",
      "tsconfig.json",
      "vite.config.ts",
      "agents.md",
      "readme.md",
    ]) {
      const actual =
        file === "agents.md"
          ? "AGENTS.md"
          : file === "readme.md"
            ? "README.md"
            : file;
      expect(created.files, `缺少 ${actual}`).toContain(actual);
    }
    expect(created.files).not.toContain("catalog.json");
    expect(created.files).not.toContain("game.json");
    expectNoPlaceholders(created.files, target);

    const pkg = readJson(join(target, "package.json")) as GeneratedPackageJson;
    expect(pkg.name).toBe("lull-widget-my-tool");
    expect(pkg.version).toBe("0.1.0");
    expect(pkg.private).toBe(true);
    expect(pkg.scripts).toMatchObject({
      dev: "vite",
      typecheck: "tsc --noEmit",
      check: "npm run build && lull-ext-tools check dist --strict",
    });
    expect(pkg.dependencies?.["@lull-ext/widget-sdk"]).toBe("0.3.1");
    expect(pkg.devDependencies?.["@lull-ext/extension-tools"]).toBe("0.1.0");
    expect(pkg.devDependencies?.vite).toBe("7.3.1");
    expect(pkg.devDependencies?.typescript).toBe("5.9.3");

    const manifest = readJson(join(target, "widget.json")) as GeneratedManifest;
    expect(manifest).toMatchObject({
      id: "my-tool",
      name: "My Tool",
      version: "0.1.0",
      type: "widget",
      entry: "index.html",
    });
  });
});

describe("scene 模板展开", () => {
  test("scene slug 目录重命名 + 清单 entry / tsconfig 同步", () => {
    const target = join(tempDir(), "demo.garden");
    const values = valuesFor("scene", "demo.garden");
    const created = createProjectFiles(values, { targetDir: target });

    expect(created.files).toContain("scenes/garden/index.html");
    expect(created.files).toContain("scenes/garden/src/main.ts");
    expect(created.files).toContain("scenes/garden/src/style.css");
    expect(created.files.some((file) => file.includes("__SLUG__"))).toBe(false);
    expect(created.files).not.toContain("widget.json");
    expect(created.files).not.toContain("game.json");
    expectNoPlaceholders(created.files, target);

    const catalog = readJson(join(target, "catalog.json")) as GeneratedManifest;
    expect(catalog.scenes?.length).toBe(1);
    const scene = catalog.scenes?.[0];
    expect(scene).toMatchObject({
      id: "demo.garden",
      name: "Demo Garden",
      version: "0.1.0",
      entry: "scenes/garden/index.html",
    });

    const tsconfig = readJson(join(target, "tsconfig.json")) as {
      include?: string[];
    };
    expect(tsconfig.include).toEqual(["scenes/garden/src"]);

    const pkg = readJson(join(target, "package.json")) as GeneratedPackageJson;
    expect(pkg.name).toBe("lull-scene-demo");
    expect(pkg.dependencies?.["@lull-ext/scene-sdk"]).toBe("0.4.0");
    expect(created.files).toContain("scenes/garden/src/style.css");
  });
});

describe("game 模板展开", () => {
  test("三角色入口 + 控制器清单 + SDK 依赖", () => {
    const target = join(tempDir(), "garden");
    const values = valuesFor("game", "garden");
    const created = createProjectFiles(values, { targetDir: target });

    expect(created.files).toContain("authority/index.html");
    expect(created.files).toContain("replica/index.html");
    expect(created.files).toContain("controllers/panel/index.html");
    expect(created.files).not.toContain("widget.json");
    expect(created.files).not.toContain("catalog.json");
    expectNoPlaceholders(created.files, target);

    const manifest = readJson(join(target, "game.json")) as GeneratedManifest;
    expect(manifest).toMatchObject({
      id: "garden",
      name: "Garden",
      version: "0.1.0",
      type: "game",
    });
    expect(manifest.entry).toEqual({
      authority: "authority/index.html",
      replica: "replica/index.html",
    });
    expect(manifest.controllers?.[0]).toMatchObject({
      id: "panel",
      entry: "controllers/panel/index.html",
    });

    const pkg = readJson(join(target, "package.json")) as GeneratedPackageJson;
    expect(pkg.name).toBe("lull-game-garden");
    expect(pkg.dependencies?.["@lull-ext/game-sdk"]).toBe("0.1.0");
    expect(pkg.devDependencies?.["@lull-ext/extension-tools"]).toBe("0.1.0");
  });
});

describe("二进制安全与路径重命名（假模板）", () => {
  test("含 NUL 的文件按字节复制，文本文件才做替换", () => {
    const templatesDir = join(tempDir("lull-create-fake-tpl-"), "templates");
    const binary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0x5f, 0x5f]);
    writeFile(join(templatesDir, "widget", "assets", "blob.bin"), binary);
    writeFile(
      join(templatesDir, "widget", "notes.txt"),
      "__EXT_NAME__ / __SLUG__",
    );
    writeFile(
      join(templatesDir, "widget", "scenes", "__SLUG__", "page.txt"),
      "__EXT_ID__",
    );

    const target = join(tempDir(), "fake-project");
    const values = valuesFor("widget", "my-tool");
    const created = createProjectFiles(values, {
      targetDir: target,
      templatesDir,
    });

    expect(
      readFileSync(join(target, "assets", "blob.bin")).equals(binary),
    ).toBe(true);
    expect(readFileSync(join(target, "notes.txt"), "utf8")).toBe(
      "My Tool / tool",
    );
    expect(
      readFileSync(join(target, "scenes", "tool", "page.txt"), "utf8"),
    ).toBe("my-tool");
    expect(created.files).toContain("scenes/tool/page.txt");
  });

  test("模板缺失时报错（由 CLI 转成 E_GENERATE）", () => {
    const templatesDir = tempDir("lull-create-empty-tpl-");
    expect(() =>
      createProjectFiles(valuesFor("game", "demo"), {
        targetDir: join(tempDir(), "out"),
        templatesDir,
      }),
    ).toThrow(/模板目录不存在/);
  });
});
