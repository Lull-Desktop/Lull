# Skill

Skill packages for AI agents (and developers who prefer the command line). Extension work is split across two skills by lifecycle stage: one creates a **new** standalone project, the other develops, validates and packs inside an **existing** extension directory. Each is a self-contained directory with one `SKILL.md` (triggers + workflow + standard references) plus an optional CLI, templates and reference docs.

| Skill | Source | Stage | Install |
| --- | --- | --- | --- |
| `lull-ext-create` | [`skills/lull-ext-create`](../skills/lull-ext-create) | **Entry point for new projects** — confirms one type (`game` / `scene` / `widget`), runs `@lull-ext/create-extension`, starts the Vite mock-host preview, hands over to the generated `AGENTS.md`. | `npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g` |
| `lull-extension` | [`Skill/lull-extension`](./lull-extension) | **Maintained for in-place workflows** — SDK build, `new` / `vendor` / `validate` / `pack` inside an existing extension directory, offline validation, zero-build widget / scene / scene-static templates. | `npx skills add Lull-Desktop/Lull --skill lull-extension -y` |

```text
Skill/
`-- lull-extension/          # develop / validate / pack INSIDE an existing extension directory
    |-- SKILL.md             # what the AI reads
    |-- README.md            # for humans: install (generic skills CLI), commands, config, limits
    |-- skill.json           # skill metadata
    |-- package.json         # npm package (bin: lull-ext)
    |-- bin/  lib/           # CLI implementation (no third-party dependencies)
    |-- references/          # extension standard, SDK reference, design playbook, troubleshooting
    |-- templates/           # widget / scene / scene-static templates
    `-- scripts/self-test.mjs

skills/
`-- lull-ext-create/         # create a NEW Vite + TypeScript project (game / scene / widget)
    |-- SKILL.md             # creation workflow: type confirmation, CLI call, preview, handover
    `-- skill.json           # sidecar metadata: targets, requirements, install commands, artefacts
```

## New project: `lull-ext-create`

`lull-ext-create` is the entry point when the user wants to start an extension **from an empty directory**. It is deliberately thin: it confirms exactly one type (game / scene / widget), invokes the non-interactive creator CLI, parses the single JSON result, starts the Vite dev server with the mock host, verifies readiness, and hands over to the generated project — it does not duplicate the scaffold or the SDK API reference. The generated project (Vite + TypeScript) owns everything after creation: `AGENTS.md`, `npm run dev` / `typecheck` / `build` / `check` / `pack`, and the installed SDK docs under `node_modules/@lull-ext/<type>-sdk/`.

```bash
# install the creation skill (user level)
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g

# non-interactive / agent or CI: name the agents, otherwise -g prompts and aborts
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g --agent claude-code -y
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g --agent '*' -y

# or run the creator CLI directly in an empty directory
npx --yes @lull-ext/create-extension@latest . --type game --json   # swap game for scene / widget
```

The mirror repo is published (`Lull-Desktop/skills`). If the `skills` CLI is unavailable, copy `skills/lull-ext-create` into the agent's skill directory by hand (`.agents/skills/` for Cursor/Codex, `.claude/skills/` for Claude Code); the spec only requires a directory containing `SKILL.md`. The creator requires Node >= 22.12 and npm/npx, installs dependencies from the registry, and refuses a non-empty directory — it never deletes an existing project.

## In-place development: `lull-extension` (maintained)

`lull-extension` remains fully supported for development **inside an existing extension directory**: writing widget / scene content, compiling the SDK, keeping `vendor/` in sync, recomputing digests, offline validation, and packing installable zips. It also ships the zero-build templates (`new widget`, `new scene`, `new scene --static`) that need no Vite or TypeScript. New standalone projects should start with `lull-ext-create`; this skill is what you reach for once a project exists (or when you need its validator, standard references and packaging).

## 30-second start (`lull-extension`)

```bash
# 1) Install the skill (generic Agent Skills standard, several agents at once)
npx skills add Lull-Desktop/Lull --skill lull-extension -y
npx skills add Lull-Desktop/Lull --skill lull-extension --all -g -y   # every agent + user-level
npx skills add ./ --skill lull-extension --copy -y                    # from a local clone

# 2) Compile the SDK (easiest inside the Lull repo; elsewhere drop --from to use remote main)
node .agents/skills/lull-extension/bin/lull-ext.mjs sdk build --from .

# 3) Scaffold a tool extension
node .agents/skills/lull-extension/bin/lull-ext.mjs new widget ./my-tool --id my-tool --name "My tool"
node .agents/skills/lull-extension/bin/lull-ext.mjs validate ./my-tool --strict
node .agents/skills/lull-extension/bin/lull-ext.mjs pack ./my-tool --out ./artifacts
```

After installing, the skill lives in `.claude/skills/lull-extension/` (Claude Code) or `.agents/skills/lull-extension/` (Cursor / Codex / OpenCode and others share it). Then just say "create a new wallpaper scene with lull-extension" in the conversation to trigger it.

## Installing the skills for multiple agents

Both skills follow the [Agent Skills spec](https://agentskills.io/specification) (`name` / `description` frontmatter, `name` matches the directory) and are installed with the generic `skills` CLI; neither ships an installer of its own.

`lull-extension` is discovered directly from this repo:

```bash
npx skills add Lull-Desktop/Lull --list                             # should list lull-extension
npx skills add Lull-Desktop/Lull --skill lull-extension -y          # project-level (default)
npx skills add Lull-Desktop/Lull --skill lull-extension --all -g -y # every agent + user-level
npx skills add Lull-Desktop/Lull --skill lull-extension --copy -y \
  -a claude-code -a cursor -a codex
npx skills add ./ --skill lull-extension --copy -y                  # from a local clone
```

`lull-ext-create` is published through the skills mirror repo (install it from `Lull-Desktop/skills`; see the command above), or copied from `skills/lull-ext-create` until the mirror is live.

| Agent | Project-level | User-level (`-g`) |
| --- | --- | --- |
| Claude Code | `.claude/skills/<skill>/` | `~/.claude/skills/<skill>/` |
| Cursor / Codex / OpenCode / Copilot / Cline / Roo / Gemini CLI | `.agents/skills/<skill>/` | `skills/` under that agent's home |

The whole skill directory is copied (`lib/` `templates/` `references/` `bin/` included); call `lull-extension` with `node <skill dir>/bin/lull-ext.mjs --help`. On Windows the CLI degrades from symlinks to copies automatically - pass `--copy` to be explicit. Update with `npx skills update` / `npx skills check`.

Maintenance constraint: the `SKILL.md` frontmatter may only contain `name` / `description` / `license` / `compatibility` / `metadata` / `allowed-tools`. Put custom fields (version, argument-hint, ...) inside `metadata`, otherwise strict cross-agent validators reject the skill. After editing, run:

```bash
npx --yes skills-ref validate ./Skill/lull-extension
npx --yes skills-ref validate ./skills/lull-ext-create
npx --yes skills@1.7.4 add . --list
```

## Source of truth

The standards inside the skills are not a parallel definition; they are the executable version of:

| Content | Source of truth |
| --- | --- |
| creation flow, three-layer ownership, CLI JSON contract | `docs/extension-create-flow.md` |
| manifest / hostApi / SDK / toolchain version matrix | `extension-compat.json` |
| widget manifest hard rules | `src-tauri/src/widget_package/manifest.rs` |
| content package (scene) hard rules | `src-tauri/src/content_package/manifest.rs` |
| game package hard rules | `src-tauri/src/game_package/manifest.rs` |
| scene field-level schema | `src/sdk/scene/manifest.ts`, `content/schema/scene.schema.json` |
| artefact and sandbox contract | `docs/widget-sdk.md`, `docs/scene-sdk.md`, `docs/game-sdk.md` |
| generated project commands and rules | `packages/create-extension/templates/*/AGENTS.md` |
| SDK API | `packages/*/README.md`, `packages/*/src/protocol.ts` |
| digest algorithm | `scripts/content-digest.mjs` |

When any of those change, update `references/*.md` and `lib/validate.mjs`, then run
`node Skill/lull-extension/scripts/self-test.mjs` (it asserts the digest algorithm, the example
packages shipped in the repo, the template chain and the validator's error detection). For the
creation flow, `pnpm compat:check` keeps version constants aligned and
`pnpm create:check` type-checks the creator.

## Publishing to npm (maintainers)

The legacy CLI is still published as its own package:

```bash
cd Skill/lull-extension
npm pack                 # produces lull-extension-skill-0.1.0.tgz (useful as a release asset)
npm publish              # needs an npm account and rights to the lull-extension-skill name
```

`package.json` `files` already includes `bin` / `lib` / `templates` / `references` / `SKILL.md`,
and `private` is unset, so it publishes as is. If the name is taken, rename it and update the
`npx` examples in `README.md`, `SKILL.md` and this file.

`lull-ext-create` is not published as a skill package: its CLI dependency `@lull-ext/create-extension` ships from `packages/create-extension` (see `pnpm sdk:pack` / npm publishing for `@lull-ext/*`), while the skill directory itself is distributed through the `Lull-Desktop/skills` mirror repo.
