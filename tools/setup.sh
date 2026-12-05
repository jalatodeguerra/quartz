#!/usr/bin/env bash
# Installs the Colibri this project is pinned to (COLIBRI_COMMIT) into .engine/colibri and builds
# `colibri` from it. The project runner is built later, against the same checkout, by `colibri run`.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
COMMIT=$(tr -d '[:space:]' < "$ROOT/COLIBRI_COMMIT")
ENGINE="$ROOT/.engine/colibri"
# Where Colibri's source is fetched from (override for a mirror).
REPO=${COLIBRI_REPO:-https://github.com/jalatodeguerra/Colibri.git}

if [ ! -d "$ENGINE/.git" ]; then
  mkdir -p "$ROOT/.engine"
  git clone "$REPO" "$ENGINE"
fi
git -C "$ENGINE" fetch --quiet origin "$COMMIT" 2> /dev/null || git -C "$ENGINE" fetch --quiet origin
git -C "$ENGINE" checkout --quiet "$COMMIT"

# Installed into .engine/bin, not ~/.cargo/bin, so a colibri you use for other work is left alone.
cargo install --path "$ENGINE/crates/colibri-cli" --locked --root "$ROOT/.engine"

echo
echo "Colibri $COMMIT is installed in .engine/bin. For a shell of your own:"
echo "  export COLIBRI_SOURCE=\"$ENGINE\" PATH=\"$ROOT/.engine/bin:\$PATH\""
echo "tools/run.sh does this for you."
