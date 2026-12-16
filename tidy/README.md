# tidy

Tidy looks after a Claude Code session's context. It gives the model a tool to
replace its context with a handoff it writes, in place of a compaction summary,
and an agent that looks up in the transcript what a handoff left out. It
suggests handing off at natural boundaries, and keeps the prompt cache warm
while the session waits on background work, so that the work's report does not
pay to cache the whole context again.

## Install

```
claude plugin marketplace add jmcarthur/claude-plugins
claude plugin install tidy@jmcarthur
```

Then run `/reload-plugins` in each open session. Tidy needs no setup. The
[top-level README](../README.md#install) covers updating.

## Quick start

1. Ask the model to hand off: "hand off, then carry on with the tests". It
   checks the state of the work, writes a handoff with fixed sections (the goal,
   your standing instructions, decisions and their reasons, the state, the next
   steps, dead ends, key files), as the `tidy:handoff` skill says, and calls
   `mcp__tidy__handoff`. When the turn ends, the handoff replaces the context,
   in the same session.
2. Work as usual. Once the context reaches 350k tokens, tidy asks the model to
   hand off at the end of a turn that recorded work (a commit, say) or that
   starts a wait on background work. Past 500k tokens, it tells the model to
   hand off at the end of every turn.
3. Start background work that outlasts the prompt cache, such as a long build in
   a background shell. Tidy keeps the cache warm while it runs.

Every compaction becomes a handoff. When you type `/compact`, or Claude Code
compacts on its own, a fork of the session writes the handoff in place of Claude
Code's summary; if the fork fails, Claude Code's summary stands. Tidy never
hands off on its own: it asks the model to. If you turn Claude Code's
autocompaction off, tidy's requests are the only thing that keeps the context
from filling. Never set `DISABLE_COMPACT`: it also turns off `/compact`, which a
handoff runs.

## How it works

- A compaction that tidy did not start (a typed `/compact`, autocompaction,
  including one Claude Code prepares ahead of time or puts in place while the
  session is idle) gets a handoff that a fork of the session writes, with no
  tools, from the `tidy:handoff` skill's text.
- Tidy checks each handoff before it takes it: every section must be there, and
  every numbered instruction and decision of the previous handoff must still be
  listed. It saves each handoff under `~/.claude/tidy/handoffs/<session-id>/`.
- After a handoff the context holds a note from tidy, the handoff and the turn's
  final message, and nothing else of the conversation. Then tidy submits a
  prompt that continues the session: the model's `resume` prompt, or one that
  says to go on with the handoff's next step. With `wait: true` it submits none.
- After each handoff tidy writes a plain-text copy of the transcript before it.
  When the model needs something the handoff left out, it starts the
  `tidy:recall` agent, which searches that copy, the handoffs and the raw
  transcripts, and answers with quotes and times.
- Tidy suggests handing off at most once every 30 minutes, and once per wait.
  Past `handoffUrgeTokens` it tells the model to hand off at the end of every
  turn, and once with a tool result in the turn that passes it. The model may
  answer in one line why it cannot, as when the turn waits on you.
- While the session waits on background work or a scheduled wakeup, tidy reads
  the cache just before it expires. Per wait, it spends at most
  `keepaliveBudget` cache writes' worth of reads.
- With [runway](../runway/README.md), runway can tell the model to hand off
  before a long usage limit, and tidy knows the cache is gone after runway
  switches accounts.

Tidy logs its events to `~/.claude/tidy/<session-id>.jsonl`.

## Settings

Set these in `/config`, or under `pluginConfigs["tidy@jmcarthur"].options` in
`~/.claude/settings.json`. An empty or out-of-range number gives its default,
and a toast at session start names it.

| Setting                  | Default | Meaning                                                                              |
| ------------------------ | ------- | ------------------------------------------------------------------------------------ |
| `compactNudgeTokens`     | 350000  | Smallest context for a handoff suggestion at a boundary. 0 stops them.               |
| `handoffUrgeTokens`      | 500000  | Context past which tidy tells the model to hand off at every turn's end. 0 stops it. |
| `cacheTtlMinutes`        | empty   | Overrides the detected cache lifetime, in minutes. 0 stops keep-alive.               |
| `keepaliveBudget`        | 1       | Most that keep-alive may spend in one wait, in cache writes. 0 stops it.             |
| `handoffEveryCompaction` | true    | A fork writes a handoff for compactions that tidy did not start.                     |

## More

The [reference](docs/reference.md) covers the details: the handoff's sections
and checks, the text copy and the recall agent, what counts as a boundary and a
wait, how a message you send during the turn is protected, the keep-alive's cost
cap, and how tidy detects the cache's lifetime.
