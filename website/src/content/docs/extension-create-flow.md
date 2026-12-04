---
title: 扩展开发流程：从新建工程到安装
description: 从空目录创建 game / scene / widget 工程，到模拟宿主预览、检查、打包并安装进 Lull 的完整流程。
order: 7
group: 扩展开发
source: docs/extension-create-flow.md
---

> 新建工程走技能 `lull-ext-create`，已有工程里的开发、校验与打包继续走 `lull-extension`；两者都受同一份契约约束。

## 两个技能

扩展开发按生命周期拆成两个技能，互不替代：

| 技能 | 负责 | 何时使用 | 安装 |
| --- | --- | --- | --- |
| `lull-ext-create` | 确认类型、调用创建器、启动预览、交接工程说明 | 空目录里**新建** game / scene / widget 工程 | `npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g`（非交互环境加 `--agent claude-code -y`） |
| `lull-extension` | SDK 构建、工程内开发、`validate`、摘要、打包、零构建模板 | 工程已存在，或在已有工程里改扩展、验产物 | `npx skills add Lull-Desktop/Lull --skill lull-extension -y` |

两个技能都遵循 [Agent Skills 规范](https://agentskills.io/specification)：安装只是把含 `SKILL.md` 的目录放进代理的技能目录，创建器与 SDK 由 `npx` / npm 在运行时获取。技能正文见 [`skills/lull-ext-create/SKILL.md`](https://github.com/Lull-Desktop/Lull/blob/master/skills/lull-ext-create/SKILL.md) 与 [`Skill/lull-extension/SKILL.md`](https://github.com/Lull-Desktop/Lull/blob/master/Skill/lull-extension/SKILL.md)。

## 三层职责

新建流程固定三层，职责不重叠，出现问题时先判断在哪一层：

| 层 | 发布单元 | 职责 |
| --- | --- | --- |
| 技能层 | `lull-ext-create` | 理解需求、强制确认一种类型、调用创建器、按错误码处理失败、探活预览、交接 `AGENTS.md` |
| 创建层 | [`@lull-ext/create-extension`](https://github.com/Lull-Desktop/Lull/tree/master/packages/create-extension) | 确定性生成 Vite + TypeScript 工程、安装依赖、跑工程自检、输出单个 JSON 结果 |
| 工具与 SDK 层 | [`@lull-ext/extension-tools`](https://github.com/Lull-Desktop/Lull/tree/master/packages/extension-tools) + `@lull-ext/*-sdk` | Vite 插件与模拟宿主、产物校验、完整性摘要、打包；宿主通信与类型契约 |

## 1. 创建工程

创建器是非交互的：`--json` 模式下 stdout 只有一个 JSON 对象，进度与子进程日志走 stderr。在空目录里执行：

```bash
npx --yes @lull-ext/create-extension@latest . --type game --json   # --type 取 game / scene / widget
```

`--type` 在 `--json` 模式下必填。**类型必须由用户确认**：即使需求里已经写明类型，技能也会把 game / scene / widget 三个选项展示出来并确认其中一个——三者的清单 schema、宿主能力与安装产物后缀完全不同。创建成功后 JSON 里的 `nextCommands` 是后续命令的权威来源，直接按它给出的 `command` / `args` / `cwd` 执行。

创建器要求 Node ≥ 22.12 与 npm，只接受空目录（或仅含 `.git` / `.gitignore` / `.DS_Store`）；已有扩展清单的目录会返回 `E_EXISTS` 并交接给工程里的 `AGENTS.md`，失败时保留已生成的工程，不会删除目录重建。

## 2. 开发预览（模拟宿主）

```bash
npm run dev
```

Vite 插件 `@lull-ext/extension-tools/vite` 从项目根清单自动识别类型，默认监听 `127.0.0.1:5173`（`strictPort`），并自动打开模拟宿主预览。脚本或代理探活时轮询两个端点：

- `GET /__lull__/ready`：就绪 JSON，含 `ok`、`kind`、`preview`、`manifest`，最长等待约 30 秒；
- `GET /__lull__/preview`：可视的“模拟宿主”页面，通过真实 SDK 协议握手（widget 的主题 / 尺寸 / KV，scene 的参数 / 帧，game 的 authority tick 与 controller 命令）。

模拟宿主只存在于 dev server，不会进入生产构建产物；它也不是真机——没有媒体引擎、宿主文件系统、Tauri IPC、多屏合成与真实壁纸渲染，这些仍需安装到 Lull 里验收。端口被占用时 `strictPort` 会直接失败，可改用 `npm run dev -- --port 5174` 并把预览与探活地址换成同一端口。

## 3. 检查与打包

```bash
npm run typecheck   # tsc --noEmit
npm run build       # typecheck + vite build → dist/
npm run check       # build + lull-ext-tools check dist --strict（发布前必须退出 0）
npm run pack        # check + 打包 → artifacts/<id>-<version> 压缩包
```

`check` 是严格模式：warning 也按失败处理。三类扩展的清单与安装产物：

| 类型 | 清单 | 安装产物 |
| --- | --- | --- |
| widget | `widget.json`（schemaVersion 2，hostApi 1） | `<id>-<version>.lull-widget.zip` |
| scene | `catalog.json`（schemaVersion 1，恰好一个 scene，`compatibility.hostApi` 6） | `<id>-<version>.zip` |
| game | `game.json`（schemaVersion 1，hostApi 1） | `<id>-<version>.lull-game.zip` |

不要手写完整性摘要：widget / game 的 `.lull-integrity.json` 由 `vite build` 写入，scene 的摘要重算后写回 `catalog.json`。也不要直接用 `Compress-Archive` 打包——正斜杠条目是安装器的硬要求，`npm run pack` 已经处理。

## 4. 安装进 Lull

打开 Lull 的 设置 → 扩展 → 从文件安装，选择 `artifacts/` 下的 ZIP；游戏包在设置的游戏分区安装。安装器会再次校验清单、路径、能力与摘要，装好后按各类型的方式打开验收（工具窗口、壁纸场景参数、游戏 authority / replica / controller）。

## 相关

- 新建工程契约：[扩展开发工程与 Agent 创建流程](https://github.com/Lull-Desktop/Lull/blob/master/docs/extension-create-flow.md)
- 工具窗口：[Widget SDK](../widget-sdk/)
- 壁纸场景：[Scene SDK](../scene-sdk/)
- 桌面游戏：[Game SDK](../game-sdk/)
- 已有工程里的技能与 CLI：[AI Skill 与扩展 CLI](../extension-skill/)
