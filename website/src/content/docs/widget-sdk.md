---
title: Widget SDK（Experimental）
description: 这里介绍如何用 Widget SDK 写一个工具窗口组件。
order: 4
group: 扩展开发
source: docs/widget-sdk.md
---

> 当前处于 **Experimental（实验性）** 阶段，独立于应用版本演进，不承诺跨版本兼容。请使用与宿主源码匹配的 SDK，版本以 [`packages/widget-sdk/package.json`](https://github.com/Lull-Desktop/Lull/blob/master/packages/widget-sdk/package.json) 为准。

Widget 插件 = 一个 Web 包 + 一份清单。装到用户目录后，宿主为它创建一个独立窗口。  

## 包结构

```text
widgets/<id>/
  widget.json      # 清单，必需
  index.html       # 入口，必需
  assets/          # 构建产物，全部相对路径
```

宿主提供：窗口与顶栏（或交给插件自绘）、主题令牌、状态 KV、透明背景。插件本身不碰 Tauri IPC。

## 清单字段

`widget.json` 放在包根，描述插件的身份、窗口与能力：

```json
{
  "schemaVersion": 2,
  "type": "widget",
  "id": "community-pomodoro",
  "name": "番茄钟",
  "version": "1.0.0",
  "license": "MIT",
  "builtin": false,
  "hostApi": 1,
  "entry": "index.html",
  "capabilities": ["widget.theme", "widget.state", "widget.audio", "widget.chrome"],
  "window": {
    "width": 560,
    "height": 680,
    "resizable": false,
    "transparent": true,
    "chrome": "custom"
  },
  "network": []
}
```

要点：

- `id` 与目录名一致（`^[a-z][a-z0-9-]{1,31}$`）；
- `entry` 是包内相对 `.html`；
- 窗口 320×240 – 1600×1200，`resizable` 首期固定 `false`；
- `chrome: "custom"` 表示插件自绘拖拽区与按钮，必须同时申请 `widget.chrome`；
- `window.fit: "content"` 允许宿主按内容高度贴高，同样需要 `widget.chrome`。

## 版本与兼容约定

| 字段 | 规则 |
| --- | --- |
| `schemaVersion` | 固定 `2`；不是 `2` 的清单直接拒绝，不做旧格式迁移 |
| `version` | 语义化版本；同 ID 更新必须严格高于已安装版本，同版本与降级均拒绝 |
| `hostApi` | 当前宿主只接受 `1`；`0` 或高于宿主支持值的清单直接拒绝 |
| `builtin` | 用户包必须 `false`；`true` 只留给编译期注册的内置工具 |
| `id` | 与目录名一致，发布后不改名；改名等于另一个插件，授权与状态不会跟过去 |

清单校验在安装前执行。通过扩展中心预览并确认同 ID 的更高版本包即可更新，无需先卸载；
更新失败时尝试恢复旧包，恢复失败会明确报告错误。版本更新不等于业务数据自动迁移，
插件作者仍需处理自身状态格式的兼容。

宿主扫描插件目录的容错规则：
- 清单非法：「扩展」页标记 `invalid`（附原因），不建窗
- 安装后文件被篡改：标记 `tampered` 并跳过
- 手动拷入、无摘要记录：标记「未校验」
- `.staging-*`/`.replaced-*` 等点号目录、缺 `widget.json` 的目录：不参与扫描


## 能力词汇

| 能力 | 说明 |
| --- | --- |
| `widget.ui` | iframe 内 UI / CSS / 动画 |
| `widget.theme` | 只读流光令牌，不能改全局主题 |
| `widget.state` | Rust 侧 KV，按窗口隔离 |
| `widget.audio` | 未授权时静音运行 |
| `widget.media` | 通过宿主桥连接 Media Service，还需声明对应的细分媒体能力 |
| `widget.network` | 只放行清单 `network` 里声明的 `https://` 源 |
| `widget.chrome` | 拖动 / 最小化 / 关闭 / 切换透明**自己的**窗口 |
| `media.noise.library.read` | Noise 素材、分类、标签、收藏读取 |
| `media.noise.session.read` | Noise Session 状态与快照 |
| `media.noise.session.control` | 播放 / 暂停 / 停止 / 睡眠定时 |
| `media.noise.tracks.read` | Noise 轨道读取 |
| `media.noise.tracks.write` | 增删轨道、开关、循环、排序 |
| `media.noise.volume.write` | Noise 音量与静音 |
| `media.noise.presets.read` | Noise Preset 读取 |
| `media.noise.presets.write` | Noise Preset 保存 / 加载 / 收藏 |
| `media.player.read` | 播放器状态、进度、音量与快照 |
| `media.player.control` | 播放 / 暂停 / 跳转 / 切歌 / 模式 |
| `media.player.volume.write` | 播放器音量与静音 |
| `media.queue.read` | 队列快照与 `queue.changed` |
| `media.queue.write` | 加入/移除/清空/排序队列与 `playAt` |
| `media.library.read` | 曲目 / 艺术家 / 专辑查询与封面 |
| `media.library.favorites.write` | 喜欢 / 取消喜欢曲目 |
| `media.library.sources.write` | 打开文件夹选择器并触发扫描 |

> 插件运行在 `sandbox="allow-scripts"` 的不透明源 iframe 里；透明背景由 `window.transparent` / `setTransparent` 控制，与 sandbox 无关。
> 通过 `@lull-ext/widget-sdk`，所有宿主能力都走 `postMessage` 桥，由宿主校验后转发。

## 与内置工具的关系

资料库与设置使用宿主内部契约；官方播放器与音境控制器使用标准 Widget 包，
可通过功能槽位切换为已安装的其他实现。液态番茄钟位于 `examples/widgets/liquid-pomodoro`，需要另行安装。

开发替代播放器或音境控制器时，配合使用 [`@lull-ext/media-sdk`](https://github.com/Lull-Desktop/Lull/tree/master/packages/media-sdk)，
从 [Mini Player 示例](https://github.com/Lull-Desktop/Lull/tree/master/examples/widgets/mini-player) 开始。
完整能力表与授权要求见[媒体服务](https://github.com/Lull-Desktop/Lull/blob/master/docs/media-service.md)。

## 接入 SDK

`@lull-ext/widget-sdk` 有四个入口：`.`、`./react`、`./vue`、`./testing`。

```js
import { connectLullWidget } from "@lull-ext/widget-sdk";

const lull = await connectLullWidget();

const prefs = await lull.getState("prefs", { focusMinutes: 25 }); // 宿主 KV
await lull.setState("prefs", { ...prefs, focusMinutes: 50 });

lull.onTheme(applyTheme);
lull.onViewport(({ width, height }) => layout(width, height));

if (lull.has("widget.audio") && (await lull.requestAudio())) { /* … */ }

await lull.setTransparent(false, "#0b1014"); // 切换窗口背景
```

React 用 :  
`<LullProvider client>` + `useLullState` / `useLullTheme`  
Vue 3 用:  
`app.use(createLullPlugin(client))` + `useLullState` / `useLullTheme`



## 开发工具

```powershell
pnpm widgets:sdk              # 构建 @lull-ext/widget-sdk（dist + 类型声明）
pnpm widgets:samples:build    # 构建 examples/widgets/*/dist
pnpm widgets:samples:install  # 装到本地用户目录
pnpm widget:pack <dir>        # 打成 .lull-widget.zip
```

用户侧在设置 → 扩展拖入 zip 或点「从文件安装」：安装只解包并校验清单，**不执行插件代码**；
启用时才按清单声明能力授权。开发时开启「开发模式」并指向含 `widget.json` 的项目根目录，
不复制文件，改完点「重载」。

## 安全边界与限制

### 运行环境

iframe 是不透明源，拿不到宿主 DOM、`localStorage` / `sessionStorage` /
IndexedDB / Cookie，也没有 Service Worker，不能通过 `window.parent` 访问宿主。插件里可能仍能看到
`__TAURI_INTERNALS__`，但它不是受支持的 API。

### 产物

单入口 HTML，资源全部相对路径；路由用 hash；不加载远程脚本 / 字体 / 样式
（外部 API 要写进 `network`）；不 import `@tauri-apps/api`；不依赖运行时 `eval`
（Vue 请用 render 函数）；内联脚本可用，`onclick=` 这类内联事件处理器不可用；单包建议 < 5 MB。

### 状态

键 1–64 字符（字母数字与 `.` `_` `-`），单值 ≤ 32 KiB，单插件总量 ≤ 256 KiB；
撤销授权或卸载即清空，停用保留，没有迁移机制。

### 窗口

尺寸由清单与宿主决定：宽度夹在 `[minWidth, width]`，高度仅在 `window.fit: "content"`
时按内容贴高；关闭 = 隐藏，进程驻留托盘；
透明只影响背景色，Windows 下没有原生阴影。

> 透明窗口不要给 `:root` / `html` 设置 `color-scheme: dark`，否则 WebView2 会把 iframe 画成不透明深色。

### 授权

声明不等于授权，启用后用户可逐项撤销；撤销 `widget.chrome` 会回退到宿主顶栏。
音频 / 媒体是产品策略而非安全沙箱；网络授权是整体开关，撤销后需重开插件才收紧 CSP。

### 已知限制

社区包已有发布者验签机制，签名与包摘要分别验证来源与内容完整性；手动放目录可能被标记为“未校验”。
目前没有在线扩展市场与自动更新服务；
不能创建或控制其他窗口；没有崩溃隔离（可重载）；Next.js / Nuxt 与需要 SSR 的方案不适用。

## 参考

- [English quickstart：生成、校验、打包与安装首个 Widget](https://github.com/Lull-Desktop/Lull/blob/master/docs/en/getting-started.md#build-your-first-widget)。
- 可直接安装的示例：`examples/widgets/pomodoro-js`（原生）、`pomodoro-react`（React）、
  `pomodoro-vue`（Vue 3）。
- 字段级规范：[Widget SDK](https://github.com/Lull-Desktop/Lull/blob/master/docs/widget-sdk.md) ·
  [`@lull-ext/widget-sdk` 说明](https://github.com/Lull-Desktop/Lull/blob/master/packages/widget-sdk/README.md)。
