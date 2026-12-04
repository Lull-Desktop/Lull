/**
 * `@lull-ext/extension-tools` 公共入口：摘要、ZIP、校验与打包。
 *
 * 设计意图：创建器、生成的工程与仓库内脚本共用同一份实现，避免摘要/ZIP
 * 出现 Node 侧多套算法。Vite 插件与模拟宿主在 `./vite` 子入口（开发模式专用）。
 */

export { main, run } from "./cli.js";

export {
  type CollectOptions,
  collectFiles,
  computeDigest,
  contentPackageDigest,
  DIGEST_SCHEMES,
  directoryStats,
  INTEGRITY_FILE,
  integrityBytes,
  integrityRecord,
  type PackageFile,
  packageRootDigest,
  readDeclaredIntegrity,
  scenePackageDir,
  toPosixPath,
  writeIntegrity,
} from "./digest.js";
export {
  PackError,
  type PackOptions,
  packExtension,
  packSize,
} from "./pack.js";
export type {
  ExtensionType,
  IntegrityRecord,
  Issue,
  IssueSeverity,
  PackResult,
  ValidationReport,
} from "./types.js";
export { SCENE_HOST_API } from "./validate/constants.js";
export {
  CONTRACTS,
  detectKind,
  EXTENSION_TYPES,
  formatReport,
  GAME_CAPABILITIES,
  SCENE_CAPABILITIES,
  SCENE_PARAM_TYPES,
  SCENE_PLATFORMS,
  summarizeIssues,
  type ValidateOptions,
  validateGame,
  validatePackage,
  validateScene,
  validateWidget,
  WIDGET_CAPABILITIES,
  WIDGET_SLOTS,
} from "./validate/index.js";
export {
  assertSafeZipEntry,
  createZip,
  toZipEntries,
  writeZip,
  type ZipEntry,
  type ZipOptions,
} from "./zip.js";
