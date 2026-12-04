#!/usr/bin/env node
/**
 * `@lull-ext/create-extension` 可执行入口。
 *
 * 单 bin（`create-lull-extension`），因此 `npx @lull-ext/create-extension` 直接可用；
 * 真正的实现编译在 `dist/cli.js`，这里只负责把退出码写回 process。
 */
import { main } from "../dist/cli.js";

process.exitCode = main(process.argv.slice(2));
