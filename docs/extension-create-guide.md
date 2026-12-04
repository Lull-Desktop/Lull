# 用 `lull-ext-create` 技能创建扩展工程（用户操作手册）

本文面向**使用**这套流程的开发者：从装技能到在 Lull 里装上自己做的扩展。工程契约、CLI JSON 字段和发布流水线的实现细节在 [`docs/extension-create-flow.md`](extension-create-flow.md) 与 [`docs/release-pipeline.md`](release-pipeline.md)，本文不重复。

一句话概括：**装技能 → 新开 Agent 会话 → 在空目录提需求 → 确认 game/scene/widget 之一 → Agent 生成工程并启动预览 → 你开发 → 打包 → 在 Lull 安装**。

## 1. 准备

- Node.js **≥ 22.12**（推荐 24 LTS）；npm（`npx` 随 npm 提供）。
- 一个支持 [Agent Skills 规范](https://agentskills.io/specification) 的编码 Agent（Claude Code、Codex、Cursor、Gemini CLI 等均可）。不同 Agent 的技能目录不同，安装命令会自动识别。
- 目标目录必须是**空目录**，或只含 `.git` / `.gitignore` / `.DS_Store`。
- 能访问 npm registry：`@lull-ext/*` 发布在 `https://registry.npmjs.org`。如果本机默认配置了镜像（npmmirror、企业代理等）且返回 404，Agent 会按 SKILL.md 切到公共 registry；你也可以手动把 registry 指过去。

## 2. 安装技能（一次性）

```bash
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g
```

`-g` 表示装到**用户级**技能目录，之后任何项目会话都能用。在 Agent / CI 这类非交互环境里，`-g` 会询问“装到哪些 agent”并中止，需要显式指定：

```bash
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g --agent claude-code -y
# 或装到本机检测到的全部 agent：
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g --agent '*' -y
```

安装完成后：

- 技能目录出现 `SKILL.md` 与 `skill.json`（例如 `~/.claude/skills/lull-ext-create/`）；
- 工作目录里的 `skills-lock.json` 记录来源仓库与 commit，便于审计；
- **必须新开一个 Agent 会话**：技能在会话启动时发现，当前会话不会热加载。

## 3. 新开会话，在空目录提出需求

```bash
mkdir my-lull-game && cd my-lull-game
```

在新 Agent 会话里说：

> 在当前空目录创建一个本地开发用的 Lull 游戏扩展开发项目环境

类型可以换成“场景 / 壁纸场景”或“工具窗口”。即使你在话里写明了类型，Agent 仍会**确认一次**（三类契约完全不同，选错无法靠重新生成掩盖）。

## 4. 确认类型（唯一必须你回答的问题）

Agent 会展示三个选项让你三选一：

| 类型 | 适合做什么 | 默认 SDK（本次发布） | 清单与产物 |
| --- | --- | --- | --- |
| **game** 游戏 | 桌面生态游戏：authority 逻辑 + replica 渲染 + 包内控制面板；状态由宿主按 tick 推进 | `@lull-ext/game-sdk@0.1.0` | 根 `game.json` + authority/replica/controllers 三个入口；ZIP `.lull-game.zip` |
| **scene** 场景 | 交互壁纸/音频响应场景，暴露可调参数（`glow` / `tint` / `speed` / `paused` 等） | `@lull-ext/scene-sdk@0.4.0` | 根 `catalog.json`，恰好一个场景，入口 `scenes/<slug>/index.html`；ZIP `.zip` |
| **widget** 工具窗口 | 浮窗小工具：计时器、播放器、计数器等，跟随主题、可存状态 | `@lull-ext/widget-sdk@0.3.1` | 根 `widget.json` + `index.html`；ZIP `.lull-widget.zip` |

提醒：**控制面板属于 game 包内**（`controllers/`），不会额外生成一个 widget 工程；首版模板只用 Vite + 原生 TypeScript，没有 React/Vue/引擎选择步骤，需要时按 SDK 文档自行加依赖。

## 5. Agent 会自动完成的事（你不需要敲命令）

1. 预检：Node/npm 版本、目录是否为空、registry 是否可达；
2. 由目录名派生扩展 id、展示名、npm 包名并告诉你（widget id 上限 32 字符；目录名过长会先提示修正）；
3. 执行非交互创建命令：

   ```bash
   npx --yes @lull-ext/create-extension@latest . --type game --json   # scene / widget 同理
   ```

   这条命令一次完成：生成 Vite + TypeScript 工程 → 安装依赖 → 跑工程自检（`npm run check`）；
4. 后台启动 `npm run dev`，轮询 `http://127.0.0.1:5173/__lull__/ready`，确认 `/__lull__/preview`（模拟宿主页面）可访问；
5. 读取生成工程的 `AGENTS.md`，把后续开发交接给它。

成功时你会拿到：**工程目录、类型、扩展 id、SDK 版本、预览 URL、以及后续命令**。失败时会给出稳定的错误码（如 `E_DIR_NOT_EMPTY` / `E_INSTALL` / `E_VERIFY`）和恢复命令；**工程会保留在原目录**，不会删除重建。

## 6. 拿到工程后怎么开发

```bash
npm run dev        # 启动 Vite 模拟宿主预览：http://127.0.0.1:5173/__lull__/preview
npm run typecheck  # tsc --noEmit
npm run build      # 类型检查 + 生产构建，写入清单与完整性摘要
npm run check      # 严格校验安装产物（发布前必须通过）
npm run pack       # 从 dist 生成可安装 ZIP
```

- 改 TS / CSS 会热更新；刷新页面后 SDK 重新握手，不需要重启 dev server。
- 预览页顶部标注“模拟宿主”：它用真实 SDK 协议模拟握手、参数、frame/tick 与命令闭环，但**不接真实媒体库、宿主文件系统、Tauri IPC 或多屏合成**；这些要在装进 Lull 后验证。
- 后续开发的权威说明是**工程内的 `AGENTS.md`** 和 `node_modules/@lull-ext/<type>-sdk/` 下的文档（`README.md` 与 `dist/*.d.ts`），不要凭直觉改清单或 `dist/`。
- 生产 `dist/` 里不含 mock 宿主、开发服务器地址或主仓路径。

## 7. 打包并在 Lull 中安装

```bash
npm run pack
```

产物在 `artifacts/`：

| 类型 | 文件 | 安装入口 |
| --- | --- | --- |
| widget | `<id>-<version>.lull-widget.zip` | Lull **设置 → 扩展 → 从文件安装** |
| scene | `<id>-<version>.zip` | Lull **设置 → 扩展 → 从文件安装** |
| game | `<id>-<version>.lull-game.zip` | Lull **设置 → 游戏 → 从文件安装** |

安装后按类型验收：

- **widget**：窗口出现，主题跟随宿主、尺寸符合 `window` 配置、关闭重开状态保留；
- **scene**：铺满壁纸，参数面板调节 `glow/tint/speed/paused` 立即生效；
- **game**：游戏运行，authority 状态按 tick 推进、replica 画面同步、控制面板命令可下发。

## 8. 不使用技能时的等价命令

```bash
cd <空目录>
npx --yes @lull-ext/create-extension@latest . --type game --json   # 换成 scene / widget
```

常用参数：`--id <id>`（修正 id）、`--name "<展示名>"`（自定义名称）、`--json`（机器可读输出）。`--no-install` / `--no-verify` 只用于调试，`--deps <dir>` 只用于本地发布前冒烟，正常开发不要用。

## 9. 常见问题

| 现象 | 处理 |
| --- | --- |
| 目录非空 | 换一个空目录，或只保留 `.git` / `.gitignore` / `.DS_Store`。目录里已有 `game.json` / `catalog.json` / `widget.json` 说明是已有工程，Agent 会转交它的 `AGENTS.md`，不会覆盖。 |
| `E_ARGS`（退出码 2） | id 或展示名不合法。用返回的 `suggestedId` / `suggestedName` 修正后重试一次。 |
| `E_DIR_NOT_EMPTY` | 目标目录不满足“空目录”规则；不要删用户文件，换目录。 |
| `E_INSTALL` | 脚手架已生成但 `npm install` 失败：**保留工程**，在原目录按 `recoverCommands` 重试（通常是 registry/代理问题）。 |
| `E_VERIFY` | 安装成功但 `npm run check` 失败：保留工程，在原目录重跑 `npm run check` 看完整报错。 |
| 端口 5173 被占用 | `npm run dev -- --port 5174`，预览地址同步换成该端口。 |
| registry 返回 404 | 镜像未同步 `@lull-ext/*`：npx 加 `--registry https://registry.npmjs.org`，并 `export npm_config_registry=https://registry.npmjs.org`（Windows：`$env:npm_config_registry`）让子进程安装也走公共 registry。 |
| 安装技能时卡在“选择 agent” | 非交互环境加 `--agent <name> -y`，或用 `--agent '*' -y` 装到全部 agent。 |
| 装完技能当前会话没有它 | 技能在会话启动时加载，**新开一个会话**。 |

## 10. 本次发布的版本与契约

| 项 | 值 |
| --- | --- |
| 创建器 | `@lull-ext/create-extension@0.1.0` |
| 开发工具 | `@lull-ext/extension-tools@0.1.0`（Vite 插件、模拟宿主、校验、打包） |
| SDK | game `0.1.0` / scene `0.4.0` / widget `0.3.1` / media `0.3.1`；引擎适配器 canvas/phaser/pixi/three 均 `0.1.0` |
| 清单契约 | widget schemaVersion 2、hostApi 1；scene catalog schemaVersion 1、hostApi **6**；game schemaVersion 1、hostApi 1 |
| 模板工具链 | Vite 7.3.1、TypeScript 5.9.3；Node 最低 22.12，默认 24 LTS |

以上版本同时登记在仓库根 `extension-compat.json`，`pnpm compat:check` 会核对源码与文档一致。