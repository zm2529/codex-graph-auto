#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"
BIN_DIR="${GRAPH_AUTO_BIN_DIR:-$HOME/.local/bin}"

"$BIN_DIR/graph-auto" uninstall 2>/dev/null || true
rm -f "$CODEX_HOME/hooks/graph-auto.mjs" "$BIN_DIR/graph-auto"

echo "graph-auto uninstalled."
