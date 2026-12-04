/**
 * `scripts/release-registry.mjs` 纯函数单元测试。
 *
 * 只测「不碰 socket」的部分：packument 形状、dist-tags.latest、integrity/shasum 透传、
 * tarball 路径与请求路径解析（含编码 scoped name、路径穿越拒绝）。
 * 真正的 HTTP 行为由 `scripts/release-acceptance.mjs` 端到端覆盖。
 */
import { describe, expect, it } from "vitest";

import {
  buildMetadata,
  compareVersions,
  parseRequestPath,
  tarballPathFor,
  tarballUrlFor,
} from "./release-registry.mjs";

const BASE = "http://127.0.0.1:4873/";

function makeUnits(count) {
  return Array.from({ length: count }, (_, index) => ({
    name: `@lull-ext/pkg-${index}`,
    version: "0.1.0",
    file: `lull-pkg-${index}-0.1.0.tgz`,
    shasum: `shasum-${index}`,
    integrity: `sha512-integrity-${index}`,
  }));
}

describe("buildMetadata", () => {
  it("10 个发布单元 → 10 个 packument，dist-tags.latest 与 dist 字段正确", () => {
    const units = makeUnits(10);
    const metadata = buildMetadata(units, BASE);
    expect(metadata.size).toBe(10);

    const pkg = metadata.get("@lull-ext/pkg-3");
    expect(pkg.name).toBe("@lull-ext/pkg-3");
    expect(pkg["dist-tags"].latest).toBe("0.1.0");
    expect(pkg.versions["0.1.0"]).toMatchObject({
      name: "@lull-ext/pkg-3",
      version: "0.1.0",
      dist: {
        tarball: `${BASE}@lull-ext/pkg-3/-/lull-pkg-3-0.1.0.tgz`,
        shasum: "shasum-3",
        integrity: "sha512-integrity-3",
      },
    });
  });

  it("同名多版本 → versions 全保留，latest 取最高版本", () => {
    const units = [
      ...makeUnits(2),
      { name: "@lull-ext/pkg-1", version: "0.2.0", file: "lull-pkg-1-0.2.0.tgz", shasum: "s2", integrity: "i2" },
      { name: "@lull-ext/pkg-1", version: "0.10.0", file: "lull-pkg-1-0.10.0.tgz", shasum: "s10", integrity: "i10" },
    ];
    const metadata = buildMetadata(units, BASE);
    expect(Object.keys(metadata.get("@lull-ext/pkg-1").versions)).toEqual([
      "0.1.0",
      "0.2.0",
      "0.10.0",
    ]);
    expect(metadata.get("@lull-ext/pkg-1")["dist-tags"].latest).toBe("0.10.0");
  });

  it("baseUrl 末尾不带斜杠也能拼出唯一斜杠", () => {
    const metadata = buildMetadata(makeUnits(1), "http://127.0.0.1:4873");
    expect(metadata.get("@lull-ext/pkg-0").versions["0.1.0"].dist.tarball).toBe(
      "http://127.0.0.1:4873/@lull-ext/pkg-0/-/lull-pkg-0-0.1.0.tgz",
    );
  });

  it("非法单元立即抛 TypeError（拒绝静默提供坏 metadata）", () => {
    expect(() => buildMetadata([{ name: "not-scoped", version: "1.0.0", file: "x.tgz" }], BASE)).toThrow(
      TypeError,
    );
  });
});

describe("tarballPathFor / tarballUrlFor", () => {
  it("生成 npm registry 约定的 tarball 路径", () => {
    expect(tarballPathFor("@lull-ext/game-sdk", "lull-ext-game-sdk-0.1.0.tgz")).toBe(
      "/@lull-ext/game-sdk/-/lull-ext-game-sdk-0.1.0.tgz",
    );
    expect(tarballUrlFor(BASE, "@lull-ext/create-extension", "lull-ext-create-extension-0.1.0.tgz")).toBe(
      `${BASE}@lull-ext/create-extension/-/lull-ext-create-extension-0.1.0.tgz`,
    );
  });
});

describe("compareVersions", () => {
  it("按数字段比较，而不是字符串比较", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
    expect(compareVersions("0.1.0", "0.2.0")).toBeLessThan(0);
  });
});

describe("parseRequestPath", () => {
  it("同时接受 URL 编码与未编码的 scoped metadata 请求", () => {
    expect(parseRequestPath("/@lull-ext%2Fgame-sdk")).toEqual({
      kind: "metadata",
      name: "@lull-ext/game-sdk",
    });
    expect(parseRequestPath("/@lull-ext/game-sdk")).toEqual({
      kind: "metadata",
      name: "@lull-ext/game-sdk",
    });
  });

  it("识别两种形式的 tarball 请求", () => {
    const expected = {
      kind: "tarball",
      name: "@lull-ext/game-sdk",
      file: "lull-ext-game-sdk-0.1.0.tgz",
    };
    expect(parseRequestPath("/@lull-ext/game-sdk/-/lull-ext-game-sdk-0.1.0.tgz")).toEqual(expected);
    expect(parseRequestPath("/@lull-ext%2Fgame-sdk/-/lull-ext-game-sdk-0.1.0.tgz")).toEqual(expected);
  });

  it("非 @lull-ext 路径（含 scoped）交给上游代理", () => {
    expect(parseRequestPath("/vite")).toEqual({ kind: "proxy" });
    expect(parseRequestPath("/typescript")).toEqual({ kind: "proxy" });
    expect(parseRequestPath("/@vitejs/plugin-react")).toEqual({ kind: "proxy" });
  });

  it("未知 @lull-ext 名称仍按 metadata 处理（由 handler 返回 404，而不是代理）", () => {
    expect(parseRequestPath("/@lull-ext/not-published")).toEqual({
      kind: "metadata",
      name: "@lull-ext/not-published",
    });
  });

  it("拒绝路径穿越与非法编码", () => {
    expect(parseRequestPath("/@lull-ext/game-sdk/../secret").kind).toBe("invalid");
    expect(parseRequestPath("/@lull-ext/game-sdk/-/..%2F..%2Fsecret.tgz").kind).toBe("invalid");
    expect(parseRequestPath("/@lull-ext%2F..%2F..%2Fetc").kind).toBe("invalid");
    expect(parseRequestPath("/bad%zz").kind).toBe("invalid");
    expect(parseRequestPath("\\@lull-ext\\game-sdk").kind).toBe("invalid");
  });

  it("__health 单独识别", () => {
    expect(parseRequestPath("/__health")).toEqual({ kind: "health" });
  });
});