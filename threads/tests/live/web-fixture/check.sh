#!/bin/sh
# Runs the web fixture's pass-or-fail page checks against a fixture of their own:
#
#   NODE_PATH=<folder holding playwright> sh threads/tests/live/web-fixture/check.sh
#
# It serves the fixture on a free port, runs layout_check, type_check, align_check, markup_check, focus_check, upload_check, discard_check, answers_check, compaction_check, reopen_check, order_check, morph_check, blocked_check, tasks_check, groups_check, dag_check, reports_check, files_check, nested_check, sessions_check, restart_check, model_check, slash_check and push_check against it, then notes_check, which sends an answer, and newthread_check, which sends a message,
# then serves a second fixture in its live mode (--live) for live_check, and stops each fixture when its checks end. Each check's browsers come from its own variable, as when it
# runs alone. Exits 1 when any check fails.
set -u
here=$(cd "$(dirname "$0")" && pwd)
fixture=
trap 'kill "$fixture" 2>/dev/null; wait "$fixture" 2>/dev/null' EXIT
trap 'exit 1' INT TERM
# Serves the fixture with the options given on a free port, and sets base to its address.
serve() {
  port=$(python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
  python3 -I "$here/serve.py" --port "$port" "$@" >/dev/null &
  fixture=$!
  base=http://127.0.0.1:$port
  tries=0
  until python3 -I -c 'import sys, urllib.request; urllib.request.urlopen(sys.argv[1], timeout=1)' "$base/api/version" 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 100 ] || { echo "check: the fixture did not start on port $port" >&2; exit 1; }
    sleep 0.2
  done
}
status=0
serve
for check in layout type align markup focus upload discard answers compaction reopen order morph blocked tasks groups dag reports files nested sessions restart model slash push notes newthread; do
  echo "== ${check}_check"
  node "$here/${check}_check.mjs" "$base" || status=1
done
kill "$fixture" 2>/dev/null
wait "$fixture" 2>/dev/null
serve --live
echo "== live_check"
node "$here/live_check.mjs" "$base" || status=1
exit "$status"
