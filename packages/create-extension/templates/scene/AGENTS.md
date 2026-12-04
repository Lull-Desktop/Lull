# AGENTS.md — __EXT_NAME__（Lull Scene 扩展）

给 Coding Agent 的工程说明。先读完本文件再动手；模板已经能通过 `npm run check`，不要把可用的基线改坏。

## 项目地图

```text
catalog.json                 内容包清单：schemaVersion 1，scenes 恰好一个（hostApi 6）
scenes/__SLUG__/index.html   入口 HTML：<link> 引用 src/style.css，<script type="module"> 引用 src/main.ts
scenes/__SLUG__/src/main.ts  连接宿主、读 frame/params、Canvas 动画（rAF + targetFps 限速）
scenes/__SLUG__/src/style.css 整页 canvas 与未连接提示
vite.config.ts               defineConfig + lullExtension()，不要删除该插件
tsconfig.json                strict + Bundler + noEmit（类型检查覆盖 scenes/__SLUG__/src）
```

## 命令

```bash
npm install
npm run dev        # 127.0.0.1:5173（strictPort），自动打开 /__lull__/preview 模拟宿主
npm run typecheck  # 0 才算通过；CI 先跑这个
npm run build      # typecheck + vite build → dist/
npm run check      # build + lull-ext-tools check dist --strict（发布前必须为 0）
npm run pack       # check + 打包 → artifacts/<id>-<version>.zip
```

## 硬规则（宿主会拒绝或运行时必然失败）

1. **禁止 `@tauri-apps/api` / `__TAURI_INTERNALS__`**：场景跑在 sandbox iframe 里，只能通过
   `@lull-ext/scene-sdk` 的桥读取宿主下发的数据。
2. **禁止 `localStorage` / `sessionStorage` / Cookie / IndexedDB**：iframe 是不透明源，浏览器存储不可用。
   场景是只读的，状态来自 `catalog.json` 的 `params`（用户改值由宿主写配置），不要自己持久化。
3. **禁止远程 CDN 资源**（脚本、字体、图片、`@import`）：生产 CSP 只允许包内资源。
4. **只使用相对资源路径**（`./assets/...`），不要 `/` 开头的绝对路径；构建后资产由插件收进
   `dist/scenes/__SLUG__/assets/`，HTML 引用保持相对入口目录。
5. **所有场景文件必须留在 `scenes/__SLUG__/` 内**：摘要只覆盖入口目录，`pack` 只收入口目录里的文件；
   资源放到目录外等于没发布。
6. **清单是硬契约**：`catalog.json` 顶层只允许 `schemaVersion` / `scenes`；场景条目只允许
   `schemaVersion`、`type`、`id`、`name`、`version`、`description`、`author`、`license`、
   `capabilities`、`entry`、`theme`、`params`、`performance`、`compatibility`、`audio`、`integrity`
   ——**未知字段直接校验失败**。`hostApi` 当前为 `6`；用参数必须带 `wallpaper.params`，
   带 `<script>` 必须带 `wallpaper.script`。
7. **不要手写 `integrity`**：模板里不写，`vite build`（插件 `closeBundle`）会把它写进 `dist/catalog.json`，
   `pack` 前会再重算一次。改了 `dist/` 就重新 `npm run build`，不要手动改产物或摘要。
8. 不要内联事件处理器（`onclick=` 等），用 `addEventListener`；不要用 `eval` / `new Function`。
9. 动画要尊重 `frame.reducedMotion`（只画静态帧）与 `frame.performance.targetFps`；窗口不可见时
   停止 `requestAnimationFrame`。画布尺寸用 `frame.viewport` 与 `frame.dpr`，不要假设屏幕大小。

## 预览与验证

- `npm run dev` 启动真实开发服务器：插件注入模拟宿主，`/__lull__/ready` 返回 `{ok, kind, ...}`，
  `/__lull__/preview` 是可视预览页，右侧控制面板按 `catalog.json.params` 生成滑杆/取色器/开关，
  改参数后下一帧生效。iframe 走真实 `@lull-ext/scene-sdk` 协议，和装上后的壁纸行为一致。
- 直接打开页面（不在 iframe 里）时 SDK 抛 `not-embedded`，应显示“未在壁纸宿主中运行”提示；这是
  模板已有的降级路径，不要删。
- 提交前：`npm run check` 必须退出码 0（strict 模式下 warning 也算失败），`npm run pack` 生成 ZIP。

## 在 Lull 中安装验收

`npm run pack` → 打开 Lull 扩展中心 → 安装本地扩展 / 导入 ZIP → 选择
`artifacts/<id>-<version>.zip` → 到壁纸设置启用该场景。重点验收：全屏铺满、不同 DPI 下清晰、
调 `glow`/`tint`/`speed` 立即生效、`paused` 定格、开启系统“减少动态效果”后静止。

## SDK 文档与下一步

- `@lull-ext/scene-sdk` 的文档随包发布：`node_modules/@lull-ext/scene-sdk/README.md`，
  类型签名以 `node_modules/@lull-ext/scene-sdk/dist/*.d.ts` 为准。本模板只用了 `connectLullScene`、
  `onFrame`、`onVisibility`、`log` 与 `SceneFrame` 类型。
- 可以接着做：用 `onPointer` 做鼠标交互（需 `wallpaper.pointer` + `hostApi ≥ 3`）；用 `audio`
  做音乐可视化（需 `wallpaper.audio` + `hostApi ≥ 5` 与 `audio` 字段）；用
  `syncedDelayMs` 对齐多屏同步相位；把 `draw()` 换成 WebGL / WebGPU。
- 新增参数时同时改 `catalog.json` 与 `applyParams()`；参数 key 只允许 `^[a-z][a-z0-9._-]{0,31}$`。
