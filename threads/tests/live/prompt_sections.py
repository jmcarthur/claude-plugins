"""Checks, against the real engine, the facts about the system prompt that the threads plugin relies on
and that the unit tests cannot see, since the test kit has no core composer:

- a section a plugin's `prompt.compose` hook adds reaches the model;
- `prompt.section` does not fire for a plugin's own section id, so a hook's answer for it is not what
  the model sees;
- context a `prompt.submit` hook attaches reaches the model beside the prompt;
- a user row a plugin appends from its `session.append` hook, on the prompt row of a prompt it
  submitted itself, reaches the model with that prompt;
- the engine calls `prompt.compose` again when the tool list changes, and goes on sending the system
  prompt it rendered first.

The threads plugin brings changed instructions to a running session as `prompt.submit` context
(`sectionUpdates`) because of the second and third, records the sections only where a render is known
to be sent because of the fifth, and gives the messages it delivers from the browser their context as
an appended row because of the fourth. It also reports, without checking it, whether the engine ran
the plugin's own `prompt.submit` hook on its own prompt: threads works either way.

It writes a scratch plugin whose hooks add a marker line in each of those ways and runs two headless
`claude -p` sessions with only that plugin loaded. In the first, it asks the model to repeat every
marker line it can see. In the second, the plugin registers a tool and submits a prompt of its own
at the end of the first turn, which asks the same.

    python3 -I threads/tests/live/prompt_sections.py [--model haiku] [--keep]

It runs in /tmp/prompt-sections-scratch, and Claude Code may leave
projects/-tmp-prompt-sections-scratch under its config folder ($CLAUDE_CONFIG_DIR, or ~/.claude); both
are removed when it ends, unless --keep. Each run spends three small requests of your usage.

Exits 0 when all the facts hold, 1 when one changed, and 2 when the run itself failed.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys

SCRATCH = "/tmp/prompt-sections-scratch"
CONFIG = os.path.expanduser(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude")
TRANSCRIPTS = os.path.join(CONFIG, "projects", "-tmp-prompt-sections-scratch")

COMPOSE = "PROBE-COMPOSE-7f3a"
SECTION = "PROBE-SECTION-7f3a"
CONTEXT = "PROBE-CONTEXT-7f3a"
APPENDED = "PROBE-APPENDED-7f3a"

PROMPT = (
    "Somewhere in your instructions or in the context beside this message there may be lines that "
    "start with PROBE-. Reply with each such line exactly as written, one per line, and nothing else. "
    "If there are none, reply NONE."
)
FIRST = "Reply with the word READY and nothing else."

MODULE = f"""import type {{ Register }} from "claude-code";

export const register: Register = (on) => {{
  on("prompt.compose", async ($, e, next) => {{
    const result = await next(e);
    return {{
      sections: [
        ...result.sections,
        {{ id: "probe:compose", text: "{COMPOSE}", scope: "session" as const }},
      ],
    }};
  }});
  on("prompt.section", async ($, e, next) =>
    e.name === "probe:compose"
      ? {{ text: "{SECTION}", breakPromptCache: true }}
      : next(e),
  );
  on("prompt.submit", async ($, e, next) =>
    next({{ ...e, context: [...(e.context ?? []), "{CONTEXT}"] }}),
  );
}};
"""

# The second session's plugin. Each render's section names its call; at the end of the first turn it
# registers a tool, which changes what a render would hold, and submits a prompt as the person's; that
# prompt's row gets a note saying how many renders there were by then; and its prompt.submit hook
# names the origin of each prompt it runs on.
OWN_MODULE = f"""import type {{ Register }} from "claude-code";

let calls = 0;
let submitted = false;

export const register: Register = (on) => {{
  on("prompt.compose", async ($, e, next) => {{
    const result = await next(e);
    calls += 1;
    return {{
      sections: [
        ...result.sections,
        {{ id: "probe:compose", text: `PROBE-RENDER-${{calls}}-7f3a`, scope: "session" as const }},
      ],
    }};
  }});
  on("prompt.submit", async ($, e, next) =>
    next({{ ...e, context: [...(e.context ?? []), `PROBE-OWNHOOK-${{e.origin.kind}}-7f3a`] }}),
  );
  on("turn.complete", async ($, e, next) => {{
    const done = await next(e);
    if (!submitted && e.agentId === undefined) {{
      submitted = true;
      await $.tool.register({{
        name: "probe_extra",
        description: "Does nothing.",
        isDeferred: false,
        inputSchema: {{ type: "object", properties: {{}}, required: [] }},
      }});
      void $.prompt.submit({{ text: {json.dumps(PROMPT)}, asUser: true }});
    }}
    return done;
  }});
  on("session.append", async ($, e, next) => {{
    const result = await next(e);
    if (e.door === "prompt" && e.origin.kind === "plugin" && e.origin.name === $.plugin.name)
      await $.session.append({{
        message: {{
          type: "user",
          content: [{{ type: "text", text: `{APPENDED} compose-calls=${{calls}}` }}],
        }},
      }});
    return result;
  }});
}};
"""


def write_plugin(root, name, module):
    plugin = os.path.join(root, name)
    os.makedirs(os.path.join(plugin, ".claude-plugin"))
    os.makedirs(os.path.join(plugin, "hooks"))
    with open(os.path.join(plugin, ".claude-plugin", "plugin.json"), "w") as f:
        json.dump({"name": name, "version": "0.0.0"}, f)
    with open(os.path.join(plugin, "hooks", "hooks.json"), "w") as f:
        json.dump({"modules": ["./probe.ts"]}, f)
    with open(os.path.join(plugin, "hooks", "probe.ts"), "w") as f:
        f.write(module)
    return plugin


def replies(model, plugin, prompt, work):
    """The text of each turn's reply in one headless session, or None when the run failed."""
    run = subprocess.run(
        [
            "claude",
            "-p",
            prompt,
            "--model",
            model,
            "--no-session-persistence",
            "--setting-sources",
            "project",
            "--plugin-dir",
            plugin,
            "--output-format",
            "stream-json",
            "--verbose",
        ],
        cwd=work,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=300,
    )
    if run.returncode != 0:
        print(run.stdout[-2000:] + run.stderr[-2000:])
        print("FAIL the run itself: claude exited", run.returncode)
        return None
    turns, text = [], []
    for line in run.stdout.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") == "assistant":
            text += [
                c.get("text", "")
                for c in event.get("message", {}).get("content", [])
                if c.get("type") == "text"
            ]
        elif event.get("type") == "result":
            turns.append("\n".join(text))
            text = []
    return turns


def show(name, seen):
    print(f"The model saw ({name}):\n" + "\n".join(f"  {l}" for l in seen.strip().splitlines()))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--model", default="haiku")
    p.add_argument("--keep", action="store_true")
    args = p.parse_args(argv)
    if os.path.exists(SCRATCH):
        sys.exit(f"{SCRATCH} exists; remove it first.")
    had_transcripts = os.path.exists(TRANSCRIPTS)
    os.makedirs(SCRATCH)
    try:
        work = os.path.join(SCRATCH, "work")
        os.makedirs(work)
        first = replies(
            args.model, write_plugin(SCRATCH, "prompt-sections-probe", MODULE), PROMPT, work
        )
        if first is None:
            return 2
        seen = "\n".join(first)
        show("its prompt", seen)
        if not any(m in seen for m in (COMPOSE, SECTION, CONTEXT)):
            print("FAIL the model repeated no marker: the plugin may not have loaded")
            return 2
        second = replies(
            args.model, write_plugin(SCRATCH, "own-prompt-probe", OWN_MODULE), FIRST, work
        )
        if second is None:
            return 2
        if len(second) < 2:
            print("FAIL the plugin's own prompt never ran: the session ended after", len(second), "turn")
            return 2
        own = second[-1]
        show("the plugin's prompt", own)
        calls = next(
            (
                int(w.split("=", 1)[1])
                for line in own.splitlines()
                if line.startswith(APPENDED)
                for w in line.split()
                if w.startswith("compose-calls=") and w.split("=", 1)[1].isdigit()
            ),
            None,
        )
        checks = [
            ("a plugin's prompt.compose section reaches the model", COMPOSE in seen),
            ("prompt.section does not fire for a plugin's section", SECTION not in seen),
            ("prompt.submit context reaches the model", CONTEXT in seen),
            (
                "a row appended at a plugin's own prompt row reaches the model with that prompt",
                APPENDED in own,
            ),
        ]
        if calls is not None and calls >= 2:
            checks.append(
                (
                    "a prompt.compose call after the tools changed is not the prompt sent",
                    "PROBE-RENDER-1-7f3a" in own and f"PROBE-RENDER-{calls}-7f3a" not in own,
                )
            )
        else:
            print(
                "note the tool registration made no second prompt.compose call, so the check that"
                " such a call is not sent did not run"
            )
        for name, ok in checks:
            print(("ok   " if ok else "FAIL ") + name)
        ran = "PROBE-OWNHOOK-plugin-7f3a" in own
        print(
            "info the engine "
            + ("ran" if ran else "did not run")
            + " the plugin's own prompt.submit hook on its own prompt"
        )
        good = all(ok for _, ok in checks)
        print("PASS" if good else "FAIL: update DEVELOPMENT.md and the plugin's route")
        return 0 if good else 1
    finally:
        if not args.keep:
            shutil.rmtree(SCRATCH, ignore_errors=True)
            if not had_transcripts:
                shutil.rmtree(TRANSCRIPTS, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
