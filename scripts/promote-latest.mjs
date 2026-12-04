#!/usr/bin/env node
/**
 * 把 `@lull-ext/*` 的 `latest` dist-tag 提升到本次发布版本。
 *
 * 背景：staged release 审批只会写 staging 时指定的 tag（默认 `next`）。npm 对首次
 * 发布还会保留一个 `0.0.0-stage` 占位版本并让 `latest` 指向它，所以审批完成后必须
 * 显式执行 `npm dist-tag add <pkg>@<version> latest`，否则 `npx @lull-ext/pkg@latest`
 * 会解析到占位包。
 *
 * `dist-tag add` 是写操作，2FA 账号需要每条命令做一次证明：
 *
 *   node scripts/promote-latest.mjs --dry-run           # 只列出需要提升的包
 *   node scripts/promote-latest.mjs --interactive       # 真实终端：逐包走网页认证
 *   node scripts/promote-latest.mjs --otp 123456        # TOTP 账号：一次一个码
 *
 * 退出码：0 全部完成（或无需提升）；1 有失败；2 用法错误。
 */
import {
  DEFAULT_RELEASE_DIR,
  PUBLISH_ORDER,
  isMain,
  log,
  parseArgs,
  printTable,
  runNpm,
  validateReleaseManifest,
  warn,
} from "./release-lib.mjs";

const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const HELP = `把发布单元的 latest dist-tag 提升到 manifest 中的版本

用法
  node scripts/promote-latest.mjs [--dir <release-dir>] [--registry <url>]
                                  [--interactive] [--otp <code>] [--dry-run] [--json]

选项
  --dir <dir>          release 目录（manifest.json + tarball），默认 artifacts/release
  --registry <url>     npm registry，默认 https://registry.npmjs.org
  --interactive        真实终端（TTY）里逐包执行 npm dist-tag add，让 npm 自己走网页认证
  --otp <code>         TOTP 码（也可用 NPM_CONFIG_OTP）
  --dry-run            只列出需要提升的包，不写入
  --json               stdout 只输出单个 JSON 结果
  --help               显示本帮助
`;

/**
 * 纯函数：根据 manifest 单元与 registry 当前 dist-tags 计算需要提升的包。
 *
 * @param {Array<{name: string, version: string}>} units
 * @param {Record<string, Record<string, string>>} tagsByPackage
 * @returns {Array<{name: string, version: string, currentLatest: string|null, action: "add"|"skip"}>}
 */
export function planPromotions(units, tagsByPackage) {
  return units.map((unit) => {
    const currentLatest = tagsByPackage[unit.name]?.latest ?? null;
    return {
      name: unit.name,
      version: unit.version,
      currentLatest,
      action: currentLatest === unit.version ? "skip" : "add",
    };
  });
}

function readTags(name, registryUrl) {
  const result = runNpm(
    ["view", name, "dist-tags", "--json", "--registry", registryUrl],
    { capture: true },
  );
  const stdout = `${result.stdout ?? ""}`.trim();
  if (result.status !== 0 || stdout === "") return null;
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

function promote(unit, registryUrl, { interactive, otp }) {
  const args = [
    "dist-tag",
    "add",
    `${unit.name}@${unit.version}`,
    "latest",
    "--registry",
    registryUrl,
  ];
  if (interactive) {
    const result = runNpm(args);
    return {
      ok: result.status === 0,
      detail: result.status === 0 ? "" : "见上方 npm 输出（认证页或错误信息）",
    };
  }
  if (otp) args.push("--otp", otp);
  const result = runNpm(args, { capture: true, env: otp ? { NPM_CONFIG_OTP: otp } : {} });
  const detail = `${result.stdout ?? ""}${result.stderr ?? ""}`
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" | ");
  return { ok: result.status === 0, detail };
}

function main(argv) {
  const args = parseArgs(argv, {
    dir: "string",
    registry: "string",
    interactive: "boolean",
    otp: "string",
    "dry-run": "boolean",
    json: "boolean",
    help: "boolean",
  });
  const unknown = Object.keys(args).filter((key) => key.startsWith("unknown:"));
  if (unknown.length > 0) {
    warn(`未知参数：${unknown.map((key) => key.slice("unknown:".length)).join(", ")}`);
    log(HELP);
    return 2;
  }
  if (args.help) {
    log(HELP);
    return 0;
  }
  const json = Boolean(args.json);
  const out = (line) => (json ? process.stderr.write(`${line}\n`) : log(line));
  const dryRun = Boolean(args["dry-run"]);
  const interactive = Boolean(args.interactive);
  const registryUrl = args.registry ?? process.env.LULL_NPM_REGISTRY ?? DEFAULT_REGISTRY;
  const otp = args.otp ?? process.env.NPM_CONFIG_OTP;
  if (!dryRun && !interactive && !/^\d{6,64}$/.test(String(otp ?? ""))) {
    warn("缺少 --otp（TOTP）或 --interactive（真实终端网页认证）；先 --dry-run 查看计划。");
    log(HELP);
    return 2;
  }
  if (interactive && !process.stdin.isTTY) {
    warn("--interactive 需要真实终端（TTY）：请在普通 PowerShell/终端窗口里运行本命令。");
    return 2;
  }

  const check = validateReleaseManifest(args.dir ?? DEFAULT_RELEASE_DIR, {
    allowPartial: false,
  });
  if (!check.ok) {
    warn(`release manifest 校验失败（${check.problems.length} 项）：`);
    for (const problem of check.problems) warn(`  - ${problem}`);
    return 1;
  }
  const units = [...check.units].sort(
    (left, right) => PUBLISH_ORDER.indexOf(left.name) - PUBLISH_ORDER.indexOf(right.name),
  );

  const tagsByPackage = {};
  for (const unit of units) {
    const tags = readTags(unit.name, registryUrl);
    if (tags === null) {
      warn(`无法读取 ${unit.name} 的 dist-tags（未发布或网络错误）`);
      return 1;
    }
    tagsByPackage[unit.name] = tags;
  }

  const plan = planPromotions(units, tagsByPackage);
  if (dryRun) {
    printTable(
      ["包", "版本", "当前 latest", "动作"],
      plan.map((entry) => [entry.name, entry.version, entry.currentLatest ?? "(无)", entry.action]),
    );
    const pending = plan.filter((entry) => entry.action === "add").length;
    out(`需要提升 ${pending} 个包的 latest（--dry-run，未写入）。`);
    if (json) {
      process.stdout.write(`${JSON.stringify({ ok: true, dryRun: true, plan })}\n`);
    }
    return 0;
  }

  const done = [];
  const failed = [];
  for (const entry of plan) {
    if (entry.action === "skip") {
      out(`  = ${entry.name}@${entry.version} 已是 latest，跳过`);
      continue;
    }
    const result = promote(entry, registryUrl, { interactive, otp });
    if (result.ok) {
      done.push(entry);
      out(`  ✓ ${entry.name}@${entry.version} → latest`);
      continue;
    }
    failed.push({ ...entry, detail: result.detail });
    warn(`  ✗ ${entry.name} 提升失败：${result.detail}`);
    if (!interactive && /EOTP|one-time password|otp/i.test(result.detail)) {
      warn("  验证码失效：换一个新码重跑；已提升的包会自动跳过。");
      break;
    }
  }

  printTable(
    ["包", "版本", "结果"],
    plan.map((entry) => {
      const label = done.some((item) => item.name === entry.name)
        ? "promoted"
        : failed.some((item) => item.name === entry.name)
          ? "failed"
          : entry.action === "skip"
            ? "skip"
            : "pending";
      return [entry.name, entry.version, label];
    }),
  );
  out(`完成：${done.length} 提升，${failed.length} 失败。`);
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ ok: failed.length === 0, promoted: done.map((item) => item.name), failed: failed.map((item) => ({ name: item.name, detail: item.detail })) })}\n`,
    );
  }
  return failed.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}