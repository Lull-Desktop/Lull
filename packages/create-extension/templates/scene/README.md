# __EXT_NAME__

Lull 壁纸场景（scene）模板：TypeScript + Vite + [`@lull-ext/scene-sdk`](https://www.npmjs.com/package/@lull-ext/scene-sdk)，
零运行时依赖。画布渲染一个由宿主参数驱动的光晕环与漂浮粒子，可直接 `npm run dev` 预览、`npm run pack`
产出可安装 ZIP。

## 功能

- 连接壁纸场景宿主，按 `frame` 更新重算视口与设备像素比（`dpr`），高分屏不发虚；
- 读取 `catalog.json` 的参数：`glow`（光晕）、`tint`（颜色）、`speed`（速度）、`paused`（暂停）；
- 宿主开启“减少动态效果”（`reducedMotion`）时只画一帧静态画面，不做持续动画；
- 帧率按清单 `performance.targetFps`（30）限速；窗口隐藏时停止动画循环；
- 不在壁纸 iframe 中（直接打开页面）时显示“未在壁纸宿主中运行”提示，而不是白屏。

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
npm run pack       # 校验并打包到 artifacts/<id>-<version>.zip
```

## 目录

```text
.
├── catalog.json                  # 内容包清单：恰好一个 scene（schema 1 / hostApi 6）
├── scenes/__SLUG__/index.html    # 场景入口 HTML，引用 src/main.ts 与 src/style.css
├── scenes/__SLUG__/src/main.ts   # 连接宿主、参数、画布动画
├── scenes/__SLUG__/src/style.css # 整页画布与提示层
├── vite.config.ts                # Vite + lullExtension()（模拟宿主、入口目录内聚的产物布局）
└── tsconfig.json
```

场景的**全部文件都必须留在 `scenes/__SLUG__/` 里**：安装摘要只覆盖入口目录，资源放到目录外不会被
打包，也不会被校验。

## 参数

| key | 类型 | 默认 | 范围 | 说明 |
| --- | --- | --- | --- | --- |
| `glow` | number | 0.6 | 0–1，步进 0.01 | 光晕亮度 |
| `tint` | color | `#7fd6c2` | `#RRGGBB` | 光晕与粒子颜色 |
| `speed` | number | 1 | 0–3，步进 0.1 | 动画速度 |
| `paused` | boolean | false | — | 暂停动画 |

参数在 Lull 设置页按清单自动渲染，改值后宿主热更，无需重启壁纸。

## 在 Lull 中安装

1. `npm run pack` 生成 `artifacts/<id>-<version>.zip`；
2. 打开 Lull 的扩展中心，选择安装本地扩展 / 导入 ZIP，选中该文件；
3. 到壁纸设置里启用这个场景，参数面板会出现在同一页。

安装器会校验清单、能力、参数、资源引用、体积与 `catalog.json` 里的 `integrity` 摘要（构建时自动写回，
打包时会重算）。手工改 `dist/` 会让摘要不匹配，安装被拒绝。

## 清单要点

- `catalog.json` 的 `schemaVersion` 为 `1`，`scenes` 必须**恰好一个**元素；
- 场景 id 匹配 `^[a-z0-9][a-z0-9._-]{2,63}$`，`entry` 必须是至少两段的包内相对 `.html`；
- `compatibility.hostApi` 当前为 `6`；声明参数必须申请 `wallpaper.params`，脚本场景必须申请
  `wallpaper.script`（否则 HTML 里不允许出现 `<script>`）；
- 场景条目**不接受未知字段**，新增键要先确认宿主契约。

> 发布前把清单里的 `author` 改成自己的署名。

## 许可

模板代码以 MIT 许可使用。
