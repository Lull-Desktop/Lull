# AGENTS.md — __EXT_NAME__（Lull Widget 扩展）

给 Coding Agent 的工程说明。先读完本文件再动手；模板已经能通过 `npm run check`，不要把可用的基线改坏。

## 项目地图

```text
widget.json        扩展清单（安装契约，改错会被安装器拒绝）
index.html         入口 HTML：<link> 引用 src/style.css，<script type="module"> 引用 src/main.ts
src/main.ts        连接宿主、主题/视口/可见性/语言、计数 KV 状态
src/style.css      透明窗口 + 圆角卡片；主题变量由 main.ts 写到 <html>
vite.config.ts     defineConfig + lullExtension()，不要删除该插件
tsconfig.json      strict + Bundler + noEmit（类型检查只覆盖 src/）
```

## 命令

```bash
npm install
npm run dev        # 127.0.0.1:5173（strictPort），自动打开 /__lull__/preview 模拟宿主
npm run typecheck  # 0 才算通过；CI 先跑这个
npm run build      # typecheck + vite build → dist/
npm run check      # build + lull-ext-tools check dist --strict（发布前必须为 0）
npm run pack       # check + 打包 → artifacts/<id>-<version>.lull-widget.zip
```

## 硬规则（宿主会拒绝或运行时必然失败）

1. **禁止 `@tauri-apps/api` / `__TAURI_INTERNALS__`**：插件跑在 sandbox iframe 里，所有能力只能走
   `@lull-ext/widget-sdk` 的 postMessage 桥。
2. **禁止 `localStorage` / `sessionStorage` / Cookie / IndexedDB**：iframe 是不透明源，浏览器存储不可用。
   状态一律用宿主 KV：`getState` / `setState` / `removeState`。
3. **禁止远程 CDN 资源**（脚本、字体、图片、`@import`）：生产环境的 CSP 只允许包内资源。
4. **只使用相对资源路径**（`./assets/...`），不要 `/` 开头的绝对路径；构建产物会被平铺到安装目录。
5. **不要手写/篡改完整性摘要**：`.lull-integrity.json` 由 `vite build`（插件 `closeBundle`）生成；
   改了 `dist/` 就在项目根重新 `npm run build`（不要直接改 dist/）。
6. **改清单要保持契约**：`schemaVersion: 2`、`hostApi: 1`、`type: "widget"`、`entry` 为包内 `.html`；
   能力只能用 `widget.*` 白名单里的名字，声明 `network` 时同时申请 `widget.network`；
   `window.width` 320–1600、`height` 240–1200，`resizable` 必须为 `false`。
7. 不要内联事件处理器（`onclick=` 等），用 `addEventListener`；不要用 `eval` / `new Function`。
8. 透明窗口不要给 `html`/`body` 铺不透明底色，否则圆角外会露出矩形；卡片自己带背景与圆角。

## 预览与验证

- `npm run dev` 启动真实开发服务器：插件注入模拟宿主，`/__lull__/ready` 返回 `{ok, kind, ...}`，
  `/__lull__/preview` 是可视预览页（改主题、可见性、语言、尺寸、状态都在那里操作）。
  iframe 通过真实 `@lull-ext/widget-sdk` 协议通信，和装上后的宿主行为一致。
- 不在 iframe 里直接打开页面时，SDK 抛 `not-embedded`，界面应展示“未在宿主中运行”而不是白屏；
  这是模板已有的降级路径，不要删。
- 提交前：`npm run check` 必须退出码 0（strict 模式下 warning 也算失败），`npm run pack` 生成 ZIP。

## 在 Lull 中安装验收

`npm run pack` → 打开 Lull 扩展中心 → 安装本地扩展 / 导入 ZIP → 选择
`artifacts/<id>-<version>.lull-widget.zip`。安装器会校验清单、体积、资源引用与摘要；装好后从
工具窗口打开，确认主题、尺寸、计数持久化（关掉重开仍是同一个数）都正常。

## SDK 文档与下一步

- `@lull-ext/widget-sdk` 的文档随包发布：`node_modules/@lull-ext/widget-sdk/README.md`，
  类型签名以 `node_modules/@lull-ext/widget-sdk/dist/*.d.ts` 为准（本模板只用了 `connectLullWidget`）。
- 可以接着做：换成自己的业务 UI；用 `onTheme` 的 `tokens` 适配更多宿主主题；
  需要媒体/音频时先加能力再用 `has()` 判断授权；用 `requestResize` 按内容高度调整需要
  `window.fit: "content"` 与 `widget.chrome` 能力。
- 不要修改 `vite.config.ts` 里的 `lullExtension()` 默认行为；要改端口/关闭自动打开时传
  `lullExtension({ port, open: false })`。
