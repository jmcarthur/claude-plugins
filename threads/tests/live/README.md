# Live checks and the threads server

A live check that loads the threads plugin, `filter_view.py`,
`midturn_command.py`, `reload_button.py`, `restart_button.py` and
`background_block.py`, starts its Claude Code session with `THREADS_PORT` set to
a scratch port (`live_server.py`), so the session's threads server runs there
and the run never reaches the server on 7402 that your own sessions use. When it
ends, it stops the scratch server and checks that the server on 7402 has the
version and process it had before the run; if not, the run fails. It only reads
7402, with `GET /api/version`. Another session that starts a newer threads
during the run also changes that server, and fails the check too.

# Live filter check

An optional check, run by hand, that a press on a thread's row in the band
filters the main view to that thread in a live Claude Code session, against the
real engine rather than the unit tests' stand-in. It checks what the unit tests
cannot see: which rows the screen draws, the band, and where the scroll leaves
the Unread line.

It needs `tmux` and a working `claude` on the `PATH`. It runs a real Claude Code
session on a small model, so each run spends some of your usage. It writes to
`/tmp/filter-view-scratch` and to `projects/-tmp-filter-view-scratch` under the
Claude Code config folder (`$CLAUDE_CONFIG_DIR`, or `~/.claude`), and removes
both when it ends, unless you pass `--keep`. A plugin loaded from a folder keeps
its threads in a store of its own, `plugins/store/threads_inline-*.json` under
the config folder, each session's apart. The run's session stays there as a book
of its own: the run never writes the store back, so a session running the plugin
from a folder at the same time keeps what it wrote. A store the run made is
removed when it ends, unless you pass `--keep`.

From the repository root:

```
python3 -I threads/tests/live/filter_view.py [--plugin DIR] [--model MODEL] [--keep]
```

- `--plugin DIR`: the threads plugin folder to load. It defaults to the folder
  that holds this script's `tests/`.
- `--model MODEL`: the model Claude Code runs on, `haiku` by default.
- `--keep`: leave the session running to look at by eye, with
  `tmux -L filter-view attach`. End it with `tmux -L filter-view kill-server`,
  and remove the two folders above yourself.

## What it does

- It starts Claude Code in fullscreen in a tmux server of its own
  (`tmux -L filter-view`), in `/tmp/filter-view-scratch`, 200 columns by 50
  rows.
- It uses project settings only, so no installed plugin loads, an installed
  threads included: only the folder given by `--plugin`.
- It has Claude open threads `alpha` and `beta` and reply under each, and waits
  for the band's list.
- It presses `beta`'s row and checks that beta's reply shows, alpha's is hidden,
  the band's filter line names `beta`, and the Unread line shows.
- It presses `alpha`'s row, which reads alpha's reply, then the band's
  `✕ show all`, and checks that the band's filter line goes.
- It has Claude reply twice more under `alpha`, a short reply and a long one,
  presses `alpha`'s row again, and checks that the Unread line lands in the
  middle half of the screen and that beta's reply is hidden.

Presses are mouse clicks, sent as SGR escapes through tmux. A run takes a few
minutes.

## Results

- Exit 0, a pass, prints `ok` for each check and ends `PASS`.
- Exit 1, a failure, prints `FAIL` on each check that failed, and the row the
  Unread line was found on.
- A wait that times out exits with the last screen.

# Live prompt check

`prompt_sections.py` checks the facts about the system prompt that the threads
plugin relies on and that the unit tests cannot see, since the test kit has no
core composer: a section a plugin's `prompt.compose` hook adds reaches the
model; `prompt.section` does not fire for a plugin's own section id; context a
`prompt.submit` hook attaches reaches the model; a user row a plugin appends
from its `session.append` hook, at the row of a prompt it submitted itself,
reaches the model with that prompt; and a `prompt.compose` call made after the
tool list changed is not the system prompt sent. The plugin brings changed
instructions to a running session as `prompt.submit` context, records which it
sent only where a render is known to be sent, and gives the messages it delivers
from the browser their context as an appended row because of these. Run it
before a change that relies on how Claude Code builds the prompt, and after a
Claude Code update that touches it.

It needs a working `claude` on the `PATH`. It writes scratch plugins whose hooks
add marker lines in those ways and runs two headless `claude -p` sessions on a
small model, each with one plugin loaded. In the first it asks the model to
repeat the marker lines it can see. In the second the plugin registers a tool at
the end of the first turn and submits a prompt of its own that asks the same.
Each run spends three small requests of your usage. It works in
`/tmp/prompt-sections-scratch` and removes it, and any
`projects/-tmp-prompt-sections-scratch` under the Claude Code config folder,
when it ends, unless you pass `--keep`.

```
python3 -I threads/tests/live/prompt_sections.py [--model MODEL] [--keep]
```

It prints what the model saw and `ok` or `FAIL` for each fact, and whether the
engine ran the plugin's own `prompt.submit` hook on its own prompt, which the
plugin does not rely on. Exit 0 is a pass; 1 means a fact changed, so
DEVELOPMENT.md and the plugin's route need updating; 2 means the run itself
failed.

# Live mid-turn command check

`midturn_command.py` checks what Claude Code does with a slash command typed in
the terminal while a turn runs, which the threads plugin's toast for a command
that did not run relies on. It runs `/reload-plugins` once while idle, to see
how a run looks in the transcript, then asks for a turn that runs `sleep 20`
with the Bash tool and types `/reload-plugins` again while it sleeps. Once the
turn has ended it reads the session's transcript.

Checked against Claude Code 2.1.332: a slash command typed in the terminal
during a turn waits in the queue and runs once the turn ends, and the plugin
shows no toast for it. A slash command sent from elsewhere, such as Remote
Control, can instead reach the running turn as text and never run, which is the
case the toast is for. The check cannot send a command that way.

It needs `tmux` and a working `claude` on the `PATH`, and spends one small turn
of your usage. It loads no plugin unless given `--plugin DIR`, and then watches
the screen for the threads toast as well. It writes to
`/tmp/midturn-command-scratch` and `projects/-tmp-midturn-command-scratch` under
the Claude Code config folder, and removes both, and any plugin store the run
made, when it ends, unless you pass `--keep`.

```
python3 -I threads/tests/live/midturn_command.py [--plugin DIR] [--model MODEL] [--keep]
```

It prints how many times the command ran after the turn, the transcript rows
that show it joining the turn as text, and, with `--plugin`, whether the toast
showed. Exit 0 means the command waited and ran once, with no toast; 1 means the
engine or the plugin did something else, so the plugin's route and
`docs/reference.md` need updating; 2 means the run itself failed.

# Live background block check

`background_block.py` checks that a thread blocked on background work is
unblocked when the work ends, and that Claude is told so, against the real
engine: what a tool call's result holds, which prompt a task's notification
arrives as, and what each turn's end lists as still in flight. It loads the
threads plugin and asks Claude for one turn that opens two threads, starts a
background command (`sleep 15`) and a background subagent, and blocks one thread
on each by the id its tool's result gave. Once both have ended, it reads the
session's transcript for the thread tool's answers, which name each task by its
description, and for what told Claude that each thread is unblocked: the context
of the task notification's prompt, or the check at a turn's end.

Checked against Claude Code 2.1.348: a background command's notification arrives
as a prompt of its own, which carries the context; a background subagent's
report arrives as a prompt the plugin gives no context, so the check at the end
of that turn tells Claude.

It needs `tmux` and a working `claude` on the `PATH`, and spends a few small
turns of your usage, on Sonnet by default: Claude on Haiku often skips a step or
unblocks a thread itself. Even so, a failed run prints the thread tool's
answers, to tell a step Claude skipped from a fault of the plugin's. It writes
to `/tmp/background-block-scratch` and `projects/-tmp-background-block-scratch`
under the Claude Code config folder, and removes both, and any plugin store the
run made, when it ends, unless you pass `--keep`.

```
python3 -I threads/tests/live/background_block.py [--plugin DIR] [--model MODEL] [--keep]
```

Exit 0 means both threads were blocked and then unblocked with Claude told; 1
means something else happened; 2 means the run itself failed.

# Web page fixture

`web-fixture/serve.py` runs `threads-server` on port 7499 (not the real
server's 7402) against invented sessions, so the page can be looked at without a
Claude Code session: `python3 -I threads/tests/live/web-fixture/serve.py`. It
prints the entry page's URL and the first session's, which holds every kind of
thread and question card.

With `--large`, the first session is long and busy: a book of about 2 MB and a
transcript of about 20 MB, which grows by a row every 0.3 seconds while it
serves. `web-fixture/send_check.mjs` checks the page against it with Playwright:
it holds each send's POST back for three seconds and checks that the Send button
says Sending and does nothing more, that the box empties and the message shows
as Sending within 300 ms, that the message then waits to be delivered, and that
a failed send gives its text back, in a thread, in the whole conversation and on
a phone. It also counts what the page fetches in ten seconds while the session
grows. It prints JSON and exits 1 when a check fails:

```
python3 -I threads/tests/live/web-fixture/serve.py --port 7493 --large &
NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/send_check.mjs http://127.0.0.1:7493
```

`SEND_CHECK_BROWSER` names a Playwright channel such as `chrome`, or a Chromium
executable, and `SEND_CHECK_SHOTS` a folder for a screenshot of each state.

`web-fixture/type_check.mjs` checks the page's text boxes against the same
fixture, in Chromium and in Firefox, which lay out and scroll differently. In
every message box, on a desktop and on a phone, it presses Shift-Enter between
two words and Enter at the start of the text, and checks that both new lines
stay; it types a command (`! echo hi`) key by key and deletes it, and checks
that the box keeps the focus and every key. With an option picked, it types a
note over many lines and checks after every key that the caret's line is in view
of every scroller around it. It prints what failed and exits 1, or prints `ok`:

```
python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/type_check.mjs http://127.0.0.1:7493
```

`TYPE_CHECK_BROWSERS` lists the browsers to run (`chromium,firefox` by default);
Firefox needs `npx playwright install firefox` once.

`web-fixture/markup_check.mjs` checks that a paragraph draws its markup on every
line, not only its first: the fixture's last reply in the parser thread holds a
shared image, a link to a shared file and a question's id on the second line of
a paragraph, and each must draw as an image that loads, a link and a chip. It
prints what failed and exits 1, or prints `ok`:

```
python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/markup_check.mjs http://127.0.0.1:7493
```

`MARKUP_CHECK_BROWSERS` lists the browsers to run, as `TYPE_CHECK_BROWSERS`
does.

`web-fixture/layout_check.mjs` checks how a session's page is laid out. At
desktop width: a header of one row, the box behind the session's name, the
questions' text in the inbox, a run of updates that folds, and question cards in
which nothing scrolls. At phone width: the bar of views at the foot of the
screen. It prints what failed and exits 1, or prints `ok`:

```
python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/layout_check.mjs http://127.0.0.1:7493
```

`LAYOUT_CHECK_BROWSERS` lists the browsers to run, as `TYPE_CHECK_BROWSERS`
does.

`web-fixture/align_check.mjs` checks that your messages line up with Claude's.
In the fixture's db-choice thread, at desktop width, the text of every message
must start level with its time. At phone width, the text of each of your
messages must start as far below its header as Claude's does. In the whole
conversation, each of your bordered boxes must have as much room above its text
as below. It prints what failed and exits 1, or prints `ok`:

```
python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/align_check.mjs http://127.0.0.1:7493
```

`ALIGN_CHECK_BROWSERS` lists the browsers to run, as `TYPE_CHECK_BROWSERS` does.

`web-fixture/focus_check.mjs` checks that each message box shows its whole focus
ring. At desktop width it focuses the thread's box, the whole conversation's and
a question discussion's, and reads the pixels across the middle of each edge:
the ring's color must show on all four sides, not covered by what sits next to
the box. It prints what failed and exits 1, or prints `ok`.
`FOCUS_CHECK_BROWSERS` lists the browsers to run, as `TYPE_CHECK_BROWSERS` does.

`web-fixture/upload_check.mjs` checks attached files: a file picked with the
thread box's attach button uploads, Send queues the words with an image link to
it, and the queued message draws the image; a file pasted into a question's
discussion box attaches there and leaves the focus in the box; one dropped on
the whole conversation attaches to its box, and × takes it off. It prints what
failed and exits 1, or prints `ok`. `UPLOAD_CHECK_BROWSERS` lists the browsers
to run, `chromium` by default.

`web-fixture/discard_check.mjs` checks taking back an answer: an option picked
on a card and sent locks the card while the answer waits, and Discard on the
waiting message unlocks it with the option still picked. It prints what failed
and exits 1, or prints `ok`. `DISCARD_CHECK_BROWSERS` lists the browsers to run,
`chromium` by default.

`web-fixture/morph_check.mjs` checks the morph that merges each redraw into the
page: in a scratch element, lists of unkeyed nodes before and after a keyed node
are dropped, added and changed while the keyed node's input holds the focus, and
the keyed node must never be moved and its input must keep the focus.
`MORPH_CHECK_BROWSERS` lists the browsers to run, as `TYPE_CHECK_BROWSERS` does.

`web-fixture/live_check.mjs` runs against the fixture's live mode
(`serve.py --live`), in which the db-choice thread loses its oldest reply from
before q3 and gains a new one every 0.7 seconds, as a thread at its history
bound does. At desktop width it types key by key into q3's discussion box, its
answer note and an option's note while the updates arrive, and fails when a box
loses the focus, a key is lost, the card moves on screen, or too few updates
arrived. `LIVE_CHECK_BROWSERS` lists the browsers to run, as
`TYPE_CHECK_BROWSERS` does.

`web-fixture/check.sh` runs every check above but `send_check` against a fixture
of its own on a free port, and `live_check` against a second one in live mode,
stops each fixture when its checks end, and exits 1 when any fails. Run it
before sending a change to the page, or list it in a `bin/check --also` file:

```
NODE_PATH=<folder holding playwright> sh threads/tests/live/web-fixture/check.sh
```

# Live reload button check

An optional check, run by hand, that the web page's **Reload plugins** button
runs `/reload-plugins` in a live Claude Code session that loads the threads
plugin: once, at once while the session is idle, and only after the turn ends
while Claude works; and that once the reload has loaded a newer version of
another plugin of threads' marketplace, the session's row no longer says it is
behind. It loads a copy of threads from a scratch marketplace beside a second
plugin, `reload-sibling`, raises that plugin's version on disk, and checks that
the row names it as behind. It posts what the button posts to the session's own
scratch threads server, reads the session's transcript for runs of the command,
and reads the row again. Checked against Claude Code 2.1.348.

It needs `tmux` and a working `claude` on the `PATH`, and spends a few turns of
a small model. From the repository root:

```
python3 -I threads/tests/live/reload_button.py [--plugin DIR] [--model MODEL] [--keep]
```

`--plugin DIR` defaults to the threads folder that holds this script. It exits 0
when each reload ran once and when it should, 1 when something else happened,
and 2 when the run itself failed. Its scratch folder, transcript and store go as
`midturn_command.py`'s do, under the names `reload-button`, and so does its
scratch marketplace, `/tmp/reload-button-market`.

# Live restart check

`restart_button.py` checks that the page's Restart button restarts a live
session: its Claude Code process exits, and the same session comes back with
`--resume` in a detached tmux session on your default tmux server, takes in a
message the page sent after the restart, and replies to a prompt typed there in
the same transcript. It posts what the button posts to the session's own scratch
threads server, so the session need not run an older Claude Code. Checked
against Claude Code 2.1.354.

It needs `tmux` and a working `claude` on the `PATH`, and spends a few turns of
a small model. From the repository root:

```
python3 -I threads/tests/live/restart_button.py [--plugin DIR] [--model MODEL] [--keep]
```

`--plugin DIR` defaults to the threads folder that holds this script. It exits 0
when the session restarted as it should, 1 when something else happened, and 2
when the run itself failed. Its scratch folder, transcript and store go as
`midturn_command.py`'s do, under the names `restart-button`; the restarted tmux
session and the session's restart record go too, unless `--keep`, which prints
how to attach to it.

# Message blocks

`message_blocks.py` prints the blocks of each assistant message in a stretch of
a session's transcript, in order, with the kind each thinking block's signature
names (`narration` or `thinking`), and the hook's narration notes among them. It
shows whether the message before a tool call held reply text or only a
narration, which Claude cannot tell from its own context.

```
python3 -I threads/tests/live/message_blocks.py TRANSCRIPT (--at TIME | --note UUID) [--minutes N]
```

- `--at TIME`: end the stretch at a UTC time, such as `2026-01-02T10:30:00`.
- `--note UUID`: end it at the row of that uuid, or of a uuid that starts so.
- `--minutes N`: how far back the stretch starts, 5 by default.
