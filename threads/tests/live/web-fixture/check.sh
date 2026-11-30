#!/bin/sh
# Runs the web fixture's pass-or-fail page checks against a fixture of their own:
#
#   NODE_PATH=<folder holding playwright> sh threads/tests/live/web-fixture/check.sh
#
# It serves the fixture on a free port, runs type_check, align_check, markup_check and focus_check against it,
# and stops the fixture when they end. Each check's browsers come from its own variable, as when it
# runs alone. Exits 1 when any check fails.
set -u
here=$(cd "$(dirname "$0")" && pwd)
port=$(python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
python3 -I "$here/serve.py" --port "$port" >/dev/null &
fixture=$!
trap 'kill "$fixture" 2>/dev/null; wait "$fixture" 2>/dev/null' EXIT
trap 'exit 1' INT TERM
base=http://127.0.0.1:$port
tries=0
until python3 -I -c 'import sys, urllib.request; urllib.request.urlopen(sys.argv[1], timeout=1)' "$base/api/version" 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -lt 100 ] || { echo "check: the fixture did not start on port $port" >&2; exit 1; }
  sleep 0.2
done
status=0
for check in type align markup focus; do
  echo "== ${check}_check"
  node "$here/${check}_check.mjs" "$base" || status=1
done
exit "$status"
