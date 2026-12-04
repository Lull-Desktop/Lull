/**
 * 扩展类型与产物契约的公共类型。
 *
 * 类型名与宿主一致：界面展示 `games / scenes / widgets`，内部统一为
 * `game | scene | widget`，一个工程只生成一种类型。
 */

/** 一个工程/安装包只属于一种扩展类型。 */
export type ExtensionType = "game" | "scene" | "widget";

export type IssueSeverity = "error" | "warning" | "info";

/** 校验问题。`code` 是稳定标识，供 Agent 与脚本按码分支，不要匹配 message 文案。 */
export interface Issue {
  code: string;
  severity: IssueSeverity;
  message: string;
  /** 相对包根的路径，或清单字段路径（如 `widget.window.width`）。 */
  path?: string;
}

export interface ValidationReport {
  ok: boolean;
  kind: ExtensionType | null;
  target: string;
  errors: Issue[];
  warnings: Issue[];
  info: Issue[];
  /** 仅用于展示的清单摘要。 */
  summary: {
    id?: string;
    name?: string;
    version?: string;
    license?: string;
    entry?: string;
    files?: number;
    bytes?: number;
  };
}

export interface PackResult {
  kind: ExtensionType;
  id: string;
  version: string;
  /** 生成的 zip 绝对路径。 */
  file: string;
  bytes: number;
  /** 写入包内的完整性摘要（sha256 hex）。 */
  digest: string;
  files: number;
}

export interface IntegrityRecord {
  schemaVersion: 1;
  algorithm: "sha256";
  scope: "package";
  digest: string;
  source: "declared" | "computed";
}

/** 单个扩展包的约定常量（与 `extension-compat.json` 同源）。 */
export interface KindContract {
  manifestFile: string;
  manifestSchemaVersion: number;
  hostApi: number;
  artifactSuffix: string;
}
