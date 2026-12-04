/**
 * 三类扩展的契约常量。
 *
 * 这些值必须与仓库根 `extension-compat.json`（以及宿主 Rust/TS 常量）一致；
 * `scripts/check-extension-compat.mjs` 会核对本文件，改宿主契约却漏改这里会失败。
 */
import type { ExtensionType } from "../types.js";

export const EXTENSION_TYPES: readonly ExtensionType[] = [
  "game",
  "scene",
  "widget",
];

export const SCENE_HOST_API = 6;

export interface Contract {
  manifestFile: string;
  manifestSchemaVersion: number;
  hostApi: number;
  artifactSuffix: string;
}

export const CONTRACTS: Record<ExtensionType, Contract> = {
  game: {
    manifestFile: "game.json",
    manifestSchemaVersion: 1,
    hostApi: 1,
    artifactSuffix: ".lull-game.zip",
  },
  scene: {
    manifestFile: "catalog.json",
    manifestSchemaVersion: 1,
    hostApi: SCENE_HOST_API,
    artifactSuffix: ".zip",
  },
  widget: {
    manifestFile: "widget.json",
    manifestSchemaVersion: 2,
    hostApi: 1,
    artifactSuffix: ".lull-widget.zip",
  },
};

/** widget 摘要跳过点号路径；scene 覆盖入口目录全部文件；game 跳过点号路径。 */
export const DIGEST_INCLUDE_DOT: Record<ExtensionType, boolean> = {
  game: false,
  scene: true,
  widget: false,
};
