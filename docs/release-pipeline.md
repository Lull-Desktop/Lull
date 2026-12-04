# 扩展发布流水线（P4）：版本、打包、发布、技能镜像

本文固定「从源码到 npm registry，再到技能镜像仓」的发布契约，是
`docs/extension-create-flow.md`（P0–P3）的下一阶段。目标只有四个：

1. **版本可追溯**：10 个发布单元各自独立版本，版本变化由 changesets 显式记录；
2. **构建一次**：同一份源码只构建、打包一次，tarball 与摘要（sha256 / integrity）一起留档；
3. **发布不覆盖**：按依赖顺序发布；registry 上已有相同内容就跳过，内容不同则失败；
4. **隔离验证**：发布前在仓库之外用真实 tarball 创建三类工程并独立校验；技能镜像单向同步并记录源提交。

> 当前状态（2026-12-04）：脚本、CI、文档、打包与全部本地验收已就绪；npm 账号已有 `lull-ext`
> 组织（`@lull-ext` scope）与有效 token，但发布动作被 npm 的 2FA 策略拦下
> （`E403 ... Two-factor authentication or granular access token with bypass 2fa enabled is required`），
> 需要换成带 Bypass 2FA 的 Granular token 或带 OTP 发布（见 §8）。

---

## 1. 发布单元与版本模型

### 1.1 发布单元（10 个，各自独立版本）

| 组 | 发布单元 | 源码位置 |
| --- | --- | --- |
| SDK | `@lull-ext/game-sdk`、`@lull-ext/scene-sdk`、`@lull-ext/widget-sdk`、`@lull-ext/media-sdk` | `packages/{game,scene,widget,media}-sdk` |
| SDK（适配器） | `@lull-ext/game-adapter-canvas`、`-phaser`、`-pixi`、`-three` | `packages/game-adapter-*` |
| 工具链 | `@lull-ext/extension-tools` | `packages/extension-tools` |
| 创建器 | `@lull-ext/create-extension` | `packages/create-extension` |

**没有 fixed / linked 分组**：8 个 SDK、工具链、创建器可以独立 bump、独立发布。
`@lull-ext/extension-tools` 不跟随 SDK 版本，创建器也不跟随工具链版本。

**scope 说明**：npm 公共 registry 上 `lull` 组织名已被占用（无法创建），因此本项目统一发布到
账号实际拥有的 `lull-ext` 组织，即 `@lull-ext/*`。仓库内包名、模板依赖、脚本、CI、技能与文档
全部使用同一 scope，`pnpm compat:check` 会核对 `extension-compat.json` 与各包 `package.json` 一致，
避免「文档写一个 scope、发布另一个」。

### 1.2 版本事实源与 changesets

- 各包 `package.json` 的 `version` 是发布版本的唯一事实源；`extension-compat.json`
  的 `sdk` / `tools` 表是**交叉校验矩阵**，`pnpm compat:check` 会强制两边一致。
- 版本变化通过 changesets 记录：`.changeset/*.md` 描述「哪个包 + patch/minor/major」，
  `pnpm version-packages`（`changeset version`）消费并改写各包版本。它**不构建、不发布**。
- 配置：`.changeset/config.json`（`@changesets/cli` 3.x）
  - `access: "public"`：所有 `@lull-ext/*` 发布到公共 registry；
  - `fixed: []`、`linked: []`：独立版本；
  - `changelog: false`：仓库暂无包级 `CHANGELOG.md`，先不生成，避免每个 PR 产生噪声；
  - `baseBranch: "master"`：本仓库**默认分支是 `master`**（历史迁移遗留；官网等文档仍把
    开发分支叫 `dev`，但远端只有 `master`，`git symbolic-ref refs/remotes/origin/HEAD`
    可复核）。CI/本地若在别的基线分支上工作，可用
    `pnpm exec changeset status --since=<branch>` 临时覆盖。
- 根 `package.json` 新增脚本：

| 脚本 | 命令 | 说明 |
| --- | --- | --- |
| `pnpm changeset` | `changeset` | 交互式新增 changeset |
| `pnpm changeset:status` | `changeset status` | 查看待发布版本计划（CI 在 PR 上使用） |
| `pnpm version-packages` | `changeset version` | 消费 changeset、改版本、更新 `extension-compat.json` 后跑 `pnpm compat:check` |

> 本轮 P4 只改流水线，`packages/**` 源码没有任何改动，所以 `.changeset/release-pipeline.md`
> 是一条**空 changeset**（frontmatter 无包），显式声明「流水线改动不需要发版」。
> `@lull-ext/*` 在 P1–P3 的源码改动仍需各自补 changeset，才能进 `pnpm version-packages`。

---

## 2. 构建一次、打包一次、摘要入库

### 2.1 为什么是「一次」

各包 `prepack` 都是 `npm run clean && npm run build`。如果先手动构建再 `npm pack`
（默认会再跑一遍 `prepack`），就会构建两次：慢，而且第二次构建发生在 pack 内部，
产物无法在打包前留摘要。因此：

- `scripts/release-pack.mjs` 自己执行 **clean + `tsc -p tsconfig.json`**（用仓库根
  `node_modules/typescript`），这是本次唯一的构建；
- 随后 `npm pack --silent --ignore-scripts`，不再触发 `prepack`；
- 每个包的 `scripts.build` / `scripts.clean` / `scripts.prepack` 会被
  `assertBuildContract` 逐项核对；若某个包改了 prepack 语义（例如多复制资源），
  脚本直接失败，要求同步更新 release-pack，绝不静默漏掉。

### 2.2 产物与 manifest

```bash
node scripts/release-pack.mjs                 # 默认 artifacts/release
node scripts/release-pack.mjs --out <dir>     # 指定输出目录
node scripts/release-pack.mjs --only @lull-ext/game-sdk,@lull-ext/create-extension
node scripts/release-pack.mjs --reuse         # 已有 manifest 每个摘要/版本都匹配则跳过构建
node scripts/release-pack.mjs --check-manifests
```

- tarball 命名固定为 `<name-without-scope>-<version>.tgz`
  （如 `lull-ext-create-extension-0.1.0.tgz`）；这正好是 npm pack 默认命名，也是
  `@lull-ext/create-extension --deps <dir>` 查找本地 tarball 的规则。
- `manifest.json`：

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-04T...",
  "publishOrder": ["@lull-ext/game-sdk", "…", "@lull-ext/create-extension"],
  "units": [
    {
      "name": "@lull-ext/game-sdk",
      "version": "0.1.0",
      "kind": "sdk",
      "file": "lull-ext-game-sdk-0.1.0.tgz",
      "bytes": 46272,
      "sha256": "7596c6bb9ebf31be6c3e7d5873e6b8754afe31297f56a697c13fcb4bd639bcdb",
      "integrity": "sha512-…"
    }
  ]
}
```

- `integrity` 是 `sha512-<base64>`，与 npm registry 的 `dist.integrity` **同格式**，
  这是发布时判断「是否已发布相同内容」的依据（§3.3）。
- `publishOrder` 是发布顺序数据；`--only` 产出的子集 manifest 会带 `"partial": true`。
- 默认总是重新构建、重新打包；`--reuse` 只有在每个 tarball 的
  sha256 / integrity / 版本 / 命名都匹配时才复用，否则完整重打。注意 `--reuse` 不检查
  git 源码是否变化，只信任已保存摘要——发布前建议默认模式重打一遍。

### 2.3 独立清单校验

```bash
node scripts/check-release-manifests.mjs
node scripts/check-release-manifests.mjs --dir <dir> [--allow-partial] [--json]
```

它独立重算、不信任 manifest：

1. manifest 存在、`schemaVersion: 1`、`units` 非空；
2. 每个发布单元恰好出现一次（重复 name / 重复 tarball 文件名都失败）；
3. tarball 存在，`bytes`、`sha256`、`integrity` 与重新计算结果一致；
4. 文件命名符合 `<name-without-scope>-<version>.tgz`；
5. 版本与 `packages/<name>/package.json` 一致；
6. `publishOrder` 存在、覆盖全部单元、与硬编码顺序一致（SDK 必须在
   `@lull-ext/extension-tools` 之前，创建器最后）；
7. 默认要求 10 个单元齐全（与 `extension-compat.json` 对齐）；子集 manifest 需
   `--allow-partial`。

篡改任意一个 sha256 都会失败（本轮实测：退出码 1 并指出具体单元）。

---

## 3. 发布顺序、渠道与 skip-if-identical

### 3.1 发布顺序（硬编码、文档化）

`scripts/release-lib.mjs` 的 `PUBLISH_ORDER`：

```text
@lull-ext/game-sdk → @lull-ext/scene-sdk → @lull-ext/widget-sdk → @lull-ext/media-sdk
→ @lull-ext/game-adapter-canvas → @lull-ext/game-adapter-phaser → @lull-ext/game-adapter-pixi
→ @lull-ext/game-adapter-three → @lull-ext/extension-tools → @lull-ext/create-extension
```

理由：

- 先发 8 个 SDK：工具链与生成工程都会引用这些精确版本，SDK 缺失时后续包即使发布成功，
  `npm install` 也会失败；
- 再发 `@lull-ext/extension-tools`：创建器模板把它写进 devDependencies；
- 最后发 `@lull-ext/create-extension`：它本身没有运行时依赖，但 `npx @lull-ext/create-extension`
  会安装模板依赖，必须等下层都可安装后再发。

发布脚本会校验 manifest 的每个单元都在顺序表中（且顺序一致），否则直接失败。

### 3.2 渠道（npm dist-tag）

- `next`：预发布 / 验收渠道（默认），验证通过后再提升；
- `latest`：正式渠道。

发布时通过 `npm publish --tag <channel>` 写入 dist-tag。从 next 提升到 latest 不需要重发：

```bash
npm dist-tag add @lull-ext/create-extension@0.1.0 latest
npm dist-tag add @lull-ext/extension-tools@0.1.0 latest
# 8 个 SDK 同理；逐包执行，避免把未验收的版本推成正式版
```

版本号本身不区分渠道（同一个版本不能先 next 再 latest 发两次），渠道只是 dist-tag。

### 3.3 skip-if-identical 与冲突策略

`scripts/release-publish.mjs` 逐单元查询：

```bash
npm view <name>@<version> dist.integrity dist.tarball --json
```

| registry 状态 | 默认行为 | `--allow-existing` |
| --- | --- | --- |
| E404（版本不存在） | 计划发布 | 计划发布 |
| 已存在 + `dist.integrity` 与 manifest **一致** | **SKIP（相同内容，重跑安全）** | 同左 |
| 已存在 + integrity **不同** | **CONFLICT：整轮中止，不发布任何单元** | SKIP 并警告 |
| 已存在但 registry 没返回 integrity | CONFLICT（无法确认一致） | SKIP 并警告 |
| 查询失败（网络/registry 错误） | dry-run 记录警告；`--apply` 整轮中止 | 同左 |

**绝不覆盖已发布内容**：版本已存在于 registry 时，npm 本身也拒绝覆盖；脚本在发布前就
把冲突拦下来，避免「发一半才发现第 5 个包冲突」。

### 3.4 dry-run 与 apply

```bash
# 默认 dry-run：不需要登录，只打印计划与精确命令（会查询 registry）
node scripts/release-publish.mjs --dir artifacts/release --tag next

# 真正发布
node scripts/release-publish.mjs --dir artifacts/release --tag next --apply
```

- dry-run 是默认行为，`--apply` 才会执行 `npm publish <tarball> --tag <tag> --access public`；
- `--json` 输出单个 JSON（`ok / mode / tag / registry / publishOrder / units[] / summary`），
  日志走 stderr，供 CI 与脚本消费；
- 发布前先做**全量预检**：任何冲突/查询失败都会在发布第一个包之前中止（不会出现
  「前 3 个发成功、第 4 个冲突」的状态）；
- 预检通过后逐个发布，**单个 publish 失败会继续剩余单元**，最后以退出码 1 汇总并提示
  「已发布 N 个（部分发布）」。已成功的包重跑时会因 integrity 一致而 SKIP，所以重跑安全；
- `NPM_CONFIG_PROVENANCE=true` 等 npm 环境变量会原样透传给 `npm publish`（脚本不覆盖）。

### 3.5 凭据

- dry-run 不需要凭据；
- `--apply` 需要 `@lull-ext` scope 的发布权限：本机 `npm login`（`npm whoami` 成功），
  或设置 `NODE_AUTH_TOKEN` / `NPM_TOKEN` 并在 `.npmrc` 中引用
  （CI 用 `actions/setup-node` 的 `registry-url` 自动生成）；
- 没有凭据时的错误信息会直接给出上述处理步骤，不会静默失败。

---

## 4. 隔离环境 smoke

```bash
node scripts/release-smoke.mjs                # 三类工程 + widget 预览探活
node scripts/release-smoke.mjs --no-preview   # CI 用：只创建 + 独立校验
node scripts/release-smoke.mjs --keep         # 保留临时目录排查
node scripts/release-smoke.mjs --types widget
```

为什么必须隔离：

1. 先校验 release manifest（10 个单元、摘要全部匹配）；
2. 在**系统临时目录**（断言不在仓库内）解包 `@lull-ext/create-extension` tarball，直接执行其
   `bin/create-extension.mjs`——不依赖全局安装、不依赖 `npx` 缓存，验证的就是要发布的那份 tarball；
3. 用 `--deps <release-dir>` 把生成工程的 `@lull-ext/*` 依赖改写为 `file:` 本地 tarball，
   `npm install` 解析的就是 release 目录里的产物；
4. 每个工程要求 creator 退出码 0 且 stdout JSON 为
   `ok:true, installed:true, verified:true`；
5. 再独立跑一次 `npm run check`（要求退出码 0），不信任 creator 自己的 `verified`；
6. 默认在 widget 工程启动 `npm run dev -- --port <空闲端口>`（`BROWSER=none` 避免弹浏览器），
   30s 内轮询 `/__lull__/ready` 要求 200 + `kind:"widget"`，再确认
   `/__lull__/preview` 是模拟宿主页面；结束时 Windows 用 `taskkill /T /F`、POSIX 用
   进程组信号杀掉整棵进程树。CI 用 `--no-preview` 跳过（更快、不依赖端口）；
7. 输出紧凑表格，任何一步失败退出码为 1；临时目录默认删除（`--keep` 保留）。

本轮实测（`--no-preview`）：

| 类型 | 创建 | installed | verified | 独立 npm run check | 耗时 |
| --- | --- | --- | --- | --- | --- |
| game | PASS | true | true | PASS | 7.4s |
| scene | PASS | true | true | PASS | 7.2s |
| widget | PASS | true | true | PASS | 7.2s |

---

## 5. 技能镜像同步（单向）

技能的事实源在主仓 `skills/lull-ext-create`，镜像仓是 `Lull-Desktop/skills`（或任意目录）。

```bash
node scripts/sync-skill-mirror.mjs --target <dir>                 # dry-run
node scripts/sync-skill-mirror.mjs --target <dir> --apply         # 写入镜像
node scripts/sync-skill-mirror.mjs --target <dir> --check-installable
node scripts/sync-skill-mirror.mjs --target <dir> --include-legacy  # 额外同步 Skill/lull-extension
```

规则：

- **单向**：只读本仓库、只写 target；target 落在仓库内会被直接拒绝，脚本从不把 target
  内容复制回仓库；
- target 下生成 `skills/<name>/`（**字节级一致**的目录拷贝，不是合并）与 `MIRROR.json`：

```json
{
  "schemaVersion": 1,
  "sourceRepo": "Lull-Desktop/Lull",
  "sourceCommit": "<git rev-parse HEAD>",
  "syncedAt": "2026-12-04T...",
  "hashAlgorithm": "sha256(sorted relative path + NUL + file bytes + NUL)",
  "skills": [{ "name": "lull-ext-create", "version": "0.1.0", "sha256": "9ec5…" }]
}
```

- 技能树摘要 = 排序后的相对路径 + 字节逐文件喂给 sha256；同一份源码在任何平台摘要一致；
- **幂等**：内容与 sourceCommit 都没变时第二次运行不做任何写入；sourceCommit 变了但技能
  内容未变时只更新 `MIRROR.json`；
- **可安装性门槛**：`--check-installable` 先跑
  `npm view @lull-ext/create-extension@<pinned version> version`（pinned 版本取自
  `extension-compat.json` 的 `tools`），registry 上不存在（E404）、版本不符或查询失败时
  **拒绝同步**，并打印缺失的包。镜像仓首次公开同步必须等创建器真正可安装，否则用户
  「装了技能却创建不了工程」；
- `--include-legacy` 才同步旧技能 `Skill/lull-extension`（服务已有工程）；
- `--json` 输出机器可读结果，日志走 stderr。

本轮实测：首次 `--apply` 复制 2 个文件并写入 MIRROR.json；二次 `--apply` 输出
「无变更（幂等）」；`--check-installable` 按预期返回退出码 1，指出缺失
`@lull-ext/create-extension@0.1.0` 并给出发布命令。

---

## 6. CI

### 6.1 工作流

| 工作流 | 触发 | 作用 |
| --- | --- | --- |
| `frontend-test.yml`（已有） | push `master/main`、所有 PR | 现有前端/内容/扩展测试（未改动） |
| `extension-toolchain.yml`（新） | push `master/main`、所有 PR（忽略 `src-tauri/**`、`README.md`） | 工具链发布前验证 |
| `packages-release.yml`（新） | `workflow_dispatch` only | 手动发布 `@lull-ext/*` 到 npm |

`extension-toolchain.yml` 两个 job：

1. **`toolchain`（ubuntu）**：`pnpm install --frozen-lockfile` → `pnpm compat:check` →
   构建三个发布组（`sdk-packages.mjs build` + 两个工具包）→
   `npx vitest run packages/extension-tools packages/create-extension` →
   `release-pack` → `check-release-manifests` → `release-smoke --no-preview`；
2. **`pack-and-smoke`（ubuntu / macos / windows 矩阵，`fail-fast: false`）**：
   `node scripts/sdk-packages.mjs all`（现有仓库外 tarball 消费验证）→ `release-pack`
   → `check-release-manifests` → `release-smoke --no-preview`。

三个 OS 都必须通过：tarball 内容（换行、文件权限、路径分隔符）、`file:` 安装解析、
解包在三个平台都有差异，只在一个平台验证等于没验证。

`packages-release.yml` 输入：`channel`（next/latest，默认 next）、`dry_run`（默认 true）、
`release_dir`（默认 `artifacts/release`）。步骤：install → compat → pack → manifest 校验
→ smoke → 上传 release artifact → **仅当 `dry_run=false` 才 `--apply` 发布**。
发布 job 固定 `ubuntu-latest`，`NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`，
并用 `actions/setup-node` 的 `registry-url: https://registry.npmjs.org` +
`npm config set registry https://registry.npmjs.org` 双保险（防止 runner 全局 `.npmrc`
把发布打到镜像源）。

### 6.2 版本策略

- pnpm 版本来自根 `package.json` 的 `packageManager: pnpm@11.11.0`，不手写；
- Node 版本沿用 `.node-version`（当前 22，满足 `>=22.12` 的最低要求）；工具链推荐
  Node 24 LTS，发布 workflow 亦可用 24（`extension-compat.json` 的 `toolchain.node` 记录
  minimum 22.12 / recommended 24）；
- `pnpm install --frozen-lockfile`：`pnpm-lock.yaml` 已包含 `@changesets/cli`，CI 不额外联网解析版本。

### 6.3 所需 secret / 权限

| 项 | 用途 | 说明 |
| --- | --- | --- |
| `secrets.NPM_TOKEN` | npm 发布 | `@lull-ext` scope 的 npm Automation token（发布权限）；只被 `packages-release.yml` 使用 |
| `GITHUB_TOKEN` | 无 | 本流水线不需要写 GitHub（release.yml 的 GitHub Release 是另一条线） |
| 仓库权限 | contents: read | 两个新工作流都只读仓库 |

> **staged release（npm 11.6+）**：账号只有安全密钥、没有 TOTP 验证器时，`npm publish` 会返回
> `202 Accepted`，registry 先建 `0.0.0-stage` 占位包，真正的版本要等维护者用 2FA 证明执行
> `npm stage approve <stage-id>` 后才上架。仓库提供批量审批脚本：
>
> ```bash
> pnpm release:approve-staged --dry-run        # 列出待审批的 staged 包（按发布顺序）
> pnpm release:approve-staged --otp 123456    # 用 TOTP 码逐个 approve，已完成的自动跳过
> pnpm release:approve-staged --interactive   # 只有安全密钥时：在真实终端里逐个走网页认证
> ```
>
> `--interactive` 要求 stdin 是 TTY；每个包由 npm 打印/打开 `auth/cli` 认证链接，安全密钥
> 确认后自动继续下一个。非交互环境下链接会被 npm 打码，所以必须在你自己的终端窗口里跑。
>
> 没有 TOTP 时，在交互终端里直接跑 `npm stage approve <stage-id>`，浏览器会给安全密钥
> 认证入口。

首次正式发布前需要人工在 GitHub 仓库 Settings → Secrets 配置 `NPM_TOKEN`，并确认 npm
账号对 `@lull-ext` scope 有发布权限。

> **2FA 注意**：npm 已要求发布必须带 2FA，并开始限制「Bypass 2FA」token 直接发布。
> 因此 `NPM_TOKEN` 若用于 CI 发布，应使用带 Bypass 2FA 的 Granular token（org `lull-ext`
> read+write、packages read+write），否则 `npm publish` 会返回 `E403`。
> 若账号的 2FA 只配置了**安全密钥（WebAuthn）**，它只能在 `npm login --auth-type=web` 的浏览器
> 授权页里使用；**CLI 发布只接受验证器 App 的 TOTP 码**（`--otp` / 交互提示），因此需要在
> npm 2FA 设置里同时启用 Authenticator app，或用下方的 Trusted Publishing 让 CI 免 token 发布。
> 长期方案是 npm **Trusted Publishing（OIDC）**：给 `packages-release.yml` 加
> `permissions: id-token: write`，在 npm 各包设置里登记该 workflow 为 trusted publisher，
> 之后 CI 无需任何 token 即可发布；这是首次发布后应补的一步。

### 6.4 YAML 校验方式

CI 本身会由 GitHub 解析工作流；本地额外用仓库 pnpm store 里的 `js-yaml`
（`@changesets/cli` 的传递依赖，未新增直接依赖）解析全部工作流：六个文件全部解析通过，
两个新工作流的 `jobs` 分别为 `[toolchain, pack-and-smoke]` 和 `[publish]`。

---

## 7. 本轮验证记录（2026-12-04）

| 命令 | 结果 |
| --- | --- |
| `pnpm install` | exit 0（新增 `@changesets/cli@3.1.0`，lockfile 更新） |
| `pnpm changeset:status` | exit 0（空 changeset 声明本轮无需发版） |
| `node scripts/release-pack.mjs` | exit 0，10 个单元、tarball 共 357.8 KiB、摘要全部复核通过（scope 改为 `@lull-ext` 后重新打包） |
| scope 统一为 `@lull-ext`（`lull` 组织名被占用） | 254 个文件 / 894 处引用批量替换；重建后 `compat:check`、全量 `vitest`（135 files / 954 passed, 1 skipped）、`typecheck`、`extensions:build/check`、三类示例摘要检查全部通过 |
| `node scripts/release-publish.mjs --tag next --apply` | **exit 1**：10 个单元全部 `E403`——npm 要求 2FA 或带 Bypass 2FA 的 granular token；registry 上没有任何包被写入（`@lull-ext/*` 仍为 404） |
| npm 账号已配置 `@lull-ext`（org owner `marcotin`）并完成 `npm login --auth-type=web` | `npm org ls lull-ext` → `owner`；`npm whoami` → `marcotin`；发布凭据可用，剩余阻塞只是 2FA **写入证明** |
| `npm publish`（web 认证后）| `game-adapter-canvas@0.1.0`、`game-adapter-phaser@0.1.0` 返回 `202 Accepted`，异步处理后已真实上架；`npm view` 的 `dist.integrity` 与 `artifacts/release/manifest.json` **逐字节一致** |
| `node scripts/approve-staged-publishes.mjs --dry-run` | 其余 8 个包处于 `staged`（占位包 `0.0.0-stage`），列出顺序 = `PUBLISH_ORDER`；待 TOTP 码逐个 `npm stage approve` |
| `npm publish` 全量（web 认证 + staged 审批） | **10/10 已上架**到 `@lull-ext`（`next` 渠道）：`canvas`/`phaser` 经 202 异步发布，其余 8 个经 `npm stage approve`；`npm view` 的 `dist.integrity` 与 `artifacts/release/manifest.json` 全部一致 |
| `npx --yes @lull-ext/create-extension@0.1.0`（真实公共 registry、仓库外临时目录） | exit 0：game/scene/widget 三类均 `ok:true installed:true verified:true`；独立 `npm run check` 全部 PASS；`package.json` 依赖是 registry 精确版本（`@lull-ext/{game,scene,widget}-sdk@…` + `@lull-ext/extension-tools@0.1.0`），无 `file:` |
| 公共 registry 工程 `npm run dev` 探活 | widget `GET /__lull__/ready` → 200 且 `kind=widget`；`/__lull__/preview` 200 且含「模拟宿主」；三类生产 `dist` grep `__lull__` / `127.0.0.1:5173` 均 0 命中 |
| `node scripts/sync-skill-mirror.mjs --check-installable --apply` + push | `Lull-Desktop/skills@6478738`：`MIRROR.json` + `skills/lull-ext-create/{SKILL.md,skill.json}`；`npx skills add Lull-Desktop/skills --skill lull-ext-create -y` 安装成功，`skills-lock.json` 记录来源 commit/hash，SKILL.md 文本与源仓库一致 |
| `node scripts/promote-latest.mjs --dry-run` | 8 个包 `latest` 仍指向 `0.0.0-stage`、2 个已是真实版本；待执行 `--interactive`（`dist-tag add` 同样是 2FA 写操作） |
| `node scripts/promote-latest.mjs --interactive` | 8 个包 `latest` 全部提升到真实版本；复核 10/10 `dist-tags.latest === manifest.version`，10/10 `dist.integrity` 与 manifest 一致 |
| `npx --yes @lull-ext/create-extension@latest . --type game\|scene\|widget --json`（真实公共 registry、仓库外） | 三类均 exit 0 / `ok:true installed:true verified:true`；独立 `npm run check` 全部 PASS；widget `/__lull__/ready` 200 且 `/__lull__/preview` 含「模拟宿主」；三类 `dist` 无 `__lull__`/`127.0.0.1:5173` |
| 独立 Agent 按**已安装的** `SKILL.md` 走全流程（新会话等价验收） | 通过：预检 → 创建（`schemaVersion:1, ok:true, installed/verified:true`，20 s，依赖全部解析到 npmjs）→ `npm run check` PASS（game，files=9/31.4 KB）→ dev server 127.0.0.1:5173，`/__lull__/ready` 1.1 s 就绪（`kind=game`）、`/__lull__/preview` 200 含「模拟宿主」/`/__lull__/mock/` → `npm run pack` 产出 `*.lull-game.zip`（14.6 KB）→ `AGENTS.md` 足以交接；**失败阶段/错误码：无** |
| 同一验收扩展到 scene / widget（三个独立 Agent） | 全部通过、无 `E_*`：scene check PASS（files=4/15.7 KB，`entry=scenes/<slug>/index.html`，catalog 恰好 1 个场景）、ready `kind=scene`（id 在 `manifest.scenes[0].id`）、pack `.zip`（7.4 KB，digest `644910c3…`，无 `.lull-integrity.json`）；widget check PASS（files=4/15.4 KB）、ready `kind=widget`（`manifest.id`）、pack `.lull-widget.zip`（7.0 KB，digest `cb103c25…`，files=5）；两者 preview 均 200 含「模拟宿主」，dev server 均停止且端口释放 |
| 上述验收暴露的文档偏差 | 已回填 SKILL.md：镜像 registry 先试后兜底 npmjs（并给子进程 `npm_config_registry`）、stderr 阶段前缀与 Windows 编码、展示名/包名精确规则、game 安装路径、headless 停止 dev server、`check`/`pack` 文件数差异（**scene 无 `.lull-integrity.json`，两边计数相同**）、`/__lull__/ready` 的 `manifest` 结构差异（widget/game `manifest.id` vs scene `manifest.scenes[0].id`）、并发环境先选空闲端口、PowerShell 5.1 退出码捕获写法、可忽略的 npm 11 `allow-scripts` 告警、显式确认类型后的免二次确认、SDK README 可能过期待以 `.d.ts` 为准 |
| 改 TS / CSS 后预览更新、重载后重新连上模拟宿主 | 实测两种入口：dev server 运行中向 game 工程 `authority/src/main.ts` 追加 `console.log("<tag>")`、向 widget 工程 `src/style.css` 追加带标记规则，同一模块/CSS URL 重新取回后都包含新内容（改动前不含），Vite 未重启即重新转换；重新请求 `/__lull__/preview` 仍 200 且含「模拟宿主」；探测结束均恢复源文件、停止 dev server、5173 释放 |
| CI Windows runner 首次运行（`pack-and-smoke`） | 暴露 `release-smoke` 的 game 模板构建失败：runner 的 `%TEMP%` 是 8.3 短名（`C:\Users\RUNNER~1\...`），Vite 多入口 HTML 构建报 `No matching HTML proxy module found`。用短路径 `TEMP` 在本地复现后修复：creator 把目标目录与 `--deps` 目录规范化为真实长路径（`fs.realpathSync.native`），`release-smoke` / `release-acceptance` 的临时根目录同样取长路径；修复后同一短路径模拟下 smoke game/scene/widget **3/3 PASS** |
| `node scripts/check-release-manifests.mjs` | exit 0（篡改 sha256 的副本 → exit 1，符合预期） |
| `node scripts/release-smoke.mjs --no-preview` | exit 0，game/scene/widget 全部 PASS（见 §4 表） |
| `node scripts/release-publish.mjs --dir artifacts/release --tag next` | exit 0，10 个单元均 `would-publish`（registry 上 @lull-ext/* 均为 E404） |
| `npx vitest run scripts/release-publish.test.mjs` | exit 0，6 个决策分支（skip-identical / conflict / allow-existing / error）通过 |
| `node scripts/sync-skill-mirror.mjs --target <temp> --apply` | exit 0，写入 1 个技能 + MIRROR.json；二次运行「无变更（幂等）」 |
| `node scripts/sync-skill-mirror.mjs --check-installable` | exit 1（按设计拒绝），指出缺失 `@lull-ext/create-extension@0.1.0` |
| YAML 解析（js-yaml） | 6 个工作流文件全部通过 |
| `node scripts/release-acceptance.mjs --no-preview` | exit 0：用本地 registry 跑**公开命令原样** `npx --yes --registry <local> @lull-ext/create-extension@latest . --type … --json`，game/scene/widget 3/3 经 registry 解析创建、独立 `check`/`pack` 通过（38.1s，247 个 registry 请求，`@lull-ext/*` 与 vite/typescript 分别由本地与上游代理提供） |
| `npx skills@latest add <repo> --skill lull-ext-create --copy -y` | exit 0：技能安装到 `.agents/skills/lull-ext-create`、`.claude/skills/lull-ext-create`，并写 `skills-lock.json`（本地路径代替尚未开放的 `Lull-Desktop/skills` 镜像） |
| 失败恢复路径 | 端口占用 → Vite 明确 `Port 5173 is already in use`（exit 1）；registry 不可达安装 → `E_INSTALL`，工程文件保留并给出原目录 `npm install` 恢复命令 |

manifest 摘要（前 16 位 sha256）：

| 发布单元 | 版本 | 大小 | sha256（前 16） |
| --- | --- | --- | --- |
| `@lull-ext/game-sdk` | 0.1.0 | 45.2 KiB | `bed8145c9ca88589` |
| `@lull-ext/scene-sdk` | 0.4.0 | 31.9 KiB | `d55e276484fe7285` |
| `@lull-ext/widget-sdk` | 0.3.1 | 31.3 KiB | `460bdeb539283e2d` |
| `@lull-ext/media-sdk` | 0.3.1 | 42.2 KiB | `83e4545b9e12bb6d` |
| `@lull-ext/game-adapter-canvas` | 0.1.0 | 9.2 KiB | `b2cd96602163cc0f` |
| `@lull-ext/game-adapter-phaser` | 0.1.0 | 9.7 KiB | `8e944881b23774e5` |
| `@lull-ext/game-adapter-pixi` | 0.1.0 | 9.8 KiB | `5e020bef00c7cbb1` |
| `@lull-ext/game-adapter-three` | 0.1.0 | 10.2 KiB | `1471c9e69d63d041` |
| `@lull-ext/extension-tools` | 0.1.0 | 104.3 KiB | `5d39c429c8b37dc8` |
| `@lull-ext/create-extension` | 0.1.0 | 64.0 KiB | `0deaa1aca82918ca` |

> 以上是 scope 改为 `@lull-ext` 后重新构建、打包的摘要（`artifacts/release/manifest.json`）。
> 包内 `package.json`/README/类型注释里的包名都变了，所以摘要与旧 scope 那批不可比。

---

## 8. 当前阻塞与上线清单

### 8.1 阻塞

| 阻塞项 | 证据 | 影响 |
| --- | --- | --- |
| 真实 Lull 桌面端的 GUI 安装验收 | 需要人工在已安装应用中逐类安装 ZIP 并检查显示/交互 | 非自动化项；ZIP 已由 `release-acceptance` 生成并通过宿主规则/摘要校验，Rust digest/install 测试 34 项通过 |
| Linux / macOS 本地创建验收 | 本机只有 Windows；`.github/workflows/extension-toolchain.yml` 的 `pack-and-smoke` 矩阵覆盖 ubuntu/macos/windows | 未在本机执行，需要把分支推上去跑一次 CI 矩阵 |
| 新 Agent 会话全流程验收 | 技能已公开可装（`Lull-Desktop/skills@6478738`），但从「装技能 → 新会话 → 空目录创建」的完整链路需要在新会话里由人执行 | 本会话无法自证新会话行为；组件级验收（公开安装、`@latest` 三类创建、预览、check）均已通过 |

> **发布侧已全部完成**：10/10 包在 `@lull-ext` 下 `latest`/`next` 都指向真实版本，`dist.integrity` 与 manifest 一致，真实公共 registry 的 `npx @lull-ext/create-extension@latest` 三类创建、独立 check、widget 预览全部通过。

### 8.2 上线顺序

1. 确认 npm 账号拥有 `lull-ext` 组织（scope `@lull-ext`）且 `npm whoami` 返回账号名；
   给账号启用 TOTP Authenticator app（只有安全密钥时 `npm publish` 会走 staged release）；
2. 在 GitHub 配置 `NPM_TOKEN` secret（发布权限的 Granular token，CI 用）；
3. 本地或 CI 先 dry-run：`node scripts/release-publish.mjs --dir artifacts/release --tag next`（无需凭据）；
4. `--apply` 发布到 `next`；若结果是 `202 Accepted`（staged），用
   `pnpm release:approve-staged --otp <code>` 逐个审批（`--dry-run` 先看列表；重复执行安全）；
   确认 10 个包 `npm view` 可见、integrity 与 manifest 一致；
5. 用真实 registry 跑一次「无 `--deps`」的创建 smoke：
   `npx --yes @lull-ext/create-extension@0.1.0 <tmp> --type widget --json`，
   再 `npm run check`；
6. 验收通过后把 `latest` 提升到本次版本：staged 审批只写 staging 时的 `next`，首次发布的
   `latest` 仍指向 `0.0.0-stage` 占位包，必须显式提升：
   `pnpm release:promote-latest --dry-run` → `pnpm release:promote-latest --interactive`
   （或 `--otp <code>`）；`dist-tag add` 也是写操作，2FA 账号每包需要一次证明；
7. 最后执行技能镜像同步（带 `--check-installable`，确认创建器可安装后才允许同步），
   推送 `Lull-Desktop/skills`；
8. 勾选 `packages-release.yml` 的 `dry_run=false` 走一次完整发布，验证 CI 链路。

---

## 9. 文件清单与实现约定

| 文件 | 作用 |
| --- | --- |
| `.changeset/config.json`、`.changeset/README.md`、`.changeset/release-pipeline.md` | changesets 配置、中文流程说明、本轮空 changeset |
| `scripts/release-lib.mjs` | 共用工具：发布单元发现、`PUBLISH_ORDER`、npm/node 调用、manifest 校验、表格 |
| `scripts/release-pack.mjs` | 一次构建 + `npm pack` + 摘要 manifest（支持 `--out/--only/--reuse/--check-manifests`） |
| `scripts/check-release-manifests.mjs` | 独立重算 manifest 的摘要/版本/顺序校验（支持 `--json`） |
| `scripts/release-smoke.mjs` | 仓库外三类工程 smoke + 可选 widget 预览探活 |
| `scripts/release-publish.mjs` | 顺序发布、skip-if-identical、冲突中止、部分失败继续；`decideUnit` 可单测 |
| `scripts/approve-staged-publishes.mjs` | npm staged release 批量审批（2FA 账号）：列出并逐个 `npm stage approve`，支持 `--otp` / `--interactive` / `--dry-run`；`orderStages` 可单测 |
| `scripts/promote-latest.mjs` | 把 `latest` dist-tag 提升到 manifest 版本（staged 审批只写 `next`，首次发布 `latest` 仍指向 `0.0.0-stage`），支持 `--otp` / `--interactive` / `--dry-run`；`planPromotions` 可单测 |
| `scripts/release-publish.test.mjs` | `decideUnit` 的 vitest 单元测试（6 个分支） |
| `scripts/sync-skill-mirror.mjs` | 技能镜像单向同步 + MIRROR.json + 可安装性门槛 |
| `scripts/release-registry.mjs` | 零依赖本地 npm registry（`@lull-ext/*` 本地托管 + 其余包代理上游），用于公开命令的原样验收 |
| `scripts/release-acceptance.mjs` | 本地 registry 上跑 `npx @lull-ext/create-extension@latest` 三类创建 + 独立 check/pack + 预览探活 |
| `scripts/release-registry.test.mjs` | registry 纯函数单测（元数据拼装、路径解析、版本比较） |
| `.github/workflows/extension-toolchain.yml` | 工具链 + 三平台打包/隔离 smoke |
| `.github/workflows/packages-release.yml` | 手动 npm 发布（默认 dry-run） |
| 根 `package.json` | 新增 changesets / release / mirror 脚本与 `@changesets/cli` devDependency |
| `pnpm-lock.yaml` | `pnpm install` 生成的 lockfile 更新 |

实现约定：

- **不改 `packages/**`**：流水线只消费现有构建脚本与 `@lull-ext/*` 包；`release-pack`
  直接调用 `tsc`，不依赖各包新增脚本；
- 所有脚本跨平台（Windows 的 `npm.cmd` 经 shell、`taskkill` 杀进程树；POSIX 用进程组），
  CI 在 Linux/macOS/Windows 都跑；
- 发布目录固定 `artifacts/release`（已被 `.gitignore` 忽略，不入库）；临时目录始终在系统
  临时目录、且在仓库外；
- 技能镜像只读仓库、只写 target；`MIRROR.json` 记录 sourceCommit，便于审计「镜像对应哪个提交」；
- 本文与 `scripts/release-lib.mjs` 的 `PUBLISH_ORDER`、`docs/extension-create-flow.md` 的
  发布单元表三者必须保持一致，改顺序时三处一起改。