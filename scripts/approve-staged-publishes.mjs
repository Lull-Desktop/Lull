#!/usr/bin/env node
/**
 * 审批 npm staged release（npm 11.6+ 的「暂存发布」）。
 *
 * 背景：npm 现在要求发布必须带 2FA。当账号只配置了安全密钥（WebAuthn）、没有 TOTP
 * 验证器时，`npm publish` 会把这次发布**暂存（stage）**：registry 先建一个
 * `0.0.0-stage` 占位包并返回 `202 Accepted`，真正的版本要等维护者用 2FA 证明
 * `npm stage approve <stage-id>` 之后才上架。
 *
 * 本脚本把「列出 staged → 按 `PUBLISH_ORDER` 排序 → 逐个 approve」做完，供
 * `docs/release-pipeline.md` §8 的发布步骤使用：
 *
 *   node scripts/approve-staged-publishes.mjs --dry-run          # 只看待审批列表
 *   node scripts/approve-staged-publishes.mjs --otp 123456       # 用 TOTP 码审批
 *
 * `--otp` 也可以由 `NPM_CONFIG_OTP` 提供。一个 TOTP 码通常只能覆盖一小段时间，
 * 过期后重跑即可：已审批成功的 staged 条目会从 `npm stage list` 消失，脚本跳过它们。
 *
 * 退出码：0 全部审批完成（或没有待审批项）；1 有失败/仍未审批；2 用法错误。
 */
import { PUBLISH_ORDER, isMain, log, parseArgs, printTable, runNpm, warn } from "./release-lib.mjs";

const DEFAULT_REGISTRY = "https://registry.npmjs.org";

const HELP = `npm staged release 审批（2FA 补完步骤）

用法
  node scripts/approve-staged-publishes.mjs [--otp <code>] [--registry <url>]
                                            [--interactive] [--dry-run] [--json] [--help]

选项
  --otp <code>         两步验证码：TOTP 6 位，或安全密钥 WebAuthn 挑战返回的一次性
                       数字令牌（16 位，只能用于一次 approve）。也可用 NPM_CONFIG_OTP。
  --interactive        在真实终端（TTY）里逐个交给 npm 走网页认证：每个包会打印/打开
                       auth/cli 链接（或提示输入 TOTP），安全密钥确认后自动继续下一个。
                       只有安全密钥、没有 TOTP 时用这个方式。
  --registry <url>     npm registry，默认 https://registry.npmjs.org
  --dry-run            只列出待审批的 staged 包，不执行 approve
  --json               stdout 只输出单个 JSON 结果
  --help               显示本帮助

退出码：0 成功；1 有审批失败；2 用法错误。
`;

/**
 * 纯函数：把 `npm stage list --json` 的结果按发布顺序排序。
 *
 * @param {Array<{id: string, packageName: string, version: string, status?: string}>} stages
 * @returns {Array<{id: string, packageName: string, version: string, status?: string}>}
 */
export function orderStages(stages) {
  const rank = (name) => {
    const index = PUBLISH_ORDER.indexOf(name);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...stages].sort((left, right) => {
    const byRank = rank(left.packageName) - rank(right.packageName);
    if (byRank !== 0) return byRank;
    return `${left.packageName}@${left.version}`.localeCompare(
      `${right.packageName}@${right.version}`,
    );
  });
}

function listStages(registryUrl) {
  const result = runNpm(["stage", "list", "--json", "--registry", registryUrl], {
    capture: true,
  });
  if (result.status !== 0) {
    throw new Error(
      `npm stage list 失败：${`${result.stdout ?? ""}${result.stderr ?? ""}`.trim()}`,
    );
  }
  const stdout = `${result.stdout ?? ""}`.trim();
  if (stdout === "") return [];
  const parsed = JSON.parse(stdout);
  return Array.isArray(parsed) ? parsed : [];
}

function approve(stage, otp, registryUrl, interactive) {
  if (interactive) {
    // 交给 npm 自己走网页认证：终端里会打印/打开 auth/cli 链接，或提示输入 TOTP。
    const result = runNpm(["stage", "approve", stage.id, "--registry", registryUrl]);
    return {
      ok: result.status === 0,
      detail: result.status === 0 ? "" : "见上方 npm 输出（认证页或错误信息）",
    };
  }
  const result = runNpm(
    ["stage", "approve", stage.id, "--registry", registryUrl, "--otp", otp],
    { capture: true, env: { NPM_CONFIG_OTP: otp } },
  );
  const detail = `${result.stdout ?? ""}${result.stderr ?? ""}`
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" | ");
  return { ok: result.status === 0, detail };
}

function main(argv) {
  const args = parseArgs(argv, {
    otp: "string",
    registry: "string",
    "dry-run": "boolean",
    interactive: "boolean",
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
  const registryUrl = args.registry ?? process.env.LULL_NPM_REGISTRY ?? DEFAULT_REGISTRY;
  const dryRun = Boolean(args["dry-run"]);
  const interactive = Boolean(args.interactive);
  const otp = args.otp ?? process.env.NPM_CONFIG_OTP;
  if (!dryRun && !interactive && (otp === undefined || !/^\d{6,64}$/.test(String(otp)))) {
    warn("缺少有效的 --otp（6–8 位 TOTP 码）或 NPM_CONFIG_OTP；先 --dry-run 查看待审批列表。");
    log(HELP);
    return 2;
  }
  if (interactive && !process.stdin.isTTY) {
    warn("--interactive 需要真实终端（TTY）：请在普通 PowerShell/终端窗口里运行本命令。");
    return 2;
  }

  let stages;
  try {
    stages = listStages(registryUrl);
  } catch (error) {
    warn(`${error.message}`);
    return 1;
  }
  if (stages.length === 0) {
    out("没有待审批的 staged 包。");
    if (json) process.stdout.write(`${JSON.stringify({ ok: true, approved: [], total: 0 })}\n`);
    return 0;
  }

  const ordered = orderStages(stages);
  if (dryRun) {
    printTable(
      ["包", "版本", "状态", "stage id"],
      ordered.map((stage) => [stage.packageName, stage.version, stage.status ?? "", stage.id]),
    );
    out(`待审批 ${ordered.length} 个 staged 包（--dry-run，未执行 approve）。`);
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ ok: true, dryRun: true, total: ordered.length, stages: ordered })}\n`,
      );
    }
    return 0;
  }

  const approved = [];
  const failed = [];
  for (const stage of ordered) {
    const label = `${stage.packageName}@${stage.version}`;
    const result = approve(stage, otp === undefined ? undefined : String(otp), registryUrl, interactive);
    if (result.ok) {
      approved.push({ ...stage, label });
      out(`  ✓ ${label} 已审批并发布`);
      continue;
    }
    failed.push({ ...stage, label, detail: result.detail });
    warn(`  ✗ ${label} 审批失败：${result.detail}`);
    if (!interactive && /EOTP|one-time password|otp/i.test(result.detail)) {
      warn("  验证码已失效：换一个新码重跑本命令，已审批成功的条目会自动跳过。");
      break;
    }
  }

  printTable(
    ["包", "版本", "结果"],
    ordered.map((stage) => {
      const label = `${stage.packageName}@${stage.version}`;
      const result = approved.some((entry) => entry.id === stage.id)
        ? "approved"
        : failed.some((entry) => entry.id === stage.id)
          ? "failed"
          : "skipped";
      return [stage.packageName, stage.version, result];
    }),
  );
  out(`审批完成：${approved.length} 成功，${failed.length} 失败，${ordered.length} 总数。`);
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ ok: failed.length === 0, approved: approved.map((entry) => entry.label), failed: failed.map((entry) => ({ label: entry.label, detail: entry.detail })) })}\n`,
    );
  }
  return failed.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}