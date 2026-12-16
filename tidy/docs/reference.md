# tidy reference

How tidy works, in detail. For what it does and how to start, see the
[README](../README.md).

## Handoff

A handoff replaces the session's context with a document the model writes, in
place of the summary that Claude Code writes when it compacts. The model writes
it at the end of a turn, with the whole conversation in view and its tools at
hand, so it can check the state of the work before it describes it.

- **The handoff tool and skill.** The model calls `mcp__tidy__handoff` with
  `handoff`, a Markdown document. The tool's description is short: what the tool
  does, when to call it, and to load the `tidy:handoff` skill first. The skill
  holds the template, with these sections, in order:
  - **Goal**: what you asked for and why, quoted where it can be, and what
    finishes it.
  - **Standing instructions**: every directive you gave in the session, numbered
    I1, I2, …, quoted near-verbatim with where it came from, and tagged
    `[active]`, `[superseded by I<n>]` or `[withdrawn]`.
  - **Decisions**: what was decided, who decided it and why, numbered D1, D2, ….
    A changed decision reads was → became → why. A question nobody decided stays
    open.
  - **State**: what is done, each item with how the model checked it, and
    anything unchecked marked UNVERIFIED.
  - **In progress**, **Next steps** (only the planned ones; a step that waits on
    you still waits), **Dead ends and gotchas**, and **Key files**.

  The skill also tells the model to check the state before it writes, to put
  durable facts where later sessions find them, to cover what it had to look up
  since the last handoff, to point to files, commits and records rather than
  copy them, to keep the instructions and decisions complete and the rest short,
  to write no identifier it has not seen, and to name secrets but never their
  values. In a session with [threads](../../threads/README.md), the handoff
  names the threads in play and leaves their history to `mcp__threads__recall`.

- **Checks.** Tidy refuses a handoff that lacks a section, or that leaves out an
  I or D number of the previous handoff, so instructions and decisions survive
  any number of handoffs. Each refusal names the `tidy:handoff` skill. After
  three refusals in a row tidy takes the handoff and notes what its checks found
  in the handoff's header.
- **What the next context holds.** When the turn ends, tidy runs `/compact`, and
  its hook answers the compaction with:
  - a note saying that the context was replaced by a handoff the model wrote,
    when, and where it is saved; that its claims about files, commands and
    background work were true when written and should be checked before acting
    on them; where the text copy of the transcript is; to start the
    `tidy:recall` agent with a specific question whenever the handoff says
    nothing about something the model needs, before it guesses or asks you
    again; and that a step waiting on you still waits;
  - the handoff, under a header that tidy writes: its number, the time and
    working folder, the transcript's path, the text copy's folder, and the
    earlier handoffs;
  - the turn's final message, word for word.

  Claude Code re-attaches no files after it. It is the same session: the
  transcript, background work and what plugins keep for the session (threads,
  for one) carry on.

- **Files.** Each handoff is saved as
  `~/.claude/tidy/handoffs/<session-id>/<n>.md`.
- **When it runs.** The handoff runs when the turn ends, and the turn's final
  message stays verbatim after it. Then tidy submits a prompt that continues the
  session: the model's `resume` prompt, or one that says to go on with the
  handoff's next step. With `wait: true`, which the model gives when nothing
  must start the session at once (at a stop at a usage limit, for one), tidy
  submits none. Claude Code refuses a plugin's prompt while you have interrupted
  the session and not typed since; if it refuses this one, tidy says so in a
  toast and passes the prompt to Claude with its next tool call.
  - If you sent a message during the turn (typed, over Remote Control, or from a
    plugin that sends it as yours, such as the threads pane), tidy refuses the
    call once. The model then answers your message before the handoff can drop
    it.
  - If another Stop hook (a `/goal` check, for one) continues the turn, tidy
    ends the turn anyway and passes the hook's reason on after the handoff.
  - If tidy cannot install the handoff, Claude Code compacts with its own
    summary, told to keep the handoff whole, and tidy says so.
- **Other compactions.** A compaction that tidy did not start (a `/compact` you
  type, Claude Code's autocompaction, or another plugin's) gets a handoff too,
  unless `handoffEveryCompaction` is off. See "Handoffs that a fork writes"
  below.

## Handoffs that a fork writes

When Claude Code compacts the main conversation and tidy did not start the
compaction, tidy's hook asks a fork of the session (`$.model.fork`, the same
model and context, with no tools) to write the handoff, and puts it in place of
Claude Code's summary.

- **The fork's prompt.** It says who started the compaction, passes on what you
  typed after `/compact` (or a plugin's instructions) as what to keep or stress,
  and holds the `tidy:handoff` skill's text and the previous handoff. Since the
  fork cannot run tools, it takes each claim from the conversation, says where
  the conversation last checked it, and marks anything unchecked UNVERIFIED.
- **Checks.** Tidy checks the fork's handoff as it checks the model's, and sends
  a refused one back to the fork with what the checks found. After three
  refusals it takes a handoff that has every section, with the problems in its
  header.
- **What the next context holds.** The same as after the model's own handoff,
  except that tidy's note says that a fork wrote it, and its claims were true
  when the conversation last checked them. Tidy submits no prompt afterwards:
  after a `/compact` the session waits for you, and after an autocompaction in
  the middle of a turn the turn goes on.
- **When the fork fails** (it cannot fork, as right after `/clear`, the request
  fails, or its answer lacks a section after three refusals), Claude Code's own
  summary stands, told to keep the previous handoff's numbered instructions and
  decisions, and tidy tells the model with its next tool call.
- **Compactions prepared ahead of time.** Claude Code can prepare its next
  compaction in the background before the context fills, and, with
  `idleCompaction` on, put that prepared compaction in place while the session
  is idle, before the prompt cache expires. Tidy has the fork write the handoff
  when Claude Code prepares the compaction, while the cache is warm, and keeps
  it as `precomputed.md` beside the handoffs. When Claude Code puts the prepared
  compaction in place, tidy saves the handoff under its number and forks nothing
  more. If the conversation no longer holds what the preparation ran over, tidy
  forks again. While the model's own handoff waits for the end of its turn, tidy
  turns the preparation down.
- **Hooks of your own.** A compaction that tidy answers does not reach Claude
  Code's own summarizer, so a `PreCompact` hook in your settings does not run
  for it.

## The text copy and the recall agent

After each handoff, tidy writes a plain-text copy of the session's transcript
before it to `~/.claude/tidy/handoffs/<session-id>/transcript/`, in files
`part-01.txt` and on of at most 2,000,000 characters each.

- The copy holds your messages, the model's replies, every tool call and its
  whole output, and earlier summaries and handoffs. Subagents' rows and hook
  notes are left out.
- Each entry opens with one line, `## <date> <time> <role>`, the role being
  `User`, `Claude`, `Tool call <tool>`, `Tool result <tool>`, `Summary`,
  `Handoff` or `Compaction`, so that Grep finds an entry by time, role or tool.
- Each handoff rewrites the copy to cover everything before it.

The `tidy:recall` agent answers a question from the session's past. Its
description tells the model to start it when the handoff or summary in its
context says nothing about something it needs (the reason for a decision, your
exact words, an earlier error or result, what was tried), before it guesses,
before it asks you something you may have answered, and when you mention
something it cannot see. The agent has every tool and the session's model. It
searches the text copy, the handoff files, and the raw transcripts under
`~/.claude/projects/`, which also hold other sessions. It quotes your words
exactly, with times, says plainly what it could not find, and reports briefly.

Claude Code deletes transcripts after `cleanupPeriodDays` (30 days unless set
otherwise); the text copy and the handoffs stay until you delete them.

## Asking for a handoff

Tidy never hands off on its own. It asks the model to, in two ways: a suggestion
at a boundary, from `compactNudgeTokens` (350k tokens unless set), and an urge
at every turn's end, from `handoffUrgeTokens` (500k unless set). Past
`handoffUrgeTokens` only the urge comes. With Claude Code's autocompaction off,
these are the only thing that keeps the context from filling.

### Suggestions at a boundary

When the context is at least `compactNudgeTokens`, tidy asks the model once, at
the end of the turn, to hand off before a wait or after recorded work (a commit
or push). It asks at most once every 30 minutes.

- A wait is what Claude Code reports in flight when the turn ends: background
  work of any kind (subagents, which run in the background by default, shells,
  monitors, workflows) or a scheduled wakeup.
- Tidy asks once per wait. A wait goes on through the turns that end with any of
  its work still in flight, and ends when all of it has ended or you send a new
  request.
- Work that was already in flight at the last turn end starts no new wait, so a
  long-lived monitor, dev server or `/loop` asks once.
- **Before a limit.** Tidy does not suggest handing off before a limit itself.
  With [runway](../../runway/README.md) installed as well, runway tells the
  model when a usage window near its limit resets after the prompt cache
  expires, and the model can hand off with tidy's tool before the stop.

### The urge past the limit

When the context is at least `handoffUrgeTokens`, tidy blocks the end of every
turn once, boundary or not and with no spacing, and tells the model to hand off
before the turn ends: to load the `tidy:handoff` skill and call
`mcp__tidy__handoff`. The model may instead say in one line why it cannot hand
off now, as when the turn waits on you; tidy asks again at the next turn's end.

When the context passes `handoffUrgeTokens` during a turn, tidy puts a note with
the next tool result, once each time the context passes the limit: to get to a
good point to suspend the work as directly as it can, rather than completing the
task it is on, choosing the point that makes the handoff simplest to write, and
to hand off there.

A session that starts or resumes past the limit gets only the urge at the turn's
end.

`handoffUrgeTokens` 0 turns both off.

## Cache keep-alive

When a turn ends with background work in flight (a background shell or agent, a
workflow, a monitor) or a wakeup scheduled, the session waits. Its prompt cache
expires after an hour (five minutes on some setups), and the turn that the
work's report starts would then write the whole context to the cache again.
While the session waits, tidy reads the cache just before it expires with a
one-line fork of the main thread (`$.model.fork`), so that the cache stays warm.

- **Cost cap.** A read costs a tenth of a cache write's price per token, and an
  hour's write costs twice the input price, so one write buys 20 pings (12 for
  the five-minute cache). Tidy stops after `keepaliveBudget` writes' worth of
  pings in one wait and lets the cache expire. However long the wait lasts, this
  costs at most about twice what the best choice would have cost in hindsight.
- **When it pings.** Tidy pings only between turns, only for a context of 20k
  tokens or more, and never for a session that waits only for you.
  - A new main request ends the wait and starts a new budget.
  - After a compaction the cache holds nothing, so tidy pings nothing until a
    request caches the context again.
  - While a usage limit stops the session, which tidy reads from Claude Code's
    own events, it pings nothing until the next main turn starts.
- **After an account switch.** A switch moves the login to an account whose
  cache holds nothing of the session. When runway switches accounts, it records
  the time in `~/.claude/runway/switch/`. Tidy reads it there, never writes it,
  and pings nothing until a request caches the context again. Without runway
  there are no such files and nothing to read.
- **Lifetime.** Tidy detects the lifetime as Claude Code chooses it: an hour for
  a subscriber, five minutes otherwise, none with `DISABLE_PROMPT_CACHING`, and
  the choices of `FORCE_PROMPT_CACHING_5M`, `CLAUDE_CODE_PROMPT_CACHE_TTL` and
  `ENABLE_PROMPT_CACHING_1H`. Claude Code also drops a subscriber to five
  minutes while it draws extra usage, which no plugin API reports. If you
  usually draw extra usage, set `cacheTtlMinutes` to 5.

Each ping is a `keepalive` event in the log, with its usage: a ping whose
`cache_read_input_tokens` is near zero found the cache already gone.

Tidy logs its events to `~/.claude/tidy/<session-id>.jsonl`. Past 5 MB the log
moves to `<session-id>.jsonl.1`, replacing the one before.
