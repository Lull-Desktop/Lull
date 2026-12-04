# 扩展开发工程与 Agent 创建流程：发布契约

本文是「Lull 扩展开发工程与 Coding Agent 创建流程」的契约基线（P0/P1）。面向使用者的操作步骤（装技能、提需求、开发、打包、安装验收）见 [用 `lull-ext-create` 技能创建扩展工程](extension-create-guide.md)；本文只讲工程契约。它固定三件事：

1. **发布单元**：技能、创建 CLI、开发工具、SDK 各自的名称与职责边界。
2. **版本事实源**：清单 schema、宿主 API、桥协议、SDK 版本互不合并，统一登记在 `extension-compat.json`。
3. **可验证的独立发布**：SDK 能脱离主仓构建、打包、安装、被 Node 与 TypeScript 消费。

流程目标（P2/P3 落地）：

```text
安装 lull-ext-create 技能 → 新开会话 → 空目录提出需求 → 确认 game/scene/widget
→ CLI 生成 Vite + TS 工程 → 安装依赖并校验 → 浏览器模拟宿主预览
→ 开发/构建/打包 → 在已安装的 Lull 中验收
```

## 1. 发布单元

| 发布单元 | 位置 | 职责 |
| --- | --- | --- |
| `lull-ext-create` 技能 | 主仓 `skills/lull-ext-create`（事实源）→ 镜像仓 `Lull-Desktop/skills` | 理解需求、确认类型、调用命令、处理失败、交接项目说明 |
| `@lull-ext/create-extension` | `packages/create-extension` | 确定性生成工程、安装依赖、返回结构化结果（非交互） |
| `@lull-ext/extension-tools` | `packages/extension-tools` | Vite 插件、模拟宿主预览、工程检查、产物校验、打包 |
| `@lull-ext/*-sdk` | `packages/*` | 宿主通信与类型契约；保持现有公共 API |

旧技能 `Skill/lull-extension` 继续保留：它服务「已有工程里写扩展、校验、打包」。新建开发工程统一走 `lull-ext-create`，它交接后由工程内 `AGENTS.md` 和 SDK 文档继续指导。

## 2. 版本事实源

清单版本、SDK 版本、桥协议版本、宿主 API 版本是**四条独立的线**，不允许统一写成 `hostApi: 1`。当前取值登记在仓库根 `extension-compat.json`：

| 契约 | 字段 | 当前值 |
| --- | --- | --- |
| widget | `widget.json` schemaVersion | 2 |
| widget | `hostApi` | 1 |
| widget | 桥协议 `PROTOCOL_VERSION` | 1 |
| scene | `catalog.json` schemaVersion | 1 |
| scene | scene 条目 schemaVersion | 1 |
| scene | `compatibility.hostApi` | **6** |
| scene | 场景桥协议 | 1 |
| scene | 音频协议 | 1 |
| game | `game.json` schemaVersion | 1 |
| game | `hostApi` | 1 |
| game | 桥协议 | 1 |
| media | 媒体 API 协议 | 1 |
| slot | 扩展插槽 API | 1 |

同一文件还固定了工具链与 SDK 版本：Node 最低 22.12、默认 24 LTS；Vite 7.3.1；TypeScript 5.9.3；esbuild 0.27.7；以及 8 个 `@lull-ext/*` SDK 的当前版本。生成工程直接使用这些精确版本，不使用 `^`/`latest`。

一致性由脚本强制，改源码而没改矩阵会直接失败：

```bash
pnpm compat:check
```

它同时核对 Rust 常量（`widget_package/manifest.rs`、`game_package/manifest.rs`、`content_package/manifest.rs`、`game/protocol.rs`、`widget_package/mod.rs`、`extension/slots/defs.rs`）、前端常量（`src/sdk/scene/manifest.ts`、`src/scenes/scene-bridge.ts`、`src/sdk/scene/audio.ts`）、`packages/media-sdk/src/protocol.ts`、每个 SDK 的 `package.json` 版本，以及根 `devDependencies` 的 Vite/TypeScript/esbuild。

## 3. 工作区与 SDK 独立发布

`packages/*` 已纳入 pnpm 工作区，但**保留各包独立版本、独立发布**：

```yaml
packages:
  - "packages/*"
```

纳入工作区只解决依赖解析与并行构建；发布单元仍是每个包自己的 `package.json`。

### 3.1 构建与打包

每个包声明三个固定脚本：

| 脚本 | 行为 |
| --- | --- |
| `clean` | 删除 `dist/`（跨平台 `node -e`，不依赖 rimraf） |
| `build` | `tsc -p tsconfig.json` |
| `prepack` | `npm run clean && npm run build` |

`prepack` 是硬性要求：`dist/` 被 `.gitignore` 忽略，全新克隆没有构建产物，没有 `prepack` 的 `npm pack` 会打出只有 `README.md` + `package.json` 的空包。`prepack` 同时消除陈旧产物（历史上 `widget-sdk/dist` 里就有已删除源码的残留文件）。

### 3.2 包内容

每个 tarball 必须自描述：

- `dist/`：`exports` 指向的 JS 与 `.d.ts` 全部存在；
- `README.md`；
- `LICENSE`（Apache-2.0，与根 `LICENSES/Apache-2.0.txt` 同文）；
- `repository` / `homepage` / `bugs` 元数据。

授权范围见 `SDK-LICENSE.md`：`src/sdk/{scene,widget,content}/**` 和 `packages/{scene,widget,game,media}-sdk/**`、`packages/game-adapter-*/**` 为 Apache-2.0；桌面应用本体仍为 GPL-3.0-or-later。

### 3.3 ESM 正确性

SDK 被 iframe 与第三方工程直接以原生 ESM 消费，因此**源码中的相对导入必须带 `.js` 后缀**。`tsconfig` 使用 `moduleResolution: "Bundler"`，tsc 会原样保留无后缀导入，Node 解析时直接 `ERR_MODULE_NOT_FOUND`；而 `tsc --noEmit` 不会报错，所以这类问题只能靠真实消费测试发现。

### 3.4 仓库外消费验证

```bash
pnpm sdk:release-check   # build → npm pack → 在仓库外安装 tarball → 验证
pnpm sdk:build           # 仅清空 dist 后逐包构建
pnpm sdk:pack            # 打包到 artifacts/sdk/ 并写入 tarballs.json 摘要
pnpm sdk:verify          # 用已有 tarball 做仓库外消费验证
```

`verify` 在系统临时目录（不在仓库内，避免 workspace 解析掩盖问题）执行：

1. 用 `npm install` 安装全部 8 个 tarball 与 peer（react / vue / @types/react / @tauri-apps/api）；
2. 校验 `LICENSE`、`README.md`、`exports` 每个条件导出的目标文件存在；
3. 校验 `dist/*.js` 都有同名 `src/*.ts(x)` 来源，防止陈旧产物进入发布；
4. 用真实 Node ESM 解析器逐个导入全部公共入口（含 `/testing`、`/react`、`/vue`）；
5. 用仓库自带 tsc 对仓库外消费者做类型检查，覆盖全部导出子路径；
6. 扫描 `dist/**` 不得出现主仓绝对路径。

2026-12-04 本轮结果：8 个发布单元、20 个导出子路径，运行时与类型检查全部通过。

## 4. 三类扩展产物契约

| 类型 | 清单 | 安装产物 | 入口 |
| --- | --- | --- | --- |
| game | 根目录 `game.json` | `<id>-<version>.lull-game.zip` | `entry.authority` / `entry.replica`，package controller 位于 `controllers/<id>/` |
| scene | 根目录 `catalog.json`，恰好一个 scene | `<id>-<version>.zip` | `scenes/<slug>/index.html` |
| widget | 根目录 `widget.json` | `<id>-<version>.lull-widget.zip` | `index.html` |

安装与校验规则以宿主实现为准：摘要算法、路径约束、能力词表、ZIP 解包边界见 `docs/Lull 第三方扩展体系.md` 与 `Skill/lull-extension/references/*.md`。摘要要点：

- 三类方案都是 `sha256`，摘要覆盖入口目录/包根的文件字节与相对路径，路径按 UTF-8 字节序排序；
- scene 摘要写回 `catalog.json` 的 `integrity`，不覆盖 `catalog.json` 自身；
- widget/game 摘要写入 `.lull-integrity.json`，安装时若缺失则由宿主本地封存；
- 文件名一律使用正斜杠，Windows 的 `Compress-Archive` 产物会被安装器拒绝。

## 5. 当前状态与后续阶段

| 阶段 | 状态 | 说明 |
| --- | --- | --- |
| P0 契约与发布基础 | 完成 | workspace、`extension-compat.json`、`compat:check`、本文档 |
| P1 SDK 独立发布 | 完成 | ESM 修复、clean/prepack、LICENSE、仓库外 tarball 验证 |
| P2 开发工具与三类模板 | 完成 | `@lull-ext/extension-tools`（摘要/ZIP/校验/打包/CLI）+ Vite 插件 + 模拟宿主 + 三类 Vite+TS 模板 |
| P3 创建 CLI 与技能 | 完成 | `@lull-ext/create-extension` CLI + `skills/lull-ext-create` 技能事实源 + 端到端创建/预览验收 |
| P4 发布流水线与文档 | 完成（公开分发验收受权限阻塞） | Changesets 独立版本、build-once tarball+摘要、隔离 smoke、next/latest 发布脚本、技能镜像同步、CI、网站文档 |

### P2 已完成部分：`@lull-ext/extension-tools`

发布单元 `packages/extension-tools`，独立版本、独立发布（`extension-compat.json` 的 `tools` 表登记）。

| 命令 / 入口 | 行为 |
| --- | --- |
| `lull-ext-tools check <dir>` | 按宿主规则校验安装产物（默认 strict） |
| `lull-ext-tools integrity <dir>` | 重算摘要：scene 写 `catalog.json`，widget/game 写 `.lull-integrity.json` |
| `lull-ext-tools pack <dir> --out <dir>` | 校验后生成可安装 ZIP |
| `lull-ext-tools kind <dir>` | 识别 game / scene / widget |
| `@lull-ext/extension-tools/vite` 的 `lullExtension()` | 开发预览 + 生产构建布局 + 清单/摘要写入 |

Vite 插件行为：

- 从项目根清单自动识别类型；开发服务器默认 `127.0.0.1:5173`、`strictPort`、打开 `/__lull__/preview`；
- `GET /__lull__/ready` 返回就绪 JSON（类型 + 清单 + 预览地址），供探活；
- `GET /__lull__/preview` 是“模拟宿主”页面，`/__lull__/mock/*.js` 提供浏览器端 mock 宿主；
- 生产构建 `base: "./"`，按类型输出：widget 根目录、scene 全部资源进入 `scenes/<slug>/`、game 三个角色入口；`closeBundle` 复制清单并写入完整性摘要；
- mock 宿主、预览页面和开发地址只存在于 dev server，不进入生产 `dist`。

模拟宿主协议（与真实 SDK 双向握手，不依赖 Tauri）：

| 类型 | 模拟内容 |
| --- | --- |
| widget | `init`（token/主题/窗口/视口/granted）、state KV、resize、window.*、主题/可见性/语言推送、reload |
| scene | `init`/`frame`/`visibility`、参数面板（number/color/boolean/enum/text）、viewport 预设、暂停恢复 |
| game | authority tick + `state.commit` 校验与 revision、replica `game.init`/snapshot/event/render、包内 controller 命令闭环（8s 超时） |

### P2 已完成部分：三类模板

`packages/create-extension/templates/{widget,scene,game}/`，统一 Vite + 原生 TypeScript，使用 `__PLACEHOLDER__` 令牌（`__PKG_NAME__`、`__EXT_ID__`、`__EXT_NAME__`、`__EXT_VERSION__`、`__SLUG__`、各依赖版本）由创建 CLI 替换。

| 模板 | 初始功能 | 安装产物 |
| --- | --- | --- |
| widget | 主题跟随、宿主 KV 持久化计数器、可见性/语言/视口订阅、`not-embedded` 回退 | `widget.json` + `index.html` + `.lull-integrity.json` |
| scene | Canvas 光晕/粒子动画、`glow/tint/speed/paused` 参数、reduced motion | `catalog.json`（含 integrity）+ `scenes/<slug>/…` |
| game | authority 花园模拟 + tick 提交、replica Canvas 渲染、包内 controller 命令 | `game.json` + 三角色入口 + `.lull-integrity.json` |

三者均已在仓库外临时目录用真实 tarball（`artifacts/sdk/*.tgz`）完成 `npm install → typecheck → build → check --strict → pack`，并通过 dev server 的 `/__lull__/ready` 与 `/__lull__/preview` 探活；生产 `dist` 不含 `__lull__`/模拟宿主/开发地址。

### P3 已完成部分：创建 CLI 与技能

**`@lull-ext/create-extension`**（`packages/create-extension`，非交互创建器）：

```bash
npx --yes @lull-ext/create-extension@latest . --type game --json
```

| 参数 | 行为 |
| --- | --- |
| `[dir]` | 默认 `.`；只允许 `.git` / `.gitignore` / `.DS_Store` 等空目录痕迹 |
| `--type game\|scene\|widget` | 必填（`--json` 模式直接返回参数错误）；TTY 下可交互三选一 |
| `--name` / `--id` | 覆盖默认从目录名派生的名称与扩展 ID |
| `--json` | stdout 只输出结果 JSON，进度与子进程日志进 stderr |
| `--no-install` / `--no-verify` | 跳过 `npm install` / `npm run check` |
| `--deps <tarball 目录>` | 本地预发布 smoke：把 `@lull-ext/*` 依赖改写为 `file:` tarball |

成功 JSON 含 `schemaVersion/ok/command/directory/type/id/name/projectName/templateVersion/sdkVersion/toolsVersion/installed/verified/nextCommands`；`nextCommands` 是 `{command,args,cwd}` 结构。错误码：`E_ARGS`（含 `suggestedId`/`suggestedName`、退出码 2）、`E_DIR_NOT_EMPTY`、`E_EXISTS`、`E_ENV`、`E_GENERATE`、`E_INSTALL`、`E_VERIFY`；安装/校验失败保留已生成工程并给出原目录恢复命令，绝不删除重建。

模板占位符由 CLI 替换（`__PKG_NAME__`/`__EXT_ID__`/`__EXT_NAME__`/`__EXT_VERSION__`/`__SLUG__` 与 SDK/工具链版本），scene 目录 `scenes/__SLUG__` 随 slug 重命名；版本常量 `src/versions.ts` 由 `pnpm compat:check` 与矩阵强制同步。

**`skills/lull-ext-create`**（`skills/lull-ext-create/SKILL.md` + `skill.json`）：

- 前置检查（Node ≥22.12、npm、registry、目录状态、已有工程转交 `AGENTS.md`）；
- **强制类型确认**：每次展示 `games / scenes / widgets` 并要求用户选择一个（即使提示中已指定也要确认）；
- 调用上面的非交互创建命令，按 `error.code` 处理失败（不删目录、保留工程、原目录重试）；
- 后台 `npm run dev`，轮询 `/__lull__/ready`（最长 30s）并验证 `/__lull__/preview`，端口占用时给明确处理；
- 报告目录/类型/ID/预览 URL/停止重启/构建打包命令，读取工程 `AGENTS.md` 交接后续开发；
- 安装方式：`npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g`（用户级）；在非交互环境（Agent/CI）里 `-g` 会询问装到哪些 agent 而中止，需显式指定并确认：`... -g --agent claude-code -y`（全部 agent 用 `--agent '*'`）。

**端到端验收（本轮实测）**：仓库外空目录 `my-widget` / `my-scene` / `my-game` 分别用 `--deps artifacts/sdk` 创建，均 `ok:true, installed:true, verified:true`；独立重跑 `npm run check` 三类全部 PASS；错误路径（缺 `--type` 退出 2 + `E_ARGS`、非空目录 `E_DIR_NOT_EMPTY`、非法 id `suggestedId`、已有工程 `E_EXISTS`）符合契约；生成的 widget 工程 `npm run dev` 后 `/__lull__/ready` 返回正确类型与清单、`/__lull__/preview` 200 且含“模拟宿主”。

### P4 已完成部分：发布流水线与文档

细节见 [`docs/release-pipeline.md`](release-pipeline.md)，要点：

- **独立版本 + Changesets**：`.changeset/` 已配置（public、无 fixed/linked 组，baseBranch 为实际默认分支 `master`）；10 个发布单元各自版本，bump 走 `pnpm changeset` → `pnpm version-packages`。
- **构建一次**：`pnpm release:pack` 干净构建 + `npm pack` 一次，产物写入 `artifacts/release/`，`manifest.json` 记录每个 tarball 的 `sha256` / `integrity`（sha512）/体积；`pnpm release:check-manifests` 独立复核（篡改即失败）。
- **隔离 smoke**：`pnpm release:smoke` 从保存的 tarball 在仓库外临时目录创建 game/scene/widget 三类工程，要求创建器 `installed/verified` 且独立 `npm run check` 通过，可选启动预览探活 `/__lull__/ready`。
- **公开命令原样验收**：`node scripts/release-acceptance.mjs` 启动零依赖本地 npm registry（`@lull-ext/*` 本地托管、其余包代理上游），在仓库外跑真实命令 `npx --yes --registry <local> @lull-ext/create-extension@latest . --type game|scene|widget --json`；生成的工程依赖是 registry 版本而不是 `file:`，三类全部创建 + 独立 check/pack 通过（widget 附带预览探活）。这是公开分发在凭据到位前的等价验收。
- **发布**：`pnpm release:publish --tag next|latest`，顺序固定 SDK → extension-tools → create-extension；默认 dry-run（无需登录），`--apply` 才发布；registry 已有同版本且 integrity 相同则 SKIP，不同则失败（绝不覆盖）。
- **技能镜像**：`node scripts/sync-skill-mirror.mjs --target <镜像仓> --apply` 单向复制技能并写 `MIRROR.json`（含来源 commit、技能 sha256），幂等；`--check-installable` 在创建器版本未上 npm 前拒绝同步。
- **CI**：`.github/workflows/extension-toolchain.yml`（PR/push：compat、构建、单测、pack、清单校验 + Linux/macOS/Windows 矩阵 tarball 消费验证与 smoke）；`.github/workflows/packages-release.yml`（仅 workflow_dispatch，`next/latest` + `dry_run` 默认 true，`NPM_TOKEN`）。
- **文档**：`docs/release-pipeline.md`、`docs/extension-skill.md`、`Skill/README.md`、旧技能 SKILL.md 的新建工程指引、网站文档页 `website/src/content/docs/extension-create-flow.md`。

## 6. 验收状态

按计划第五节逐项对照本轮实测证据：

| 验收项 | 状态 | 证据 |
| --- | --- | --- |
| 仓库外空目录创建三类模板 | ✅ Windows 实测；Linux/macOS 由 CI 矩阵覆盖 | `release-smoke`：game/scene/widget 全部创建 + 独立 `check` PASS |
| 每次确认且只生成一种类型清单 | ✅ | 生成工程只含本类型清单；测试覆盖 |
| 不依赖主仓/全局缓存完成安装、预览、构建、打包 | ✅ 真实公共 registry | `npx --yes @lull-ext/create-extension@latest .` 在仓库外空目录创建 game/scene/widget 三类，均 `ok/installed/verified`、独立 `npm run check` PASS、widget 预览 `/__lull__/ready` 通过；依赖是 registry 精确版本 |
| 三类预览真实 SDK 握手；游戏命令/提交/replica 闭环 | ✅ | 模拟宿主导入 47 项测试 + headless Chrome E2E（authority 提交、replica 快照、controller 命令） |
| 修改 TS/CSS 后预览更新、重载重连 | ✅ 实测（TS 与 CSS） | dev server 运行中向 game `authority/src/main.ts` 追加 `console.log(<tag>)`、向 widget `src/style.css` 追加带标记规则，同一 URL 重新取回即含新内容（未重启 Vite）；重新请求 `/__lull__/preview` 仍 200 且含「模拟宿主」；源文件已恢复、端口已释放 |
| 宿主规则校验清单/入口/能力/摘要/ZIP；多场景、越界、缺资源、篡改被拒 | ✅ JS + Rust 双侧 | 校验器单测覆盖拒绝分支；`cargo test --lib` digest 12/12、install 22/22（摘要、点文件、篡改、签名 ZIP、scene/game 安装） |
| 在已安装 Lull 中逐类安装 ZIP 验收 | ⛔ 需人工 GUI 验收 | 需在桌面端逐类安装并检查显示/交互；ZIP 已按宿主规则生成并通过 Rust 安装规则测试 |
| 非空目录、断网、安装失败、端口占用、启动超时恢复路径 | ✅ | 非空目录/参数/已有工程错误码实测；registry 不可达 → `E_INSTALL` 保留工程；端口占用 → Vite 明确报错；安装/校验失败均给原目录恢复命令 |
| 生产产物无 mock/开发 URL/主仓路径 | ✅ | 三类 dist grep 零命中 |
| 从技能分发仓安装后在新 Agent 会话完成全流程 | ✅ 镜像已推送、公开安装已验、三个独立 Agent 全流程已跑通 | `Lull-Desktop/skills` 含 `skills/lull-ext-create/{SKILL.md,skill.json}` + `MIRROR.json`；`npx skills add … -g --agent claude-code -y` 装到用户级技能目录（文本与源一致）。三个独立 Agent 只按已安装 `SKILL.md` 分别完成 game/scene/widget：创建 `ok/installed/verified`、`npm run check` PASS、`/__lull__/ready` 0.09–1.1 s 就绪、`/__lull__/preview` 200 含「模拟宿主」、`npm run pack` 产出对应后缀 ZIP；无 `E_*` 失败 |

## 7. 待确认的外部权限与上线顺序

- **npm scope 已确定**：`lull` 组织名已被占用，发布 scope 统一为 `@lull-ext`（npm 账号 `marcotin` 拥有组织 `lull-ext`，`npm org ls lull-ext` → `owner`）。仓库内包名、模板依赖、脚本、CI 与文档已全部改为 `@lull-ext`。
- **npm 发布已完成**：`@lull-ext` 下 10 个包全部上架，`latest`/`next` 都指向真实版本，`dist.integrity` 与 `artifacts/release/manifest.json` 逐项一致；真实公共 registry 上 `npx --yes @lull-ext/create-extension@latest .` 三类创建 + 独立 `check` + widget 预览全部通过。发布走的是「安全密钥 2FA → staged release → `pnpm release:approve-staged --interactive` → `pnpm release:promote-latest --interactive`」路径。
- **技能镜像仓已建立并同步**：`Lull-Desktop/skills`（`6478738`）含 `lull-ext-create` 技能与 `MIRROR.json`（来源提交 `b564f31`、技能 sha256）；公开安装命令 `npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g` 已实测可用。
- **仍需人工/CI 的部分**：在已安装的 Lull 桌面端逐类安装 ZIP 的 GUI 验收；Linux/macOS 由 `.github/workflows/extension-toolchain.yml` 的 `pack-and-smoke` 矩阵覆盖（需推送分支跑一次）；「装技能 → 新 Agent 会话 → 空目录创建」的完整链路需在新会话里由人执行。
- 在已安装的 Windows Lull 桌面端逐类安装 ZIP 属人工验收项；生成产物已通过宿主规则校验与摘要锁定。

发布顺序见 [`docs/release-pipeline.md`](release-pipeline.md) §8：凭据可用 → 发布 `next` → 用真实 registry 跑 `npx @lull-ext/create-extension` smoke → `dist-tag add … latest` → 技能镜像同步 → 新 Agent 会话全流程验收。

本地验收与将来发布使用**同一份 tarball 与摘要**（`artifacts/release/`），因此不存在「假发布」：`release-smoke`、`release-acceptance`（本地 registry 上的真实 `npx @lull-ext/create-extension@latest`）与 `release-publish` 消费的是同一个 manifest。