#!/usr/bin/env bash
# Single-instance check (Linux/macOS; under a virtual display where there is none): starts Quartz, launches a second
# one with `--open="<vault>|Formatting.md"`, and checks that the second hands over and ends and that the first shows the
# note in a tab (`--selftest-instance`: the page of the first reports once Formatting.md is the active tab).
# The tray icon and the global hotkey are set up too (a normal launch); without a notification area or a hotkey
# service they must only log a line. Prints INSTANCE OK and exits 0 on success.
#
#   tools/instance-check.sh        (COLIBRI=path to the colibri tool; COLIBRI_SOURCE and COLIBRI_HOME as for tools/run.sh)
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
if [ -z "${DISPLAY:-}" ] && command -v xvfb-run >/dev/null; then exec xvfb-run -a "$0" "$@"; fi
export COLIBRI_SOURCE=${COLIBRI_SOURCE:-$ROOT/.engine/colibri}
export COLIBRI_HOME=${COLIBRI_HOME:-$ROOT/.engine/home}
COLIBRI=${COLIBRI:-$ROOT/.engine/bin/colibri}
[ -x "$COLIBRI" ] || COLIBRI=$(command -v colibri)

TMP=$(mktemp -d)
export QUARTZ_CONFIG_DIR=$TMP/config
FIRST_PID=""
cleanup() { [ -n "$FIRST_PID" ] && kill "$FIRST_PID" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
fail() { echo "INSTANCE FAILED: $1" >&2; echo "--- first instance log ---" >&2; cat "$TMP/first.log" >&2 || true; exit 1; }

cp -r "$ROOT/sample-vault" "$TMP/vault"
cd "$ROOT"

"$COLIBRI" run . -- --selftest-instance --vault="$TMP/vault" >"$TMP/first.log" 2>&1 &
FIRST_PID=$!

# The first instance says it is there by writing its lock file (after the runner is built and started).
for _ in $(seq 1 600); do
  [ -f "$QUARTZ_CONFIG_DIR/instance.json" ] && break
  kill -0 "$FIRST_PID" 2>/dev/null || fail "the first instance ended before it listened"
  sleep 0.1
done
[ -f "$QUARTZ_CONFIG_DIR/instance.json" ] || fail "the first instance never wrote its lock file"

# The second launch: hands its arguments over and ends at once.
SECOND=$("$COLIBRI" run . -- --open="$TMP/vault|Formatting.md" 2>&1) || fail "the second launch failed: $SECOND"
echo "$SECOND" | grep -q "already running" || fail "the second launch did not hand over: $SECOND"

# The first shows the note, and its self-test ends.
for _ in $(seq 1 300); do
  kill -0 "$FIRST_PID" 2>/dev/null || break
  sleep 0.1
done
if kill -0 "$FIRST_PID" 2>/dev/null; then fail "the first instance did not finish"; fi
wait "$FIRST_PID" || { FIRST_PID=""; fail "the first instance reported a failure"; }
FIRST_PID=""
grep -q "QUARTZ OK" "$TMP/first.log" || fail "no QUARTZ OK from the first instance"
grep -q "a second launch opened Formatting.md" "$TMP/first.log" || fail "the first instance did not report the forwarded note"
if grep -qi "panicked" "$TMP/first.log"; then fail "a panic in the first instance"; fi
[ ! -f "$QUARTZ_CONFIG_DIR/instance.json" ] || fail "the lock file was left behind"
echo "tray / hotkey on this system:"
grep -E "tray icon|capture hotkey" "$TMP/first.log" || echo "  (no message: both were set up)"
echo "INSTANCE OK"
