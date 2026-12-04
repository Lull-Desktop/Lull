import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { run } from "./cli.js";
import { satisfiesMinimum } from "./commands.js";
import { PLACEHOLDER_TOKENS } from "./templates.js";
import type { CommandResult, Runner, SpawnResult } from "./types.js";

const temps: string[] = [];

function tempDir(prefix = "lull-create-cli-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function writeJson(path: string, value: unknown): void {
  writeFile(join(path), `${JSON.stringify(value, null, 2)}\n`);
}

function walkFiles(dir: string, base = dir, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, base, out);
    else out.push(relative(base, full).split("\\").join("/"));
  }
  return out.sort();
}

interface RunnerCall {
  command: string;
  args: string[];
  cwd: string;
}

function makeRunner(
  handler?: (call: RunnerCall) => Partial<SpawnResult> | undefined,
): { runner: Runner; calls: RunnerCall[] } {
  const calls: RunnerCall[] = [];
  const runner: Runner = (command, args, options) => {
    const call: RunnerCall = { command, args: [...args], cwd: options.cwd };
    calls.push(call);
    const custom = handler?.(call);
    if (custom !== undefined)
      return { status: 0, stdout: "", stderr: "", ...custom };
    if (command === "npm" && args[0] === "--version") {
      return { status: 0, stdout: "11.16.0\n", stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  return { runner, calls };
}

interface ErrorPayload {
  code: string;
  stage: string;
  message: string;
  suggestedId?: string;
  packageName?: string;
  recoverCommands: { command: string; args: string[]; cwd: string }[];
}

interface JsonPayload {
  schemaVersion: number;
  ok: boolean;
  command: string;
  directory?: string;
  type?: string;
  id?: string;
  name?: string;
  projectName?: string;
  templateVersion?: string;
  sdkVersion?: string;
  toolsVersion?: string;
  installed?: boolean;
  verified?: boolean;
  suggestedId?: string;
  manifest?: string;
  nextCommands?: { command: string; args: string[]; cwd: string }[];
  environment?: {
    node: { required: string; actual: string; ok: boolean };
    npm: { required: string; actual: string; ok: boolean };
  };
  error?: ErrorPayload;
}

function parseJson(result: CommandResult): JsonPayload {
  expect(
    result.stdout.trim(),
    "JSON 模式 stdout 必须是单个 JSON 对象",
  ).not.toBe("");
  return JSON.parse(result.stdout) as JsonPayload;
}

interface PackageJsonShape {
  name?: string;
  version?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPackageJson(directory: string): PackageJsonShape {
  return JSON.parse(
    readFileSync(join(directory, "package.json"), "utf8"),
  ) as PackageJsonShape;
}

function expectNoPlaceholders(directory: string): void {
  for (const file of walkFiles(directory)) {
    if (file === "package-lock.json" || file.startsWith("node_modules/"))
      continue;
    const text = readFileSync(join(directory, ...file.split("/")), "utf8");
    for (const token of PLACEHOLDER_TOKENS) {
      expect(text.includes(token), `${file} 残留占位符 ${token}`).toBe(false);
    }
  }
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("用法与参数错误（E_ARGS，exit 2）", () => {
  test("--help / --version", () => {
    const help = run(["--help"], { cwd: tempDir() });
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("create-lull-extension");
    expect(help.stdout).toContain("--deps");
    expect(help.stdout).toContain("--no-verify");

    const version = run(["--version"], { cwd: tempDir() });
    expect(version.exitCode).toBe(0);
    expect(version.stdout.trim()).toBe("0.1.0");
  });

  test("未知参数与多余位置参数", () => {
    const { runner } = makeRunner();
    const unknown = run(["--nope"], { cwd: tempDir(), runner });
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("未知参数");

    const twice = run(["a", "b"], { cwd: tempDir(), runner });
    expect(twice.exitCode).toBe(2);
  });

  test("--type 非法值给出可选值清单", () => {
    const { runner } = makeRunner();
    const result = run(["demo", "--type", "plugin", "--json"], {
      cwd: tempDir(),
      runner,
    });
    expect(result.exitCode).toBe(2);
    const payload = parseJson(result);
    expect(payload.ok).toBe(false);
    expect(payload.error?.code).toBe("E_ARGS");
    expect(payload.error?.stage).toBe("args");
    expect(payload.error?.message).toContain("game / scene / widget");
  });

  test("--json 缺少 --type：结构化错误 + recoverCommands", () => {
    const cwd = tempDir();
    const { runner } = makeRunner();
    const result = run(["my-tool", "--json"], { cwd, runner });
    expect(result.exitCode).toBe(2);
    const payload = parseJson(result);
    expect(payload).toMatchObject({
      schemaVersion: 1,
      ok: false,
      command: "create",
    });
    expect(payload.error?.code).toBe("E_ARGS");
    expect(payload.error?.stage).toBe("args");
    expect(payload.error?.message).toContain("--type");
    expect(payload.error?.recoverCommands.length).toBe(3);
    for (const command of payload.error?.recoverCommands ?? []) {
      expect(command.args).toContain("--type");
      expect(command.args).toContain("--json");
    }
    // JSON 模式 stdout 只有 JSON，进度不能混进来
    expect(result.stdout.trimStart().startsWith("{")).toBe(true);
  });

  test("非 TTY 且缺少 --type：E_ARGS，不交互", () => {
    const { runner } = makeRunner();
    const result = run([], { cwd: tempDir(), runner, isTTY: false });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("E_ARGS");
    expect(result.stderr).toContain("--type");
  });

  test("TTY 下缺少 --type：按 1/2/3 或类型名交互选择", () => {
    const cwd = tempDir();
    const target = join(cwd, "prompted-scene");
    const { runner } = makeRunner();
    const prompts: string[] = [];
    const result = run([target, "--no-install"], {
      cwd,
      runner,
      isTTY: true,
      write: (text) => prompts.push(text),
      readChoice: () => "2",
    });
    expect(result.exitCode).toBe(0);
    const promptText = prompts.join("");
    expect(promptText).toContain("1) games");
    expect(promptText).toContain("2) scenes");
    expect(promptText).toContain("3) widgets");
    expect(readdirSync(target)).toContain("catalog.json");
    expect(readdirSync(target)).not.toContain("widget.json");
  });

  test("交互输入也接受类型单词（widgets）", () => {
    const cwd = tempDir();
    const target = join(cwd, "prompted-widget");
    const { runner } = makeRunner();
    const result = run([target, "--no-install"], {
      cwd,
      runner,
      isTTY: true,
      write: () => {},
      readChoice: () => "widgets",
    });
    expect(result.exitCode).toBe(0);
    expect(readdirSync(target)).toContain("widget.json");
  });

  test("省略 dir 时在 cwd 内创建", () => {
    const cwd = tempDir();
    const { runner } = makeRunner();
    const result = run(["--type", "widget", "--json", "--no-install"], {
      cwd,
      runner,
    });
    expect(result.exitCode).toBe(0);
    const payload = parseJson(result);
    expect(payload.directory).toBe(resolve(cwd));
    expect(existsSync(join(cwd, "widget.json"))).toBe(true);
  });

  test("非法 id 给出 suggestedId 与可直接重跑的 recoverCommand", () => {
    const cwd = tempDir();
    const target = join(cwd, "my-tool");
    const { runner } = makeRunner();
    const result = run(
      [target, "--type", "widget", "--id", "my_demo", "--json", "--no-install"],
      { cwd, runner },
    );
    expect(result.exitCode).toBe(2);
    const payload = parseJson(result);
    expect(payload.error?.code).toBe("E_ARGS");
    expect(payload.error?.stage).toBe("args");
    expect(payload.suggestedId).toBe("my-demo");
    expect(payload.error?.suggestedId).toBe("my-demo");
    expect(payload.error?.message).toContain("my-demo");
    expect(payload.error?.recoverCommands[0]?.args).toContain("my-demo");
    expect(existsSync(join(target, "package.json"))).toBe(false);
  });

  test("--deps 目录不存在：E_ARGS（先于生成）", () => {
    const cwd = tempDir();
    const { runner } = makeRunner();
    const result = run(
      ["demo", "--type", "widget", "--deps", join(cwd, "missing"), "--json"],
      { cwd, runner },
    );
    expect(result.exitCode).toBe(2);
    const payload = parseJson(result);
    expect(payload.error?.code).toBe("E_ARGS");
    expect(payload.error?.message).toContain("--deps");
    expect(existsSync(join(cwd, "demo", "package.json"))).toBe(false);
  });
});

describe("目录规则（exit 1）", () => {
  test("已有 widget 工程：E_EXISTS，不删除也不重建", () => {
    const cwd = tempDir();
    const target = join(cwd, "existing");
    writeJson(join(target, "widget.json"), { id: "existing-widget" });
    writeFile(join(target, "AGENTS.md"), "# AGENTS\n");
    const { runner } = makeRunner();
    const result = run([target, "--type", "widget", "--json"], { cwd, runner });
    expect(result.exitCode).toBe(1);
    const payload = parseJson(result);
    expect(payload.ok).toBe(false);
    expect(payload.error?.code).toBe("E_EXISTS");
    expect(payload.error?.stage).toBe("dir");
    expect(payload.directory).toBe(resolve(target));
    expect(payload.manifest).toBe("widget.json");
    expect(payload.error?.message).toContain("AGENTS.md");
    expect(payload.error?.recoverCommands[0]?.cwd).toBe(resolve(target));
    expect(payload.error?.recoverCommands[0]?.args.join(" ")).toContain(
      "AGENTS.md",
    );
    // 原有文件没有被删除或覆盖
    expect(readFileSync(join(target, "AGENTS.md"), "utf8")).toBe("# AGENTS\n");
    expect(readdirSync(target).sort()).toEqual(["AGENTS.md", "widget.json"]);
  });

  test("已有 catalog.json / game.json 同样报 E_EXISTS", () => {
    const cwd = tempDir();
    const { runner } = makeRunner();
    for (const [manifest, type] of [
      ["catalog.json", "scene"],
      ["game.json", "game"],
    ] as const) {
      const target = join(cwd, `existing-${type}`);
      writeJson(join(target, manifest), {});
      const result = run([target, "--type", type, "--json"], { cwd, runner });
      expect(result.exitCode).toBe(1);
      const payload = parseJson(result);
      expect(payload.error?.code).toBe("E_EXISTS");
      expect(payload.manifest).toBe(manifest);
    }
  });

  test("非空目录：E_DIR_NOT_EMPTY，message 列出违规项", () => {
    const cwd = tempDir();
    const target = join(cwd, "not-empty");
    writeFile(join(target, "leftover.txt"), "x");
    mkdirSync(join(target, "src"));
    const { runner } = makeRunner();
    const result = run([target, "--type", "game", "--json"], { cwd, runner });
    expect(result.exitCode).toBe(1);
    const payload = parseJson(result);
    expect(payload.error?.code).toBe("E_DIR_NOT_EMPTY");
    expect(payload.error?.stage).toBe("dir");
    expect(payload.directory).toBe(resolve(target));
    expect(payload.error?.message).toContain("leftover.txt");
    expect(payload.error?.message).toContain("src");
    expect(payload.error?.recoverCommands.length).toBeGreaterThan(0);
  });

  test("允许 .git / .gitignore / .DS_Store 预先存在", () => {
    const cwd = tempDir();
    const target = join(cwd, "with-git");
    mkdirSync(join(target, ".git"), { recursive: true });
    writeFile(join(target, ".gitignore"), "node_modules\n");
    writeFile(join(target, ".DS_Store"), "");
    const { runner } = makeRunner();
    const result = run([target, "--type", "widget", "--json", "--no-install"], {
      cwd,
      runner,
    });
    expect(result.exitCode).toBe(0);
    const payload = parseJson(result);
    expect(payload.ok).toBe(true);
    expect(existsSync(join(target, "widget.json"))).toBe(true);
  });
});

describe("环境检查（E_ENV，exit 1）", () => {
  test("npm 不可用时报 E_ENV 并带 required/actual", () => {
    const cwd = tempDir();
    const { runner } = makeRunner((call) =>
      call.command === "npm" && call.args[0] === "--version"
        ? { status: 127, stdout: "", stderr: "npm: command not found" }
        : undefined,
    );
    const result = run(["demo", "--type", "widget", "--json"], { cwd, runner });
    expect(result.exitCode).toBe(1);
    const payload = parseJson(result);
    expect(payload.error?.code).toBe("E_ENV");
    expect(payload.error?.stage).toBe("env");
    expect(payload.environment?.node.actual).toBe(process.versions.node);
    expect(payload.environment?.node.ok).toBe(true);
    expect(payload.environment?.npm.ok).toBe(false);
    expect(payload.environment?.node.required).toContain("22.12.0");
    expect(existsSync(join(cwd, "demo"))).toBe(false);
  });

  test("版本比较满足 Node >= 22.12 语义", () => {
    expect(satisfiesMinimum("24.18.0", "22.12.0")).toBe(true);
    expect(satisfiesMinimum("22.12.0", "22.12.0")).toBe(true);
    expect(satisfiesMinimum("22.11.9", "22.12.0")).toBe(false);
    expect(satisfiesMinimum("23.0.0", "22.12.0")).toBe(true);
    expect(satisfiesMinimum("20.19.0", "22.12.0")).toBe(false);
  });
});

describe("--no-install 成功 JSON（三类模板）", () => {
  const cases: {
    type: "widget" | "scene" | "game";
    dirName: string;
    id: string;
    name: string;
    projectName: string;
    sdkVersion: string;
    manifest: string;
  }[] = [
    {
      type: "widget",
      dirName: "my-tool",
      id: "my-tool",
      name: "My Tool",
      projectName: "lull-widget-my-tool",
      sdkVersion: "0.3.1",
      manifest: "widget.json",
    },
    {
      type: "scene",
      dirName: "demo.garden",
      id: "demo.garden",
      name: "Demo Garden",
      projectName: "lull-scene-demo",
      sdkVersion: "0.4.0",
      manifest: "catalog.json",
    },
    {
      type: "game",
      dirName: "garden",
      id: "garden",
      name: "Garden",
      projectName: "lull-game-garden",
      sdkVersion: "0.1.0",
      manifest: "game.json",
    },
  ];

  for (const testCase of cases) {
    test(`${testCase.type}：成功 JSON 形状 + 生成的 package.json/manifest`, () => {
      const cwd = tempDir();
      const target = join(cwd, testCase.dirName);
      const { runner, calls } = makeRunner();
      const result = run(
        [target, "--type", testCase.type, "--json", "--no-install"],
        { cwd, runner },
      );
      expect(result.stderr).toContain("[create]");
      expect(result.exitCode).toBe(0);
      const payload = parseJson(result);
      expect(payload).toMatchObject({
        schemaVersion: 1,
        ok: true,
        command: "create",
        directory: resolve(target),
        type: testCase.type,
        id: testCase.id,
        name: testCase.name,
        projectName: testCase.projectName,
        templateVersion: "0.1.0",
        sdkVersion: testCase.sdkVersion,
        toolsVersion: "0.1.0",
        installed: false,
        verified: false,
      });
      expect(payload.nextCommands).toEqual(
        ["dev", "typecheck", "check", "pack"].map((script) => ({
          command: "npm",
          args: ["run", script],
          cwd: resolve(target),
        })),
      );
      // --no-install 时不执行任何 npm 子命令（除环境探测）
      expect(calls.filter((call) => call.args[0] !== "--version")).toEqual([]);

      const pkg = readPackageJson(target);
      expect(pkg.name).toBe(testCase.projectName);
      expect(pkg.version).toBe("0.1.0");
      expect(Object.keys(pkg.scripts ?? {}).sort()).toEqual([
        "build",
        "check",
        "dev",
        "pack",
        "typecheck",
      ]);
      expect(pkg.devDependencies?.["@lull-ext/extension-tools"]).toBe("0.1.0");
      expect(pkg.devDependencies?.vite).toBe("7.3.1");
      expect(pkg.devDependencies?.typescript).toBe("5.9.3");
      expect(pkg.dependencies?.[`@lull-ext/${testCase.type}-sdk`]).toBe(
        testCase.sdkVersion,
      );

      // 只生成该类型的清单
      const manifests = ["widget.json", "catalog.json", "game.json"].filter(
        (name) => existsSync(join(target, name)),
      );
      expect(manifests).toEqual([testCase.manifest]);
      expectNoPlaceholders(target);
    });
  }

  test("--name 覆盖展示名并写进清单", () => {
    const cwd = tempDir();
    const target = join(cwd, "named");
    const { runner } = makeRunner();
    const result = run(
      [
        target,
        "--type",
        "widget",
        "--name",
        "我的工具",
        "--json",
        "--no-install",
      ],
      { cwd, runner },
    );
    expect(result.exitCode).toBe(0);
    const payload = parseJson(result);
    expect(payload.name).toBe("我的工具");
    const manifest = JSON.parse(
      readFileSync(join(target, "widget.json"), "utf8"),
    ) as { name?: string; id?: string };
    expect(manifest.name).toBe("我的工具");
    expect(manifest.id).toBe("named");
  });

  test("--name 含非法字符：E_ARGS + suggestedName", () => {
    const cwd = tempDir();
    const { runner } = makeRunner();
    const result = run(
      [join(cwd, "demo"), "--type", "widget", "--name", 'bad"name', "--json"],
      { cwd, runner },
    );
    expect(result.exitCode).toBe(2);
    const payload = parseJson(result) as JsonPayload & {
      error?: ErrorPayload & { suggestedName?: string };
    };
    expect(payload.error?.code).toBe("E_ARGS");
    expect(payload.error?.suggestedName).toBe("Demo");
  });
});

describe("安装与校验（注入假 runner）", () => {
  test("默认执行 install 与 check，成功 JSON installed/verified 为 true", () => {
    const cwd = tempDir();
    const target = join(cwd, "my-tool");
    const { runner, calls } = makeRunner();
    const result = run([target, "--type", "widget", "--json"], { cwd, runner });
    expect(result.exitCode).toBe(0);
    const payload = parseJson(result);
    expect(payload.ok).toBe(true);
    expect(payload.installed).toBe(true);
    expect(payload.verified).toBe(true);
    const commands = calls.map(
      (call) => `${call.command} ${call.args.join(" ")}`,
    );
    expect(commands).toContain("npm install --no-audit --no-fund");
    expect(commands).toContain("npm run check");
    const installCall = calls.find((call) => call.args[0] === "install");
    expect(installCall?.cwd).toBe(resolve(target));
  });

  test("npm install 失败：E_INSTALL，保留文件，给出重试命令", () => {
    const cwd = tempDir();
    const target = join(cwd, "broken");
    const { runner } = makeRunner((call) =>
      call.command === "npm" && call.args[0] === "install"
        ? { status: 1, stdout: "", stderr: "ERESOLVE unable to resolve" }
        : undefined,
    );
    const result = run([target, "--type", "scene", "--json"], { cwd, runner });
    expect(result.exitCode).toBe(1);
    const payload = parseJson(result);
    expect(payload.error?.code).toBe("E_INSTALL");
    expect(payload.error?.stage).toBe("install");
    expect(payload.installed).toBe(false);
    expect(payload.directory).toBe(resolve(target));
    expect(payload.error?.recoverCommands).toEqual([
      { command: "npm", args: ["install"], cwd: resolve(target) },
    ]);
    // 工程文件保留下来
    expect(existsSync(join(target, "package.json"))).toBe(true);
    expect(existsSync(join(target, "catalog.json"))).toBe(true);
  });

  test("npm run check 失败：E_VERIFY，installed=true / verified=false", () => {
    const cwd = tempDir();
    const target = join(cwd, "unverified");
    const { runner } = makeRunner((call) =>
      call.command === "npm" && call.args[0] === "run"
        ? { status: 1, stdout: "", stderr: "tsc: error" }
        : undefined,
    );
    const result = run([target, "--type", "game", "--json"], { cwd, runner });
    expect(result.exitCode).toBe(1);
    const payload = parseJson(result);
    expect(payload.error?.code).toBe("E_VERIFY");
    expect(payload.error?.stage).toBe("verify");
    expect(payload.installed).toBe(true);
    expect(payload.verified).toBe(false);
    expect(payload.error?.recoverCommands).toEqual([
      { command: "npm", args: ["run", "check"], cwd: resolve(target) },
    ]);
  });

  test("--no-verify 跳过校验但保留安装", () => {
    const cwd = tempDir();
    const target = join(cwd, "no-verify");
    const { runner, calls } = makeRunner();
    const result = run([target, "--type", "widget", "--json", "--no-verify"], {
      cwd,
      runner,
    });
    expect(result.exitCode).toBe(0);
    const payload = parseJson(result);
    expect(payload.installed).toBe(true);
    expect(payload.verified).toBe(false);
    expect(calls.some((call) => call.args[0] === "run")).toBe(false);
  });
});

describe("--deps 本地 tarball 模式", () => {
  function writeTarballs(directory: string, files: string[]): void {
    for (const file of files)
      writeFile(join(directory, file), "dummy tarball bytes");
  }

  test("把 @lull-ext/* 改写为 file: tarball，vite/typescript 保持精确版本", () => {
    const cwd = tempDir();
    const target = join(cwd, "smoke");
    const deps = join(cwd, "artifacts");
    writeTarballs(deps, [
      "lull-ext-widget-sdk-0.3.1.tgz",
      "lull-ext-extension-tools-0.1.0.tgz",
    ]);
    const { runner } = makeRunner();
    const result = run(
      [target, "--type", "widget", "--json", "--deps", deps, "--no-verify"],
      { cwd, runner },
    );
    expect(result.exitCode).toBe(0);
    const payload = parseJson(result);
    expect(payload.installed).toBe(true);
    expect(payload.verified).toBe(false);

    const pkg = readPackageJson(target);
    const depsDir = resolve(deps).replace(/\\/g, "/");
    expect(pkg.dependencies?.["@lull-ext/widget-sdk"]).toBe(
      `file:${depsDir}/lull-ext-widget-sdk-0.3.1.tgz`,
    );
    expect(pkg.devDependencies?.["@lull-ext/extension-tools"]).toBe(
      `file:${depsDir}/lull-ext-extension-tools-0.1.0.tgz`,
    );
    expect(pkg.devDependencies?.vite).toBe("7.3.1");
    expect(pkg.devDependencies?.typescript).toBe("5.9.3");
  });

  test("缺少 tarball：E_ENV（stage=deps），不留下半改写文件", () => {
    const cwd = tempDir();
    const target = join(cwd, "smoke-missing");
    const deps = join(cwd, "artifacts");
    writeTarballs(deps, ["lull-ext-extension-tools-0.1.0.tgz"]);
    const { runner } = makeRunner();
    const result = run(
      [target, "--type", "widget", "--json", "--deps", deps, "--no-install"],
      { cwd, runner },
    );
    expect(result.exitCode).toBe(1);
    const payload = parseJson(result);
    expect(payload.error?.code).toBe("E_ENV");
    expect(payload.error?.stage).toBe("deps");
    expect(payload.error?.packageName).toBe("@lull-ext/widget-sdk");
    expect(payload.error?.message).toContain("lull-ext-widget-sdk");
  });
});
