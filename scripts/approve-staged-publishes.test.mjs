/**
 * `scripts/approve-staged-publishes.mjs` 纯函数单测（不触网）。
 */
import { describe, expect, it } from "vitest";

import { orderStages } from "./approve-staged-publishes.mjs";

const stage = (packageName, version, id = `${packageName}-${version}`) => ({
  id,
  packageName,
  version,
  status: "validating",
});

describe("orderStages", () => {
  it("按 PUBLISH_ORDER 排序：SDK → 适配器 → extension-tools → create-extension", () => {
    const ordered = orderStages([
      stage("@lull-ext/create-extension", "0.1.0"),
      stage("@lull-ext/extension-tools", "0.1.0"),
      stage("@lull-ext/game-adapter-three", "0.1.0"),
      stage("@lull-ext/media-sdk", "0.3.1"),
      stage("@lull-ext/game-sdk", "0.1.0"),
    ]);
    expect(ordered.map((entry) => entry.packageName)).toEqual([
      "@lull-ext/game-sdk",
      "@lull-ext/media-sdk",
      "@lull-ext/game-adapter-three",
      "@lull-ext/extension-tools",
      "@lull-ext/create-extension",
    ]);
  });

  it("未知包排在已知包之后，且不丢条目", () => {
    const ordered = orderStages([
      stage("@lull-ext/unknown-pkg", "0.0.1"),
      stage("@lull-ext/game-sdk", "0.1.0"),
    ]);
    expect(ordered.map((entry) => entry.packageName)).toEqual([
      "@lull-ext/game-sdk",
      "@lull-ext/unknown-pkg",
    ]);
  });

  it("同一包的多个版本按 package@version 稳定排序，且不修改入参", () => {
    const input = [stage("@lull-ext/game-sdk", "0.2.0"), stage("@lull-ext/game-sdk", "0.1.0")];
    const ordered = orderStages(input);
    expect(ordered.map((entry) => entry.version)).toEqual(["0.1.0", "0.2.0"]);
    expect(input.map((entry) => entry.version)).toEqual(["0.2.0", "0.1.0"]);
  });

  it("空列表返回空列表", () => {
    expect(orderStages([])).toEqual([]);
  });
});