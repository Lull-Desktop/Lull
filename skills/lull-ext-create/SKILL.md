---
name: lull-ext-create
description: "Creates a new local Lull extension development project from an empty directory: confirms exactly one type (game, scene, or widget), runs the non-interactive @lull-ext/create-extension CLI with --json, parses the result, handles argument/generation/install/verification failures without deleting anything, starts the Vite mock-host preview, and hands over to the generated AGENTS.md and installed SDK docs. Use when the user wants to create, set up, scaffold, or initialize a Lull extension project or environment; when they ask for a Lull plugin, tool window, wallpaper scene, ambient game, or content package project; or when an empty directory should become a Lull extension. Not for deploying or publishing, editing the Lull app (src/, src-tauri/), writing code in an existing project, or debugging the host."
license: GPL-3.0-or-later
compatibility: "Requires Node.js >= 22.12 (default 24 LTS), npm/npx on PATH, and network access to the npm registry (npm view @lull-ext/create-extension version). Works from any empty directory on Windows PowerShell, Linux, and macOS. No Lull checkout, Rust/Tauri, pnpm, or browser automation needed; the Lull desktop app is only required to install and test the packed ZIP. The creator writes only inside the chosen project directory."
metadata:
  version: "0.1.0"
  argument-hint: "create one Lull extension project (game | scene | widget) in this empty directory"
---

# Create a Lull extension project

This skill takes an **empty directory** to a running Lull extension project. It is the lightweight
entry point of the three-layer flow:

| Layer | Owns |
| --- | --- |
| this skill (`lull-ext-create`) | understanding the request, confirming one type, invoking the creator, handling failures, starting the preview, handing over |
| `@lull-ext/create-extension` | deterministic scaffold + `npm install` + `npm run check`, returning one JSON result |
| the generated project (`AGENTS.md`, `README.md`, installed SDKs) | project structure, host hard rules, commands, SDK API docs |

**Do not duplicate SDK API documentation here.** Once the project exists, the generated
`AGENTS.md` and the installed `node_modules/@lull-ext/*-sdk/README.md` + `*.d.ts` own every API
detail. This skill only creates and validates the project.

## When to use / when not to

Use it when the user wants to create, set up, scaffold, or initialize a **local development
project** for a Lull game, wallpaper scene, or tool widget — for example "make me a Lull
plugin project", "set up a wallpaper scene project here", "start a Lull game project".

Do not use it to deploy/publish an extension, to edit the installed Lull application
(`src/`, `src-tauri/`), to write extension code after the project already exists, or to debug
the host. A non-empty directory that already contains `widget.json`, `catalog.json`, or
`game.json` is an existing project: hand over to its `AGENTS.md` instead.

## Hard rules (never break these)

1. **Never delete or rewrite a non-empty directory.** Never use `rm -rf`, `Remove-Item
   -Recurse -Force`, or "clean the directory first" to get past a failure. If the directory is
   not empty, stop and talk to the user.
2. **Never hand-write the scaffold and never copy templates from the Lull repo.** The
   `@lull-ext/create-extension` CLI is the only supported entry point. No manual `widget.json`,
   `catalog.json`, `game.json`, `vite.config.ts`, or `package.json`.
3. **Never vendor SDKs or use a Lull SDK cache.** Dependencies come from the npm registry at
   the exact versions the generated `package.json` pins. (`npx`'s own package cache is normal
   and fine.)
4. **Do not touch the Lull application** (`src/`, `src-tauri/`) from this skill. Only the
   chosen project directory is written, and only by the creator.
5. **One project = one type.** Never create a second project for the same request. A game's
   controller windows ship **inside the game package** under `controllers/<id>/`; they are not
   a separate widget project. Do not mix game/scene/widget artefacts.
6. **Do not guess.** Type, project name/id, and port are either confirmed with the user or
   reported from a tool result. A wrong type or id is not "fixed" by regenerating.
7. **Stay generic.** This works from any empty directory on Windows PowerShell, Linux, and
   macOS. Do not assume a Lull checkout, a specific shell, or global commands.
8. **Never declare success before the preview checks pass.** A project with `ok: true` is not a
   finished handover: the readiness endpoint and the mock-host preview page must both be
   verified, or the failure must be reported with the project state.

## Workflow

### 1. Preflight — confirm the target and the environment (writes nothing)

Confirm you are in the directory the user means (if the target is ambiguous, ask before doing
anything), then check the directory state:

```powershell
# Windows PowerShell
Get-Location
Get-ChildItem -Force
node -v
npm -v
npm view @lull-ext/create-extension version
```

```bash
# Linux / macOS
pwd
ls -A
node -v
npm -v
npm view @lull-ext/create-extension version
```

The directory must be **effectively empty**: empty, or containing only `.git`, `.gitignore`, or
`.DS_Store` (the creator accepts exactly these). Decide before invoking:

| Directory state | Action |
| --- | --- |
| Empty, or only `.git` / `.gitignore` / `.DS_Store` | continue |
| Non-empty and contains `widget.json`, `catalog.json`, or `game.json` | STOP. This is an existing project (the creator will answer `E_EXISTS`): read its `AGENTS.md` and hand over. Never overwrite or delete it. |
| Non-empty, not a Lull project | STOP and tell the user it is not empty. Do not delete their files. Offer a new empty directory. |

Environment gate:

- `node -v` must report **>= 22.12** (default target: 24 LTS). An older Node is an environment
  failure — report the required version; do not try to install Node yourself.
- `npm -v` must succeed (`npx` ships with npm).
- `npm view @lull-ext/create-extension version` must return a version. `E404` means the public
  package/mirror is not published yet: report it and stop — do not hand-write the scaffold.
  `ENOTFOUND` / `ETIMEDOUT` / proxy errors mean the registry is unreachable: report the
  configured registry (`npm config get registry`) and the network/proxy problem.
- **Registry mirror first, then public npm.** `@lull-ext/*` is published on
  `https://registry.npmjs.org`; some mirrors/proxies already proxy it, so try the configured
  registry first. If `npm config get registry` points at a mirror (npmmirror, Verdaccio, a
  corporate proxy) and `npm view` returns `E404`, retry once against the public registry before
  declaring failure: `npm view @lull-ext/create-extension version --registry https://registry.npmjs.org`.
  Only a public-registry `E404` means the package is genuinely unpublished. When the mirror is
  the obstacle, run the whole flow against npmjs — add `--registry=https://registry.npmjs.org`
  to `npx` and export `npm_config_registry=https://registry.npmjs.org` for the creator's child
  `npm install` (the `--registry` flag on `npx` is not inherited by that install).

If the intended target does not exist yet, confirm its absolute path with the user, create the
empty directory yourself, and run the creator inside it. The creator scaffolds **inside** the
directory passed as its first argument (`.` in the command below); never point it at a parent
directory, the user's home, or an existing project. Never
redirect the creator's stdout/stderr into the target directory (for example
`... > result.json`): the redirect creates a file and makes the directory non-empty, so the
creator rejects it. Keep logs in the agent's capture or in a temp file **outside** the target.

### 2. Confirm exactly one type (mandatory, once)

Present exactly these three options to the user, with one-line descriptions and the default SDK,
and ask them to pick **one**:

| Option | `--type` | What it is | Default SDK |
| --- | --- | --- | --- |
| **Game** | `game` | A desktop ambient game package: authority logic, replica renderer, and controller windows in one package. | `@lull-ext/game-sdk` |
| **Scene** | `scene` | A wallpaper scene content package with user-tunable parameters, shipped as one scene. | `@lull-ext/scene-sdk` |
| **Widget** | `widget` | A small sandboxed tool window (timer, player, counter...) drawn inside a host window. | `@lull-ext/widget-sdk` |

Even if the user's prompt already names a type, **still confirm once**: echo the type back
("You asked for a widget — confirm this project is a widget with `@lull-ext/widget-sdk`?") and
wait for the answer. If the user is unsure, explain the difference above; do not choose for
them. If they describe a game that also needs a control panel, explain that the controller is
part of the game package, not a separate widget project. Exception: when the type has already
been confirmed explicitly in this conversation (including a confirmation supplied by the harness
or by the user's instruction for a non-interactive run), treat that as the confirmation and do
not ask again.

### 3. Derive the project name and extension id, and state the rule

The creator derives the package name, extension id, and (for scenes) the scene slug from the
**directory basename** (lowercased, every character outside `[a-z0-9._-]` replaced by `-`,
leading/trailing `-` trimmed). Predict them, say them to the user in one sentence, and never
proceed with an invalid id.

| Value | Rule |
| --- | --- |
| Widget id | `^[a-z][a-z0-9-]{1,31}$` — 2–32 chars, starts with a lowercase letter, only lowercase letters/digits/hyphens. Must equal the install directory name. | Check the directory basename length first: a long project name easily exceeds 32 chars, and the creator answers `E_ARGS` + `suggestedId` for that. |
| Scene / game id | `^[a-z0-9][a-z0-9._-]{2,63}$` — 3–64 chars, starts with a lowercase letter or digit, only lowercase letters/digits/dots/underscores/hyphens. |
| Scene slug | The last segment of the id split on `.` and `-`, sanitized to `^[a-z0-9-]+$`, falling back to `scene` (`demo.garden` -> `garden`). This is the single folder under `scenes/` (`scenes/<slug>/index.html`); the install digest covers **only** this folder, so do not nest the scene deeper or move assets out of it. |
| Display name / package name | Display name = the id split on `.`, `-` and `_`, empty segments dropped, each segment's first character uppercased, joined with one space: `demo.garden` -> "Demo Garden", `lull-skill-e2e-067dfb38` -> "Lull Skill E2e 067dfb38" (digits stay, `e2e` -> `E2e`). Package name = `lull-<type>-<slug>`, where slug = the id up to its first `.` (the whole id when there is no dot), lowercased, characters outside `[a-z0-9-]` replaced by `-`, repeated/trailing `-` trimmed: `demo.garden` game -> `lull-game-demo`, `my-tool` widget -> `lull-widget-my-tool`. |

If the directory name cannot produce a valid id (starts with a digit for a widget, contains
characters outside the set above, is too short/long, etc.), propose a corrected id instead of
invoking the creator with the invalid one. The CLI itself exits `2` with `E_ARGS` and returns a
top-level `suggestedId` for exactly this case; show that id to the user, get agreement, and
re-invoke once with `--id <suggestedId>` (the CLI supports `--id`). Renaming the still-empty
directory to the corrected name is an equivalent alternative. Never run the creator twice
concurrently, and never leave a half-created project behind on purpose.

### 4. Invoke the creator (non-interactive, exactly this command)

Run inside the confirmed empty directory:

```bash
npx --yes @lull-ext/create-extension@latest . --type game --json
```

Swap `game` for the confirmed `scene` or `widget`. **`--type` is mandatory in `--json` mode**;
without it the CLI exits `2` with `E_ARGS`. Do not add interactive flags (`-y`, `--force`,
`--interactive`, etc.). Only add flags the contract defines and only when the situation calls
for them: `--id <corrected-id>` after an agreed id correction (step 3), `--name "<display
name>"` only if the user explicitly asks for a different display name (it must not contain
control characters, `"`, `\`, `<`, or `>`; the creator rejects those with `E_ARGS` and a
`suggestedName`). Never pass
`--no-install`, `--no-verify` (the normal flow must install and verify), or `--deps`
(local pre-publish smoke only). In `--json` mode, **stdout is a single JSON object with no
logs** and progress/child output goes to stderr. Capture stdout and stderr separately. Stderr is
stage-prefixed: `[create] `, `[install] `, `[verify] ` for the creator's own phases and `[npm] `
for the child npm output. On some legacy Windows console setups the child's stderr can arrive in
the console code page (GBK/936) and a UTF-8 reader sees mojibake; modern Node/npm emit UTF-8.
Either way decide success from the exit code plus the stdout JSON, and quote stderr only as-is.

- Give it a generous timeout (dependency installation can take several minutes). If the
  environment supports background jobs, run it as one job and wait for it; do not run two
  creators at once.
- If the CLI unexpectedly asks a question, stop: that means a wrong/older CLI, not an
  invitation to type answers.
- Record the exit code and the stderr tail; they are needed for the failure matrix. On Windows
  PowerShell 5.1 `Start-Process ... -PassThru` does not expose `ExitCode`: run the CLI through
  `cmd /c "npx ... --json"` in a captured stream and read `$LASTEXITCODE`, or run it as a job and
  inspect the job output.
- Ignore these non-fatal stderr lines, they are environment noise, not install failures: npm 11
  `allow-scripts ... not yet covered ... esbuild ... postinstall`, and
  `npm warn Unknown project config ...` coming from the user's `.npmrc`.

### 5. Parse the result and report it

Parse stdout as one JSON object (strip surrounding whitespace; if it is not valid JSON, do not
guess — report the raw exit code, stdout, and stderr tail, then stop). Check, in order:

1. `schemaVersion` — expect `1`. If it is a different version, report it and stop; the field
   layout may differ.
2. `ok` — a boolean.
3. On success report: `directory`, `type`, `id`, `sdkVersion`, `installed`, `verified`, and
   `nextCommands`. Also useful: `name`, `projectName`, `templateVersion`, `toolsVersion`.
   `nextCommands` is an array of `{command, args, cwd}` objects (dev / typecheck / check /
   pack); use them **verbatim** and run each in its given `cwd` — do not rewrite or reorder
   them.
4. `installed` and `verified` should be `true`. If either is `false` while `ok` is `true` (a
   skipped install/verify, for example), the project exists but is not at a green baseline:
   treat it with the `E_INSTALL` / `E_VERIFY` remedy below (keep the project, run the missing
   command, report).

Failure JSON has the shape
`{schemaVersion, ok: false, command: "create", error: {code, stage, message, recoverCommands},
...top-level extras}`. `error.stage` names the failing phase (`args`, `env`, `dir`, `deps`,
`generate`, `install`, `verify`). Read `error.code` and `error.stage`, act by code, and run
`error.recoverCommands` **verbatim** (each `{command, args, cwd}`) where present; these are the
supported retries, not interactive prompts.

| `error.code` (exit) | What happened / extras | What to do |
| --- | --- | --- |
| `E_ARGS` (2, `args`) | Invalid arguments, id, or display name. A top-level `suggestedId` and/or `suggestedName` may be present. | Read the message and the suggestion (`suggestedId` for `--id`, `suggestedName` for `--name`), show the correction to the user, then re-invoke once with `--id <suggestedId>` / `--name "<suggestedName>"` in the same still-empty directory. Never pass the invalid value again. |
| `E_DIR_NOT_EMPTY` (1, `dir`) | The target is not effectively empty. Top-level `directory`; `recoverCommands` suggests a sibling `<name>-extension` directory. | **Do not delete anything.** Choose another empty directory (or one containing only `.git` / `.gitignore` / `.DS_Store`). Confirm the sibling path with the user before using the suggested command. |
| `E_EXISTS` (1, `dir`) | A Lull project already exists at the target. Top-level `directory` + `manifest`. | **Never overwrite or recreate it.** Read the existing project's `AGENTS.md` and hand over. `recoverCommands` point at reading that file. |
| `E_ENV` (1, `env`) | Node/npm/environment unusable. Exposes `environment.node` / `environment.npm` as `{required, actual}`. | Report the exact required vs actual values (Node >= 22.12, npm, registry reachability). Fix or escalate; retry once the environment is fixed. Do not install toolchains by hand. |
| `E_GENERATE` (1, `generate`) | Template generation failed. | Report `error.stage` + message and stop. Do not hand-write the scaffold and do not "repair" partial files by deleting them. |
| `E_INSTALL` (1, `install`) | Scaffold generated but `npm install` failed. Top-level `directory`, `installed: false`; `recoverCommands` contains `npm install` with its `cwd`. | **Keep the generated project.** Run `recoverCommands` verbatim in the same directory. Retry after fixing registry/proxy issues. Never delete and recreate. |
| `E_VERIFY` (1, `verify`) | `npm run check` failed after install. Top-level `directory`, `installed: true`, `verified: false`; `recoverCommands` contains `npm run check` with its `cwd`. | **Keep the generated project.** Run `recoverCommands` verbatim in the same directory, show the full failing output, and stop if it still fails. Never delete and recreate. |
| Network / package-download failures (proxy errors, registry timeouts; may surface at the `deps` or `install` stage) | Registry or proxy could not serve a dependency. | Report the registry (`npm config get registry`), proxy/network state, and the failing package; keep any generated project and retry once it is reachable. |
| Any unknown code | Undocumented failure. | Report `error.code`, `error.stage`, `error.message`, exit code, and the stderr tail; stop. Do not invent a recovery that deletes files. |

### 6. Start the preview in the background (never block the session)

From the project directory, start the Vite dev server as a **background process/job** and keep
its output captured (log file outside the project, or the harness job output). Never run
`npm run dev` in the foreground.

The Vite plugin binds `127.0.0.1:5173` with `strictPort: true` and auto-opens
`/__lull__/preview`. Wait for readiness by polling the readiness endpoint for up to ~30 s:

```powershell
# Windows PowerShell
Invoke-RestMethod http://127.0.0.1:5173/__lull__/ready
```

```bash
# Linux / macOS
curl -fsS http://127.0.0.1:5173/__lull__/ready
```

Retry about every 500 ms until the JSON has `ok: true` and a `kind` matching the chosen type
(`preview` and `manifest` are also present). `manifest` is the raw package manifest, so the
extension id lives at `manifest.id` for widget/game and at `manifest.scenes[0].id` for scene —
do not assume a single uniform path. Then verify the preview page itself:

```bash
curl -fsS http://127.0.0.1:5173/__lull__/preview
```

It must return HTTP 200 HTML for the mock host (it references `/__lull__/mock/`), not a 404 or a
Vite error page. Open that URL for the user. The plugin tries to auto-open a browser; in a
headless environment that open can fail harmlessly — verify over HTTP instead of treating it as
a dev-server failure.

Port handling:

- If port 5173 is occupied, `strictPort` makes the dev server fail with a clear error. That is
  expected, not something to hide. Either tell the user how to free the port (Windows:
  `netstat -ano | findstr :5173`, then stop the owning process only after the user confirms;
  Linux/macOS: `lsof -nP -iTCP:5173 -sTCP:LISTEN`, then `kill <pid>` — only if it is theirs),
  or retry on another port with `npm run dev -- --port <n>` and use that same port in both
  readiness/preview URLs. Never silently fall back to a different port.
- On timeout: show the captured dev-server log tail (last ~20–30 lines) and the retry command
  (`npm run dev`). If `node_modules` is missing, run `npm install` first.
- In parallel-agent/CI runs, check the port **before** starting; if it is already taken, pick a
  free port up front (`npm run dev -- --port <n>`) and use it in every URL instead of waiting
  for the `strictPort` failure and retrying. Record the dev-server PID or job id when starting
  so the exact process tree can be stopped later.

Leave the dev server running after handover so the user can look at the preview. Do not kill it
until the user is done; report how to stop it. In a headless/CI verification where nobody will
watch the preview, record the dev-server PID (or job id) when starting it and stop the whole
process tree after the HTTP checks — Windows `taskkill /PID <pid> /T /F`, Linux/macOS
`kill -- -<pgid>` or the harness job cancel — then confirm the port is free. Never leave an
orphan Vite process behind.

### 7. Report exactly this

```
Project directory: <absolute path>
Type:              game | scene | widget
Extension id:      <id>
Project name:      <name> (package: <projectName>)
SDK:               @lull-ext/<type>-sdk <sdkVersion>
Preview:           http://127.0.0.1:5173/__lull__/preview  (or the confirmed <port>)
Stop preview:      Ctrl+C in the dev-server terminal / stop the background job
Restart:           cd <directory> && npm run dev
Typecheck:         npm run typecheck
Build:             npm run build
Verify:            npm run check
Package:           npm run pack  ->  artifacts/<id>-<version><suffix>
Install in Lull:   Settings -> Extensions -> Install from file   (widget / scene)
                   Settings -> Games -> Install from file        (game)
```

For `Package`, use the suffix of the confirmed type:

| Type | Artefact |
| --- | --- |
| widget | `artifacts/<id>-<version>.lull-widget.zip` |
| scene | `artifacts/<id>-<version>.zip` |
| game | `artifacts/<id>-<version>.lull-game.zip` |

`npm run pack` reports one more file than `npm run check` for **widget and game**: the ZIP adds
`.lull-integrity.json` next to the `dist/` contents, so `files=N` from `check` and `files=N+1`
from `pack` are the same package. **Scene packages keep the digest inside `catalog.json` and have
no `.lull-integrity.json`**, so there `check` and `pack` report the same count. Quote the tool
output as-is: `check` prints `kind / summary files bytes id name version license entry`, and
`pack` prints `kind / id / version / digest / files / output`.
Install the ZIP through **Lull Settings -> Extensions -> Install from file**; game
packages are installed from **Settings -> Games -> Install from file** (the generated `AGENTS.md`
names the exact section). Both use the same ZIP flow.
Also state plainly: **the preview is a browser mock host** — it simulates the extension
capabilities for this preview only. There is no real media engine, host filesystem, Tauri IPC,
multi-monitor composition, or wallpaper rendering; those need a real Lull install. The mock
host and preview pages exist only in the dev server and never enter the built package.

### 8. Hand over to the generated project

Read the generated `AGENTS.md` (and `README.md`) fully. Then tell the user:

- From now on, development follows **the project's own `AGENTS.md`**: file map, commands, hard
  host rules, preview/verify workflow, and release checks.
- SDK API documentation is installed with the project:
  `node_modules/@lull-ext/<type>-sdk/README.md` and the `.d.ts` files under
  `node_modules/@lull-ext/<type>-sdk/dist/`. Read those instead of relying on this skill, and
  check they exist before pointing the user at them (the `.d.ts` are authoritative; a README
  written before the npm release may still say "not published yet").
- The template already passes `npm run check`; keep that baseline green and do not hand-edit
  `dist/` or integrity files.
- `npm run check` must exit 0 and `npm run pack` produces the ZIP before installing into Lull.

Do not restate SDK API details, capability tables, or protocol documentation in this global
skill — that content lives in the project and in the packages.

## Troubleshooting

| Symptom | Check first |
| --- | --- |
| `npx` cannot find `@lull-ext/create-extension` | `npm view @lull-ext/create-extension version`; registry/proxy (`npm config get registry`). If it is a mirror, retry against `--registry https://registry.npmjs.org` and export `npm_config_registry` for the child install; only a public-registry E404 means unpublished. Report it, never scaffold by hand. |
| Creator says the directory is not empty | Did you redirect stdout/stderr into it, or is it a real existing project? If a manifest is present, hand over to `AGENTS.md`; otherwise pick a new empty directory. |
| Creator fails during install | Keep the project, `cd` in, retry `npm install` (`E_INSTALL`), then `npm run check`. Report if it persists. |
| Preview page 404 / blank | `node_modules` installed? dev server output? readiness endpoint (`/__lull__/ready`) first, then `/__lull__/preview`. |
| Port 5173 in use | strictPort error is expected; free the port or `npm run dev -- --port <n>`, then use that port everywhere. |
| Node version error | Node >= 22.12 (default 24 LTS). Report it; do not patch package versions to work around it. |

## Installing this skill

The skill is published in the mirror repository `Lull-Desktop/skills`:

```bash
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g
```

In a non-interactive environment (an agent session or CI, where stdin is not a TTY) `-g` asks
which agents to install to and aborts. Pass the agents explicitly and confirm:

```bash
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g --agent claude-code -y
# every detected agent:
npx skills@latest add Lull-Desktop/skills --skill lull-ext-create -g --agent '*' -y
```

- `--skill lull-ext-create` selects **only this skill** from the repository. Without it the
  `skills` CLI may offer every skill in the repo; install only what you need.
- `-g` installs at **user level** (each agent's user skills directory, e.g.
  `~/.claude/skills/lull-ext-create`), so every project session can use it. Drop `-g` to
  install at project level instead (`.agents/skills/lull-ext-create` for Cursor/Codex and
  friends, `.claude/skills/lull-ext-create` for Claude Code).
- `npx skills` installs **nothing else**: it only downloads and copies the skill directory. It
  does not install the creator CLI, npm dependencies, or the Lull app; at run time the skill
  invokes the creator through `npx`.

If the `skills` CLI is unavailable, copy the directory by hand — equivalent, because the spec only
requires a directory containing `SKILL.md` in a location the agent scans:

```bash
mkdir -p .agents/skills && cp -r skills/lull-ext-create .agents/skills/lull-ext-create
# or user level:
mkdir -p ~/.claude/skills && cp -r skills/lull-ext-create ~/.claude/skills/lull-ext-create
```

On Windows, use `Copy-Item -Recurse` instead of `cp -r`. **Start a new Agent session after
installing**: skills are discovered at session start, so the running session will not see the
new skill until it restarts.

## Self-check before declaring success

- [ ] Preflight ran, and no file was written before the creator was invoked.
- [ ] The directory was empty; no existing project was overwritten or deleted.
- [ ] Exactly one type was confirmed with the user (even if the prompt named one).
- [ ] The derived id and scene slug were stated, and are valid for the chosen type.
- [ ] The creator ran non-interactively with `--json`; `ok: true`, `schemaVersion: 1`.
- [ ] `directory`, `type`, `id`, `sdkVersion`, `installed = true`, `verified = true` reported.
- [ ] The dev server runs in the background; `/__lull__/ready` returned `ok: true` with the
      right `kind`, and `/__lull__/preview` returned the mock-host page.
- [ ] The final report includes the preview URL, stop/restart, build/check/pack commands, the
      correct ZIP suffix, install path, and the mock-host limitation.
- [ ] The generated `AGENTS.md` was read and the user was pointed to it and to the installed
      SDK docs; no SDK API details were duplicated here.

## File map

```text
lull-ext-create/
  SKILL.md      # this file: triggers, workflow, failure matrix, report and handover
  skill.json    # sidecar metadata: targets, requirements, install commands, produced artefacts
```