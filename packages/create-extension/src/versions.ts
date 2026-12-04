/**
 * 创建器写入模板的精确版本。
 *
 * npm 包不能读取主仓的 `extension-compat.json`，因此这里硬编码一份；
 * `scripts/check-extension-compat.mjs` 会解析本文件并逐项与兼容矩阵比对，
 * 任何漂移都会让 `pnpm compat:check` 失败。
 *
 * 约定：模板只写精确版本，不写 `^` / `~` / `latest`。
 */
import type { ExtensionType } from "./types.js";

/** `@lull-ext/create-extension` 自身的版本（与 package.json 一致，由 compat 脚本核对）。 */
export const CREATE_VERSION = "0.1.0";

/** 模板基线版本：写进成功 JSON 的 `templateVersion`，随模板一起演进。 */
export const TEMPLATE_VERSION = "0.1.0";

/** 新工程 manifest / package.json 的初始扩展版本。 */
export const INITIAL_EXTENSION_VERSION = "0.1.0";

/** 三类扩展各用哪个 SDK；版本取自 extension-compat.json 的 `sdk` 表。 */
export const SDK_VERSIONS: Record<ExtensionType, string> = {
  game: "0.1.0",
  scene: "0.4.0",
  widget: "0.3.1",
};

/** `@lull-ext/extension-tools` 版本（extension-compat.json 的 `tools` 表）。 */
export const EXTENSION_TOOLS_VERSION = "0.1.0";

/** 模板 devDependencies 里固定的 Vite 精确版本。 */
export const VITE_VERSION = "7.3.1";

/** 模板 devDependencies 里固定的 TypeScript 精确版本。 */
export const TYPESCRIPT_VERSION = "5.9.3";

/** 创建器与生成工程要求的 Node 最低版本。 */
export const NODE_MINIMUM = "22.12.0";

/** 推荐的 Node 版本线（文档与报错提示用）。 */
export const NODE_RECOMMENDED = "24";
