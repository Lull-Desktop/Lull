/**
 * `@lull-ext/create-extension` 公共入口：创建流程（`run` / `main`）与可复用的纯逻辑。
 *
 * 生成工程依赖包内 `templates/`；npm 包不读取主仓的 extension-compat.json，
 * 版本常量在 `versions.ts` 里硬编码，并由主仓脚本 `scripts/check-extension-compat.mjs` 核对。
 */
export { main, type RunOptions, run } from "./cli.js";
export {
  checkEnvironment,
  defaultRunner,
  parseVersion,
  satisfiesMinimum,
  splitOutput,
} from "./commands.js";
export {
  type DependencyRewrite,
  findLocalTarball,
  localTarballSpec,
  MissingTarballError,
  rewriteLocalDependencies,
  tarballPrefix,
} from "./dependencies.js";
export {
  ALLOWED_DIRECTORY_ENTRIES,
  type DirectoryInspection,
  inspectTargetDirectory,
  MANIFEST_FILES,
} from "./directory.js";
export {
  deriveIdFromProjectName,
  humanizeExtensionName,
  ID_PATTERNS,
  isExtensionType,
  MAX_PACKAGE_NAME_LENGTH,
  packageNameFor,
  packageSlugFor,
  parseTypeToken,
  sceneSlug,
  suggestExtensionId,
  TYPE_CHOICES,
  validateExtensionId,
} from "./naming.js";
export {
  type CreatedProject,
  type CreateProjectOptions,
  createProjectFiles,
  defaultTemplatesDir,
  mapRelativePath,
  PLACEHOLDER_TOKENS,
  substitutePlaceholders,
  type TemplateValues,
  tokenMap,
} from "./templates.js";
export type {
  CommandResult,
  EnvironmentReport,
  ErrorCode,
  ErrorStage,
  ExtensionType,
  RecoverCommand,
  Runner,
  SpawnOptions,
  SpawnResult,
} from "./types.js";
export {
  CREATE_VERSION,
  EXTENSION_TOOLS_VERSION,
  INITIAL_EXTENSION_VERSION,
  NODE_MINIMUM,
  NODE_RECOMMENDED,
  SDK_VERSIONS,
  TEMPLATE_VERSION,
  TYPESCRIPT_VERSION,
  VITE_VERSION,
} from "./versions.js";
