import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import type {
  MockConfig,
  MockGameConfig,
  MockSceneConfig,
  MockWidgetConfig,
} from "./mock-host/config.js";
import {
  buildConfigFor,
  buildInputFor,
  detectProject,
  lullExtension,
  MOCK_ENTRY,
  mockConfigFor,
  PREVIEW_PATH,
  previewHtml,
  sceneRenderBuiltUrl,
  urlPath,
} from "./vite.js";

const temps: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lull-vite-"));
  temps.push(dir);
  return dir;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function writeFile(path: string, content = ""): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function widgetProject(): string {
  const root = tempDir();
  writeFile(
    join(root, "index.html"),
    "<!doctype html><html><body></body></html>",
  );
  writeJson(join(root, "widget.json"), {
    schemaVersion: 2,
    type: "widget",
    id: "mock-widget",
    name: "Mock Widget",
    version: "1.2.3",
    license: "Apache-2.0",
    entry: "index.html",
    capabilities: ["widget.state"],
    window: { width: 420, height: 360, minWidth: 360, minHeight: 280 },
  });
  return root;
}

function sceneProject(): string {
  const root = tempDir();
  const entry = join(root, "scenes", "my-scene", "index.html");
  writeFile(entry, "<!doctype html><html><body></body></html>");
  writeJson(join(root, "catalog.json"), {
    schemaVersion: 1,
    scenes: [
      {
        schemaVersion: 1,
        type: "scene",
        id: "mock-scene",
        name: "Mock Scene",
        version: "0.1.0",
        license: "Apache-2.0",
        capabilities: [
          "wallpaper.viewport",
          "wallpaper.script",
          "wallpaper.params",
        ],
        entry: "scenes/my-scene/index.html",
        params: [
          {
            key: "speed",
            type: "number",
            label: "Speed",
            default: 1,
            min: 0,
            max: 2,
            step: 0.1,
          },
        ],
        compatibility: { hostApi: 6 },
      },
    ],
  });
  return root;
}

function gameProject(): string {
  const root = tempDir();
  for (const entry of [
    "authority/index.html",
    "replica/index.html",
    "controllers/pad/index.html",
  ]) {
    const path = join(root, entry);
    writeFile(path, "<!doctype html><html><body></body></html>");
  }
  writeJson(join(root, "game.json"), {
    schemaVersion: 1,
    type: "game",
    id: "mock-game",
    name: "Mock Game",
    version: "2.0.0",
    license: "Apache-2.0",
    hostApi: 1,
    entry: { authority: "authority/index.html", replica: "replica/index.html" },
    runtime: { authority: "host-tick", tickMs: 500, maxReplicas: 4 },
    state: { schemaVersion: 1, maxSizeBytes: 65536 },
    commands: { "pad.press": { label: "Press" } },
    controllers: [
      { id: "pad", label: "Pad", entry: "controllers/pad/index.html" },
      { id: "tray", label: "Tray", widgetId: "mock-widget" },
    ],
  });
  return root;
}

describe("detectProject", () => {
  test("detects widget and builds the default Vite layout", () => {
    const root = widgetProject();
    const project = detectProject(root);
    expect(project.kind).toBe("widget");
    if (project.kind !== "widget") return;
    expect(project.id).toBe("mock-widget");
    expect(project.entry).toBe("index.html");
    expect(urlPath(project.entry)).toBe("/index.html");

    const build = buildConfigFor(project);
    expect(build.outDir).toBe("dist");
    expect(build.assetsDir).toBe("assets");
    expect(build.copyPublicDir).not.toBe(false);
    expect(build.rollupOptions?.input).toBe(resolve(root, "index.html"));

    const mock = mockConfigFor(project);
    expect(mock.kind).toBe("widget");
    const widget = mock as MockWidgetConfig;
    expect(widget.url).toBe("/index.html");
    expect(widget.hostApi).toBe(1);
    expect(widget.manifest.id).toBe("mock-widget");
  });

  test("detects scene, keeps assets inside the entry directory and disables public copy", () => {
    const root = sceneProject();
    const project = detectProject(root);
    expect(project.kind).toBe("scene");
    if (project.kind !== "scene") return;
    expect(project.entry).toBe("scenes/my-scene/index.html");
    expect(project.slug).toBe("scenes/my-scene");
    expect(urlPath(project.entry)).toBe("/scenes/my-scene/index.html");

    const build = buildConfigFor(project);
    expect(build.assetsDir).toBe("scenes/my-scene/assets");
    expect(build.copyPublicDir).toBe(false);
    expect(build.rollupOptions?.input).toBe(
      resolve(root, "scenes/my-scene/index.html"),
    );

    const mock = mockConfigFor(project) as MockSceneConfig;
    expect(mock.kind).toBe("scene");
    expect(mock.url).toBe("/scenes/my-scene/index.html");
    expect(mock.slug).toBe("scenes/my-scene");
    expect(mock.hostApi).toBe(6);
  });

  test("detects game entries and multi-page inputs by role", () => {
    const root = gameProject();
    const project = detectProject(root);
    expect(project.kind).toBe("game");
    if (project.kind !== "game") return;
    expect(project.authority).toBe("authority/index.html");
    expect(project.replica).toBe("replica/index.html");
    expect(project.controllers).toEqual([
      { id: "pad", label: "Pad", entry: "controllers/pad/index.html" },
    ]);

    const input = buildInputFor(project);
    expect(input).toEqual({
      authority: resolve(root, "authority/index.html"),
      replica: resolve(root, "replica/index.html"),
      "controller-pad": resolve(root, "controllers/pad/index.html"),
    });
    const build = buildConfigFor(project);
    expect(build.assetsDir).toBe("assets");

    const mock = mockConfigFor(project) as MockGameConfig;
    expect(mock.kind).toBe("game");
    expect(mock.authority.url).toBe("/authority/index.html");
    expect(mock.replica?.url).toBe("/replica/index.html");
    expect(mock.controllers.map((controller) => controller.id)).toEqual([
      "pad",
    ]);
    expect(mock.controllers[0]?.url).toBe("/controllers/pad/index.html");
  });

  test("throws a clear error naming all expected manifests", () => {
    const root = tempDir();
    expect(() => detectProject(root)).toThrow(/widget\.json/);
    expect(() => detectProject(root)).toThrow(/catalog\.json/);
    expect(() => detectProject(root)).toThrow(/game\.json/);
    expect(() => detectProject(root)).toThrow(
      new RegExp(root.replace(/\\/g, "\\\\")),
    );
  });

  test("refuses to guess when several manifests exist", () => {
    const root = widgetProject();
    writeJson(join(root, "catalog.json"), { schemaVersion: 1, scenes: [] });
    expect(() => detectProject(root)).toThrow(/同时存在多种扩展清单/);
  });

  test("honours an explicit kind even when other manifests exist", () => {
    const root = widgetProject();
    writeJson(join(root, "catalog.json"), { schemaVersion: 1, scenes: [] });
    const project = detectProject(root, { kind: "widget" });
    expect(project.kind).toBe("widget");
  });
});

describe("previewHtml", () => {
  function previewFor(project: ReturnType<typeof detectProject>): {
    html: string;
    config: MockConfig;
  } {
    const config = mockConfigFor(project);
    return { html: previewHtml(config), config };
  }

  function embeddedConfig(html: string): MockConfig {
    const match =
      /<script type="application\/json" id="lull-mock-config">([\s\S]*?)<\/script>/.exec(
        html,
      );
    expect(match).not.toBeNull();
    const text = match?.[1] ?? "";
    return JSON.parse(text) as MockConfig;
  }

  test("contains the mandatory badge, iframe area, control panel and log panel", () => {
    const { html } = previewFor(detectProject(widgetProject()));
    expect(html).toContain("模拟宿主");
    expect(html).toContain("Mock host");
    expect(html).toContain('id="lull-stage"');
    expect(html).toContain('id="lull-controls"');
    expect(html).toContain('id="lull-log-lines"');
    expect(html).toContain('id="lull-clear-log"');
    expect(html).toContain('class="lull-badge"');
  });

  test("references the mock host as an ES module and passes config as JSON", () => {
    const { html, config } = previewFor(detectProject(sceneProject()));
    expect(html).toContain(
      `<script type="module" src="${MOCK_ENTRY}"></script>`,
    );
    expect(MOCK_ENTRY).toBe("/__lull__/mock/index.js");
    // 只有「配置 JSON + mock 模块」两个 script 标签，没有内联模拟逻辑。
    expect(html.match(/<script\b/g)?.length).toBe(2);
    const parsed = embeddedConfig(html);
    expect(parsed.kind).toBe(config.kind);
    expect(parsed.id).toBe(config.id);
    expect(parsed.manifest.scenes).toBeDefined();
  });

  test("escapes manifest strings so they cannot break out of the JSON script tag", () => {
    const root = widgetProject();
    const manifestPath = join(root, "widget.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<
      string,
      unknown
    >;
    manifest.description =
      "</script><script>globalThis.__pwned = true;</script>";
    writeJson(manifestPath, manifest);
    const { html } = previewFor(detectProject(root));
    expect(html).not.toContain("</script><script>globalThis.__pwned");
    expect(html).toContain("\\u003c/script\\u003e");
    const parsed = embeddedConfig(html);
    expect(parsed.manifest.description).toBe(
      "</script><script>globalThis.__pwned = true;</script>",
    );
  });

  test("badge text stays visible for all three kinds", () => {
    for (const project of [
      detectProject(widgetProject()),
      detectProject(sceneProject()),
      detectProject(gameProject()),
    ]) {
      const html = previewHtml(mockConfigFor(project));
      expect(html).toContain("模拟宿主 / Mock host");
      expect(html).toContain(
        `<script type="module" src="${MOCK_ENTRY}"></script>`,
      );
    }
  });
});

describe("sceneRenderBuiltUrl", () => {
  test("rewrites HTML references to be relative to the scene entry directory", () => {
    expect(
      sceneRenderBuiltUrl("scenes/my-scene/assets/index-abc.js", {
        type: "asset",
        hostId: "scenes/my-scene/index.html",
        hostType: "html",
        ssr: false,
      }),
    ).toBe("assets/index-abc.js");
    expect(
      sceneRenderBuiltUrl("scenes/deep/nested/assets/style.css", {
        type: "asset",
        hostId: "scenes/deep/nested/index.html",
        hostType: "html",
        ssr: false,
      }),
    ).toBe("assets/style.css");
  });

  test("leaves CSS / JS and public assets to Vite's default relative handling", () => {
    expect(
      sceneRenderBuiltUrl("scenes/my-scene/assets/dot.svg", {
        type: "asset",
        hostId: "index.css",
        hostType: "css",
        ssr: false,
      }),
    ).toBeUndefined();
    expect(
      sceneRenderBuiltUrl("scenes/my-scene/assets/chunk.js", {
        type: "asset",
        hostId: "scenes/my-scene/assets/index.js",
        hostType: "js",
        ssr: false,
      }),
    ).toBeUndefined();
    expect(
      sceneRenderBuiltUrl("favicon.svg", {
        type: "public",
        hostId: "scenes/my-scene/index.html",
        hostType: "html",
        ssr: false,
      }),
    ).toBeUndefined();
  });
});

describe("lullExtension", () => {
  test("returns a serve plugin and a build plugin", () => {
    const plugins = lullExtension();
    expect(Array.isArray(plugins)).toBe(true);
    expect(plugins.map((plugin) => plugin.name)).toEqual([
      "lull:extension:dev",
      "lull:extension:build",
    ]);
    expect(plugins[0]?.apply).toBe("serve");
    expect(plugins[1]?.apply).toBe("build");
  });

  test("does not resolve the project until Vite calls a hook", () => {
    // 仅构造插件不应读取文件系统；检测发生在 config() 里。
    expect(() => lullExtension({ kind: "widget", port: 5199 })).not.toThrow();
  });

  test("exposes a stable preview path", () => {
    expect(PREVIEW_PATH).toBe("/__lull__/preview");
  });
});
