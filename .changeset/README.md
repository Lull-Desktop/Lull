# Changesets 版本管理（P4）

这个目录是 Lull 发布单元的**版本事实源**：每个 PR 用 changeset 描述「哪个包、什么级别的
版本变化」，`pnpm version-packages` 统一消费 changeset、改写各包 `package.json` 版本。

## 版本模型

10 个发布单元**各自独立版本**，没有 fixed / linked 分组：

| 组 | 发布单元 |
| --- | --- |
| SDK（8 个） | `@lull-ext/game-sdk`、`@lull-ext/scene-sdk`、`@lull-ext/widget-sdk`、`@lull-ext/media-sdk`、`@lull-ext/game-adapter-{canvas,phaser,pixi,three}` |
| 工具链 | `@lull-ext/extension-tools` |
| 创建器 | `@lull-ext/create-extension` |

`extension-compat.json` 里的 `sdk` / `tools` 版本表由 `pnpm compat:check` 强制与各包
`package.json` 一致；用 changesets 改版本后必须同步矩阵（见 `docs/release-pipeline.md`）。

## 常用命令

```bash
pnpm changeset                 # 交互式：选择包 + bump 级别 + 写 .changeset/*.md
pnpm changeset:status          # 查看待发布 changeset（CI 可用）
pnpm version-packages          # 消费 changeset：改 package.json 版本（不改代码）
```

`changeset version` **不会**发布、也不会构建；发布走 `scripts/release-publish.mjs`
（见 `docs/release-pipeline.md`）。

## 约定

- `baseBranch` 是 `master`：本仓库默认分支是 `master`（历史迁移遗留，官网等文档里
  仍以 `dev` 称呼开发分支，但远端只有 `master`；`git symbolic-ref refs/remotes/origin/HEAD`
  可复核）。如果你在别的基线分支上工作，可临时用
  `pnpm exec changeset status --since=<branch>`。
- `changelog: false`：本仓库当前没有包级 `CHANGELOG.md`，先不生成，避免每个 PR 都
  产生 changelog 噪声；需要时再打开（改成 `"@changesets/cli/changelog"`）。
- `access: "public"`：所有 `@lull-ext/*` 包都发布到公共 registry。
- 只给**真正变化的发布单元**加 changeset；没有用户可见变化的内部重构不需要 changeset。
- 不给根包 `lull` 加 changeset（`private: true`，Changesets 会自动忽略）。