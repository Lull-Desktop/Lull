#!/usr/bin/env node
/**
 * 校验 extension-compat.json 与仓库真实契约、SDK 版本、工具链版本一致。
 *
 * 契约矩阵是创建器模板与扩展产物的唯一版本事实源；一旦 Rust 常量、
 * SDK package.json 或根工具链升级而矩阵没跟上，这个脚本立刻失败。
 * 版本号有意"各自管理"：清单 schemaVersion、SDK 版本、桥协议版本、
 * 宿主 hostApi 是四条独立的线，不能合并成一个数字。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

function readJson(file) {
  return JSON.parse(readFileSync(join(root, file), "utf8"));
}

function readText(file) {
  return readFileSync(join(root, file), "utf8");
}

/** 从源码里精确取出 `NAME = <number>` 形式的常量；找不到本身就是错误。 */
function requireConstant(problems, file, name, actual, expected, label) {
  if (actual === null) {
    problems.push(`${file}: 找不到常量 ${name}，无法校验 ${label}`);
    return;
  }
  if (actual !== expected) {
    problems.push(`${label}: 期望 ${expected}，实际 ${actual}（${file} ${name}）`);
  }
}

function rustConstant(file, name) {
  const match = readText(file).match(
    new RegExp(`(?:pub )?const ${name}: [a-z0-9]+ = (\\d+);`),
  );
  return match ? Number(match[1]) : null;
}

function tsConstant(file, name) {
  const match = readText(file).match(new RegExp(`export const ${name} = (\\d+) as const;`));
  return match ? Number(match[1]) : null;
}

/** 把 "~5.9.3" / "^7.3.1" 这类范围收紧为模板要写入的精确版本。 */
function pinnedVersion(range, label) {
  const match = String(range).match(/(\d+\.\d+\.\d+)/);
  if (!match) {
    problems.push(`${label}: 无法从 "${range}" 解析精确版本`);
    return null;
  }
  return match[1];
}

const compat = readJson("extension-compat.json");
const rootManifest = readJson("package.json");

// 1) SDK 版本：矩阵必须与 packages/*/package.json 完全一致（不允许多列或漏列）。
const sdkVersions = new Map();
const packagesDir = join(root, "packages");
for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const manifestPath = join(packagesDir, entry.name, "package.json");
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (typeof manifest.name !== "string" || !manifest.name.startsWith("@lull-ext/")) continue;
  sdkVersions.set(manifest.name, manifest.version);
}
for (const [name, expected] of Object.entries(compat.sdk)) {
  if (!sdkVersions.has(name)) {
    problems.push(`extension-compat.json 列出的 ${name} 在 packages/ 下不存在`);
  } else if (sdkVersions.get(name) !== expected) {
    problems.push(`SDK 版本不同步：${name} matrix=${expected} package.json=${sdkVersions.get(name)}`);
  }
}
const toolVersions = compat.tools ?? {};
for (const [name, expected] of Object.entries(toolVersions)) {
  if (!sdkVersions.has(name)) {
    problems.push(`extension-compat.json 列出的工具包 ${name} 在 packages/ 下不存在`);
  } else if (sdkVersions.get(name) !== expected) {
    problems.push(`工具包版本不同步：${name} matrix=${expected} package.json=${sdkVersions.get(name)}`);
  }
}
for (const [name, version] of sdkVersions) {
  if (!(name in compat.sdk) && !(name in toolVersions)) {
    problems.push(`packages/ 下的 ${name}@${version} 未登记进 extension-compat.json 的 sdk/tools 表`);
  }
}

// 2) 宿主契约常量：Rust/TS 是事实源，矩阵抄写必须与之一致。
const widget = compat.contracts.widget;
requireConstant(
  problems,
  "src-tauri/src/widget_package/manifest.rs",
  "SCHEMA_VERSION",
  rustConstant("src-tauri/src/widget_package/manifest.rs", "SCHEMA_VERSION"),
  widget.manifestSchemaVersion,
  "widget manifestSchemaVersion",
);
requireConstant(
  problems,
  "src-tauri/src/widget_package/manifest.rs",
  "HOST_API",
  rustConstant("src-tauri/src/widget_package/manifest.rs", "HOST_API"),
  widget.hostApi,
  "widget hostApi",
);
requireConstant(
  problems,
  "src-tauri/src/widget_package/mod.rs",
  "PROTOCOL_VERSION",
  rustConstant("src-tauri/src/widget_package/mod.rs", "PROTOCOL_VERSION"),
  widget.bridgeProtocolVersion,
  "widget bridgeProtocolVersion",
);

const game = compat.contracts.game;
requireConstant(
  problems,
  "src-tauri/src/game_package/manifest.rs",
  "SCHEMA_VERSION",
  rustConstant("src-tauri/src/game_package/manifest.rs", "SCHEMA_VERSION"),
  game.manifestSchemaVersion,
  "game manifestSchemaVersion",
);
requireConstant(
  problems,
  "src-tauri/src/game_package/manifest.rs",
  "HOST_API",
  rustConstant("src-tauri/src/game_package/manifest.rs", "HOST_API"),
  game.hostApi,
  "game hostApi",
);
requireConstant(
  problems,
  "src-tauri/src/game/protocol.rs",
  "PROTOCOL_VERSION",
  rustConstant("src-tauri/src/game/protocol.rs", "PROTOCOL_VERSION"),
  game.bridgeProtocolVersion,
  "game bridgeProtocolVersion",
);

const scene = compat.contracts.scene;
requireConstant(
  problems,
  "src-tauri/src/content_package/manifest.rs",
  "CATALOG_SCHEMA_VERSION",
  rustConstant("src-tauri/src/content_package/manifest.rs", "CATALOG_SCHEMA_VERSION"),
  scene.catalogSchemaVersion,
  "scene catalogSchemaVersion",
);
requireConstant(
  problems,
  "src/sdk/scene/manifest.ts",
  "SCENE_SCHEMA_VERSION",
  tsConstant("src/sdk/scene/manifest.ts", "SCENE_SCHEMA_VERSION"),
  scene.sceneSchemaVersion,
  "scene sceneSchemaVersion",
);
requireConstant(
  problems,
  "src/sdk/scene/manifest.ts",
  "SCENE_HOST_API",
  tsConstant("src/sdk/scene/manifest.ts", "SCENE_HOST_API"),
  scene.hostApi,
  "scene hostApi",
);
requireConstant(
  problems,
  "src/scenes/scene-bridge.ts",
  "SCENE_BRIDGE_PROTOCOL",
  tsConstant("src/scenes/scene-bridge.ts", "SCENE_BRIDGE_PROTOCOL"),
  scene.bridgeProtocolVersion,
  "scene bridgeProtocolVersion",
);
requireConstant(
  problems,
  "src/sdk/scene/audio.ts",
  "AUDIO_PROTOCOL",
  tsConstant("src/sdk/scene/audio.ts", "AUDIO_PROTOCOL"),
  scene.audioProtocolVersion,
  "scene audioProtocolVersion",
);

const media = compat.contracts.media;
requireConstant(
  problems,
  "packages/media-sdk/src/protocol.ts",
  "MEDIA_PROTOCOL",
  tsConstant("packages/media-sdk/src/protocol.ts", "MEDIA_PROTOCOL"),
  media.protocolVersion,
  "media protocolVersion",
);

const slot = compat.contracts.slot;
requireConstant(
  problems,
  "src-tauri/src/extension/slots/defs.rs",
  "SLOT_API_VERSION",
  rustConstant("src-tauri/src/extension/slots/defs.rs", "SLOT_API_VERSION"),
  slot.apiVersion,
  "slot apiVersion",
);

// 3) 工具链：模板写入的 Vite / TypeScript / esbuild 必须是本轮验证过的精确版本。
const devDependencies = rootManifest.devDependencies ?? {};
const toolchain = compat.toolchain;
for (const name of ["vite", "typescript", "esbuild"]) {
  if (!(name in devDependencies)) {
    problems.push(`根 package.json devDependencies 缺少 ${name}`);
    continue;
  }
  const expected = toolchain[name];
  const actual = pinnedVersion(devDependencies[name], `devDependencies.${name}`);
  if (actual && actual !== expected) {
    problems.push(`工具链版本不同步：${name} matrix=${expected} devDependencies=${devDependencies[name]}`);
  }
}

// 4) 发布单元命名必须固定：创建器与技能文档引用的就是这几个名字。
for (const [key, value] of Object.entries(compat.units)) {
  if (typeof value !== "string" || value.trim() === "") problems.push(`units.${key} 必须是非空字符串`);
}
if (!compat.units.createCli.startsWith("@lull-ext/")) problems.push("units.createCli 必须位于 @lull-ext/ scope");
if (!compat.units.extensionTools.startsWith("@lull-ext/")) {
  problems.push("units.extensionTools 必须位于 @lull-ext/ scope");
}

// 5) 开发工具包内置的契约常量必须与矩阵一致（npm 包不能读主仓 JSON，只能硬编码）。
const toolsConstantsFile = "packages/extension-tools/src/validate/constants.ts";
if (!existsSync(join(root, toolsConstantsFile))) {
  problems.push(`${toolsConstantsFile} 不存在：开发工具包缺失契约常量`);
} else {
  const toolsText = readText(toolsConstantsFile);
  const sceneApi = toolsText.match(/export const SCENE_HOST_API = (\d+);/);
  requireConstant(problems, toolsConstantsFile, "SCENE_HOST_API", sceneApi ? Number(sceneApi[1]) : null, scene.hostApi, "extension-tools scene hostApi");
  for (const kind of ["game", "scene", "widget"]) {
    const match = toolsText.match(
      new RegExp(
        `${kind}: \\{\\s*manifestFile: "([^"]+)",\\s*manifestSchemaVersion: (\\d+),\\s*hostApi: (\\d+|SCENE_HOST_API),\\s*artifactSuffix: "([^"]+)",?\\s*\\}`,
        "s",
      ),
    );
    const contract = compat.contracts[kind];
    if (!match) {
      problems.push(`${toolsConstantsFile}: 找不到 ${kind} 契约常量`);
      continue;
    }
    const [, manifestFile, schemaVersion, hostApiRaw, artifactSuffix] = match;
    const hostApi = hostApiRaw === "SCENE_HOST_API" ? (sceneApi ? Number(sceneApi[1]) : null) : Number(hostApiRaw);
    if (manifestFile !== contract.manifestFile) {
      problems.push(`extension-tools ${kind}.manifestFile=${manifestFile} 与矩阵 ${contract.manifestFile} 不一致`);
    }
    const expectedSchemaVersion = kind === "scene" ? contract.catalogSchemaVersion : contract.manifestSchemaVersion;
    if (Number(schemaVersion) !== expectedSchemaVersion) {
      problems.push(`extension-tools ${kind}.manifestSchemaVersion=${schemaVersion} 与矩阵 ${expectedSchemaVersion} 不一致`);
    }
    if (hostApi !== contract.hostApi) {
      problems.push(`extension-tools ${kind}.hostApi=${String(hostApi)} 与矩阵 ${contract.hostApi} 不一致`);
    }
    if (artifactSuffix !== contract.artifactSuffix) {
      problems.push(`extension-tools ${kind}.artifactSuffix=${artifactSuffix} 与矩阵 ${contract.artifactSuffix} 不一致`);
    }
  }
}

// 6) 创建器内置的版本常量必须与矩阵一致：npm 包不能读主仓 JSON，只能硬编码。
//    创建器把这些精确版本写进生成工程的 package.json / 清单，漂移会产出装不上的工程。
const creatorVersionsFile = "packages/create-extension/src/versions.ts";
if (!existsSync(join(root, creatorVersionsFile))) {
  problems.push(`${creatorVersionsFile} 不存在：创建器包缺失版本常量`);
} else {
  const creatorText = readText(creatorVersionsFile);
  const pinnedString = (name) => {
    const match = creatorText.match(new RegExp(`export const ${name} = "([^"]+)";`));
    return match ? match[1] : null;
  };
  const requirePinned = (name, expected, label) => {
    const actual = pinnedString(name);
    if (actual === null) {
      problems.push(`${creatorVersionsFile}: 找不到常量 ${name}，无法校验 ${label}`);
      return;
    }
    if (expected === undefined) {
      problems.push(`extension-compat.json 缺少 ${label} 的登记项，无法与 ${creatorVersionsFile} 比对`);
      return;
    }
    if (actual !== expected) {
      problems.push(`${label}: matrix=${expected} ${creatorVersionsFile}=${actual}`);
    }
  };
  requirePinned(
    "CREATE_VERSION",
    compat.tools["@lull-ext/create-extension"],
    "创建器自身版本（tools[@lull-ext/create-extension]）",
  );
  requirePinned(
    "EXTENSION_TOOLS_VERSION",
    compat.tools["@lull-ext/extension-tools"],
    "创建器 @lull-ext/extension-tools 版本",
  );
  requirePinned("VITE_VERSION", compat.toolchain.vite, "创建器 vite 版本");
  requirePinned("TYPESCRIPT_VERSION", compat.toolchain.typescript, "创建器 typescript 版本");
  requirePinned("NODE_MINIMUM", compat.toolchain.node.minimum, "创建器 node.minimum");

  const creatorSdkPackages = {
    game: "@lull-ext/game-sdk",
    scene: "@lull-ext/scene-sdk",
    widget: "@lull-ext/widget-sdk",
  };
  for (const [kind, sdkName] of Object.entries(creatorSdkPackages)) {
    const match = creatorText.match(new RegExp(`^\\s*${kind}: "([^"]+)",`, "m"));
    if (!match) {
      problems.push(`${creatorVersionsFile}: 找不到 SDK_VERSIONS.${kind}，无法校验 ${sdkName}`);
      continue;
    }
    const expected = compat.sdk[sdkName];
    if (expected === undefined) {
      problems.push(`extension-compat.json 的 sdk 表缺少 ${sdkName}（创建器 ${kind} 模板依赖）`);
      continue;
    }
    if (match[1] !== expected) {
      problems.push(
        `SDK 版本不同步：${sdkName}（创建器 ${kind} 模板）matrix=${expected} ${creatorVersionsFile}=${match[1]}`,
      );
    }
  }
}

if (problems.length > 0) {
  process.stderr.write("[compat] extension-compat.json 与仓库契约不一致：\n");
  for (const problem of problems) process.stderr.write(`  - ${problem}\n`);
  process.exit(1);
}
process.stdout.write(
  `[compat] 通过：${Object.keys(compat.contracts).length} 组契约、${sdkVersions.size} 个发布单元、` +
    `${Object.keys(compat.toolchain).length - 1} 个工具链版本与源码一致\n`,
);