# @lull-ext/create-extension

Lull 扩展工程创建器：从 `widget` / `scene` / `game` 三类模板生成 **Vite + TypeScript** 工程，
安装依赖并运行工程自检。面向 Coding Agent 与脚本，默认不交互、输出结构化 JSON。

```bash
npx @lull-ext/create-extension my-widget --type widget
npx @lull-ext/create-extension . --type scene --name "极光" --json
npx @lull-ext/create-extension demo --type game --deps artifacts/sdk --json
```

生成的工程自带 `@lull-ext/extension-tools` 的 Vite 插件与模拟宿主（`npm run dev` → `/__lull__/preview`）、
工程内 `AGENTS.md`（交给后续 Coding Agent 的说明），以及完整的 `check` / `pack` 脚本。

## 用法

```text
create-lull-extension [dir] [--type game|scene|widget] [--name <name>] [--id <id>]
                      [--json] [--no-install] [--no-verify] [--deps <tarball-dir>]
                      [--help] [--version]
```

| 参数 | 说明 |
| --- | --- |
| `dir` | 目标目录，默认 `.`；创建发生在该目录**内部** |
| `--type` | 扩展类型 `game` / `scene` / `widget`；`--json` 模式必填，TTY 下可交互选择 |
| `--name` | 扩展展示名，默认由 id 逐段首字母大写（`demo.garden` → `Demo Garden`） |
| `--id` | 扩展 id，默认由目录名派生（小写，非 `[a-z0-9._-]` → `-`，去掉首尾 `-`） |
| `--json` | 只输出单个 JSON 结果对象（stdout）；进度与子进程日志走 stderr |
| `--no-install` | 跳过 `npm install`（因此也不会执行校验） |
| `--no-verify` | 跳过 `npm run check`（仅当执行了安装） |
| `--deps <dir>` | 本地 tarball 模式：把 `@lull-ext/*` 依赖改写为 `file:<dir>/<tarball>.tgz`（见下） |
| `--help` / `-h`、`--version` / `-v` | 帮助 / 版本 |

**退出码**：`0` 成功；`1` 运行失败（`E_ENV` / `E_DIR_NOT_EMPTY` / `E_EXISTS` / `E_GENERATE` /
`E_INSTALL` / `E_VERIFY`）；`2` 用法错误（`E_ARGS`）。

**环境要求**：Node `>= 22.12.0`（推荐 24），`npm` 可执行。环境检查在任何文件生成之前执行。

### 目录规则

- 目录必须为空，或只包含 `.git`、`.gitignore`、`.DS_Store`；
- 目录里已有 `widget.json` / `catalog.json` / `game.json`（任一扩展清单）时**不删除、不重建**，
  返回 `E_EXISTS` 并交接给该工程的 `AGENTS.md`；
- 其它文件存在时返回 `E_DIR_NOT_EMPTY`，`message` 列出违规条目。

### 命名规则

| 值 | 规则 | 示例 |
| --- | --- | --- |
| 扩展 id | 目录名派生；`--id` 显式传入时按契约校验 | `demo.garden` |
| id 契约 | widget `^[a-z][a-z0-9-]{1,31}$`；scene/game `^[a-z0-9][a-z0-9._-]{2,63}$` | — |
| 展示名 | id 按 `.`/`-`/`_` 切段后逐段首字母大写 | `Demo Garden` |
| 场景 slug | id 最后一个 `.`/`-` 分段，清洗为 `^[a-z0-9-]+$`，空则 `scene` | `garden` |
| npm 包名 | `lull-<type>-<id 首个点分段>` | `lull-game-demo` |

id 不合法时返回 `E_ARGS`，`message` 与 `suggestedId`（顶层与 `error` 内各一份）给出修正值
（例如 `my_demo` → `my-demo`），`recoverCommands` 里带可直接重跑的命令。

## 模板

`templates/<type>/` 是**只读**模板源；创建器递归复制并替换占位符
（`__PKG_NAME__`、`__EXT_ID__`、`__EXT_NAME__`、`__EXT_VERSION__`、`__SLUG__`、
`__SDK_VERSION__`、`__TOOLS_VERSION__`、`__VITE_VERSION__`、`__TYPESCRIPT_VERSION__`）。
scene 模板的 `scenes/__SLUG__/` 目录同时重命名为 `scenes/<slug>/`。复制按字节处理，
含 NUL 或非法 UTF-8 的文件原样保留。

| 模板 | 初始功能 | 清单 | 依赖 |
| --- | --- | --- | --- |
| widget | 主题跟随、宿主 KV 计数器、可见性/语言/视口订阅 | `widget.json` | `@lull-ext/widget-sdk` |
| scene | Canvas 光晕与粒子动画、`glow/tint/speed/paused` 参数 | `catalog.json` | `@lull-ext/scene-sdk` |
| game | authority 花园模拟 + replica 渲染 + 包内控制器 | `game.json` | `@lull-ext/game-sdk` |

模板写入的版本来自包内 `src/versions.ts` 的精确常量（与主仓 `extension-compat.json` 由
`scripts/check-extension-compat.mjs` 强制对齐）；不使用 `^` / `latest`。

## JSON 契约（schemaVersion 1）

### 成功

```json
{
  "schemaVersion": 1,
  "ok": true,
  "command": "create",
  "directory": "<abs>",
  "type": "game",
  "id": "demo.garden",
  "name": "Demo Garden",
  "projectName": "lull-game-demo",
  "templateVersion": "0.1.0",
  "sdkVersion": "0.1.0",
  "toolsVersion": "0.1.0",
  "installed": true,
  "verified": true,
  "nextCommands": [
    { "command": "npm", "args": ["run", "dev"], "cwd": "<abs>" },
    { "command": "npm", "args": ["run", "typecheck"], "cwd": "<abs>" },
    { "command": "npm", "args": ["run", "check"], "cwd": "<abs>" },
    { "command": "npm", "args": ["run", "pack"], "cwd": "<abs>" }
  ]
}
```

`--no-install` / `--no-verify` 时 `installed` / `verified` 为 `false`。`--json` 模式下 stdout
**只有**这一个对象，所有进度与子进程日志（前缀 `[npm]`）都写到 stderr。

### 失败

```json
{
  "schemaVersion": 1,
  "ok": false,
  "command": "create",
  "directory": "<abs>",
  "error": {
    "code": "E_INSTALL",
    "stage": "install",
    "message": "npm install 失败（exit 1）：工程文件已保留，修复后可重试安装。",
    "recoverCommands": [{ "command": "npm", "args": ["install"], "cwd": "<abs>" }]
  },
  "installed": false
}
```

`recoverCommands` 一律是可直接执行的 `{ command, args, cwd }`（参数数组，绝不拼接 shell）。
错误码与阶段：

| code | stage | 退出码 | 说明 / 额外字段 |
| --- | --- | --- | --- |
| `E_ARGS` | `args` | 2 | 参数/类型/id/名称非法；`suggestedId`、`suggestedName` |
| `E_ENV` | `env` / `deps` | 1 | Node/npm 不满足，或 `--deps` 目录缺少 tarball；`environment`、`packageName` |
| `E_DIR_NOT_EMPTY` | `dir` | 1 | 目录非空；`directory`、`recoverCommands` 建议新目录 |
| `E_EXISTS` | `dir` | 1 | 已有扩展工程；`directory`、`manifest`，`recoverCommands[0]` 打印 `AGENTS.md` |
| `E_GENERATE` | `generate` | 1 | 复制/替换失败；`directory` |
| `E_INSTALL` | `install` | 1 | `npm install` 失败；`directory`、`installed:false` |
| `E_VERIFY` | `verify` | 1 | `npm run check` 失败；`directory`、`installed:true`、`verified:false` |

所有失败都会保留已生成的工程文件，修复后可直接重试安装/校验。

## 本地 tarball 模式（发布前 smoke）

`@lull-ext/*` 尚未发布到公共 registry 时，用 `--deps` 指向 `pnpm sdk:pack` 产出的目录：

```bash
node packages/create-extension/bin/create-extension.mjs %TEMP%\lull-create-widget \
  --type widget --deps F:\TK\GameProjects\lull-app\artifacts\sdk --json
```

生成后、安装前，创建器会把工程 `package.json` 里 `@lull-ext/*` 的精确版本改写为
`file:<dir>/<实际 tarball 文件名>`（例如 `file:F:/.../artifacts/sdk/lull-ext-widget-sdk-0.3.1.tgz`），
`vite` / `typescript` 仍是精确版本。这条路径只用于本地预发布验证，不改变正常 `npx` 流程。

## 开发

```bash
pnpm --filter @lull-ext/create-extension build   # tsc → dist/
pnpm --filter @lull-ext/create-extension check   # tsc -p tsconfig.check.json（含测试）
npx vitest run packages/create-extension     # 单元测试（离线、无网络）
node scripts/check-extension-compat.mjs      # 版本常量与兼容矩阵一致性
```

实现分层：`naming.ts`（命名/校验/建议）、`directory.ts`（目录规则）、`templates.ts`
（复制与占位符）、`dependencies.ts`（本地 tarball 改写）、`commands.ts`（子进程与环境检查）、
`cli.ts`（参数、流程、JSON 输出）；`index.ts` 导出全部可复用部分。

Apache-2.0，见 `LICENSE`。