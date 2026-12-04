# AGENTS.md — __EXT_NAME__（Lull 游戏扩展）

本工程由 Lull 扩展创建器生成。包名、扩展 id、版本占位符（`__PKG_NAME__`、`__EXT_ID__`、
`__EXT_NAME__`、`__EXT_VERSION__`、`__SDK_VERSION__`、`__TOOLS_VERSION__`、
`__VITE_VERSION__`、`__TYPESCRIPT_VERSION__`）**已全部替换**；不要再改回占位符，
也不要随意升级/降级 `package.json` 里的精确版本（`@lull-ext/*` 与宿主契约联动）。

## 工程形态

一个 Lull **游戏包** = 静态 Web 包 + 根目录 `game.json`。三个入口对应三个角色：

| 角色 | 入口文件 | 源码 | SDK 子路径 | 能做什么 |
| --- | --- | --- | --- | --- |
| authority | `authority/index.html` | `authority/src/main.ts` | `@lull-ext/game-sdk`（`connectLullGame`） | 读快照、收 tick/命令、`commitState`、发事件/渲染态 |
| replica | `replica/index.html` | `replica/src/main.ts` | `@lull-ext/game-sdk/scene`（`connectLullGameRender`） | 只读渲染快照/事件/渲染态 |
| controller | `controllers/panel/index.html` | `controllers/panel/src/main.ts` | `@lull-ext/game-sdk/controller`（`connectLullGameController`） | 读快照、发命令、显示结果 |

三个入口彼此独立打包；`controllers/` 下的每个页面都必须在 `game.json.controllers[]`
里声明（`entry` 必须在 `controllers/` 下，最多 8 个）。

## 命令

| 命令 | 行为 |
| --- | --- |
| `npm install` | 安装 `@lull-ext/game-sdk` 与 `@lull-ext/extension-tools`、vite、typescript |
| `npm run dev` | Vite 开发服务器：`127.0.0.1`、`strictPort`，自动打开 `/__lull__/preview` |
| `npm run typecheck` | `tsc --noEmit`，必须 0 |
| `npm run build` | typecheck + `vite build`，产出 `dist/`（authority/replica/controllers 多页 + 清单 + `.lull-integrity.json`） |
| `npm run check` | build + `lull-ext-tools check dist --strict`，必须 0 |
| `npm run pack` | check + 生成 `artifacts/<id>-<version>.lull-game.zip` |

开发预览：`/__lull__/preview` 是**模拟宿主**页面，在同一页面里托管三个 iframe，
按 `runtime.tickMs` 给 authority 发 tick，把控制器的 `command.send` 路由给 authority 并用
`command.result` 回包，向 replica/controller 广播快照与事件。模拟宿主只存在于 dev server，
不会进入构建产物。端口被占用会直接失败（strictPort），用 `npm run dev -- --port 5174` 换端口。

## 硬规则（违反会导致安装/运行失败）

1. 不得 `import` `@tauri-apps/api` 或任何 Tauri 内部 API；宿主能力只通过 `@lull-ext/game-sdk` 桥获取。
2. 不得使用 `localStorage` / `sessionStorage` / `IndexedDB` / `document.cookie`；iframe 是不透明源，
   浏览器存储不可用。权威状态只存 `authority` 的 `commitState`。
3. 不得引用远程 CDN 资源（脚本、字体、图片、接口）；所有资源相对路径打进包内（`network` 为空）。
4. 所有 `src`/`href` 必须是相对路径；禁止 `/absolute`、`..` 逃逸、反斜杠；禁止内联事件处理器
   （`onclick=` 等），改用 `addEventListener`。宿主 CSP 禁止 `eval` / `new Function`。
5. 不要破坏清单契约：`game.json` **拒绝未知字段**；`commands` 必填；命令/事件必须先声明才能使用；
   控制器 `entry` 必须在 `controllers/` 下且文件真实存在；`runtime.tickMs` 200–60000；
   `runtime.commit.flushMs` 250–10000；`state.maxSizeBytes` ≤8 MiB。
6. authority 在 `host-tick` 模式下只由 tick 与命令驱动：不要用 `setInterval` /
   `requestAnimationFrame` / `setTimeout` 推进游戏时间，不要用 `Math.random()` / `Date.now()`
   决定游戏逻辑（需要随机数用 `createSeededRandom`，墙钟用 `tick.wallClockMs`）；
   每个 tick 最多提交一次（模板里用提交队列串行化）。
7. 不要直接编辑 `dist/`（构建产物，会被覆盖，摘要会失效）；不要手写 `.lull-integrity.json`。
8. 渲染只发生在 replica / controller：authority 不画画面；高频、只影响画面的变化用
   `publishRenderState`，权威状态仍走 `commitState`。
9. 发布前必须 `npm run check` 与 `npm run pack` 都通过；安装包为
   `artifacts/<id>-<version>.lull-game.zip`，在 Lull 的 **设置 → 游戏** 中安装。

## SDK 文档（随依赖安装，优先读这里）

- `node_modules/@lull-ext/game-sdk/README.md`：authority / controller / scene 三个入口概览。
- `node_modules/@lull-ext/game-sdk/dist/*.d.ts`：完整类型与注释（协议、错误码、上限）。
- `node_modules/@lull-ext/extension-tools/README.md`：Vite 插件、`check` / `pack` / `integrity` / `kind`。
- 若拿到 Lull 主仓源码：`docs/game-sdk.md`（角色 API、能力矩阵、错误码）与
  `docs/game-runtime.md`（宿主壳协议与硬边界）。

## 修改建议

- 新增玩法状态：先改 `authority/src/main.ts` 的 `GardenState` 与 `advance()`，同步
  `replica/src/main.ts` 的渲染与 `controllers/panel` 的显示；`state.schemaVersion` 变了要
  考虑旧存档兼容（宿主不会自动迁移）。
- 新增命令/事件：先写 `game.json.commands` / `events`，再在 authority 注册
  `onCommand` / `commitState({ events })`，最后在 controller 发命令；漏声明会被宿主拒绝。
- 新增控制器：加 `controllers/<id>/index.html` + `src/main.ts`，并在 `game.json.controllers[]`
  声明（Vite 插件按清单自动生成多页输入，无需改 `vite.config.ts`）。
- 调试顺序：`npm run typecheck` → `npm run dev` 看 `/__lull__/preview` → `npm run check` → `npm run pack`。