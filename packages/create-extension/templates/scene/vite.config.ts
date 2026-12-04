import { lullExtension } from "@lull-ext/extension-tools/vite";
import { defineConfig } from "vite";

/**
 * `lullExtension()` 从项目根目录的 `catalog.json` 探测扩展类型，并负责：
 * - 开发服务器默认监听 127.0.0.1:5173（strictPort），打开 `/__lull__/preview`；
 * - 生产构建把资产收进 `scenes/<slug>/assets/`（场景摘要只覆盖入口目录），
 *   构建结束后复制清单并写回 `catalog.json` 的 `integrity`。
 */
export default defineConfig({
  plugins: [lullExtension()],
});
