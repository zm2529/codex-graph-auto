#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"

default_bin_dir() {
  if command -v npm >/dev/null 2>&1; then
    prefix=$(npm prefix -g 2>/dev/null || true)
    if [ -n "$prefix" ]; then
      printf '%s\n' "$prefix/bin"
      return
    fi
  fi

  printf '%s\n' "$HOME/.local/bin"
}

BIN_DIR="${GRAPH_AUTO_BIN_DIR:-$(default_bin_dir)}"

CODEX_HOME="$CODEX_HOME" "$BIN_DIR/graph-auto" uninstall 2>/dev/null || true
rm -f "$CODEX_HOME/hooks/graph-auto.mjs" "$BIN_DIR/graph-auto"

LEGACY_BIN="$HOME/.local/bin/graph-auto"
if [ -z "${GRAPH_AUTO_BIN_DIR:-}" ] &&
  [ "$LEGACY_BIN" != "$BIN_DIR/graph-auto" ] &&
  [ -e "$LEGACY_BIN" ] &&
  cmp -s "$ROOT/bin/graph-auto" "$LEGACY_BIN"; then
  rm -f "$LEGACY_BIN"
fi

echo "graph-auto uninstalled."
