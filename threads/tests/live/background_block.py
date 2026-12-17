"""Checks, in a live Claude Code session, that a thread blocked on background work is unblocked when that
work ends, and that Claude is told so.

The unit tests fake the engine's events. This check runs the real engine, which decides what a tool
call's result holds, which prompt a task's notification arrives as, and what each turn's end lists as
still in flight. It loads the threads plugin and asks Claude for one turn that opens two threads, starts
a background command (`sleep 15`) and a background subagent, and blocks one thread on each by the id
its tool's result gave. Once both have ended and the session is idle, it reads the session's
transcript for:

- the thread tool's answers, which name each task by its description in a "Blocked on" status;
- a request to the model that tells Claude a thread is unblocked by the task ending, for each thread.

    python3 -I threads/tests/live/background_block.py [--plugin DIR] [--model sonnet] [--keep]

It runs on a tmux server of its own (tmux -L background-block). --keep leaves the session running for a
look by eye, `tmux -L background-block attach`; end it with `tmux -L background-block kill-server` and
remove /tmp/background-block-scratch and the session's transcript folder,
projects/-tmp-background-block-scratch under the Claude Code config folder ($CLAUDE_CONFIG_DIR, or
~/.claude). A store the threads plugin made is removed when the run ends, unless --keep.

The session runs its threads server on a scratch port, so the run never reaches the server on 7402
(live_server.py); a run that finds that server changed afterwards fails.

Exits 0 when both threads were blocked and then unblocked with Claude told, 1 when something else
happened, and 2 when the run itself failed.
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

SESSION = "background-block"
SCRATCH = "/tmp/background-block-scratch"
CONFIG = os.path.expanduser(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude")
TRANSCRIPTS = os.path.join(CONFIG, "projects", "-tmp-background-block-scratch")
STORE = os.path.join(CONFIG, "plugins", "store")
STORE_PREFIX = "threads_inline-"
WIDTH, HEIGHT = 160, 45
PROMPT = (
    "This is a test of the threads plugin. Do these steps in order, with no other tool calls. "
    "1. Open thread build (title Build, summary 'Build the site.', status 'Starting the build.') and "
    "thread review (title Review, summary 'Review the site.', status 'Starting the review.') with "
    "mcp__threads__thread. "
    "2. In one message, call Bash with command 'sleep 15', description 'Sleep fifteen seconds' and "
    "run_in_background true, and call Agent with subagent_type general-purpose, model haiku, "
    "description 'Count to three', prompt 'Reply with the words one two three and nothing else.' and "
    "run_in_background true. "
    "3. Block thread build on the Bash command's background task id, and thread review on the agent's "
    "agentId, each with mcp__threads__thread and blocked_by. "
    "4. Reply under [[build]] with the one word STARTED and end your turn. "
    "Never call blocked_by again or unblock a thread yourself, even when a task's result reaches you: "
    "wait until the threads plugin tells you a thread is unblocked. Then set its status to "
    "'Resuming the work.' and reply under its tag with the one word RESUMED."
)
EXPECT = {
    "build": '"Sleep fifteen seconds"',
    "review": '"Count to three"',
}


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


def wait_for(pred, what, timeout=120.0):
    end = time.time() + timeout
    while time.time() < end:
        s = screen()
        if pred(s):
            return s
        time.sleep(0.5)
    raise RunFailed(f"timed out waiting for {what}; last screen:\n{screen()}")


def has_prompt(s):
    return any(l.startswith("❯") for l in s.splitlines())


def idle(s):
    return "esc to interrupt" not in s and has_prompt(s)


def transcript():
    """The session's transcript as text, the only one in the scratch folder's project."""
    text = ""
    for path in glob.glob(os.path.join(TRANSCRIPTS, "*.jsonl")):
        with open(path, encoding="utf-8") as f:
            text += f.read()
    return text


def read_store():
    try:
        return {n for n in os.listdir(STORE) if n.startswith(STORE_PREFIX)}
    except FileNotFoundError:
        return set()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--plugin", default=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                    help="the threads plugin folder to load")
    ap.add_argument("--model", default="sonnet")
    ap.add_argument("--keep", action="store_true")
    a = ap.parse_args()

    tmux("kill-session", "-t", SESSION, check=False)
    shutil.rmtree(SCRATCH, ignore_errors=True)
    shutil.rmtree(TRANSCRIPTS, ignore_errors=True)
    stored = read_store()
    os.makedirs(SCRATCH)
    settings = (
        '{"model": "%s", "alwaysThinkingEnabled": false, "promptSuggestionEnabled": false, '
        '"spinnerTipsEnabled": false, "autoMemoryEnabled": false, '
        '"permissions": {"allow": ["Bash(sleep 15)", "Agent", "mcp__threads"]}}' % a.model
    )
    with open(os.path.join(SCRATCH, "settings.json"), "w") as f:
        f.write(settings)
    # User settings are left out (--setting-sources project), so no installed plugin loads: only the
    # folder given by --plugin.
    cmd = (f"claude --setting-sources project --settings {SCRATCH}/settings.json --model {a.model} "
           f"--plugin-dir {os.path.abspath(a.plugin)}")
    with live_server.Isolated(keep=a.keep) as isolated:
        tmux("new-session", "-d", "-s", SESSION, "-x", str(WIDTH), "-y", str(HEIGHT), "-c", SCRATCH,
             *isolated.tmux_env, cmd)
        try:
            code = run()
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


def run():
    s = wait_for(lambda s: "trust this folder" in s or has_prompt(s), "the first screen")
    if "trust this folder" in s:
        keys("Down")
        time.sleep(0.3)
        keys("Enter")
    wait_for(has_prompt, "the prompt")
    time.sleep(3)
    tmux("send-keys", "-t", SESSION, "-l", PROMPT)
    time.sleep(0.8)
    keys("Enter")
    wait_for(lambda s: "STARTED" in s, "the first turn's reply", timeout=240)
    # Both tasks end, each in a turn of its own; then the session stays idle.
    end = time.time() + 240
    while time.time() < end:
        text = transcript()
        if all(f"Unblocked threads: [[{t}]]" in text or f"[[{t}]]: the background task" in text for t in EXPECT) \
                and idle(screen()):
            break
        time.sleep(2)
    time.sleep(5)
    text = transcript()
    failures = []
    for thread, name in EXPECT.items():
        blocked = f"Blocked on {name}".replace('"', '\\"')
        if blocked not in text:
            failures.append(f"FAIL: no thread tool answer names [[{thread}]]'s task as {name}")
        told = (f"[[{thread}]] (the background task {name}".replace('"', '\\"') in text
                or f"[[{thread}]]: the background task {name}".replace('"', '\\"') in text)
        if not told:
            failures.append(f"FAIL: Claude was never told that [[{thread}]] is unblocked by {name} ending")
        else:
            print(f"ok: [[{thread}]] was blocked on {name}, and Claude was told when it ended")
    if failures:
        print("\n".join(failures))
        print("The thread tool's answers, for a look:")
        for line in text.splitlines():
            try:
                r = json.loads(line)
            except ValueError:
                continue
            content = (r.get("message") or {}).get("content")
            for c in content if isinstance(content, list) else []:
                if isinstance(c, dict) and c.get("type") == "tool_result" and "[[" in str(c.get("content")):
                    print(f"- {str(c.get('content'))[:300]}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
