/**
 * 创建器共享类型：扩展类型、子进程结果、命令行结果与结构化错误。
 *
 * JSON 契约（schemaVersion 1）与 `@lull-ext/extension-tools` 的 CLI 保持一致：
 * stdout 只出现单个 JSON 对象，进度与子进程日志走 stderr。
 */

/** 三类扩展；与模板目录名、清单类型一一对应。 */
export type ExtensionType = "game" | "scene" | "widget";

/** 错误发生在哪个阶段；Agent 可据此决定重试还是交接。 */
export type ErrorStage =
  | "args"
  | "env"
  | "dir"
  | "deps"
  | "generate"
  | "install"
  | "verify";

/** 结构化错误码（退出码：E_ARGS = 2，其余 = 1）。 */
export type ErrorCode =
  | "E_ARGS"
  | "E_ENV"
  | "E_DIR_NOT_EMPTY"
  | "E_EXISTS"
  | "E_GENERATE"
  | "E_INSTALL"
  | "E_VERIFY";

/** 可执行的恢复建议：命令 + 参数数组 + 工作目录（不经过 shell 拼接）。 */
export interface RecoverCommand {
  command: string;
  args: string[];
  cwd: string;
}

/** `spawnSync` 的归一化结果（子进程无法启动时 status 为 null）。 */
export interface SpawnResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface SpawnOptions {
  cwd: string;
}

/** 子进程执行器；测试注入假实现即可完全离线。 */
export type Runner = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => SpawnResult;

/** `run()` 的返回值：stdout / stderr 已按 JSON 模式分流，main() 只负责写出。 */
export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** 环境检查结果；失败时写进错误 JSON 的 `environment` 字段。 */
export interface EnvironmentReport {
  node: { required: string; actual: string; ok: boolean };
  npm: { required: string; actual: string; ok: boolean };
}
