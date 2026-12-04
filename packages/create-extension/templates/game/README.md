# __EXT_NAME__ · Lull 游戏扩展

一个可直接运行的 Lull 游戏包模板：静态 Web 包 + 根目录 `game.json`，包含
**authority（逻辑权威）**、**replica（游戏自带渲染器）** 和 **包内控制器（controller）**
三个入口。游戏内容是一个极简花园：植物随宿主 tick 生长、水分缓慢蒸发，用户通过
控制器种植和浇水。

生成器已经把包名、扩展 id、版本等占位符替换成实际值，版本号是精确版本（不带 `^`），
不要随意改动。

## 环境要求

- Node.js >= 22.12（推荐 24 LTS）
- npm（脚本用 npm；工程本身不含 workspace 依赖）

## 快速开始

```bash
npm install        # 安装 @lull-ext/game-sdk 与开发工具
npm run dev        # 启动 Vite + 模拟宿主预览（http://127.0.0.1:5173/__lull__/preview）
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + vite build → dist/
npm run check      # build + 按宿主规则严格校验 dist/
npm run pack       # check + 生成 artifacts/__EXT_ID__-__EXT_VERSION__.lull-game.zip
```

`npm run dev` 打开的是**模拟宿主**页面：它在同一个页面里托管 authority、replica 和
controller 三个 iframe，按 `runtime.tickMs` 发 tick、把控制器命令路由给 authority、
广播快照与事件。模拟宿主只存在于开发服务器，不会进入构建产物。

端口被占用时开发服务器直接失败（`strictPort`）。换端口：

```bash
npm run dev -- --port 5174
```

## 目录结构

```text
game.json                      # 扩展清单（宿主安装入口，严格校验）
authority/index.html           # entry.authority：隐藏窗口，逻辑权威
authority/src/main.ts          #   模拟推进 + 命令处理 + commitState
replica/index.html             # entry.replica：游戏自带渲染器（可作壁纸）
replica/src/main.ts            #   只读渲染（connectLullGameRender）
controllers/panel/index.html   # 包内控制器页面
controllers/panel/src/main.ts  #   读快照 + 发命令（connectLullGameController）
vite.config.ts                 # lullExtension()：开发服务器 + 多页构建 + 完整性摘要
tsconfig.json                  # 严格类型检查（noEmit）
```

每个入口都是独立模块：入口 JS 由 Vite 打包，共享代码可以放到各自 `src/` 里再用相对
路径导入（例如 `authority/src/garden.ts`）。

## 三个角色

| 角色 | 入口 | SDK | 职责 |
| --- | --- | --- | --- |
| authority | `authority/index.html` | `@lull-ext/game-sdk` | 接收 tick 与命令、提交状态；不渲染 |
| replica | `replica/index.html` | `@lull-ext/game-sdk/scene` | 只读渲染快照/事件；不写状态 |
| controller | `controllers/panel/index.html` | `@lull-ext/game-sdk/controller` | 读快照、发命令；不写状态 |

## 改成你自己的游戏

1. 改 `game.json`：至少确认 `id`、`name`、`version`、`commands`、`events`、
   `controllers`、`state.maxSizeBytes` 与你的玩法一致（清单**拒绝未知字段**，
   命令/事件必须先声明才能使用）。
2. 改 `authority/src/main.ts` 里的状态与 `advance()`：保持“只由 tick 与命令驱动”，
   不使用 `setInterval` / `requestAnimationFrame` / `Math.random()` / `Date.now()`
   推进游戏时间。
3. 改 `replica/src/main.ts` 的绘制：从快照 `state` 渲染，不要假设能收到每一版快照。
4. 改 `controllers/panel/` 的 UI 与命令：控制器只能通过 SDK 发命令。
5. 校验并打包：`npm run check && npm run pack`。

## 安装到 Lull

1. `npm run pack` 生成 `artifacts/__EXT_ID__-__EXT_VERSION__.lull-game.zip`；
2. 在 Lull 的 **设置 → 游戏** 中安装该 ZIP（安装包必须带 `.lull-integrity.json`，
   由构建流程自动写入，不要手改 `dist/`）；
3. 启动游戏后，控制器可从托盘或设置页「游戏」卡片打开；`replica` 可作为壁纸。

## 文档

- SDK 文档随依赖安装：`node_modules/@lull-ext/game-sdk/README.md`（协议、角色 API、
  错误码）；`node_modules/@lull-ext/extension-tools/README.md`（Vite 插件、校验、打包）。
- 仓库源码附带 `docs/game-sdk.md` 与 `docs/game-runtime.md`（若拿到主仓）。

## 常见问题

- **浏览器里直接打开 `authority/index.html` 报 `not-connected`**：正常。游戏入口只能在
  宿主 iframe 中运行；本地联调用 `npm run dev` 的模拟宿主预览。
- **控制器显示「游戏未运行」**：游戏实例未启动，或页面被直接打开（不在宿主壳里）。
- **修改 `dist/` 后校验失败**：`dist/` 是构建产物，重新 `npm run build` 即可；
  摘要与清单以构建结果为准。
- **打包时报 `G-INTEGRITY-MISMATCH`**：产物被改动过，重新构建而不是手写摘要。

## 许可

MIT（见 `game.json` 的 `license` 字段；发布前请按需修改 `author` 与 `license`）。