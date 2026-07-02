# graph-auto

Codex workspace helper for keeping `codegraph` and `graphify` updated.

## Quick Start

```sh
npm install -g codex-graph-auto
graph-auto setup
```

Run `graph-auto setup` inside a git workspace root. It installs Codex hooks,
enables the workspace, creates `.graphifyignore`, initializes missing graph
outputs, and installs git `post-commit` / `post-checkout` hooks.

## Trigger Model

- `graph-auto setup` / `graph-auto init`: initialize missing graph outputs.
- Codex `PostToolUse`: mark dirty after Codex edits.
- Optional Watchman trigger: mark dirty after non-Codex file changes.
- Git `post-commit` / `post-checkout`: run `codegraph sync .` and `graphify . --update`.

Codex `SessionStart`, `Stop`, and `PreCompact` do not run graph work.

## Options

```sh
graph-auto setup --no-git-hooks
graph-auto setup --no-watch
graph-auto setup --subprojects
graph-auto setup --all-subprojects
graph-auto init
graph-auto configure
graph-auto status
graph-auto git-hooks status
graph-auto watch status
```

## Subprojects

For a parent directory with multiple nested projects, run:

```sh
graph-auto setup --subprojects
```

It detects common project markers, lets you choose `a` all, `n` none, or
numbered ranges like `1,3-5`, then runs setup in the selected subprojects.

For scripts or CI, use:

```sh
graph-auto setup --all-subprojects
```

Subproject git hooks share one `.git/graph-auto-workspaces` registry, so one
parent git hook can update every selected workspace.

## Graphify API Setup

`graph-auto setup` starts the provider wizard when no graphify API key is saved.
You can also run it directly:

```sh
graph-auto configure
```

Choose `DeepSeek`, `OpenAI / OpenAI-compatible`, `Gemini`, `Anthropic`, `Kimi`,
or `Custom OpenAI-compatible`. For a local router, choose option `6` and fill
`OPENAI_BASE_URL`, `OPENAI_API_KEY`, and optional `GRAPHIFY_MODEL`.

`graph-auto configure` stores values in `~/.codex/graph-auto.env` with `0600`
permissions.

`maxFiles` only guards automatic updates. Manual `setup` / `init` rely on
`.graphifyignore` and graphify's own behavior.
