import { lullExtension } from "@lull-ext/extension-tools/vite";
import { defineConfig } from "vite";

/**
 * `lullExtension()` 从项目根目录的 `widget.json` 探测扩展类型，并负责：
 * - 开发服务器默认监听 127.0.0.1:5173（strictPort），打开 `/__lull__/preview`；
 * - 生产构建使用相对资源路径，构建结束后复制清单、写入 `.lull-integrity.json`。
 */
export default defineConfig({
  plugins: [lullExtension()],
});
