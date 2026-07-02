#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"
BIN_DIR="${GRAPH_AUTO_BIN_DIR:-$HOME/.local/bin}"

mkdir -p "$CODEX_HOME/hooks" "$BIN_DIR"
cp "$ROOT/hooks/graph-auto.mjs" "$CODEX_HOME/hooks/graph-auto.mjs"
cp "$ROOT/bin/graph-auto" "$BIN_DIR/graph-auto"
chmod +x "$CODEX_HOME/hooks/graph-auto.mjs" "$BIN_DIR/graph-auto"

"$BIN_DIR/graph-auto" install

cat <<EOF
graph-auto installed.

Add this to PATH if needed:
  export PATH="$BIN_DIR:\$PATH"

Enable inside a workspace:
  graph-auto enable
EOF
