"""Checks, in a live Claude Code session that loads the threads plugin, that the page's Reload plugins
button runs /reload-plugins in the session: once, at once when the session is idle, and only after the
turn ends when Claude is working.

It starts Claude Code in tmux with the plugin folder given (threads by default) and asks for a turn
that opens a thread, since the server lists only sessions with threads. It then posts what the button
posts, `POST /s/<session>/reload`, to the session's own threads server, and reads the transcript for
runs of /reload-plugins. Then it asks for a turn that runs `sleep 15` with the Bash tool, posts the
reload while the command sleeps, and checks that the reload runs once, after the turn has ended.

    python3 -I threads/tests/live/reload_button.py [--plugin DIR] [--model haiku] [--keep]

It runs on a tmux server of its own (tmux -L reload-button). --keep leaves the session running for a
look by eye, `tmux -L reload-button attach`; end it with `tmux -L reload-button kill-server` and remove
/tmp/reload-button-scratch and the session's transcript folder, projects/-tmp-reload-button-scratch
under the Claude Code config folder ($CLAUDE_CONFIG_DIR, or ~/.claude). A store the loaded plugin made
is removed when the run ends, unless --keep.

The session runs its threads server on a scratch port, so the run never reaches the server on 7402
(live_server.py); a run that finds that server changed afterwards fails.

Exits 0 when each reload ran once and when it should, 1 when something else happened, and 2 when the
run itself failed.
"""

import argparse
import glob
import json
import os
import shutil
import subprocess
import sys
import time

# -I leaves this script's folder off the path: the shared helper is beside it.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import live_server  # noqa: E402

SESSION = "reload-button"
SCRATCH = "/tmp/reload-button-scratch"
CONFIG = os.path.expanduser(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude")
TRANSCRIPTS = os.path.join(CONFIG, "projects", "-tmp-reload-button-scratch")
STORE = os.path.join(CONFIG, "plugins", "store")
STORE_PREFIX = "threads_inline-"
WIDTH, HEIGHT = 160, 45
COMMAND = "/reload-plugins"
PLUGIN = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class RunFailed(Exception):
    pass


def tmux(*args, check=True):
    return subprocess.run(["tmux", "-L", SESSION, *args], check=check, capture_output=True, text=True).stdout


def screen():
    return tmux("capture-pane", "-p", "-t", SESSION)


def keys(*k):
    tmux("send-keys", "-t", SESSION, *k)


def type_line(text):
    tmux("send-keys", "-t", SESSION, "-l", text)
    time.sleep(0.8)
    keys("Enter")


def wait_for(pred, what, timeout=120.0):
    end = time.time() + timeout
    while time.time() < end:
        found = pred()
        if found:
            return found
        time.sleep(0.5)
    raise RunFailed(f"timed out waiting for {what}; last screen:\n{screen()}")


def has_prompt(s):
    return any(line.startswith("❯") for line in s.splitlines())


def idle(s):
    return "esc to interrupt" not in s and has_prompt(s)


def replied(s, word):
    return any(line.strip(" ●").endswith(word) and not line.startswith("❯") for line in s.splitlines())


def transcript():
    paths = glob.glob(os.path.join(TRANSCRIPTS, "*.jsonl"))
    return paths[0] if len(paths) == 1 else None


def rows():
    path = transcript()
    if path is None:
        return []
    found = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            try:
                found.append(json.loads(line))
            except ValueError:
                continue
    return found


def runs():
    """The runs of the command: the local command's output rows that name it."""
    name = COMMAND.lstrip("/")
    return [
        r
        for r in rows()
        if r.get("type") == "system"
        and r.get("subtype") == "local_command"
        and ((r.get("commandRun") or {}).get("command") == name or f"<command-name>{COMMAND}<" in json.dumps(r))
    ]


def read_store():
    try:
        return {n for n in os.listdir(STORE) if n.startswith(STORE_PREFIX)}
    except FileNotFoundError:
        return set()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--plugin", default=PLUGIN, help="the threads plugin folder to load")
    ap.add_argument("--model", default="haiku")
    ap.add_argument("--keep", action="store_true")
    a = ap.parse_args()

    tmux("kill-server", check=False)
    shutil.rmtree(SCRATCH, ignore_errors=True)
    shutil.rmtree(TRANSCRIPTS, ignore_errors=True)
    stored = read_store()
    os.makedirs(SCRATCH)
    settings = {
        "model": a.model,
        "alwaysThinkingEnabled": False,
        "promptSuggestionEnabled": False,
        "spinnerTipsEnabled": False,
        "autoMemoryEnabled": False,
        "permissions": {"allow": ["Bash(sleep 15)", "mcp__threads__thread"]},
    }
    with open(os.path.join(SCRATCH, "settings.json"), "w") as f:
        json.dump(settings, f)
    # User settings are left out (--setting-sources project), so no installed plugin loads: only the
    # folder given by --plugin.
    cmd = (
        f"claude --setting-sources project --settings {SCRATCH}/settings.json --model {a.model}"
        f" --plugin-dir {os.path.abspath(a.plugin)}"
    )
    with live_server.Isolated(keep=a.keep) as isolated:
        tmux("new-session", "-d", "-s", SESSION, "-x", str(WIDTH), "-y", str(HEIGHT), "-c", SCRATCH, *isolated.tmux_env, cmd)
        try:
            code = run(isolated.port)
        except RunFailed as e:
            print(f"the run failed: {e}")
            code = 2
        finally:
            if not a.keep:
                tmux("kill-server", check=False)
                shutil.rmtree(SCRATCH, ignore_errors=True)
                shutil.rmtree(TRANSCRIPTS, ignore_errors=True)
                for name in read_store() - stored:
                    os.remove(os.path.join(STORE, name))
    return code if isolated.problem is None else max(code, 1)


def press(port, session):
    """Posts what the page's button posts, and says what the server answered."""
    found = live_server.local(port, f"/s/{session}/reload", {})
    if not isinstance(found, dict) or found.get("command") != "reload-plugins":
        raise RunFailed(f"the server did not queue the reload: {found!r}")
    return found


def run(port):
    s = wait_for(lambda: (lambda s: s if "trust this folder" in s or has_prompt(s) else None)(screen()), "the first screen")
    if "trust this folder" in s:
        keys("Down")
        time.sleep(0.3)
        keys("Enter")
    wait_for(lambda: has_prompt(screen()), "the prompt")
    time.sleep(3)
    type_line(
        "Call the mcp__threads__thread tool once with id demo, title Demo and status 'Testing the reload.',"
        " then reply with the one word READY."
    )
    wait_for(lambda: (lambda s: replied(s, "READY") and idle(s))(screen()), "the thread to open", timeout=120)
    path = wait_for(transcript, "the transcript")
    session = os.path.splitext(os.path.basename(path))[0]
    wait_for(
        lambda: (live_server.local(port, f"/api/s/{session}") or {}).get("running"),
        "the session to be listed as running on its server",
        timeout=60,
    )
    failures = []

    # Idle, the reload runs at once.
    before = len(runs())
    press(port, session)
    wait_for(lambda: len(runs()) > before, "the reload to run while idle", timeout=60)
    time.sleep(8)
    ran = len(runs()) - before
    print(f"runs of {COMMAND} after the press while idle: {ran}")
    if ran != 1:
        failures.append(f"FAIL: the press while idle ran {COMMAND} {ran} times, not once")
    left = live_server.local(port, f"/api/s/{session}") or {}
    if left.get("reloading"):
        failures.append("FAIL: the reload stayed queued after it ran")
    if not left.get("version"):
        failures.append("FAIL: the reloaded session named no version")
    else:
        print(f"ok: the session names version {left['version']} after the reload")

    # Working, the reload waits for the turn's end.
    wait_for(lambda: idle(screen()), "the prompt after the reload")
    type_line("Run the shell command `sleep 15` with the Bash tool, then reply with the one word FINISHED.")
    wait_for(lambda: (lambda s: "sleep 15" in s and "esc to interrupt" in s)(screen()), "the sleep to start", timeout=90)
    before = len(runs())
    press(port, session)
    time.sleep(5)
    during = len(runs()) - before
    print(f"runs of {COMMAND} while the turn ran: {during}")
    if during:
        failures.append(f"FAIL: the press while Claude worked ran {COMMAND} before the turn ended")
    wait_for(lambda: (lambda s: replied(s, "FINISHED") and idle(s))(screen()), "the turn to end", timeout=180)
    wait_for(lambda: len(runs()) > before, "the reload to run after the turn", timeout=60)
    time.sleep(8)
    ran = len(runs()) - before
    print(f"runs of {COMMAND} after the turn ended: {ran}")
    if ran != 1:
        failures.append(f"FAIL: the press while Claude worked ran {COMMAND} {ran} times after the turn, not once")

    if failures:
        print("\n".join(failures))
        return 1
    print(f"ok: the page's reload ran {COMMAND} once, at once while idle and after the turn while working")
    return 0


if __name__ == "__main__":
    sys.exit(main())
