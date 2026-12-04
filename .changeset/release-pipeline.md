---
---

P4 发布流水线：新增 changesets 配置、release-pack / release-smoke / release-publish /
check-release-manifests / sync-skill-mirror 脚本、CI 工作流与 `docs/release-pipeline.md`。

本轮不改任何 `packages/**` 源码，10 个发布单元没有版本变化，因此不产生 release bump。
（`@lull-ext/*` 自身在 P1–P3 的改动需要各自补 changeset 后才能进入 `pnpm version-packages`；
本文件只是让「流水线改动」在 `changeset status` 里显式声明为无需发版。）