# graph-auto

Codex workspace helper for keeping `codegraph` and `graphify` updated.

## Quick Start

```sh
npm install -g codex-graph-auto
graph-auto setup
```

Run `graph-auto setup` inside a git workspace root. It installs Codex hooks,
prompts for missing `codegraph` / `graphify`, enables the workspace, creates
`.graphifyignore`, initializes `.codegraph/` and `graphify-out/graph.json`, and
installs git `post-commit` / `post-checkout` hooks.

When run in a terminal, `setup`, `init`, and foreground updates show a small
progress line for the active `codegraph` / `graphify` command and elapsed time.

## Trigger Model

- `graph-auto setup` / `graph-auto init`: initialize missing graph outputs.
- Codex `PostToolUse`: mark dirty only after Codex edits.
- Optional Watchman trigger: mark dirty for changes outside Codex.
- Git `post-commit` / `post-checkout`: run `codegraph sync .` and `graphify . --update`.

Codex `SessionStart`, `Stop`, and `PreCompact` do not run graph work.

## Options

```sh
graph-auto setup --no-git-hooks
graph-auto setup --no-watch
graph-auto init
graph-auto configure
graph-auto status
graph-auto git-hooks status
graph-auto watch status
```

`graph-auto configure` stores graphify environment values in
`~/.codex/graph-auto.env` with `0600` permissions.

## Graphify API Setup

`graph-auto setup` starts the same provider wizard when no graphify API key is
saved yet. You can also run it directly:

```sh
graph-auto configure
```

Choose `DeepSeek`, `OpenAI / OpenAI-compatible`, `Gemini`, `Anthropic`, `Kimi`,
or `Custom OpenAI-compatible`. For a local router, choose option `6` and fill
`OPENAI_BASE_URL`, `OPENAI_API_KEY`, and optional `GRAPHIFY_MODEL`.

`maxFiles` only guards automatic updates. Manual `setup` / `init` rely on
`.graphifyignore` and graphify's own behavior.
