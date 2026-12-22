# Development

This page is for working on the plugins themselves: the checks to run, then
notes per plugin. Each plugin's `docs/reference.md` describes its behavior.

## Checks

Run `sh bin/check` before sending a change. It runs the checks below, keeps each
one's whole output in a log file, prints the whole output of each check that
fails, and exits 1 when any does. `sh bin/check threads` runs only that plugin's
checks, with the type check and Prettier. `--also FILE` adds the checks that
FILE lists, one per line as a name and a command. The checks:

```
sh bin/typecheck
claude plugin test haskell
claude plugin test rootcause
claude plugin test runway
claude plugin test threads
claude plugin test tidy
python3 -m unittest discover -s haskell/tests
python3 -m unittest discover -s rootcause/tests
python3 -m unittest discover -s runway/tests
python3 -m unittest discover -s threads/tests
python3 -m unittest discover -s tidy/tests
npx prettier --check .
```

- Format with `npx prettier --write .`. The repo's style is Prettier's, set by
  `.prettierrc`; `.prettierignore` leaves out the plugin types that Claude Code
  writes. Run it twice when a file still differs: on some long expressions
  Prettier needs a second pass.
- The type check takes a few seconds and fails on a type error. It runs
  `npx typescript` (nothing is installed globally) against the engine
  declarations that the bundled `plugin-authoring` skill unpacks under
  `${TMPDIR:-/tmp}/claude-<uid>/bundled-skills/`, so the skill must have loaded
  in some session since the last reboot.
- The `.claude-plugin/types` folder that each `tsconfig.json` extends exists
  only after an interactive session loads the plugin, so `tsc -p rootcause` does
  not work on a fresh clone. `claude plugin test` does not report all type
  errors.
- Run `claude plugin validate <plugin>` at release only: it is slow and does not
  check types.
- Change the version in `<plugin>/.claude-plugin/plugin.json` with each release
  that changes the plugin, so that installed copies update.

## Constraints for scripts and command text

- A plugin install may drop a script's exec bit, so hooks call a script through
  its interpreter (`python3 -I`, `sh`). The plugin's session start sets the exec
  bit on `rootcause/bin/rootcause`, which the agent runs bare. Repo scripts such
  as `bin/typecheck` run through `sh`.
- Claude Code asks for approval on a Bash command with a `{` followed by a quote
  before the next `}`, even under an allow rule. Text that tells the session to
  give a command structured input uses `key: value` lines, not JSON.

## haskell

- `claude plugin test haskell` runs the hooks module's tests;
  `python3 -m unittest discover -s haskell/tests` runs the command's, against a
  fake ghcid that speaks the server protocol. They start real background
  supervisors under a scratch `HASKELL_PLUGIN_DIR` and stop them at the end.
- The command speaks to ghcid's `--server` socket: newline-delimited JSON, a
  request `{"type":"diagnostics"}` and its reply of the same type, among the
  `diag` lines the server pushes after each reload. The request and
  `--server-socket` come from the ghcid fork that the README names; stock ghcid
  answers the request with an `err` line, and the command says to install the
  fork.
- `haskell/tests/test_haskell_lsp.py` tests `haskell-lsp` against a stand-in for
  haskell-language-server, and, when `haskell-language-server-wrapper` is on the
  `PATH`, against the real one: rooted at one scratch project, it asks about a
  file of a sibling project, which a single haskell-language-server answers with
  nothing. That case takes a few seconds.
- `haskell/lib/haskell_project.py` holds the project-root rule that both
  commands use. They load it from their own path, as they run under
  `python3 -I`.

## rootcause

- `claude plugin test rootcause` runs the hooks module's tests. It runs only
  `*.test.ts` files, and a test file can import nothing but its own files and
  `claude-code`, so it cannot run the command's tests. Run those with
  `python3 -m unittest discover -s rootcause/tests`.
- The command check above ("Contains brace with quote character", Claude Code
  2.1.302) shapes the agent's prompt: a test checks every example in it against
  that pattern (`BRACE_WITH_QUOTE` in `rootcause/tests/test_rootcause.py`).
  Checked against 2.1.302 with
  `claude -p --permission-mode default --allowedTools 'Bash(rootcause:*)'`: the
  JSON heredoc was refused, and the text form of `start`, `answer` and
  `conclude` ran.
- To measure use, count the analysis files by status:

  ```
  python3 -c 'import collections, glob, json, os; print(collections.Counter(json.load(open(f))["status"] for f in glob.glob(os.path.expanduser("~/.claude/rootcause/analyses/*.json"))))'
  ```

- The README's screenshot, `rootcause/docs/media/analysis.png`, comes from
  `python3 -I rootcause/docs/media/screenshot.py`. It records a made-up analysis
  in a scratch `ROOTCAUSE_DIR`, serves it on a spare port, and has headless
  Chrome take the picture. Take it again after a change to how the page draws.

## runway and tidy

- Each ships alone, so each has its own copy of the small helpers (logging,
  `home`, options parsing). They cooperate without a plugin dependency:
  - Runway gives its note to hand off before a limit only while `$.tool.list()`
    lists tidy's `mcp__tidy__handoff`.
  - Tidy reads the last switch time from runway's
    `~/.claude/runway/switch/last-switch.json`, and reads a usage limit from
    Claude Code's events itself.
- Facts they rely on that can change without an error:
  - claude-swap's `list --json` format and its `cswap auto` process name
    (`runway/hooks/accounts.ts`, checked against claude-swap 0.29.0).
  - No prompt cache lasts more than an hour (`LONGEST_CACHE_LIFETIME` in
    `runway/hooks/limitnote.ts`).
  - Claude Code's prompt-cache lifetime rules, checked against 2.1.296, and the
    cache price ratios: a read at 0.1 and a write at 1.25 or 2 times input for
    every model (`tidy/hooks/cache.ts`).
  - A model id falls in cswap's model-specific window whose label it contains,
    such as `claude-fable-5-1` in `Fable` (`isInScope` in
    `runway/hooks/switching.ts`).
  - A subagent's limit reaches the plugin as `classic.StopFailure` with
    `agent_id`, and the rate-limit headers carry no model-specific window.
  - A limit reaches the plugin as `classic.StopFailure` with `rate_limit`, or as
    a main turn ending in an error while a window shows at least 99%
    (`runway/hooks/register.ts`, `tidy/hooks/register.ts`).
  - `$.tool.list()` lists a tool that another plugin registered with
    `$.tool.register` (`hasHandoffTool` in `runway/hooks/register.ts`).

## threads

- The instructions (`SECTION` in `threads/hooks/register.tsx`), the tool
  descriptions, the tool results and the refusals share their terms through
  constants in `threads/hooks/model.ts` (`REPLY_TEXT`, `TURN_MESSAGES`,
  `SEVERAL`, `NARRATION_RULE`), so a rule reads the same everywhere. A new check
  of a turn's end states its rule in `SECTION` first: the test of `RULE_STATED`
  in `register.test.tsx` names the sentence for each kind of check, and does not
  compile until a new kind has one.
- The web page's diagrams and math come from libraries kept in
  `threads/web/vendor/` as their authors publish them, each with its license:
  Mermaid 12.4.0 (`mermaid/mermaid.min.js`, from the npm package's `dist/`) and
  KaTeX 0.19.1 (`katex/katex.min.js`, `katex.min.css` and the `.woff2` files of
  `fonts/`, from its `dist/`), and for charts d3 7.9.2 (`d3/d3.min.js`) and
  Observable Plot 0.6.19 (`plot/plot.umd.min.js`), each from its package's
  `dist/`. To update one, unpack the new version with
  `npm pack <name>@<version>`, copy the same files over, update the versions
  here, write the new hashes with
  `find . -type f ! -name SHA256SUMS ! -name .prettierrc | sed 's|^\./||' | LC_ALL=C sort | xargs sha256sum > SHA256SUMS`
  run in the folder, and check a diagram, a formula and a chart in the web
  fixture in light and dark themes. `threads/tests/test_vendor.py` fails when a
  file differs from `SHA256SUMS`. The server names them by a hash of their
  contents, so a browser never keeps an old copy. The folder's own `.prettierrc`
  sets `requirePragma`, so Prettier leaves the files alone from any working
  directory; the root `.prettierignore` alone covers only runs from the root.
- A thread can be blocked on the main conversation's background work by the
  task's id. Checked on Claude Code 2.1.348: a background command's result
  carries `backgroundTaskId`, a background subagent's `agentId` with status
  `async_launched`, a workflow's `taskId`, a monitor's `taskId`; the Stop hook's
  `background_tasks` lists each task in flight with the same `id`; a task's
  notification is a prompt of origin `task-notification` holding `<task-id>` and
  `<status>`; a background subagent's report is a meta prompt of origin `peer`
  framed as `<agent-message from="<agent id>">` (another session's message is
  framed as `<cross-session-message>`), or, while a turn runs, a
  `queued_command` attachment with that origin. Its transcript row's origin
  names `senderTaskId`, but the origin a hook gets does not (checked on Claude
  Code 2.1.346), so the plugin reads the frame. SendMessage that resumes a
  subagent returns `resumedAgentId` and no launch status, and a subagent can
  also run again from the agents view or when the engine wakes it, so before a
  `blocked_by` names a task the book holds as ended, or an id the book holds
  nothing for, the plugin reads `$.agent.list`. ScheduleWakeup is for `/loop`
  mode only, so a refusal that suggests a way to wait names CronCreate or a
  background command instead.
- Every `$.state.get` of one dispatch reads the state as it stood at one moment,
  so a hook's read of the book's head can be older than a write that landed
  meanwhile. A book in pieces is written into a bank that neither the head it
  read nor the module copy's own last landed head names (three banks a copy), a
  read never replaces the cached book with one whose state version is lower, and
  a mark beside each bank's pieces names the write that set them, so pieces read
  at another moment fail to join. The overlapping-write test in
  `register.test.tsx` fakes a dispatch that reads an older moment.
  `threads/tests/live/background_block.py` checks the launch and end shapes
  against the installed Claude Code.
- The book learns of background work from the tool call that starts it
  (`startedTask`), in the main conversation and, for a subagent, background
  command or monitor that a subagent starts, in that subagent's loop, under its
  id as `parent`; the turn-end list (`background_tasks`) and `$.agent.list` only
  reconcile. The turn-end list includes running subagents that other subagents
  started, but only those that run while a turn of the main conversation ends,
  so it cannot be the only source. A change that rests on what Claude Code sends
  a hook (a list's members, a result's shape, which loop a call comes from)
  needs one live run of the case before release, in a scratch session, beside
  the tests that fake that data. Where the plugin relies on an order of events
  inside Claude Code, the tests' fake engine models each order of the race (as
  the interrupt test does for a message taken in before and after the stop), and
  the code comment names the Claude Code version the order was seen on.
- Claude Code puts the plugin's name before each line of `$.ui.log` in the
  transcript (`threads: …`, checked on Claude Code 2.1.332), so a logged text
  does not start with it.
- `threads/bin/threads-server` has its tests in
  `threads/tests/test_threads_server.py`
  (`python3 -m unittest discover -s threads/tests`), on scratch Claude Code
  folders with invented sessions. Suites run at once in several checkouts, so a
  test binds port 0 and stops only a server it started (by `/api/quit` or its
  pid); a test checks this. It reads files that Claude Code writes and documents
  nowhere, checked against 2.1.330:
  - The plugin store, `~/.claude/plugins/store/threads_<install>.json`: a JSON
    object whose `sessions` maps a session id to the time of its last save, and
    whose other keys hold each session's drafts, version and the like, and
    `book:<session id>` a book that has no book file (the types in
    `threads/types/index.d.ts`). There is one file per install source, so a
    session can appear in two. A file can be caught mid-write, in which case the
    server keeps what it read before. The server never writes it.
  - The books themselves are the server's own files,
    `<threads dir>/books/<session id>.json`, which the hooks write through
    `threads-server book` (stdin, as `$.fs.write` takes 4 MiB at most) and read
    back with `$.fs.read` in ranges; the server writes them as ASCII so that a
    range never cuts a character.
  - The unread count in `unread_threads` repeats `isRead` from `hooks/model.ts`,
    so change them together.
  - The transcript and the live registry (`~/.claude/sessions/<pid>.json`), as
    for rootcause's server.
  - The transcript route (`transcript_rows`) reads each line of the JSONL
    transcript, checked against 2.1.332: an assistant row holds one block in
    `message.content` (`text`, `thinking` or `tool_use` with `id`, `name` and
    `input`), with the row's `uuid`; a user row holds a string or blocks, and a
    result comes as a `tool_result` block with `tool_use_id` and `is_error` in a
    user row; `origin.kind` names a user row's sender, and `task-notification`
    marks a background task's notice; `isMeta` and `isSidechain` mark rows that
    are not the conversation; a `task_status` attachment carries `description`
    and `status`. A row of another shape is left out, so a change in these shows
    as missing rows, not an error.
  - The book has no flag for a running turn: `turn.n` counts the user's prompts,
    and `finishedTurn` is the count when a thread last closed or a question was
    last settled, not when a turn ended. So the hooks write
    `working:<session id>` to the store, true at the main conversation's
    `turn.start` and false at its `turn.complete` and at the session's end, and
    the server reads that, with `running`. The test kit cannot raise turn
    events, so no register test covers those two hooks.
- The system prompt, checked live on 2.1.332 with a headless `claude -p` run of
  a scratch plugin: `prompt.section` fires only for core's named sections, never
  for the sections a plugin's `prompt.compose` adds, which go out as composed;
  and the prompt is rendered at a session's start and at each compaction, never
  at `/reload-plugins`. `prompt.compose` is also called again when the tool list
  changes, and its answer is not sent: the session keeps the prompt it rendered.
  So the plugin's changed instructions reach a running session as
  `prompt.submit` context (`sectionUpdates`), against a record of section
  digests written only where a render is known to be sent: at the process's
  first `session.start`, after a compaction, and when `sectionUpdates` brings
  them. The test kit has no core composer, so no register test can show these
  facts. The live check `threads/tests/live/prompt_sections.py` checks the first
  and the recompose, that `prompt.submit` context reaches the model, and that a
  row a plugin appends at its own prompt's row does too.
- The session-start hook runs `threads-server follow` with `$.process.spawn` and
  submits each message it prints. Under `claude plugin test` nothing of the host
  runs, so the tests answer `process.spawn` and `process.run` themselves. Two
  processes on one session (a resumed session still open elsewhere) would each
  follow it, and each would submit the same message once. A message from the
  browser is the one prompt threads submits itself, so it draws with the
  plugin's label described below, and its context (the threads, the waiting
  questions, changed sections) goes in as a user row the hooks append at its
  prompt row, since the `prompt.submit` hook leaves the plugin's own prompts
  alone (below).
- Facts it relies on that can change without an error, checked against the
  transcript of a live session on 2.1.322. The register test "real row shapes"
  pins them.
  - A reply reaches the plugin as `session.append` rows on the door `response`,
    one per response, whose text blocks are all its reply text. Thinking is
    stored redacted, so text the model only thought never arrives.
  - A typed prompt is a row on the door `prompt` holding the typed text alone.
    The context a `prompt.submit` hook attaches is a `hook_additional_context`
    attachment row of its own.
  - A message typed while a turn runs raises `prompt.submit` with `turnId` and
    joins the turn as an attachment row named `queued_command`, whose content is
    the engine's rendering, which contains the typed text.
  - A plugin's `$.prompt.submit` made while a turn runs never joins that turn:
    it waits until the session is idle and starts a turn of its own, and no call
    takes it back. Checked on 2.1.339, where no transcript holds a
    `queued_command` row from a plugin.
  - Prompts a plugin submits back to back, with no wait between the calls, enter
    one turn, each as its own prompt row, in the order of the calls, whether the
    session is idle or the calls are made in a `turn.complete` hook. A plugin
    that awaits each before submitting the next gets a turn for each: the next
    waits behind the turn the first started. Checked on 2.1.339.
  - A plugin's own `$.prompt.submit` need not run its own `prompt.submit` hook:
    on 2.1.332 the browser's messages never did, and the live check reports
    whether its probe's prompt did. Its prompt row does reach the plugin's
    `session.append` hook, and a user row `$.session.append` adds there goes out
    with that prompt's request.
  - A plugin's own `$.command.run`, made from work that its `session.start` or
    one of its `command.run` hooks started (such as threads' follower), runs
    none of that plugin's `command.run` hooks: only other plugins' hooks see it,
    with origin kind `plugin`. The engine's types say only the calling hook is
    skipped. One made from a `turn.complete` hook does run the plugin's own
    hooks, and so does a command the person types. Checked on 2.1.347. A plugin
    that must act after a command it runs does so where it awaits the call, as
    `followOutbox` does after the page's `/reload-plugins`.
  - A transcript message's `ui.render` `requestId` is its row's `uuid`, which
    `$.ui.scroll` takes.
  - `classic.Stop` with `block` continues the turn.
  - After the person interrupts a turn, a Stop stands until they type a prompt
    of their own: a plugin's `$.prompt.submit` resolves with `{ drop }`, the
    reason "the session was stopped and nobody has sent input since", without
    entering, and `$.command.run` rejects. Checked on 2.1.332. threads holds a
    browser message that is dropped (`followOutbox` in
    `threads/hooks/register.tsx`).
- Facts about filtering the transcript, checked live on 2.1.330.
  - A transcript row whose `ui.render` hook returns an empty tree draws nothing:
    hidden rows leave no blank line or gap between the rows around them.
  - `$.ui.scroll` moves the transcript only while the person's press is still
    dispatched: `filterTo` calls it before it awaits anything. Called after a
    wait, it answers `{ deny: "not person-initiated" }`. A `{ key }` target in a
    transcript row is denied as well, so the plugin scrolls to rows by
    `requestId` and estimates their heights (`scrollFor`, `aboveMiddle`).
  - The scroll is applied after the redraw that the filter's change causes, and
    a row taller than the window shows its top.
  - `e.viewport.isFullscreen` is false on the terminal's main screen, where the
    plugin does not filter (`filters`).
  - In fullscreen, a process keeps drawing the rows from before a compaction it
    made; a new process (`--continue`, `--resume`) draws only what the
    compaction kept and the rows after it, so the Earlier block stands in for
    the rest.
  - The band gets `ui.scroll` from the wheel only while its tree is taller than
    `maxRows`; the engine then draws its own `↓ n more` row and scrolls the
    whole tree. So the band's list draws whole and leaves the scrolling to the
    engine, with no titles pinned.
- A prompt a plugin sends with `$.prompt.submit` draws in the transcript with a
  `Prompt from the <name> plugin` label beside the `UserMessage` site, read from
  the engine of Claude Code 2.1.332. A hook's tree replaces only the site, so a
  row the filter hides with an empty tree still shows its label, and no render
  component covers the label. So threads sends no prompt of its own: Send
  answers fills the prompt box (`sendAnswers`), and the person's Enter sends it
  as typed. A message from the browser is the exception: it has no prompt box to
  go through.
- Facts about what drawing costs, read from the engine of Claude Code 2.1.332;
  its declarations do not say them.
  - A state read copies the whole value into the plugin: a structured clone to
    the hooks worker, then a copy into the plugin's context, with no cache by
    version. A `derive` copies each of its sources on every read. A long
    session's book takes milliseconds to read.
  - A state write redraws every drawing that read the key, even when the value
    did not change.
  - The transcript mounts every row whose hook drew an empty tree between the
    rows it shows, since it counts them as no height, so a filtered view of a
    long session mounts thousands of hidden rows.
  - So no transcript row reads the book. Each reads `rowIndex` and its own
    member of `rows` (an ask's row, its question's member of `questions`), which
    `writeRows` writes from the book after each change of it, only where they
    changed; only the first row drawn after a compaction reads the book, for the
    Earlier block. A change that leaves the book as it was writes nothing
    (`writeBook`). The register test "a row's drawing reads none of the book"
    counts the reads and writes.
- Only the band (`AbovePrompt`) and a pane are told which transcript the main
  view shows (`e.props.view.agentId`, set while a subagent's is in view, checked
  on Claude Code 2.1.332); transcript rows and `prompt.submit` are not. The band
  writes it to `viewing` a moment later (`noteViewing`), and the rows and the
  prompt hook read that. At every drawing the band compares what it is told with
  what `viewing` holds, and writes again until they agree.
- A write made from a timer that a drawing set, with that drawing's `$`, is
  refused (`denied: it was made while ui.render is being dispatched`) while a
  drawing is under way, checked on Claude Code 2.1.332. In a long session the
  main view is drawing most of the time, so these writes often fail: the view
  note, the read marks (`noteSeen`), `cardsShown`, the store's copy of the book
  and the rows' state. Each is tried again `RETRY_MS` later until it lands
  (`writeFailed` notes the refusal in the debug log). The register tests' engine
  cannot refuse a write, so no test covers the retries.
- A hook that throws or outruns its budget (10 seconds of its own time, and 30
  seconds of `$` calls on `ui.render`, on Claude Code 2.1.332) is skipped: the
  engine draws the row itself, and `prompt.submit` passes the prompt on without
  the threads' context. Every drawing hook and the prompt hook carry a `.catch`
  that says so once in the transcript (`hookFailed`), as do a failed write of
  the rows' state and a card drawn from the book because its member was missing
  (`logOnce`). A key of the rows' state counts as written only once its write
  lands.
- A row's drawing reports whether it is on screen, but the plugin writes what it
  learns from that (read marks, `cardsShown`) a moment later from a timer
  (`noteSeen`, `noteCard`), not from inside the drawing: in the register tests'
  engine, a state write made while a row draws does not reach the band.
- A typed prompt that a `prompt.submit` hook drops, checked on Claude Code
  2.1.331: the transcript gains a `Prompt dropped by a hook: <reason>` row, and
  the text goes back into the prompt box once the hook has answered, so a
  `$.prompt.fill` made inside the hook is undone. The plugin empties the box a
  moment later (`emptyBox`) when it keeps notes on their cards.
- Before sending a change to the web page, run
  `NODE_PATH=<folder holding playwright> sh threads/tests/live/web-fixture/check.sh`.
  It runs the page's Playwright checks in Chromium and Firefox against the web
  fixture, which it serves on a free port and stops, in about half a minute;
  `bin/check` runs it when an `--also` file lists it.
- A change to a behavior that a live check under `threads/tests/live/` covers
  extends that check to cover the change, and runs it before release.
- An optional live check, `python3 -I threads/tests/live/filter_view.py`, runs a
  real Claude Code session on a small model in tmux. It presses threads' rows in
  the band and checks that the main view shows only that thread, that the band
  names the filter, and that the Unread line lands near the middle of the
  screen. It spends usage and takes a few minutes;
  `threads/tests/live/README.md` describes it.
- The browser tour's GIFs come from `threads/docs/media/web/`: `run.mjs` plays
  `script.mjs`, an invented session in which both the person's steps and
  Claude's are scripted, against the real web UI and a scratch `threads-server`,
  and `assemble.py` makes a desktop and a phone GIF of each video. It calls no
  model, and every run makes the same frames; its README says what it needs. The
  threads README shows copies in the top-level `media/threads-tour/`, kept
  outside the plugin so that installs do not carry them. Make them again after a
  change to how the web UI draws.
