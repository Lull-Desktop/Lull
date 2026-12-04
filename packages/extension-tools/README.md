# @lull-ext/extension-tools

Lull 扩展开发工具：产物校验、完整性摘要、可安装 ZIP 打包，以及创建器与生成工程共用的实现。

## 安装

```bash
npm install -D @lull-ext/extension-tools
```

生成工程（`@lull-ext/create-extension`）已经包含对应的 npm scripts；手工安装时按下面用法接入。

## 命令

```bash
npx lull-ext-tools check <dir>          # 按宿主规则校验安装产物（默认 strict）
npx lull-ext-tools integrity <dir>      # 重算并写入完整性摘要
npx lull-ext-tools pack <dir> --out artifacts
npx lull-ext-tools kind <dir>           # 输出 game / scene / widget
```

- `check`：清单字段、入口、能力、参数、路径安全、资源引用、安装预算与摘要一致性；
  `--json` 输出结构化报告，`--strict`（默认）把 warning 也当失败。
- `integrity`：scene 写回 `catalog.json` 的 `integrity`，widget/game 写 `.lull-integrity.json`。
- `pack`：校验通过后生成 `<id>-<version>.zip` / `.lull-widget.zip` / `.lull-game.zip`，
  条目一律正斜杠，Windows 的 `Compress-Archive` 产物不可用。

退出码：`0` 成功、`1` 校验或打包失败、`2` 用法错误。

## Vite 插件与模拟宿主（开发预览）

```ts
// vite.config.ts
import { lullExtension } from "@lull-ext/extension-tools/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [lullExtension()] });
```

- 从项目根清单（`widget.json` / `catalog.json` / `game.json`）自动识别类型；
- `npm run dev` 默认监听 `127.0.0.1:5173`（`strictPort`），自动打开 `/__lull__/preview`；
- `/__lull__/ready` 返回就绪 JSON，供脚本/Agent 探活；`/__lull__/preview` 是带
  “模拟宿主”标识的预览页；`/__lull__/mock/*.js` 是浏览器端 mock 宿主；
- 预览通过真实 SDK 协议握手：widget（init/state/主题/尺寸）、scene（params/viewport/frame/暂停）、
  game（authority tick、state.commit、replica 同步、controller 命令闭环）；
- 生产构建使用相对资源路径，构建后自动复制清单并写入完整性摘要；
  mock 宿主与开发地址不会进入生产产物。

## API

```ts
import {
  validatePackage,
  packExtension,
  contentPackageDigest,
  writeIntegrity,
} from "@lull-ext/extension-tools";

const report = validatePackage("./dist", { strict: true });
if (!report.ok) {
  for (const issue of report.errors) console.error(issue.code, issue.message);
}

const result = packExtension("./dist", { out: "./artifacts" });
console.log(result.file, result.digest);
```

## 契约

| 类型 | 清单 | 摘要范围 | 安装产物 |
| --- | --- | --- | --- |
| game | `game.json`（schema 1，hostApi 1） | 包根，跳过点号路径 | `.lull-game.zip` |
| scene | `catalog.json`（schema 1，恰好一个场景，hostApi 6） | 入口目录，含点文件 | `.zip` |
| widget | `widget.json`（schema 2，hostApi 1） | 包根，跳过点号路径 | `.lull-widget.zip` |

摘要算法与宿主 Rust 实现逐字节一致；场景摘要写回 `catalog.json` 且不覆盖自身，因此安装
前必须重算——声明值与实际值不一致时安装器直接拒绝。

## 版本与许可

本包独立版本、独立发布；契约与工具链版本登记在主仓 `extension-compat.json`。
Apache-2.0，见 `LICENSE`。