#!/usr/bin/env node
/** `lull-ext-tools` 可执行入口：只负责调用编译后的 CLI。 */
import { main } from "../dist/cli.js";

process.exitCode = main(process.argv.slice(2));
