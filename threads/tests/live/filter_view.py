"""Checks, in a live Claude Code session, that a press on a thread's row in the band's list filters the
main view to that thread, and that the first unread message lands near the middle of the screen.

It starts Claude Code in tmux with only the given threads plugin loaded, has Claude reply under two
threads, and presses each thread's row in the band above the prompt, reading the screen after each
press.

    python3 -I threads/tests/live/filter_view.py [--plugin DIR] [--model haiku] [--keep]

DIR defaults to the threads plugin folder that holds this script.

It runs on a tmux server of its own (tmux -L filter-view). --keep leaves the session running for a
look by eye, `tmux -L filter-view attach`; end it with `tmux -L filter-view kill-server` and remove
/tmp/filter-view-scratch and the session's transcript folder, projects/-tmp-filter-view-scratch under
the Claude Code config folder ($CLAUDE_CONFIG_DIR, or ~/.claude).

A plugin loaded from a folder keeps its threads in a store of its own (plugins/store/threads_inline-*.json
under the config folder), each session's apart. The run's session stays there, as a book of its own;
the run never writes the store back, so a session running the plugin from a folder at the same time
keeps what it wrote. A store the run made is removed when it ends, unless --keep.

The session runs its threads server on a scratch port, so the run never reaches the server on 7402
(live_server.py); a run that finds that server changed afterwards fails.

Exits 0 on a pass and 1 on a failure.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
# -I leaves this script's folder off the path: the shared helper is beside it.
sys.path.insert(0, HERE)
import live_server  # noqa: E402

SESSION = "filter-view"
SCRATCH = "/tmp/filter-view-scratch"
CONFIG = os.path.expanduser(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude")
TRANSCRIPTS = os.path.join(CONFIG, "projects", "-tmp-filter-view-scratch")
STORE = os.path.join(CONFIG, "plugins", "store")
STORE_PREFIX = "threads_inline-"
WIDTH, HEIGHT = 200, 50


def tmux(*args, check=True):
    return subprocess.run(
        ["tmux", "-L", SESSION, *args], check=check, capture_output=True, text=True
    ).stdout


def screen():
    return tmux("capture-pane", "-p", "-t", SESSION)


def keys(*k):
    tmux("send-keys", "-t", SESSION, *k)


def literal(text):
    tmux("send-keys", "-t", SESSION, "-l", text)


def wait_for(pred, what, timeout=120.0):
    end = time.time() + timeout
    while time.time() < end:
        s = screen()
        if pred(s):
            return s
        time.sleep(0.5)
    sys.exit(f"timed out waiting for {what}; last screen:\n{screen()}")


def click(row, col):
    """A left click at a 0-based screen row and column, as SGR mouse press and release."""
    literal(f"\x1b[<0;{col + 1};{row + 1}M\x1b[<0;{col + 1};{row + 1}m")


def idle(s):
    return "esc to interrupt" not in s and any(l.startswith("❯") for l in s.splitlines())


def send(text, done):
    literal(text)
    time.sleep(0.5)
    keys("Enter")
    time.sleep(2)
    wait_for(lambda s: done in s and idle(s), f"the reply holding {done!r}")
    time.sleep(2)


def main_rows(s):
    """The main view's rows: those above the band, which starts at its top rule (a line of ─ alone,
    beside the engine's [-])."""
    rows = [l.rstrip() for l in s.splitlines()]
    for i, l in enumerate(rows):
        rule = l.removesuffix("[-]").strip()
        if rule and set(rule) == {"─"}:
            return rows[:i]
    return rows


def press_row(thread):
    """Presses a thread's row in the band's list, the lowest row on screen that holds its id between
    spaces after the row's marks."""
    lines = screen().splitlines()
    for r in range(len(lines) - 1, -1, -1):
        at = lines[r].find(f" {thread} ")
        if at >= 0 and lines[r][:at].strip(" ▸▾?0123456789●◌") == "":
            click(r, at + 1)
            time.sleep(3)
            return
    sys.exit(f"no row for {thread} in the band; screen:\n{screen()}")


def press_text(text):
    for r, line in enumerate(screen().splitlines()):
        at = line.find(text)
        if at >= 0:
            click(r, at + 1)
            time.sleep(3)
            return
    sys.exit(f"no {text!r} on screen:\n{screen()}")


def main():
    ap = argparse.ArgumentParser()
    # This script is at threads/tests/live: the plugin's folder is two up.
    ap.add_argument("--plugin", default=os.path.join(HERE, "..", ".."))
    ap.add_argument("--model", default="haiku")
    ap.add_argument("--keep", action="store_true")
    a = ap.parse_args()
    plugin = os.path.abspath(a.plugin)

    tmux("kill-session", "-t", SESSION, check=False)
    shutil.rmtree(SCRATCH, ignore_errors=True)
    stored = read_store()
    os.makedirs(SCRATCH)
    settings = {
        "tui": "fullscreen",
        "model": a.model,
        "alwaysThinkingEnabled": False,
        "promptSuggestionEnabled": False,
        "spinnerTipsEnabled": False,
        "autoMemoryEnabled": False,
        "permissions": {
            "allow": [f"mcp__threads__{t}" for t in ("thread", "ask", "file", "settle")]
        },
    }
    with open(os.path.join(SCRATCH, "settings.json"), "w") as f:
        json.dump(settings, f)
    # User settings are left out (--setting-sources project), so no installed plugin loads, the
    # installed threads included: only the folder given here.
    cmd = (
        f"claude --setting-sources project --settings {SCRATCH}/settings.json"
        f" --plugin-dir {plugin} --model {a.model} --debug-file {SCRATCH}/debug.log"
    )
    with live_server.Isolated(keep=a.keep) as isolated:
        tmux("new-session", "-d", "-s", SESSION, "-x", str(WIDTH), "-y", str(HEIGHT), "-c", SCRATCH,
             *isolated.tmux_env, cmd)
        try:
            code = run()
        finally:
            if not a.keep:
                cleanup(stored)
    return code if isolated.problem is None else 1


def run():
    has_prompt = lambda s: any(l.startswith("❯") for l in s.splitlines())
    s = wait_for(lambda s: "trust this folder" in s or has_prompt(s), "the first screen")
    if "trust this folder" in s:
        keys("Down")
        time.sleep(0.3)
        keys("Enter")
    wait_for(has_prompt, "the prompt")
    time.sleep(3)

    failures = []

    def step(what, ok):
        print(f"{'ok' if ok else 'FAIL'}: {what}")
        if not ok:
            failures.append(what)

    send(
        'Call mcp__threads__thread with id alpha and title "Alpha", then reply, starting with the '
        "tag line [[alpha]], with the words A1 to A30, one per line.",
        "A30",
    )
    send(
        'Call mcp__threads__thread with id beta and title "Beta", then reply, starting with the '
        "tag line [[beta]], with the words B1 to B5, one per line.",
        "B5",
    )
    wait_for(lambda s: "waiting on you" in s, "the band's list")

    # Filtered to beta: alpha's reply is hidden, beta's shows under the Unread line, and the band
    # says what the main view shows.
    press_row("beta")
    rows = main_rows(screen())
    text = "\n".join(rows)
    step("beta's reply shows", "B5" in text)
    step("alpha's reply is hidden", "A1" not in text)
    step("the band names the filter", any(l.startswith(" beta  Beta") for l in screen().splitlines()))
    step("the Unread line shows", any("─ Unread" in l for l in rows))

    # Filtered to alpha, its reply shows and, on screen, is read.
    press_row("alpha")
    step("alpha's reply shows", "A1" in "\n".join(main_rows(screen())))
    press_text("✕ show all")
    step("the band's filter line goes", "✕ show all" not in screen())

    # Two more replies under alpha, unread: filtered to it again, the first of them comes near the
    # middle of the screen, the read reply above it and the long one below.
    send(
        "Reply, starting with the tag line [[alpha]], with the words D1 to D5, one per line. "
        "Call no tools.",
        "D5",
    )
    send(
        "Reply, starting with the tag line [[alpha]], with the words E1 to E40, one per line. "
        "Call no tools.",
        "E40",
    )
    press_row("alpha")
    rows = main_rows(screen())
    at = next((i for i, l in enumerate(rows) if "─ Unread" in l), None)
    step("the Unread line shows for alpha", at is not None)
    if at is not None:
        print(f"the Unread line is on row {at} of {HEIGHT}")
        step("the Unread line is near the middle", HEIGHT // 4 <= at <= 3 * HEIGHT // 4)
    step("beta's reply is hidden", "B5" not in "\n".join(rows))

    print("PASS" if not failures else f"FAIL: {len(failures)} check(s) failed")
    return 0 if not failures else 1


def read_store():
    """The names of the stores of threads plugins loaded from a folder."""
    try:
        return {n for n in os.listdir(STORE) if n.startswith(STORE_PREFIX)}
    except FileNotFoundError:
        return set()


def remove_new_stores(stored):
    """Removes the stores the run made; a store that was there before is left as it is."""
    for name in read_store() - stored:
        os.remove(os.path.join(STORE, name))


def cleanup(stored):
    tmux("kill-server", check=False)
    shutil.rmtree(SCRATCH, ignore_errors=True)
    # The session's transcript folder, named after the scratch folder.
    shutil.rmtree(TRANSCRIPTS, ignore_errors=True)
    remove_new_stores(stored)


if __name__ == "__main__":
    sys.exit(main())
