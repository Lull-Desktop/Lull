import { lullExtension } from "@lull-ext/extension-tools/vite";
import { defineConfig } from "vite";

/**
 * Lull 扩展 Vite 配置。
 *
 * `lullExtension()` 按工程根目录的 `game.json` 自动识别类型（game），并接管：
 * - 开发服务器：loopback + strictPort，并挂上模拟宿主预览页；
 * - 生产构建：多页入口（authority / replica / controllers/<id>）→ `dist/`，
 *   构建结束后复制清单并写入 `.lull-integrity.json`。
 *
 * 这里不要手动改 `base`、`build.rollupOptions.input`，否则安装布局会失效。
 */
export default defineConfig({
  plugins: [lullExtension()],
});
