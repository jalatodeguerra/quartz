#!/usr/bin/env bash
# Linux/macOS counterpart of run.ps1. Extra arguments go to the program: tools/run.sh --selftest
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
export COLIBRI_SOURCE=${COLIBRI_SOURCE:-$ROOT/.engine/colibri}
export COLIBRI_HOME=${COLIBRI_HOME:-$ROOT/.engine/home}
cd "$ROOT"
COLIBRI="$ROOT/.engine/bin/colibri"
[ -x "$COLIBRI" ] || { echo "Colibri is not set up: run tools/setup.sh first" >&2; exit 1; }
exec "$COLIBRI" run . -- "$@"
