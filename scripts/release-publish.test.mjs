/**
 * `scripts/release-publish.mjs` 纯决策函数的单元测试。
 *
 * 网络与 registry 查询不在测试范围内：decideUnit 只接收「registry 查询结果」，
 * 因此可以完整覆盖 skip-if-identical / 冲突 / --allow-existing 三条策略分支。
 * 由仓库根 `pnpm test`（vitest run）自动发现并执行。
 */
import { describe, expect, it } from "vitest";

import { decideUnit } from "./release-publish.mjs";

const INTEGRITY = "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";

describe("decideUnit", () => {
  it("registry 上不存在该版本 → publish", () => {
    expect(
      decideUnit({
        expectedIntegrity: INTEGRITY,
        registry: { state: "missing" },
        allowExisting: false,
      }).decision,
    ).toBe("publish");
  });

  it("已存在且 integrity 一致 → skip-identical（重跑发布安全）", () => {
    const result = decideUnit({
      expectedIntegrity: INTEGRITY,
      registry: { state: "found", integrity: INTEGRITY },
      allowExisting: false,
    });
    expect(result.decision).toBe("skip-identical");
  });

  it("已存在但 integrity 不同 → conflict（绝不覆盖）", () => {
    const result = decideUnit({
      expectedIntegrity: INTEGRITY,
      registry: { state: "found", integrity: "sha512-OTHER==" },
      allowExisting: false,
    });
    expect(result.decision).toBe("conflict");
    expect(result.reason).toContain("不覆盖");
  });

  it("integrity 不同 + --allow-existing → skip-existing（跳过并警告）", () => {
    const result = decideUnit({
      expectedIntegrity: INTEGRITY,
      registry: { state: "found", integrity: "sha512-OTHER==" },
      allowExisting: true,
    });
    expect(result.decision).toBe("skip-existing");
  });

  it("registry 未返回 integrity → 默认 conflict，--allow-existing 时 skip-existing", () => {
    expect(
      decideUnit({
        expectedIntegrity: INTEGRITY,
        registry: { state: "found", integrity: null },
        allowExisting: false,
      }).decision,
    ).toBe("conflict");
    expect(
      decideUnit({
        expectedIntegrity: INTEGRITY,
        registry: { state: "found", integrity: null },
        allowExisting: true,
      }).decision,
    ).toBe("skip-existing");
  });

  it("registry 查询失败 → error（apply 模式整轮中止）", () => {
    const result = decideUnit({
      expectedIntegrity: INTEGRITY,
      registry: { state: "error", message: "ETIMEDOUT" },
      allowExisting: true,
    });
    expect(result.decision).toBe("error");
    expect(result.reason).toContain("ETIMEDOUT");
  });
});