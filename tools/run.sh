#!/usr/bin/env bash
# Linux/macOS counterpart of run.ps1. Extra arguments go to the program: tools/run.sh --selftest
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
export COLIBRI_SOURCE=${COLIBRI_SOURCE:-$ROOT/.engine/colibri}
export COLIBRI_HOME=${COLIBRI_HOME:-$ROOT/.engine/home}
cd "$ROOT"
exec colibri run . -- "$@"
