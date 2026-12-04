/**
 * 本地 tarball 模式（`--deps <dir>`）：发布前的离线 smoke 专用。
 *
 * 把生成工程 `package.json` 里 `@lull-ext/*` 的精确版本改写成
 * `file:<tarball 目录>/<实际文件名>.tgz`，其余依赖（vite / typescript）保持精确版本。
 * 只改 `dependencies` / `devDependencies`，不碰其他字段。
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface DependencyRewrite {
  /** tarball 目录的绝对路径。 */
  directory: string;
  /** 改写后的 `@lull-ext/*` 依赖：包名 → `file:` 规格。 */
  rewritten: Record<string, string>;
}

/** 缺少某个包的本地 tarball；CLI 映射为 E_ENV（环境不满足，而不是参数写错）。 */
export class MissingTarballError extends Error {
  readonly packageName: string;

  constructor(packageName: string, message: string) {
    super(message);
    this.name = "MissingTarballError";
    this.packageName = packageName;
  }
}

/** `@lull-ext/widget-sdk` → `lull-widget-sdk`（npm pack 的文件名前缀）。 */
export function tarballPrefix(packageName: string): string {
  return packageName.replace(/^@/, "").replace(/\//g, "-");
}

/** 构造 `file:` 规格；Windows 路径统一用正斜杠，避免 JSON 里的反斜杠转义歧义。 */
export function localTarballSpec(
  depsDirectory: string,
  fileName: string,
): string {
  return `file:${resolve(depsDirectory).replace(/\\/g, "/")}/${fileName}`;
}

/**
 * 在 tarball 目录里找某个包的 tarball：先找 `<prefix>-<version>.tgz`，
 * 再退回 `<prefix>-*.tgz`（按文件名排序取第一个，保证确定性）。
 */
export function findLocalTarball(
  depsDirectory: string,
  packageName: string,
  version: string,
): string | null {
  const prefix = tarballPrefix(packageName);
  const exact = `${prefix}-${version}.tgz`;
  if (existsSync(join(depsDirectory, exact))) return exact;
  const candidates = readdirSync(depsDirectory)
    .filter((file) => file.startsWith(`${prefix}-`) && file.endsWith(".tgz"))
    .sort((left, right) => left.localeCompare(right));
  return candidates[0] ?? null;
}

interface PackageManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * 就地改写生成工程的 `package.json`。
 *
 * 缺少 tarball 时抛 `MissingTarballError`，此时文件尚未写入（先解析全部依赖再落盘），
 * 不会留下半改写状态。
 */
export function rewriteLocalDependencies(
  projectDirectory: string,
  depsDirectory: string,
): DependencyRewrite {
  const manifestPath = join(projectDirectory, "package.json");
  const manifest = JSON.parse(
    readFileSync(manifestPath, "utf8"),
  ) as PackageManifest;
  const rewritten: Record<string, string> = {};

  for (const section of ["dependencies", "devDependencies"] as const) {
    const dependencies = manifest[section];
    if (dependencies === undefined) continue;
    for (const [name, version] of Object.entries(dependencies)) {
      if (!name.startsWith("@lull-ext/")) continue;
      const file = findLocalTarball(depsDirectory, name, version);
      if (file === null) {
        throw new MissingTarballError(
          name,
          `本地 tarball 目录缺少 ${name} 的包：期望 ${tarballPrefix(name)}-${version}.tgz ` +
            `或 ${tarballPrefix(name)}-*.tgz（目录 ${resolve(depsDirectory)}）`,
        );
      }
      const spec = localTarballSpec(depsDirectory, file);
      dependencies[name] = spec;
      rewritten[name] = spec;
    }
  }

  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { directory: resolve(depsDirectory), rewritten };
}
