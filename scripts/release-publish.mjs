#!/usr/bin/env node
/**
 * 发布执行器：按依赖顺序发布 tarball，先比对 registry 摘要，绝不覆盖已发布内容。
 *
 *   node scripts/release-publish.mjs --dir artifacts/release --tag next|latest
 *                                    [--apply] [--dry-run] [--allow-existing] [--json]
 *
 * 行为：
 * 1. 读取并校验 release manifest（默认只接受完整 manifest）；
 * 2. 按 PUBLISH_ORDER（8 个 SDK → extension-tools → create-extension）逐单元查询 registry
 *    （`npm view <name>@<version> dist.integrity dist.tarball --json`）；
 * 3. 未发布 → 计划发布；已发布且 `dist.integrity` 与本地 tarball 一致 → SKIP；
 *    已发布但摘要不同 → 失败（除非 `--allow-existing`，此时跳过并警告）；
 * 4. 默认是 dry-run：只打印计划与精确的 npm 命令，不写 registry；
 *    `--apply` 才真正执行 `npm publish <tarball> --tag <tag> --access public`；
 * 5. 发布前若发现任何冲突/查询失败，整轮中止（不发布任何单元）；
 *    实际 publish 阶段允许部分失败：继续剩余单元，最后以退出码 1 汇总。
 *
 * 凭据：dry-run 不需要登录；`--apply` 需要 @lull-ext scope 的发布权限
 * （`npm login` 或 `NODE_AUTH_TOKEN`）。npm 11.6+ 对只有安全密钥、没有 TOTP 的
 * 账号会把发布转成 staged release（`202 Accepted` + `0.0.0-stage` 占位包），
 * 这时用 `scripts/approve-staged-publishes.mjs` 补完 2FA 审批。
 */
import {
  DEFAULT_RELEASE_DIR,
  displayPath,
  isMain,
  log,
  parseArgs,
  printTable,
  PUBLISH_ORDER,
  runNpm,
  unitKind,
  validateReleaseManifest,
  warn,
} from "./release-lib.mjs";

const HELP = `发布执行器（默认 dry-run）

用法
  node scripts/release-publish.mjs --dir artifacts/release --tag next|latest
                                   [--apply] [--dry-run] [--allow-existing] [--otp <code>] [--json]

选项
  --dir <dir>          release 目录（manifest.json + tarball），默认 artifacts/release
  --tag <channel>      发布渠道：next（预发布）/ latest（正式），默认 next
  --apply              真正执行 npm publish（默认只打印计划）
  --dry-run            只打印计划（与默认行为一致；不能与 --apply 同时使用）
  --allow-existing     版本已存在但本地摘要不同时，跳过并警告（不覆盖）
  --otp <code>         发布时使用的 npm 2FA 一次性验证码（也可用 NPM_CONFIG_OTP 环境变量）；
                       账号开启 auth-and-writes 2FA 且没有 Bypass 2FA token 时必须提供
  --registry <url>     registry 地址，默认 https://registry.npmjs.org
  --json               stdout 只输出单个 JSON 结果（日志走 stderr）
  --help               显示本帮助

退出码：0 成功/计划可执行；1 冲突、查询失败或发布失败；2 参数错误。
`;

const DEFAULT_REGISTRY = "https://registry.npmjs.org";

/**
 * 纯决策函数（无 I/O，供单元测试直接调用）。
 *
 * @param {{expectedIntegrity: string, registry: {state: "missing"|"found"|"error", integrity?: string|null, message?: string}, allowExisting: boolean}} input
 * @returns {{decision: "publish"|"skip-identical"|"skip-existing"|"conflict"|"error", reason: string}}
 */
export function decideUnit(input) {
  const { expectedIntegrity, registry, allowExisting } = input;
  if (registry.state === "missing") {
    return { decision: "publish", reason: "registry 中不存在该版本" };
  }
  if (registry.state === "error") {
    return {
      decision: "error",
      reason: `registry 查询失败，无法判断是否已发布：${registry.message ?? "unknown error"}`,
    };
  }
  if (!registry.integrity) {
    return allowExisting
      ? { decision: "skip-existing", reason: "版本已存在但 registry 未返回 integrity；按 --allow-existing 跳过" }
      : {
          decision: "conflict",
          reason: "版本已存在但 registry 未返回 integrity，无法确认内容一致（可用 --allow-existing 跳过）",
        };
  }
  if (registry.integrity === expectedIntegrity) {
    return { decision: "skip-identical", reason: "registry 上已存在完全相同的内容（integrity 一致）" };
  }
  if (allowExisting) {
    return {
      decision: "skip-existing",
      reason: "版本已存在但 integrity 与本地不同；按 --allow-existing 跳过（不覆盖已发布内容）",
    };
  }
  return {
    decision: "conflict",
    reason:
      "版本已存在且 integrity 与本地 tarball 不同：不覆盖已发布内容；" +
      "请升级版本（changesets）后重试，或确认后使用 --allow-existing 跳过",
  };
}

function parse(argv) {
  return parseArgs(argv, {
    dir: "string",
    tag: "string",
    apply: "boolean",
    "dry-run": "boolean",
    "allow-existing": "boolean",
    registry: "string",
    otp: "string",
    json: "boolean",
    help: "boolean",
  });
}

/** registry 查询；区分 E404（未发布）、查询失败（未知）与命中。 */
function queryRegistry(name, version, registryUrl) {
  const result = runNpm(
    ["view", `${name}@${version}`, "dist.integrity", "dist.tarball", "--json", "--registry", registryUrl],
    { capture: true },
  );
  const stdout = `${result.stdout ?? ""}`.trim();
  const combined = `${stdout}\n${result.stderr ?? ""}`;
  if (result.status === 0) {
    let data = null;
    if (stdout !== "") {
      try {
        data = JSON.parse(stdout);
      } catch {
        data = stdout;
      }
    }
    return { state: "found", integrity: pickIntegrity(data), tarball: pickTarball(data) };
  }
  if (/\bE404\b/.test(combined) || /404 Not Found/i.test(combined)) {
    return { state: "missing", integrity: null, tarball: null };
  }
  return {
    state: "error",
    integrity: null,
    tarball: null,
    message: combined
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-3)
      .join(" | "),
  };
}

function pickIntegrity(data) {
  if (typeof data === "string") return data;
  if (!data || typeof data !== "object") return null;
  if (typeof data["dist.integrity"] === "string") return data["dist.integrity"];
  if (typeof data.integrity === "string") return data.integrity;
  if (data.dist && typeof data.dist.integrity === "string") return data.dist.integrity;
  return null;
}

function pickTarball(data) {
  if (!data || typeof data !== "object") return null;
  if (typeof data["dist.tarball"] === "string") return data["dist.tarball"];
  if (typeof data.tarball === "string") return data.tarball;
  if (data.dist && typeof data.dist.tarball === "string") return data.dist.tarball;
  return null;
}

function checkAuth(registryUrl) {
  if (process.env.NODE_AUTH_TOKEN || process.env.NPM_TOKEN) {
    return { ok: true, via: "环境变量 NODE_AUTH_TOKEN / NPM_TOKEN" };
  }
  const result = runNpm(["whoami", "--registry", registryUrl], { capture: true });
  if (result.status === 0) {
    const who = `${result.stdout ?? ""}`.trim();
    return { ok: true, via: `npm 登录用户 ${who}` };
  }
  return {
    ok: false,
    message:
      `未登录 npm（${`${result.stderr ?? ""}`.trim().split("\n").slice(-2).join(" ")}）。\n` +
      `正式发布会把包写进 ${registryUrl} 的 @lull-ext scope，需要发布权限：\n` +
      "  1) 在本机执行 `npm login`，确认 `npm whoami` 成功；或\n" +
      "  2) 提供 NPM_TOKEN 并在 .npmrc 里配置 " +
      "`//registry.npmjs.org/:_authToken=${NPM_TOKEN}`（CI 用 actions/setup-node 的 registry-url 生成）；\n" +
      "  3) 确认 `npm view @lull-ext/create-extension version` 能看到已发布的包。\n" +
      "dry-run 不需要凭据，可以先运行默认模式检查计划。",
  };
}

function publishCommand(entry, tag, registryUrl, otp) {
  const parts = [
    "npm",
    "publish",
    displayPath(entry.absFile),
    "--tag",
    tag,
    "--access",
    "public",
    "--registry",
    registryUrl,
  ];
  if (otp) parts.push("--otp", otp);
  return parts;
}

function formatCommand(parts) {
  return parts
    .map((part) => (/[\s"]/.test(part) ? JSON.stringify(part) : part))
    .join(" ");
}

function main(argv) {
  const args = parse(argv);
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
  if (args.apply && args["dry-run"]) {
    warn("--apply 与 --dry-run 不能同时使用");
    return 2;
  }
  const apply = Boolean(args.apply);
  const tag = args.tag ?? "next";
  if (tag !== "next" && tag !== "latest") {
    warn(`--tag 只能是 next / latest，实际 "${tag}"`);
    return 2;
  }
  const registryUrl = args.registry ?? process.env.LULL_NPM_REGISTRY ?? DEFAULT_REGISTRY;
  const rawOtp = args.otp ?? process.env.NPM_CONFIG_OTP;
  if (rawOtp !== undefined && !/^\d{6,8}$/.test(String(rawOtp))) {
    warn("--otp 必须是 6–8 位数字（npm 2FA 一次性验证码）");
    return 2;
  }
  const otp = rawOtp === undefined ? undefined : String(rawOtp);
  const json = Boolean(args.json);
  const out = (line) => (json ? process.stderr.write(`${line}\n`) : log(line));
  const outWarn = (line) => warn(line);

  const dir = args.dir ?? DEFAULT_RELEASE_DIR;
  const check = validateReleaseManifest(dir, { allowPartial: false });
  if (!check.ok) {
    outWarn(`release manifest 校验失败（${check.problems.length} 项）：`);
    for (const problem of check.problems) outWarn(`  - ${problem}`);
    return 1;
  }
  const manifest = check.manifest;
  const units = [...check.units].sort(
    (left, right) => PUBLISH_ORDER.indexOf(left.name) - PUBLISH_ORDER.indexOf(right.name),
  );

  out("");
  out(`发布模式：${apply ? "APPLY（会写 registry）" : "DRY-RUN（只打印计划）"}`);
  out(`release 目录：${displayPath(dir)}`);
  out(`registry：${registryUrl}`);
  out(`渠道 tag：${tag}`);
  out(`发布顺序：${units.map((unit) => unit.name).join(" → ")}`);
  out("");

  if (apply) {
    const auth = checkAuth(registryUrl);
    if (!auth.ok) {
      outWarn(auth.message);
      return 1;
    }
    out(`凭据：${auth.via}`);
  }

  // 阶段 1：先查询全部单元，任何冲突/查询失败都整轮中止，避免只发一半。
  const plans = [];
  let hasBlocker = false;
  for (const entry of units) {
    const registry = queryRegistry(entry.name, entry.version, registryUrl);
    const decision = decideUnit({
      expectedIntegrity: entry.integrity,
      registry,
      allowExisting: Boolean(args["allow-existing"]),
    });
    if (decision.decision === "conflict" || decision.decision === "error") {
      hasBlocker = true;
    }
    plans.push({ entry, registry, ...decision });
  }

  // 阶段 2：dry-run 直接输出计划；apply 才真正 publish，失败继续后续单元。
  const results = plans.map((plan) => ({
    name: plan.entry.name,
    version: plan.entry.version,
    kind: unitKind(plan.entry.name),
    file: plan.entry.file,
    decision: plan.decision,
    reason: plan.reason,
    registryIntegrity: plan.registry.integrity ?? null,
    status: null,
    error: null,
  }));

  if (hasBlocker && apply) {
    // 预检发现冲突/查询失败：一个单元都不发布，避免「只发了一半」的中间状态。
    outWarn("预检发现冲突/查询失败，整轮中止：不会发布任何单元。");
    for (const plan of plans) {
      if (plan.decision === "conflict" || plan.decision === "error") {
        outWarn(`  - ${plan.entry.name}@${plan.entry.version}: ${plan.reason}`);
      }
    }
    for (const result of results) {
      result.status =
        result.decision === "conflict" || result.decision === "error" ? "blocked" : "not-attempted";
    }
  } else {
    if (hasBlocker) {
      outWarn("计划中存在冲突/查询失败；dry-run 继续展示完整计划（--apply 会直接中止）。");
    }
    if (!apply) {
      for (const result of results) {
        result.status =
          result.decision === "publish"
            ? "would-publish"
            : result.decision === "conflict" || result.decision === "error"
              ? "blocked"
              : "would-skip";
      }
    } else {
      for (let index = 0; index < plans.length; index += 1) {
        const plan = plans[index];
        const result = results[index];
        if (plan.decision !== "publish") {
          result.status = "skipped";
          continue;
        }
        const command = publishCommand(plan.entry, tag, registryUrl, otp);
        out(`$ ${formatCommand(publishCommand(plan.entry, tag, registryUrl, undefined))}`);
        const publishResult = runNpm(command.slice(1), { capture: true });
        if (publishResult.status === 0) {
          result.status = "published";
          out(`  ✓ ${plan.entry.name}@${plan.entry.version} 已发布（tag=${tag}）`);
        } else {
          const detail = `${publishResult.stdout ?? ""}${publishResult.stderr ?? ""}`
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .slice(-6)
            .join(" | ");
          result.status = "failed";
          result.error = detail;
          outWarn(`  ✗ ${plan.entry.name}@${plan.entry.version} 发布失败：${detail}`);
          if (/E401|E403|ENEEDAUTH|authentication/i.test(detail)) {
            outWarn(
              "  这是认证/权限错误：请确认已 `npm login` 或 NPM_TOKEN 有效，且对 @lull-ext scope 有发布权限；\n" +
                "  若提示需要 2FA，请改用带 Bypass 2FA 的 token，或加 `--otp <code>` 重试。",
            );
          }
        }
      }
    }
  }

  if (!json) printPlan(plans, apply, tag, registryUrl, out, results);
  const failures = results.filter((result) => result.status === "failed" || result.status === "blocked");
  const published = results.filter((result) => result.status === "published").length;
  const planOk = failures.length === 0;

  if (json) {
    const payload = {
      ok: planOk,
      mode: apply ? "apply" : "dry-run",
      tag,
      registry: registryUrl,
      directory: displayPath(dir),
      publishOrder: units.map((unit) => unit.name),
      units: results,
      summary: {
        publish: results.filter((result) => result.decision === "publish").length,
        skipIdentical: results.filter((result) => result.decision === "skip-identical").length,
        skipExisting: results.filter((result) => result.decision === "skip-existing").length,
        blocked: results.filter((result) => result.decision === "conflict" || result.decision === "error")
          .length,
        published,
        failed: failures.length,
      },
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    out("");
    if (planOk) {
      out(
        apply
          ? `发布完成：${published} 个单元已发布，${results.length - published} 个跳过。`
          : `计划可执行：${results.filter((result) => result.decision === "publish").length} 个待发布，` +
            `${results.filter((result) => result.decision !== "publish").length} 个跳过。` +
            "加 --apply 才会真正发布。",
      );
    } else {
      outWarn(`存在 ${failures.length} 个阻塞/失败单元：`);
      for (const failure of failures) {
        outWarn(`  - ${failure.name}@${failure.version}: ${failure.status} ${failure.error ?? failure.reason}`);
      }
      if (apply && published > 0) {
        outWarn(`注意：已发布 ${published} 个单元（部分发布），修复后重跑会自动跳过内容一致的单元。`);
      }
    }
  }
  return planOk ? 0 : 1;
}

function printPlan(plans, apply, tag, registryUrl, out, results) {
  out("");
  const rows = plans.map((plan, index) => {
    const result = results?.[index];
    const status = result?.status ?? plan.decision;
    const decisionLabel =
      {
        publish: "PUBLISH",
        "skip-identical": "SKIP(同内容)",
        "skip-existing": "SKIP(已存在)",
        conflict: "CONFLICT",
        error: "ERROR",
      }[plan.decision] ?? plan.decision;
    return [`${plan.entry.name}@${plan.entry.version}`, unitKind(plan.entry.name), decisionLabel, status];
  });
  printTable(["发布单元", "类型", "判定", "状态"], rows);
  const publishRows = plans.filter((plan) => plan.decision === "publish");
  if (publishRows.length > 0) {
    out("");
    out(apply ? "将执行：" : "计划命令（--apply 时执行）：");
    for (const plan of publishRows) {
      out(`  $ ${formatCommand(publishCommand(plan.entry, tag, registryUrl))}`);
    }
  }
  if (plans.some((plan) => plan.decision === "skip-identical")) {
    out("");
    out("SKIP(同内容)：registry 上已有相同 integrity 的版本，重跑发布是安全的。");
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}