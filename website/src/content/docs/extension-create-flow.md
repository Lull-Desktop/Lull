---
title: 开发第一个扩展
description: 从空目录创建一个 game / scene / widget 工程，在模拟宿主里预览，检查、打包，最后装进 Lull。
order: 2
group: 扩展开发
source: docs/extension-create-flow.md
---

跟着本篇走一遍最短路径：创建工程 → 在浏览器的模拟宿主里预览 → 检查打包 → 装进 Lull。完成后你会得到一个可以继续迭代的 Vite + TypeScript 工程：`npm run dev` 预览、`npm run pack` 出包，后续开发交给工程内的 `AGENTS.md` 和 SDK 文档。

扩展分 game / scene / widget 三类，创建时必须确定一种——三者的清单 schema、宿主能力与安装产物后缀完全不同：

| 类型 | 适合做什么 | 清单与产物 |
| --- | --- | --- |
| **game** 游戏 | 桌面游戏：authority 逻辑 + replica 渲染 + 包内控制面板 | 根目录 `game.json`；`.lull-game.zip` |
| **scene** 场景 | 交互壁纸、音频响应场景，带可调参数 | 根目录 `catalog.json`（恰好一个场景）；`.zip` |
| **widget** 工具窗口 | 浮窗小工具：计时器、播放器、计数器 | 根目录 `widget.json`；`.lull-widget.zip` |

## 准备环境

- Node.js **22.12 或更高**（推荐 24 LTS），npm 随 Node 安装，`npx` 由它提供。
- 一个支持 [Agent Skills 规范](https://agentskills.io/specification) 的编码 Agent（Claude Code、Codex、Cursor、Gemini CLI 均可）；只走方式二则不需要。
- 一个**空目录**，或只含 `.git` / `.gitignore` / `.DS_Store` 的目录。
- 能访问 npm registry：`@lull-ext/*` 发布在 `https://registry.npmjs.org`。本机镜像返回 404 时，给命令加 `--registry https://registry.npmjs.org`，并把 `npm_config_registry` 指到同一地址，让子进程安装也走公共源。

预览只跑在浏览器里，不需要 Rust、Tauri 或 Lull 本体；最后一步安装验收才需要已装好的 Lull 桌面端。

## 创建并启动扩展项目

两种方式任选其一，完成后都会得到一个已在 `127.0.0.1:5173` 启动、可以预览的工程。

### 方式一：交给 Coding Agent 创建（推荐）

先全局安装新建工程用的技能（首次需要）：

```bash
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g
```

装完**新开一个 Agent 会话**：技能在会话启动时发现，当前会话不会热加载。`-g` 在非交互环境（Agent、CI）里会停在「装到哪些 agent」，补 `--agent claude-code -y`，或 `--agent '*' -y` 装到全部 agent。

然后新建并进入空目录，打开 Coding Agent 发送：

```bash
mkdir my-lull-game
cd my-lull-game
```
在新 Agent 会话里说：

> 在当前空目录创建一个本地开发用的 Lull 壁纸场景/工具窗口/游戏 扩展开发项目环境

**类型「壁纸场景/工具窗口/游戏」3选1**。  

之后不需要你敲命令，Agent 会依次预检环境与目录、按目录名派生扩展 id 和包名、调用非交互创建命令（生成工程 → 装依赖 → 工程自检）、在后台启动 `npm run dev` 并确认预览页可访问，最后读工程 `AGENTS.md` 交接后续开发。

成功时你会拿到**工程目录、类型、扩展 id、SDK 版本、预览地址和后续命令**。失败时按稳定错误码（`E_DIR_NOT_EMPTY` / `E_INSTALL` / `E_VERIFY` 等）给出恢复命令，**工程保留在原目录，不会删除重建**。

### 方式二：手动执行命令创建

不装技能，直接在空目录跑创建器：

```bash
npx --yes @lull-ext/create-extension@latest . --type game --json   # --type 取 game / scene / widget
```

`--type` 在 `--json` 模式下必填；`--id` / `--name` 可以覆盖从目录名派生的 id 与展示名。一条命令做三件事：生成 Vite + TypeScript 工程、安装依赖、跑 `npm run check` 自检。`--json` 时 stdout 只有一个结果对象、进度日志走 stderr，结果里的 `nextCommands` 是后续命令的权威来源。

生成后启动开发服务器：

```bash
npm run dev
```

Vite 插件从根清单自动识别类型，监听 `127.0.0.1:5173`（`strictPort`）并自动打开模拟宿主预览。端口被占用会直接失败，可改用 `npm run dev -- --port 5174`，预览与探活地址同步换成该端口。

## 开发与预览

- 预览页 `http://127.0.0.1:5173/__lull__/preview` 顶部标注「模拟宿主」，用真实 SDK 协议模拟握手、参数、frame/tick 与命令闭环。改 TS / CSS 会热更新，刷新页面重新握手，不用重启 dev server。
- 探活端点 `GET /__lull__/ready` 返回就绪 JSON（`ok` / `kind` / `preview` / `manifest`），脚本与代理最长等约 30 秒。
- 模拟宿主只存在于 dev server，**不会进入生产产物**。它也不是真机：没有媒体引擎、宿主文件系统、Tauri IPC、多屏合成与真实壁纸渲染，这些要装进 Lull 再验收。
- 后续开发的权威说明是工程内的 `AGENTS.md` 与 `node_modules/@lull-ext/<type>-sdk/` 下的 README 和 `.d.ts`；不要凭直觉改清单或 `dist/`。

## 检查、打包与安装

```bash
npm run typecheck   # tsc --noEmit
npm run build       # 类型检查 + 生产构建 → dist/
npm run check       # build + 严格校验安装产物（发布前必须退出 0）
npm run pack        # check + 打包 → artifacts/<id>-<version> 压缩包
```

`check` 是严格模式，warning 也按失败处理。产物在 `artifacts/`，按类型从对应入口安装：

| 类型 | 安装入口 |
| --- | --- |
| widget / scene | Lull **设置 → 扩展 → 从文件安装** |
| game | Lull **设置 → 游戏 → 从文件安装** |

安装器会再校验清单、路径、能力与摘要。装好后按类型验收：widget 主题跟随、尺寸与关闭重开后的状态；scene 铺满壁纸，`glow` / `tint` / `speed` / `paused` 参数即时生效；game 的 authority 按 tick 推进、replica 画面同步、控制面板命令可下发。

不要手写完整性摘要，也不要用 `Compress-Archive` 打包：widget / game 的 `.lull-integrity.json` 由 `vite build` 写入，scene 的摘要重算后写回 `catalog.json`，而正斜杠条目是安装器的硬要求——`npm run pack` 已经处理。

## 遇到问题

| 现象 | 处理 |
| --- | --- |
| 目录非空 / `E_DIR_NOT_EMPTY` | 换一个空目录，或只保留 `.git` / `.gitignore` / `.DS_Store`。目录里已有 `game.json` / `catalog.json` / `widget.json` 说明是已有工程，交给它的 `AGENTS.md`，不要覆盖。 |
| `E_INSTALL` | 脚手架已生成但 `npm install` 失败：工程保留，按 `recoverCommands` 在原目录重试，多半是 registry / 代理问题。 |
| `E_VERIFY` | 依赖装好但 `npm run check` 没过：在原目录重跑 `npm run check` 看完整报错。 |
| 端口 5173 被占用 | `npm run dev -- --port 5174`，预览与探活地址同步换成该端口。 |
| registry 返回 404 | 镜像没同步 `@lull-ext/*`：加 `--registry https://registry.npmjs.org`，并设置 `npm_config_registry`。 |
| 装完技能当前会话没有它 | 技能在会话启动时加载，新开一个会话。 |

## 相关

- 更细的操作手册（装技能、错误码、版本表）：[扩展创建操作手册](https://github.com/Lull-Desktop/Lull/blob/master/docs/extension-create-guide.md)
- 工程契约（发布单元、版本矩阵、产物规则）：[扩展开发工程与 Agent 创建流程](https://github.com/Lull-Desktop/Lull/blob/master/docs/extension-create-flow.md)
- 工具窗口：[Widget SDK](../widget-sdk/)
- 壁纸场景：[Scene SDK](../scene-sdk/)
- 桌面游戏：[Game SDK](../game-sdk/)
- 已有工程里的技能与 CLI：[AI Skill 与扩展 CLI](../extension-skill/)