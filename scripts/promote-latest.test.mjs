/**
 * `scripts/promote-latest.mjs` 纯函数单测（不触网）。
 */
import { describe, expect, it } from "vitest";

import { planPromotions } from "./promote-latest.mjs";

const unit = (name, version) => ({ name, version });

describe("planPromotions", () => {
  it("latest 指向占位版本时要求提升", () => {
    const plan = planPromotions([unit("@lull-ext/game-sdk", "0.1.0")], {
      "@lull-ext/game-sdk": { latest: "0.0.0-stage", next: "0.1.0" },
    });
    expect(plan).toEqual([
      {
        name: "@lull-ext/game-sdk",
        version: "0.1.0",
        currentLatest: "0.0.0-stage",
        action: "add",
      },
    ]);
  });

  it("latest 已是目标版本时跳过", () => {
    const plan = planPromotions([unit("@lull-ext/game-sdk", "0.1.0")], {
      "@lull-ext/game-sdk": { latest: "0.1.0" },
    });
    expect(plan[0].action).toBe("skip");
  });

  it("没有 latest（全新包）时也要求提升", () => {
    const plan = planPromotions([unit("@lull-ext/new-pkg", "1.0.0")], {
      "@lull-ext/new-pkg": { next: "1.0.0" },
    });
    expect(plan[0]).toMatchObject({ currentLatest: null, action: "add" });
  });

  it("保持传入顺序且不修改入参", () => {
    const units = [unit("@lull-ext/game-sdk", "0.1.0"), unit("@lull-ext/create-extension", "0.1.0")];
    const plan = planPromotions(units, {
      "@lull-ext/game-sdk": { latest: "0.1.0" },
      "@lull-ext/create-extension": { latest: "0.0.0-stage" },
    });
    expect(plan.map((entry) => entry.name)).toEqual([
      "@lull-ext/game-sdk",
      "@lull-ext/create-extension",
    ]);
    expect(units.map((entry) => entry.name)).toEqual([
      "@lull-ext/game-sdk",
      "@lull-ext/create-extension",
    ]);
  });
});