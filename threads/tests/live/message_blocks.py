"""Prints the blocks of each assistant message in a stretch of a Claude Code transcript, in order, with
the kind each thinking block's signature names, and the narration notes of the threads hook among them.

Use it to check a narration note: whether the message before the tool call held reply text (a text
block) or only a narration (a thinking block whose signature names the kind narration).

    python3 -I threads/tests/live/message_blocks.py TRANSCRIPT (--at TIME | --note UUID) [--minutes N]

TRANSCRIPT is a session's .jsonl file. --at TIME ends the stretch at an ISO 8601 time in UTC, such as
2026-01-02T10:30:00; --note UUID ends it at the transcript row of that uuid. The stretch starts
--minutes before its end, 5 by default.
"""

import argparse
import base64
import json
import sys
from datetime import datetime, timedelta

NOTE = "came as narration, not reply text"


def when(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00").split("+")[0])


def kind(block):
    if block.get("type") != "thinking":
        return block.get("type", "?")
    head = (block.get("signature") or "")[:64].replace("-", "+").replace("_", "/")
    try:
        raw = base64.b64decode(head[: len(head) - len(head) % 4])
    except ValueError:
        raw = b""
    label = "narration" if b"narration" in raw else "thinking"
    return label if (block.get("thinking") or "").strip() else f"{label} (empty)"


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("transcript")
    end = p.add_mutually_exclusive_group(required=True)
    end.add_argument("--at")
    end.add_argument("--note")
    p.add_argument("--minutes", type=float, default=5)
    a = p.parse_args()
    rows = []
    with open(a.transcript, encoding="utf-8") as f:
        for line in f:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if isinstance(r, dict) and r.get("timestamp"):
                rows.append(r)
    if a.note:
        hit = [r for r in rows if str(r.get("uuid", "")).startswith(a.note)]
        if not hit:
            sys.exit(f"No row with uuid {a.note}.")
        stop = when(hit[0]["timestamp"])
    else:
        stop = when(a.at)
    start = stop - timedelta(minutes=a.minutes)
    for r in rows:
        t = when(r["timestamp"])
        if not start <= t <= stop:
            continue
        stamp = r["timestamp"][11:19]
        if r.get("type") == "assistant":
            m = r.get("message") or {}
            for b in m.get("content") or []:
                text = b.get("text") or b.get("thinking") or b.get("name") or ""
                print(f"{stamp} {m.get('id', '?')} {kind(b):18} {text.strip()[:90]!r}")
        elif NOTE in json.dumps(r.get("attachment") or {}):
            print(f"{stamp} note {r.get('uuid')}")


if __name__ == "__main__":
    main()
