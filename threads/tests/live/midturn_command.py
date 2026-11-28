"""Checks, in a live Claude Code session, what the engine does with a slash command typed in the terminal
while a turn runs: whether it waits and runs once the turn ends, or joins the running turn as text and
never runs.

The threads plugin tells the person and Claude that a slash command did not run when it reaches a
running turn as text (a prompt with a turn and no command set). A command typed in the terminal waits
for the turn's end and runs then, so the plugin must stay silent on it. A command sent from elsewhere,
such as Remote Control, can join the running turn as text; this check cannot send one that way.

It starts Claude Code in tmux and runs /reload-plugins once while idle, which shows how a run of it looks
in the transcript. It then asks for a turn that runs `sleep 20` with the Bash tool and, while the command
sleeps, types /reload-plugins again. Once the turn has ended and a few seconds more have passed, it reads
the session's transcript. With --plugin it loads that plugin folder, such as threads, and watches the
screen for the threads toast that says a command did not run.

    python3 -I threads/tests/live/midturn_command.py [--plugin DIR] [--model haiku] [--keep]

It runs on a tmux server of its own (tmux -L midturn-command). --keep leaves the session running for a
look by eye, `tmux -L midturn-command attach`; end it with `tmux -L midturn-command kill-server` and
remove /tmp/midturn-command-scratch and the session's transcript folder,
projects/-tmp-midturn-command-scratch under the Claude Code config folder ($CLAUDE_CONFIG_DIR, or
~/.claude). A store a loaded threads plugin made is removed when the run ends, unless --keep; in a store
that was there before, the run's session stays as a book of its own.

The session runs its threads server on a scratch port, so the run never reaches the server on 7402
(live_server.py); a run that finds that server changed afterwards fails.

Exits 0 when the command waited and ran once the turn ended (and, with --plugin, no toast said it did
not run), 1 when the engine or the plugin did something else, and 2 when the run itself failed.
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

SESSION = "midturn-command"
SCRATCH = "/tmp/midturn-command-scratch"
CONFIG = os.path.expanduser(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude")
TRANSCRIPTS = os.path.join(CONFIG, "projects", "-tmp-midturn-command-scratch")
STORE = os.path.join(CONFIG, "plugins", "store")
STORE_PREFIX = "threads_inline-"
WIDTH, HEIGHT = 160, 45
COMMAND = "/reload-plugins"
# Part of the threads toast for a command that reached a running turn as text.
TOAST = "reached Claude as text"


class RunFailed(Exception):
    pass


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


def wait_for(pred, what, timeout=120.0, seen=None):
    """Waits until pred holds of the screen; each screen read on the way goes to seen, when given."""
    end = time.time() + timeout
    while time.time() < end:
        s = screen()
        if seen is not None:
            seen.append(s)
        if pred(s):
            return s
        time.sleep(0.5)
    raise RunFailed(f"timed out waiting for {what}; last screen:\n{screen()}")


def has_prompt(s):
    return any(l.startswith("❯") for l in s.splitlines())


def idle(s):
    return "esc to interrupt" not in s and has_prompt(s)


def finished(s):
    """The turn's reply, FINISHED, is on screen, not only the prompt that asked for it."""
    return any(l.strip(" ●").endswith("FINISHED") and not l.startswith("❯") for l in s.splitlines())


def type_line(text):
    literal(text)
    time.sleep(0.8)
    keys("Enter")


def rows():
    """The rows of the session's transcript, the only one in the scratch folder's project."""
    found = []
    for path in glob.glob(os.path.join(TRANSCRIPTS, "*.jsonl")):
        with open(path, encoding="utf-8") as f:
            for line in f:
                try:
                    found.append(json.loads(line))
                except ValueError:
                    continue
    return found


def runs(rs):
    """The runs of the command: the local command's output rows that name it."""
    name = COMMAND.lstrip("/")
    return [
        r
        for r in rs
        if r.get("type") == "system"
        and r.get("subtype") == "local_command"
        and ((r.get("commandRun") or {}).get("command") == name or f"<command-name>{COMMAND}<" in json.dumps(r))
    ]


def joined(rs):
    """The rows that show the command joining the running turn as text: the queue handing it to the
    turn, or the queued text the turn's next request carries."""
    found = []
    for r in rs:
        if r.get("type") == "queue-operation" and r.get("content") == COMMAND and r.get("reason") == "absorbed_mid_turn":
            found.append("queue-operation absorbed_mid_turn")
        a = r.get("attachment")
        if r.get("type") == "attachment" and isinstance(a, dict) and a.get("type") == "queued_command" and a.get("prompt") == COMMAND:
            found.append("queued_command attachment")
    return found


def read_store():
    try:
        return {n for n in os.listdir(STORE) if n.startswith(STORE_PREFIX)}
    except FileNotFoundError:
        return set()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--plugin", help="a plugin folder to load, such as threads")
    ap.add_argument("--model", default="haiku")
    ap.add_argument("--keep", action="store_true")
    a = ap.parse_args()

    tmux("kill-session", "-t", SESSION, check=False)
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
        "permissions": {"allow": ["Bash(sleep 20)"]},
    }
    with open(os.path.join(SCRATCH, "settings.json"), "w") as f:
        json.dump(settings, f)
    # User settings are left out (--setting-sources project), so no installed plugin loads: only the
    # folder given by --plugin, if any.
    cmd = f"claude --setting-sources project --settings {SCRATCH}/settings.json --model {a.model}"
    if a.plugin:
        cmd += f" --plugin-dir {os.path.abspath(a.plugin)}"
    with live_server.Isolated(keep=a.keep) as isolated:
        tmux("new-session", "-d", "-s", SESSION, "-x", str(WIDTH), "-y", str(HEIGHT), "-c", SCRATCH,
             *isolated.tmux_env, cmd)
        try:
            code = run(bool(a.plugin))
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


def run(has_plugin):
    s = wait_for(lambda s: "trust this folder" in s or has_prompt(s), "the first screen")
    if "trust this folder" in s:
        keys("Down")
        time.sleep(0.3)
        keys("Enter")
    wait_for(has_prompt, "the prompt")
    time.sleep(3)

    # While idle, the command runs: its output row is what a run looks like.
    type_line(COMMAND)
    time.sleep(5)
    wait_for(idle, "the prompt after the idle run")
    before = len(runs(rows()))
    if before == 0:
        raise RunFailed(f"{COMMAND} typed while idle left no run in the transcript")
    print(f"ok: {COMMAND} typed while idle ran")

    type_line("Run the shell command `sleep 20` with the Bash tool, then reply with the one word FINISHED.")
    wait_for(lambda s: "sleep 20" in s and "esc to interrupt" in s, "the sleep to start", timeout=90)
    time.sleep(2)
    type_line(COMMAND)
    print(f"typed {COMMAND} while the turn ran")
    screens = []
    wait_for(lambda s: finished(s) and idle(s) and "queued" not in s, "the turn to end", timeout=180, seen=screens)
    # A command still queued when the turn ends runs now.
    time.sleep(8)
    screens.append(screen())

    rs = rows()
    ran = len(runs(rs)) - before
    joins = joined(rs)
    toast = any(TOAST in s for s in screens)
    print(f"runs of {COMMAND} after the idle one: {ran}")
    print(f"rows showing it joined the turn as text: {', '.join(joins) or 'none'}")
    if has_plugin:
        print(f"the threads toast saying it did not run: {'shown' if toast else 'not shown'}")
    failures = []
    if joins:
        failures.append(f"CHANGED: {COMMAND} typed in the terminal joined the running turn as text")
    if ran != 1:
        failures.append(f"CHANGED: {COMMAND} typed in the terminal ran {ran} times after the turn, not once")
    if has_plugin and toast:
        failures.append("FAIL: the threads toast said a command that waits for the turn's end did not run")
    if not failures:
        print(f"ok: {COMMAND} typed in the terminal while a turn ran waited and ran once the turn ended")
        return 0
    print("\n".join(failures))
    return 1


if __name__ == "__main__":
    sys.exit(main())
