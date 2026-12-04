# __EXT_NAME__

Lull 工具窗口（widget）扩展模板：TypeScript + Vite + [`@lull-ext/widget-sdk`](https://www.npmjs.com/package/@lull-ext/widget-sdk)，
不依赖任何前端框架。生成后即可 `npm run dev` 预览、`npm run pack` 产出可安装 ZIP。

## 功能

- 连接宿主，显示已连接 / 未在宿主中运行两种状态；
- 跟随宿主主题（颜色令牌 + CSS 变量），响应窗口尺寸、可见性与界面语言；
- 点击次数存在宿主 KV 里，关闭窗口再打开仍然保留，`重置` 会清除该键；
- 透明窗口 + 圆角卡片，键盘可操作（`+` 加一，`R` 重置）。

## 环境

- Node.js ≥ 22.12（推荐 24 LTS）
- npm

## 命令

```bash
npm install        # 安装依赖
npm run dev        # 开发服务器：127.0.0.1:5173，自动打开 /__lull__/preview 模拟宿主
npm run typecheck  # tsc --noEmit
npm run build      # 类型检查 + vite build，产物在 dist/
npm run check      # 构建后按宿主规则严格校验 dist/
npm run pack       # 校验并打包到 artifacts/<id>-<version>.lull-widget.zip
```

## 目录

```text
.
├── widget.json        # 扩展清单（schemaVersion 2 / hostApi 1）
├── index.html         # 入口 HTML，引用 src/main.ts 与 src/style.css
├── src/main.ts        # 连接宿主、主题、状态、事件
├── src/style.css      # 透明窗口 + 圆角卡片样式
├── vite.config.ts     # Vite + lullExtension()（探测类型、模拟宿主、产物布局）
└── tsconfig.json
```

## 在 Lull 中安装

1. `npm run pack` 生成 `artifacts/<id>-<version>.lull-widget.zip`；
2. 打开 Lull 的扩展中心，选择安装本地扩展 / 导入 ZIP，选中该文件；
3. 安装后从工具窗口入口打开。安装器会校验清单、体积与 `.lull-integrity.json` 摘要，
   改过 `dist/` 却没有重新构建会被拒绝。

## 清单要点

`widget.json` 的 schema 与宿主 API 版本是硬契约：`schemaVersion` 必须为 `2`，`hostApi` 必须为 `1`，
`id` 匹配 `^[a-z][a-z0-9-]{1,31}$`，`entry` 必须是包内相对 `.html` 路径。`window` 目前固定尺寸
（`resizable: false`），默认 `transparent: true`，所以页面背景要保持透明、由卡片自己铺底色。

申请能力时只写确实用到的项：模板使用 `widget.ui`、`widget.theme`、`widget.state`。需要网络访问时
必须同时声明 `widget.network` 与非空 `network` 白名单；媒体/音频能力需要用户额外授权。

> 发布前把清单里的 `author` 改成自己的署名。

## 许可

模板代码以 MIT 许可使用。
