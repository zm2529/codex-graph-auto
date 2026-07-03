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

mkdir -p "$CODEX_HOME/hooks" "$BIN_DIR"
cp "$ROOT/hooks/graph-auto.mjs" "$CODEX_HOME/hooks/graph-auto.mjs"
cp "$ROOT/bin/graph-auto" "$BIN_DIR/graph-auto"
chmod +x "$CODEX_HOME/hooks/graph-auto.mjs" "$BIN_DIR/graph-auto"

CODEX_HOME="$CODEX_HOME" "$BIN_DIR/graph-auto" install

LEGACY_BIN="$HOME/.local/bin/graph-auto"
if [ -z "${GRAPH_AUTO_BIN_DIR:-}" ] &&
  [ "$LEGACY_BIN" != "$BIN_DIR/graph-auto" ] &&
  [ -e "$LEGACY_BIN" ] &&
  cmp -s "$ROOT/bin/graph-auto" "$LEGACY_BIN"; then
  rm -f "$LEGACY_BIN"
fi

cat <<EOF
graph-auto installed.

CLI installed at:
$BIN_DIR/graph-auto

Add PATH if needed:
export PATH="$BIN_DIR:\$PATH"

Enable inside workspace:
graph-auto enable
EOF
