"""Checks, in a live Claude Code session that loads the threads plugin, that the page's Restart button
restarts the session: its Claude Code process exits, and the same session comes back, resumed, in a
detached tmux session, where it answers a prompt in the same transcript; and that a message the page
sends meanwhile goes in to the restarted session.

It starts Claude Code in tmux with the threads plugin folder given (threads by default), asks for a turn
that opens a thread, then posts what the button posts, `POST /s/<session>/restart`, to the session's own
threads server, and a message after it. It waits for the session's restart record to say `started`,
checks that the old process ended and that a new one runs the session with `--resume`, and that the
restarted session takes the message in, then has it reply once more in the same transcript.

    python3 -I threads/tests/live/restart_button.py [--plugin DIR] [--model haiku] [--keep]

The first session runs on a tmux server of its own (tmux -L restart-button); the restarted one runs on
your default tmux server, as a restart from the page does, in a tmux session named after the session. --keep leaves it running for a look by eye (`tmux attach -t <name>`, which the run prints); end it
with `tmux kill-session -t <name>` and remove /tmp/restart-button-scratch and the session's transcript
folder, projects/-tmp-restart-button-scratch under the Claude Code config folder ($CLAUDE_CONFIG_DIR, or
~/.claude). A store the loaded plugin made, and the session's restart record, are removed when the run
ends, unless --keep.

The session runs its threads server on a scratch port, so the run never reaches the server on 7402
(live_server.py); a run that finds that server changed afterwards fails.

Exits 0 when the session restarted as it should, 1 when something else happened, and 2 when the run
itself failed.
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

SESSION = "restart-button"
SCRATCH = "/tmp/restart-button-scratch"
CONFIG = os.path.expanduser(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude")
TRANSCRIPTS = os.path.join(CONFIG, "projects", "-tmp-restart-button-scratch")
STORE = os.path.join(CONFIG, "plugins", "store")
STORE_PREFIX = "threads_inline-"
RESTARTS = os.path.join(os.environ.get("THREADS_DIR") or os.path.join(CONFIG, "threads"), "restarts")
WIDTH, HEIGHT = 160, 45
PLUGIN = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class RunFailed(Exception):
    pass


def tmux(*args, check=True, own=True):
    """tmux on the run's own server, or with own=False on the default one, where the restart goes."""
    server = ["-L", SESSION] if own else []
    return subprocess.run(["tmux", *server, *args], check=check, capture_output=True, text=True).stdout


def screen(target=None):
    if target is None:
        return tmux("capture-pane", "-p", "-t", SESSION, check=False)
    return tmux("capture-pane", "-p", "-t", f"={target}:", check=False, own=False)


def keys(*k, target=None):
    if target is None:
        tmux("send-keys", "-t", SESSION, *k)
    else:
        tmux("send-keys", "-t", f"={target}:", *k, own=False)


def type_line(text, target=None):
    if target is None:
        tmux("send-keys", "-t", SESSION, "-l", text)
    else:
        tmux("send-keys", "-t", f"={target}:", "-l", text, own=False)
    time.sleep(0.8)
    keys("Enter", target=target)


def wait_for(pred, what, timeout=120.0, target=None):
    end = time.time() + timeout
    while time.time() < end:
        found = pred()
        if found:
            return found
        time.sleep(0.5)
    raise RunFailed(f"timed out waiting for {what}; last screen:\n{screen(target)}")


def has_prompt(s):
    return any(line.startswith("❯") for line in s.splitlines())


def idle(s):
    return "esc to interrupt" not in s and has_prompt(s)


def replied(s, word):
    return any(line.strip(" ●").endswith(word) and not line.startswith("❯") for line in s.splitlines())


def transcripts():
    return glob.glob(os.path.join(TRANSCRIPTS, "*.jsonl"))


def said(path, word):
    """Whether an assistant row of the transcript says the word."""
    with open(path, encoding="utf-8") as f:
        for line in f:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get("type") == "assistant" and word in json.dumps(r.get("message")):
                return True
    return False


def registry(session):
    """The live processes Claude Code lists for the session: {pid: entry}."""
    found = {}
    for path in glob.glob(os.path.join(CONFIG, "sessions", "*.json")):
        try:
            with open(path, encoding="utf-8") as f:
                e = json.load(f)
        except (OSError, ValueError):
            continue
        if isinstance(e, dict) and e.get("sessionId") == session and os.path.exists(f"/proc/{e.get('pid')}"):
            found[e["pid"]] = e
    return found


def cmdline(pid):
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            return [a.decode() for a in f.read().split(b"\0")[:-1]]
    except OSError:
        return []


def record(session):
    try:
        with open(os.path.join(RESTARTS, f"{session}.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def read_store():
    try:
        return {n for n in os.listdir(STORE) if n.startswith(STORE_PREFIX)}
    except FileNotFoundError:
        return set()


def run(port, state):
    s = wait_for(lambda: (lambda s: s if "trust this folder" in s or has_prompt(s) else None)(screen()), "the first screen")
    if "trust this folder" in s:
        keys("Down")
        time.sleep(0.3)
        keys("Enter")
    wait_for(lambda: has_prompt(screen()), "the prompt")
    time.sleep(3)
    type_line(
        "Call the mcp__threads__thread tool once with id demo, title Demo and status 'Testing the restart.',"
        " then reply with the one word READY."
    )
    wait_for(lambda: (lambda s: replied(s, "READY") and idle(s))(screen()), "the thread to open", timeout=120)
    paths = wait_for(lambda: transcripts() if len(transcripts()) == 1 else None, "the transcript", timeout=10)
    path = paths[0]
    session = os.path.basename(path)[: -len(".jsonl")]
    state["session"] = session
    old = wait_for(lambda: registry(session), "the session's process in Claude Code's registry", timeout=10)
    (old_pid,) = old
    wait_for(lambda: (live_server.local(port, f"/api/s/{session}") or {}).get("restarts"), "the hooks to say they restart", timeout=30)
    wait_for(lambda: not (live_server.local(port, f"/api/s/{session}") or {}).get("working"), "the session to be idle", timeout=30)

    asked = live_server.local(port, f"/s/{session}/restart", {})
    if not isinstance(asked, dict) or asked.get("command") != "restart":
        raise RunFailed(f"the server did not queue the restart: {asked!r}")
    sent = live_server.local(port, f"/s/{session}/messages", {"text": "Reply with the one word AGAIN."})
    if not isinstance(sent, dict):
        raise RunFailed(f"the server did not queue the message: {sent!r}")
    done = wait_for(lambda: (lambda r: r if r.get("state") in ("started", "failed") else None)(record(session)), "the restart", timeout=90)
    if done["state"] != "started":
        print(f"FAIL: the restart failed: {done.get('error')}")
        return 1
    name = done["tmux"]
    state["tmux"] = name
    print(f"ok: the session restarted in tmux session {name}")
    code = 0
    if os.path.exists(f"/proc/{old_pid}") and old_pid in registry(session):
        print(f"FAIL: the old process {old_pid} still runs")
        code = 1
    new = wait_for(lambda: {p: e for p, e in registry(session).items() if p != old_pid}, "the restarted process", timeout=30)
    (new_pid,) = new
    argv = cmdline(new_pid)
    if argv[-2:] != ["--resume", session]:
        print(f"FAIL: the restarted process runs {argv}, not --resume {session}")
        code = 1
    else:
        print(f"ok: process {new_pid} runs the session with --resume")
    if transcripts() != [path]:
        print(f"FAIL: the transcripts are {transcripts()}, not the one session's")
        code = 1
    # The message the page sent after the restart goes in to the restarted session.
    wait_for(lambda: said(path, "AGAIN"), "the restarted session to answer the page's message", timeout=120, target=name)
    print("ok: the restarted session answered the message the page sent after the restart")
    wait_for(lambda: idle(screen(name)), "the restarted session to be idle", timeout=60, target=name)
    type_line("Reply with the one word BACK.", target=name)
    wait_for(lambda: said(path, "BACK"), "a reply in the same transcript", timeout=120, target=name)
    print("ok: the restarted session replies in the same transcript")
    return code


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--plugin", default=PLUGIN)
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
        "permissions": {"allow": ["mcp__threads__thread"]},
    }
    with open(os.path.join(SCRATCH, "settings.json"), "w") as f:
        json.dump(settings, f)
    # User settings are left out (--setting-sources project), so no installed plugin loads: only the
    # plugin folder given.
    cmd = (
        f"claude --setting-sources project --settings {SCRATCH}/settings.json --model {a.model}"
        f" --plugin-dir {os.path.abspath(a.plugin)}"
    )
    state = {}
    with live_server.Isolated(keep=a.keep) as isolated:
        tmux("new-session", "-d", "-s", SESSION, "-x", str(WIDTH), "-y", str(HEIGHT), "-c", SCRATCH, *isolated.tmux_env, cmd)
        try:
            code = run(isolated.port, state)
        except RunFailed as e:
            print(f"the run failed: {e}")
            code = 2
        finally:
            if a.keep:
                if "tmux" in state:
                    print(f"the restarted session runs in tmux: tmux attach -t {state['tmux']}")
            else:
                if "tmux" in state:
                    tmux("kill-session", "-t", f"={state['tmux']}", check=False, own=False)
                tmux("kill-server", check=False)
                shutil.rmtree(SCRATCH, ignore_errors=True)
                shutil.rmtree(TRANSCRIPTS, ignore_errors=True)
                for name in read_store() - stored:
                    os.remove(os.path.join(STORE, name))
                if "session" in state:
                    try:
                        os.remove(os.path.join(RESTARTS, f"{state['session']}.json"))
                    except FileNotFoundError:
                        pass
    return code if isolated.problem is None else max(code, 1)


if __name__ == "__main__":
    sys.exit(main())
