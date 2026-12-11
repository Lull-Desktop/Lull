#!/usr/bin/env node
/**
 * 确保 `packages/{widget,scene,media}-sdk/dist` 与源码同步。
 *
 * 为什么 Next 打包需要 dist：`@lull-ext/media-sdk` 的 src 内部用 `.js` 后缀互相
 * 引用（ESM 发布需要），Turbopack 不会把它映射回 `.ts`，直接吃 src 会报
 * Module not found。所以 `next.config.ts` 的 `turbopack.resolveAlias` 把这几个
 * 说明符指向 `dist/*.js`；类型侧仍由根 tsconfig 的 paths 指向 src（tsc 自己认
 * `.js → .ts`），两边互不干扰。
 *
 * 因此凡是会跑到 `next build` 的入口，都必须先保证 dist 存在且新鲜：
 *   - `pnpm tauri build` → `scripts/prebuild.mjs` → `build-official-extensions.mjs`
 *     内部已经调过 `ensureSdkDist`；
 *   - `pnpm build:next` 走 `prebuild:next` 调本脚本（直接 `next build` 不经过
 *     prebuild，dist 缺失会直接构建失败）。
 * `typecheck` / `test` 不经过 Turbopack，按 paths 解析 src，无需 dist。
 *
 * 实现刻意复用 `scripts/lib/sdk-dist.mjs`：按 mtime 判断，产物新鲜时不做任何事。
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ensureSdkDist } from "./lib/sdk-dist.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

try {
  ensureSdkDist(repoRoot);
} catch (error) {
  console.error(`[ensure-sdk-dist] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}