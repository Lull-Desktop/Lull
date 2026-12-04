/**
 * `create-lull-extension` 命令行：生成 Lull 扩展工程、安装依赖、校验。
 *
 * 输出契约（与 Agent / 技能对接，schemaVersion 1）：
 * - `--json` 模式 stdout 只有最终的一个 JSON 对象，进度与子进程日志全部走 stderr
 *   （子进程日志带 `[npm]` 前缀）；
 * - 非 JSON 模式输出人类可读步骤与最终摘要；
 * - 退出码：0 成功、1 运行失败（E_ENV / E_DIR_NOT_EMPTY / E_EXISTS / E_GENERATE /
 *   E_INSTALL / E_VERIFY）、2 用法错误（E_ARGS）。
 */
import { mkdirSync, readSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { checkEnvironment, defaultRunner, splitOutput } from "./commands.js";
import {
  MissingTarballError,
  rewriteLocalDependencies,
} from "./dependencies.js";
import { canonicalDirectory, inspectTargetDirectory } from "./directory.js";
import {
  deriveIdFromProjectName,
  humanizeExtensionName,
  ID_PATTERNS,
  packageNameFor,
  parseTypeToken,
  sceneSlug,
  suggestExtensionId,
  TYPE_CHOICES,
  validateExtensionId,
} from "./naming.js";
import {
  createProjectFiles,
  defaultTemplatesDir,
  type TemplateValues,
} from "./templates.js";
import type {
  CommandResult,
  EnvironmentReport,
  ErrorCode,
  ErrorStage,
  ExtensionType,
  RecoverCommand,
  Runner,
  SpawnResult,
} from "./types.js";
import {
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

const SCHEMA_VERSION = 1;

const HELP_TEXT = `create-lull-extension v${CREATE_VERSION} — Lull 扩展工程创建器

用法
  create-lull-extension [dir] --type game|scene|widget [选项]

选项
  --type <type>      扩展类型：game / scene / widget（--json 模式必填；TTY 下可交互选择）
  --name <name>      扩展展示名，默认由 id 逐段首字母大写生成
  --id <id>          扩展 id，默认由目标目录名派生
  --json             只输出单个 JSON 结果对象（stdout），进度与子进程日志走 stderr
  --no-install       跳过 npm install（同时也不会执行校验）
  --no-verify        跳过 npm run check（仅当执行了安装）
  --deps <dir>       本地 tarball 模式：把 @lull-ext/* 依赖改写为 file:<dir>/<tarball>.tgz
  --help, -h         显示帮助
  --version, -v      显示版本

行为
  - 创建发生在给定目录内部；目录必须为空，或只包含 .git / .gitignore / .DS_Store；
  - 目录里已有 widget.json / catalog.json / game.json 时报 E_EXISTS，不删除、不重建；
  - 默认执行 npm install --no-audit --no-fund，成功后再执行 npm run check；
  - 退出码：0 成功；1 运行失败（E_ENV / E_DIR_NOT_EMPTY / E_EXISTS / E_GENERATE /
    E_INSTALL / E_VERIFY）；2 用法错误（E_ARGS）。

示例
  create-lull-extension my-widget --type widget
  create-lull-extension . --type scene --name "极光" --json
  create-lull-extension demo --type game --deps artifacts/sdk --json
`;

interface ParsedArgs {
  dir?: string;
  type?: ExtensionType;
  name?: string;
  id?: string;
  json: boolean;
  noInstall: boolean;
  noVerify: boolean;
  deps?: string;
  help: boolean;
  version: boolean;
  error?: string;
}

function splitFlag(argument: string): { flag: string; inline?: string } {
  const body = argument.replace(/^-+/, "");
  const separator = body.indexOf("=");
  if (separator === -1) return { flag: body };
  return {
    flag: body.slice(0, separator),
    inline: body.slice(separator + 1),
  };
}

/** 解析 argv；遇到非法参数不会抛错，而是把第一条错误记在 `error` 里（help/version 仍优先）。 */
function parseArgs(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    json: false,
    noInstall: false,
    noVerify: false,
    help: false,
    version: false,
  };
  const positional: string[] = [];
  const setError = (message: string): void => {
    parsed.error ??= message;
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;
    if (!argument.startsWith("-")) {
      positional.push(argument);
      continue;
    }
    const { flag, inline } = splitFlag(argument);
    if (flag === "help" || flag === "h") {
      parsed.help = true;
      continue;
    }
    if (flag === "version" || flag === "v") {
      parsed.version = true;
      continue;
    }
    if (flag === "json") {
      parsed.json = true;
      continue;
    }
    if (flag === "no-install") {
      parsed.noInstall = true;
      continue;
    }
    if (flag === "no-verify") {
      parsed.noVerify = true;
      continue;
    }
    if (
      flag === "type" ||
      flag === "name" ||
      flag === "id" ||
      flag === "deps"
    ) {
      let value = inline;
      if (value === undefined) {
        const candidate = argv[index + 1];
        if (candidate === undefined || candidate.startsWith("-")) {
          setError(`--${flag} 需要一个值`);
          continue;
        }
        value = candidate;
        index += 1;
      }
      if (flag === "type") {
        const type = parseTypeToken(value);
        if (type === undefined) {
          setError(
            `--type 只能是 game / scene / widget（也接受 games / scenes / widgets 或 1 / 2 / 3），实际 "${value}"`,
          );
          continue;
        }
        parsed.type = type;
        continue;
      }
      if (value.trim() === "") {
        setError(`--${flag} 不能为空`);
        continue;
      }
      if (flag === "name") parsed.name = value;
      else if (flag === "id") parsed.id = value;
      else parsed.deps = value;
      continue;
    }
    setError(`未知参数：${argument}`);
  }

  if (positional.length > 1) {
    setError(
      `最多只能指定一个目录参数，实际收到 ${positional.length} 个：${positional.join(" ")}`,
    );
  } else if (positional.length === 1) {
    parsed.dir = positional[0];
  }
  return parsed;
}

function formatRecoverCommand(command: RecoverCommand): string {
  const args = command.args.map((argument) =>
    /[\s"]/.test(argument) ? JSON.stringify(argument) : argument,
  );
  return `cd ${JSON.stringify(command.cwd)} && ${command.command} ${args.join(" ")}`;
}

function nextCommands(directory: string): RecoverCommand[] {
  return [
    { command: "npm", args: ["run", "dev"], cwd: directory },
    { command: "npm", args: ["run", "typecheck"], cwd: directory },
    { command: "npm", args: ["run", "check"], cwd: directory },
    { command: "npm", args: ["run", "pack"], cwd: directory },
  ];
}

function typeRecoverCommands(
  dirArgument: string,
  cwd: string,
  json: boolean,
): RecoverCommand[] {
  return TYPE_CHOICES.map((choice) => ({
    command: "npx",
    args: [
      "-y",
      "@lull-ext/create-extension",
      dirArgument,
      "--type",
      choice.type,
      ...(json ? ["--json"] : []),
    ],
    cwd,
  }));
}

function usageRecoverCommands(cwd: string): RecoverCommand[] {
  return [
    {
      command: "npx",
      args: ["-y", "@lull-ext/create-extension", "--help"],
      cwd,
    },
  ];
}

/** 同步读取一行 stdin（交互提示只发生在 TTY，终端自身负责回显）。 */
function readLineSync(): string | null {
  const chunks: Buffer[] = [];
  const byte = Buffer.alloc(1);
  let sawAny = false;
  for (;;) {
    let read = 0;
    try {
      read = readSync(0, byte, 0, 1, null);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EINTR") continue;
      return null;
    }
    if (read === 0) {
      return sawAny ? Buffer.concat(chunks).toString("utf8") : null;
    }
    sawAny = true;
    const value = byte[0] ?? 0;
    if (value === 0x0a) break;
    if (value === 0x0d) continue;
    chunks.push(Buffer.from([value]));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface RunOptions {
  /** 解析相对路径 / 作为 recoverCommands 工作目录的基准，默认 process.cwd()。 */
  cwd?: string;
  /** 子进程执行器；测试注入假实现即可完全离线。 */
  runner?: Runner;
  /** 是否允许交互提示；默认按 stdin/stdout 的 TTY 判断。 */
  isTTY?: boolean;
  /** 交互读取函数；默认写提示到 stdout 并同步读一行。 */
  readChoice?: (prompt: string) => string | null;
  /** 交互提示的写出函数（仅在交互模式下使用）。 */
  write?: (text: string) => void;
  /** 模板根目录覆盖（测试用）。 */
  templatesDir?: string;
}

interface FailureExtras {
  directory?: string;
  suggestedId?: string;
  installed?: boolean;
  verified?: boolean;
  manifest?: string;
  environment?: EnvironmentReport;
  detail?: Record<string, unknown>;
}

/** 执行一次创建流程；返回 stdout / stderr 与退出码（main 负责写出）。 */
export function run(
  argv: readonly string[],
  options: RunOptions = {},
): CommandResult {
  const cwd = options.cwd ?? process.cwd();
  const runner = options.runner ?? defaultRunner;
  const json = argv.includes("--json");
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  const note = (message: string): void => {
    (json ? stderrChunks : stdoutChunks).push(`${message}\n`);
  };
  const finish = (exitCode: number, stdout?: string): CommandResult => ({
    exitCode,
    stdout: stdout ?? stdoutChunks.join(""),
    stderr: stderrChunks.join(""),
  });
  const forwardChild = (result: SpawnResult): void => {
    const chunks = json ? stderrChunks : stdoutChunks;
    for (const line of splitOutput(result)) chunks.push(`[npm] ${line}\n`);
  };
  const fail = (
    code: ErrorCode,
    stage: ErrorStage,
    message: string,
    recoverCommands: RecoverCommand[],
    extras: FailureExtras = {},
  ): CommandResult => {
    const errorPayload: Record<string, unknown> = {
      code,
      stage,
      message,
      recoverCommands,
    };
    if (extras.suggestedId !== undefined) {
      errorPayload.suggestedId = extras.suggestedId;
    }
    if (extras.detail !== undefined) Object.assign(errorPayload, extras.detail);

    const payload: Record<string, unknown> = {
      schemaVersion: SCHEMA_VERSION,
      ok: false,
      command: "create",
    };
    if (extras.directory !== undefined) payload.directory = extras.directory;
    if (extras.suggestedId !== undefined) {
      payload.suggestedId = extras.suggestedId;
    }
    if (extras.manifest !== undefined) payload.manifest = extras.manifest;
    if (extras.installed !== undefined) payload.installed = extras.installed;
    if (extras.verified !== undefined) payload.verified = extras.verified;
    if (extras.environment !== undefined) {
      payload.environment = extras.environment;
    }
    payload.error = errorPayload;

    const exitCode = code === "E_ARGS" ? 2 : 1;
    if (!json) {
      stderrChunks.push(`[${code}] ${message}\n`);
      for (const command of recoverCommands) {
        stderrChunks.push(`  可尝试：${formatRecoverCommand(command)}\n`);
      }
    }
    return finish(
      exitCode,
      json ? `${JSON.stringify(payload, null, 2)}\n` : undefined,
    );
  };

  const parsed = parseArgs(argv);
  if (parsed.help) return finish(0, HELP_TEXT);
  if (parsed.version) return finish(0, `${CREATE_VERSION}\n`);

  const dirArgument = parsed.dir ?? ".";
  if (parsed.error !== undefined) {
    return fail("E_ARGS", "args", parsed.error, usageRecoverCommands(cwd));
  }

  // 1) 扩展类型：JSON / 非 TTY 必须显式传入，TTY 下交互选择。
  let type = parsed.type;
  if (type === undefined) {
    const message = "--type 是必填项（game / scene / widget）";
    if (json) {
      return fail(
        "E_ARGS",
        "args",
        `${message}；--json 模式不会交互提示，请显式传入 --type。`,
        typeRecoverCommands(dirArgument, cwd, true),
      );
    }
    const isTTY =
      options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!isTTY) {
      return fail(
        "E_ARGS",
        "args",
        `${message}；当前不是交互终端（非 TTY），请显式传入 --type。`,
        typeRecoverCommands(dirArgument, cwd, false),
      );
    }
    const write =
      options.write ??
      ((text: string): void => void process.stdout.write(text));
    const readChoice = options.readChoice ?? defaultReadChoice;
    write(
      `${[
        "请选择要创建的扩展类型：",
        "  1) games",
        "  2) scenes",
        "  3) widgets",
        "输入 1/2/3 或类型名（games / scenes / widgets）：",
      ].join("\n")}\n`,
    );
    let selected: ExtensionType | undefined;
    for (let attempt = 0; attempt < 3 && selected === undefined; attempt += 1) {
      const answer = readChoice("> ");
      if (answer === null) break;
      selected = parseTypeToken(answer);
      if (selected === undefined) {
        write(
          "无法识别类型选择，请输入 1、2、3 或 games / scenes / widgets。\n",
        );
      }
    }
    if (selected === undefined) {
      return fail(
        "E_ARGS",
        "args",
        "--type 未指定且交互选择失败（需要 game / scene / widget）。",
        typeRecoverCommands(dirArgument, cwd, false),
      );
    }
    type = selected;
  }

  // 2) 环境检查：Node >= 22.12 且 npm 可执行；失败时不生成任何文件。
  const environment = checkEnvironment(runner, cwd);
  if (!environment.node.ok || !environment.npm.ok) {
    const problems: string[] = [];
    if (!environment.node.ok) {
      problems.push(
        `Node 版本不足：需要 >= ${NODE_MINIMUM}（推荐 Node ${NODE_RECOMMENDED}），实际 ${environment.node.actual}`,
      );
    }
    if (!environment.npm.ok) {
      problems.push(
        `npm 不可用：需要 npm --version 能成功执行，实际 ${environment.npm.actual}`,
      );
    }
    return fail(
      "E_ENV",
      "env",
      problems.join("；"),
      [
        { command: "node", args: ["--version"], cwd },
        { command: "npm", args: ["--version"], cwd },
      ],
      { environment },
    );
  }

  // 3) 目标目录、id、名称。目录规范化为真实长路径：Windows 的 8.3 短名会让 Vite
  //    多入口 HTML 构建（game 模板）报 "No matching HTML proxy module found"。
  const targetDirectory = canonicalDirectory(resolve(cwd, dirArgument));
  const projectDirectoryName = basename(targetDirectory) || "lull-extension";
  const requestedId =
    parsed.id ?? deriveIdFromProjectName(projectDirectoryName);
  if (!validateExtensionId(requestedId, type)) {
    const suggestedId = suggestExtensionId(requestedId, type);
    return fail(
      "E_ARGS",
      "args",
      `扩展 id "${requestedId}" 不合法：${type} 需要匹配 ${ID_PATTERNS[type].source}；建议使用 "${suggestedId}"。`,
      [
        {
          command: "npx",
          args: [
            "-y",
            "@lull-ext/create-extension",
            dirArgument,
            "--type",
            type,
            "--id",
            suggestedId,
            ...(json ? ["--json"] : []),
          ],
          cwd,
        },
      ],
      { suggestedId },
    );
  }
  const id = requestedId;
  const name = parsed.name?.trim() ?? humanizeExtensionName(id);
  if (hasUnsafeNameCharacters(name)) {
    const suggestedName = humanizeExtensionName(id);
    return fail(
      "E_ARGS",
      "args",
      `--name 不能包含控制字符、双引号、反斜杠或尖括号；建议使用 "${suggestedName}"。`,
      usageRecoverCommands(cwd),
      { detail: { suggestedName } },
    );
  }

  // 4) 目标目录规则：已有扩展清单优先（E_EXISTS），然后是空目录规则。
  let inspection: ReturnType<typeof inspectTargetDirectory>;
  try {
    inspection = inspectTargetDirectory(targetDirectory);
  } catch (error) {
    return fail(
      "E_GENERATE",
      "generate",
      `检查目标目录失败：${errorMessage(error)}`,
      usageRecoverCommands(cwd),
      { directory: targetDirectory },
    );
  }
  if (inspection.kind === "not-directory") {
    return fail(
      "E_ARGS",
      "args",
      `目标路径已存在但不是目录：${targetDirectory}`,
      usageRecoverCommands(cwd),
    );
  }
  if (inspection.kind === "exists") {
    return fail(
      "E_EXISTS",
      "dir",
      `目标目录已包含 Lull 扩展清单 ${inspection.manifestFile}：这是一个已有的 ${inspection.manifestType} 工程，` +
        "创建器不会删除或重建。请阅读该工程的 AGENTS.md，在现有工程里继续开发（recoverCommands 的第一条命令可打印 AGENTS.md）。",
      [
        {
          command: "node",
          args: [
            "-e",
            "const fs=require('node:fs');process.stdout.write(fs.existsSync('AGENTS.md')?fs.readFileSync('AGENTS.md','utf8'):'(缺少 AGENTS.md，请阅读该工程的 README.md)')",
          ],
          cwd: targetDirectory,
        },
      ],
      { directory: targetDirectory, manifest: inspection.manifestFile },
    );
  }
  if (inspection.kind === "not-empty") {
    const freshDirectory = join(
      dirname(targetDirectory),
      `${basename(targetDirectory) || "lull"}-extension`,
    );
    return fail(
      "E_DIR_NOT_EMPTY",
      "dir",
      `目标目录不是空的：${inspection.entries.join("、")}（只允许 .git、.gitignore、.DS_Store）。请换一个空目录。`,
      [
        {
          command: "npx",
          args: [
            "-y",
            "@lull-ext/create-extension",
            freshDirectory,
            "--type",
            type,
            ...(json ? ["--json"] : []),
          ],
          cwd,
        },
      ],
      { directory: targetDirectory },
    );
  }

  // 5) --deps 目录在生成前先校验，避免先生成再报参数错误。
  let depsDirectory: string | undefined;
  if (parsed.deps !== undefined) {
    depsDirectory = canonicalDirectory(resolve(cwd, parsed.deps));
    let isDirectory = false;
    try {
      isDirectory = statSync(depsDirectory).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) {
      return fail(
        "E_ARGS",
        "args",
        `--deps 必须是一个存在的目录：${depsDirectory}`,
        usageRecoverCommands(cwd),
      );
    }
  }

  // 6) 生成工程。
  const values: TemplateValues = {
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
  note(
    `[create] ${type} · id=${id} · name=${name} · package=${values.packageName}`,
  );
  note(`[create] 目标目录：${targetDirectory}`);
  let generatedCount = 0;
  try {
    mkdirSync(targetDirectory, { recursive: true });
    const created = createProjectFiles(values, {
      targetDir: targetDirectory,
      templatesDir: options.templatesDir ?? defaultTemplatesDir(),
    });
    generatedCount = created.files.length;
    note(`[create] 已生成 ${generatedCount} 个文件`);
  } catch (error) {
    return fail(
      "E_GENERATE",
      "generate",
      `生成工程失败：${errorMessage(error)}`,
      usageRecoverCommands(cwd),
      { directory: targetDirectory },
    );
  }

  // 7) 本地 tarball 模式：改写 @lull-ext/* 依赖为 file: 规格（发布前 smoke 专用）。
  if (depsDirectory !== undefined) {
    try {
      const rewrite = rewriteLocalDependencies(targetDirectory, depsDirectory);
      note(
        `[deps] 已把 @lull-ext/* 依赖改写为本地 tarball：${Object.keys(rewrite.rewritten).join(", ")}`,
      );
    } catch (error) {
      if (error instanceof MissingTarballError) {
        return fail(
          "E_ENV",
          "deps",
          error.message,
          [
            {
              command: "node",
              args: [
                "-e",
                "process.stdout.write(require('node:fs').readdirSync('.').filter((file)=>file.endsWith('.tgz')).join(','))",
              ],
              cwd: depsDirectory,
            },
          ],
          {
            directory: targetDirectory,
            detail: { packageName: error.packageName },
          },
        );
      }
      return fail(
        "E_GENERATE",
        "generate",
        `改写本地依赖失败：${errorMessage(error)}`,
        usageRecoverCommands(cwd),
        { directory: targetDirectory },
      );
    }
  }

  // 8) 安装依赖（默认执行）与校验（默认执行）。
  let installed = false;
  let verified = false;
  if (!parsed.noInstall) {
    note(`[install] npm install --no-audit --no-fund（${targetDirectory}）`);
    const install = runner("npm", ["install", "--no-audit", "--no-fund"], {
      cwd: targetDirectory,
    });
    forwardChild(install);
    if (install.status !== 0) {
      return fail(
        "E_INSTALL",
        "install",
        `npm install 失败（exit ${String(install.status)}）：工程文件已保留，修复后可重试安装。`,
        [{ command: "npm", args: ["install"], cwd: targetDirectory }],
        { directory: targetDirectory, installed: false },
      );
    }
    installed = true;
    note("[install] 依赖安装完成");

    if (!parsed.noVerify) {
      note(`[verify] npm run check（${targetDirectory}）`);
      const check = runner("npm", ["run", "check"], { cwd: targetDirectory });
      forwardChild(check);
      if (check.status !== 0) {
        return fail(
          "E_VERIFY",
          "verify",
          `npm run check 失败（exit ${String(check.status)}）：工程文件已保留，修复后可重新校验。`,
          [{ command: "npm", args: ["run", "check"], cwd: targetDirectory }],
          { directory: targetDirectory, installed: true, verified: false },
        );
      }
      verified = true;
      note("[verify] 工程校验通过（npm run check）");
    }
  } else {
    note("[install] 已跳过依赖安装（--no-install），工程未安装、未校验。");
  }

  // 9) 成功结果。
  const commands = nextCommands(targetDirectory);
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    ok: true,
    command: "create",
    directory: targetDirectory,
    type,
    id,
    name,
    projectName: values.packageName,
    templateVersion: TEMPLATE_VERSION,
    sdkVersion: values.sdkVersion,
    toolsVersion: values.toolsVersion,
    installed,
    verified,
    nextCommands: commands,
  };
  if (json) {
    return finish(0, `${JSON.stringify(payload, null, 2)}\n`);
  }
  stdoutChunks.push(
    [
      "",
      `Lull 扩展工程已创建：${type}`,
      `  id        ${id}`,
      `  名称      ${name}`,
      `  包名      ${values.packageName}`,
      `  目录      ${targetDirectory}`,
      `  文件      ${generatedCount} 个`,
      `  依赖安装  ${installed ? "已完成（npm install --no-audit --no-fund）" : "已跳过（--no-install）"}`,
      `  工程校验  ${verified ? "已通过（npm run check）" : "未执行"}`,
      "",
      "后续命令（在该目录下执行）：",
      `  cd ${JSON.stringify(targetDirectory)}`,
      "  npm run dev        # 127.0.0.1:5173（strictPort），自动打开 /__lull__/preview 模拟宿主",
      "  npm run typecheck",
      "  npm run check",
      "  npm run pack",
      "",
      `工程内的 AGENTS.md 是给 Coding Agent 的下一步说明，先读它再改代码。`,
      "",
    ].join("\n"),
  );
  return finish(0);
}

/** 默认交互读取：把提示写到 stdout，并同步读一行 stdin。 */
function defaultReadChoice(prompt: string): string | null {
  process.stdout.write(prompt);
  return readLineSync();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 名称会原样写进 JSON 清单与 HTML，凡是可能破坏这两种文本的字符都拒绝：
 * 控制字符、双引号、反斜杠、尖括号。
 */
function hasUnsafeNameCharacters(name: string): boolean {
  for (const character of name) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
    if (
      character === '"' ||
      character === "\\" ||
      character === "<" ||
      character === ">"
    ) {
      return true;
    }
  }
  return false;
}

/** 可执行入口：写出 stdout/stderr 并返回退出码（bin 里赋给 process.exitCode）。 */
export function main(argv: readonly string[]): number {
  const result = run(argv);
  if (result.stdout !== "") process.stdout.write(result.stdout);
  if (result.stderr !== "") process.stderr.write(result.stderr);
  return result.exitCode;
}
