/**
 * Next.js 构建配置：生成供 Tauri 嵌入的静态前端，并关闭服务端图片优化。
 */
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: "export",
  // 无头预览 / Tauri WebView 会用 127.0.0.1 访问 dev server；Next 16 默认拦截
  // 跨来源的 HMR 资源，显式放行本地回环地址，避免客户端脚本被 403 拦截。
  allowedDevOrigins: ["127.0.0.1"],
  // 应用窗口本身已经有完整视觉，开发态指示器会破坏沉浸式界面（也会出现在截图里）。
  devIndicators: false,
  images: {
    unoptimized: true,
  },
  distDir: "dist",
  // `@lull-ext/media-sdk` 的源码内部用 `.js` 后缀相互引用（ESM 发布需要），
  // Turbopack 不会把它映射回 `.ts`，直接让打包器吃 src 会报 Module not found。
  // 所以打包阶段改吃构建产物：类型仍由 tsconfig paths 指向 src（tsc 自己认
  // `.js → .ts`），产物新鲜度由 scripts/ensure-sdk-dist.mjs 在 dev/build 前保证。
  turbopack: {
    resolveAlias: {
      "@lull-ext/media-sdk": "./packages/media-sdk/dist/index.js",
      "@lull-ext/media-sdk/react": "./packages/media-sdk/dist/react.js",
      "@lull-ext/media-sdk/widget": "./packages/media-sdk/dist/widget.js",
      "@lull-ext/media-sdk/testing": "./packages/media-sdk/dist/testing.js",
    },
  },
};

export default nextConfig;
