# threads reference

How threads works, in detail. For what it does and how to start, see the
[README](../README.md).

- [Why](#why)
- [Parts of the screen](#parts-of-the-screen)
- [How it works](#how-it-works)
- [Using it](#using-it)
- [State](#state)
- [The local server](#the-local-server)
- [Known limits](#known-limits)

## Why

A long session mixes several lines of thought in one transcript. When you come
back, Claude reminds you that it waits for answers, but the context of each
question is somewhere above, often explained under another topic. Plugins that
keep a list of open questions show the question without its context, and leave
Claude to keep the list current, which it forgets to do.

## Parts of the screen

The rest of this page uses these names.

- **Main view:** the chat transcript. **Filtered** to a thread, or to one
  question's **subthread**, it draws only what that thread or subthread holds.
- **Band:** the rows above the prompt box. While the main view is filtered, its
  **filter line** says what to, with a line below it for each of the filter's
  questions waiting on you. Then comes the **list** of threads: a **stats line**
  (counts), the **column titles**, and a **thread row** for each thread; ▸
  beside one unfolds a **subthread row** per question. The **closed fold**,
  `▸ n closed`, holds the closed threads you have read. A rule in the prompt
  box's color runs across the band's top, and while the main view is filtered a
  dim one parts the filter line and its questions from the list.

## How it works

- **Threads.** A session has a flat set of threads, and none of them stands for
  the session as a whole: every message belongs to the thread of the work it is
  about.
  - Claude opens a thread for each question or piece of work that can be settled
    on its own.
  - It keeps a summary of what the thread is, and a one-line status of what is
    happening on it now. The status starts with a verb as if after "I am"
    ("Testing the fix"), and never says what is done. A status or an outcome is
    one line of at most 60 characters.
  - While questions of a thread wait on you, its status is yours, derived from
    them ("Waiting on q3, q6"), and Claude cannot set it; asking drops the
    status Claude had set. Every other open thread has a status Claude sets.
    Setting a status again unchanged confirms it. A status alone does not let a
    turn end: see the turn's end, below.
  - A question you defer ("later") still waits on you: Claude asks it again, so
    that it keeps counting as waiting. A question you send back to Claude with
    work to do first goes on hold, with that work as the reason ("Until the fix
    is released"). It stays open and you can still answer it, but it waits on
    nobody: the thread's status is Claude's again, and the list and the band
    show the question dim, as "q11 on hold". A reply that puts it on hold ("show
    me the fix first") is handled by the hold; Claude waits for a reply still on
    its way from the browser before holding the question, and a later reply to
    it asks to be handled again. Claude lifts the hold by asking it again (a
    revision) when its time comes.
  - A thread that cannot go on until other threads close, questions of other
    threads are settled, background work ends, a scheduled job fires or another
    Claude session sends its next message, is blocked on them (`blocked_by` in
    the `thread` tool). Background work is named by the id its tool's result
    gives: a background command's, a monitor's or a workflow's task id, or a
    background subagent's agent id. A cron job is named by the id CronCreate
    gives, the session's pending ScheduleWakeup by `wakeup`, and another session
    by `session:` and the name ListAgents prints (`session:docs-site`). A
    one-shot job ends when it fires, when CronDelete or a ScheduleWakeup with
    `stop` ends it, or when Claude Code's list of the session's scheduled jobs
    at a turn's end no longer holds it. A recurring cron job unblocks the
    threads waiting on it at each firing and goes on, so Claude blocks a thread
    on it again to wait for the next. Claude Code's hooks see a firing as a
    prompt with no job id, so the plugin tells which job fired by its prompt; a
    firing whose prompt no job has is the pending wakeup's. A thread blocked on
    another session is unblocked by that session's next message, and the list
    shows it under Waits on other sessions. Something Claude means to check by
    hand later needs a wakeup or a cron job to bring Claude back to it, so
    Claude schedules one and blocks on it. Claude blocks a thread this way
    rather than give it a status that says it waits on them. Its status is
    derived from them ("Blocked on [[parser]], q12, "Run the test suite"", a
    task by its description; "Running "Run the test suite"" when it waits on
    background work alone, and "Awaiting …" when that includes a scheduled job),
    which drops the status Claude had set. A blocked thread is inactive: it
    waits. When Claude takes up work on one while it still waits (building a fix
    while a test batch runs, say), Claude gives it a status, in the same call as
    `blocked_by` or later, and the thread is active: its status is Claude's,
    then what it waits on ("Building the fix; waits on "Run the test suite""),
    and the list shows it under Claude working. It keeps its blockers: Claude is
    still told when they are done, and a background task among them still counts
    as watched at the turn's end. Claude's status lasts until the turn ends,
    until Claude blocks the thread again with `blocked_by` alone, or until the
    last blocker is done, so a status Claude forgets to take back never outlives
    the turn; the thread's history then records the derived status again. While
    questions of the thread wait on the user, Claude cannot set its status. A
    blocked thread is never named idle, its questions are never flagged stale,
    and the list shows it in a group of its own: Waits on other sessions (right
    after Waits on you) when it waits on another session, Background work (after
    Claude working) when it waits only on background work and scheduled jobs,
    and Blocked otherwise, unless it is active. A group with no threads is not
    shown. When the last of them closes or is settled, the result of that call
    tells Claude to take the thread up then; when the last is a background task
    that ends, the prompt of its notification says so. Each prompt says so until
    Claude changes the thread. Until then, its status is derived from what freed
    it ("Taking up after [[parser]] closed", "Taking up after q12 was answered",
    cut to fit), and its history records that status at the time the thread was
    freed. If a minute after it was freed Claude has neither given it a status
    of its own, nor blocked it again, nor closed it, the next tool result that
    runs reminds Claude of it, once. A background task ends when its
    notification says it ended, when its subagent stops, or when Claude Code's
    list of the background work in flight at a turn's end no longer holds it.
    Only the main conversation's background work counts: the threads plugin
    notes each task when the tool call that starts it returns, and each list at
    a turn's end. A subagent that ended and runs again (resumed, or woken by
    Claude Code) can block a thread again: when `blocked_by` names it, the
    plugin asks Claude Code whether it runs. The plugin also asks Claude Code
    about an id it knows no thread or task for, and takes a subagent of the main
    conversation that Claude Code lists as started, or as ended. A `blocked_by`
    that names a task that ended as well as other blockers is blocked on the
    others, and its result tells Claude that the ended task's result is in.
    Naming only tasks that ended is refused, and the refusal tells Claude to
    take the thread up or block it on what it waits for next. Reopening a
    blocker does not block the thread again, and an empty `blocked_by` unblocks
    it. No thread can wait on itself through the threads it waits on: a call
    that would make such a cycle is refused, and a closed thread can be blocked
    only by the call that reopens it, so that every blocked thread waits, in the
    end, on threads that are not blocked or on questions to the user.
  - It closes the thread with its outcome when it is done: one short line of
    what the work came to, starting with a past-tense verb ("Merged in #212",
    "Fixed 9 typos"), which the list shows in place of the status, its first
    word colored as the verb.
- **Tags.** Claude starts every reply with a tag line such as `[[parser]]`, and
  writes a new tag line where the reply moves to another thread.
  - A line of several tags files the section under each, so an explanation that
    a question depends on can sit in both threads.
  - An inline `[[id]]` refers to a thread, and a question's id such as `q3` to a
    question.
  - In the transcript each tag line draws as a marker. Each reference in the
    prose (outside code) to a thread or question the session has is a link that
    filters the main view to it.
  - Claude's calls to the threads tools draw nothing there unless one fails;
    ctrl+o still shows them all.
- **History.** A thread's history holds the full text of every reply section
  tagged with it, your messages filed under it, and its events (opened, renamed,
  asked, answered, summary updated, status, closed, reopened).
  - A new summary or status is an event too; neither marks the thread unread.
  - A thread's age is that of its latest entry.
  - A message is filed under the threads it opens with: its tags or a question's
    id. Typed while the main view is filtered, a message with neither opens with
    the filter's tag, as Claude reads it. One with none of these is in no thread
    until Claude files it: its context tells Claude to file it under each thread
    it is about before the turn ends, opening a thread for it when none fits.
    The book keeps the latest 300 such messages for Claude to file, and a
    message taken out of every thread it was filed under goes back among them.
  - When a message is about other threads as well, Claude files it there too,
    and the main view filtered to any of them shows it. The book keeps when it
    was filed under each such thread.
  - Only your own messages count as prompts: a background task's notification,
    another session's message or a scheduled prompt is filed nowhere by itself.
  - A message from another Claude session, a subagent's report, or a channel's
    or relayed message is kept for Claude to file: its context tells Claude
    where it came from and to file it, with `mcp__threads__file` and a quote,
    under the threads it is about when it passes on a decision or request of
    yours. One that carries only findings, such as most subagents' reports, is
    not filed: Claude writes what a thread needs from it in its own reply there,
    and the whole report stays on its task's page in the Background view. That
    holds whether it starts a turn or arrives while Claude works. Filed, it
    shows in those threads at the time it came, headed with where it came from
    ("From another Claude session", or for a subagent's report, the description
    the subagent was started with), never as yours. A subagent's report shows
    folded to its first line and size, with a **Show the report** button that
    shows it all for the visit and a link to its task. It is kept without the
    frame Claude Code puts around it. The book keeps the latest 300 such
    messages that no thread holds.
  - A compaction drops nearly every message from Claude's context. When your
    message names a thread whose messages it dropped, and whose latest message
    it did not keep, the message's context says so and tells Claude to catch up
    with `recall` before acting on it. That happens once per thread per
    compaction: recalling the thread, or replying under it, ends it.
- **Questions.** Claude asks every question with the `ask` tool, under a thread,
  with the context needed to answer it cold. A choice comes with options, their
  descriptions and previews.
  - Claude marks the option it recommends **(recommended)**, one per choice, and
    is reminded when it leaves the mark off.
  - A question is free text, a choice (pick one) or a checklist (check any).
  - Claude asks each decision as a question of its own, rather than one question
    whose options combine answers to two decisions.
  - Each option takes a note of its own: ✎ beside the option opens a box under
    it on the page, and on the terminal card starts a `q3.2:` line in the prompt
    box for the second option. The answer carries each note beside its option,
    picked or not:
    `q3: SQLite [note: one worker for now]; not picked: Redis [note: no new services]`.
    A note keeps its line breaks: its later lines go on lines of their own under
    the answer's line, indented by two spaces.
  - The question does not block the turn; your answer comes as a later message.
  - The question draws where Claude asked it in the main view. Filtered to its
    thread, it is a card with its options. In the whole conversation it is one
    line, `? q3 in [[parser]] Which parser?`, and pressing it filters to the
    question's subthread with the card in the middle of the screen.
  - **Send n answers** in the band puts what the cards hold in the prompt box,
    as one message below anything already there, and Enter sends it as your own.
    Cards have no Send button of their own.
  - The main view takes no typing, so **✎ Note…** adds a `q1: ` line to the
    prompt box, below anything already there, for your note. Enter on a prompt
    that holds nothing but such lines sends nothing: each note goes onto its
    card, and the band's **Send answers** puts it in the prompt with the picks,
    as `q1: SQLite (your note)`, beside the thread's other drafted answers. **✎
    Change the note…** puts it back in the prompt to change.
  - Sent with other words, the lines go to Claude as typed, each with its
    question's picks joined in. So does a `q1: …` line typed without **✎**.
  - Once Claude settles the question, that spot says how.
  - Once you have answered, from its card or from the prompt with `q1: …`, the
    question leaves **Waiting on you**, the list's counts and the band (when it
    is on). It waits on Claude until Claude settles it, and its card shows your
    answer.
  - When your reply asks about the question instead, Claude answers and revises
    the question in place, keeping its id, so that it reads as clarified and
    waits on you again. In the main view, the first spot points down to the
    revision.
  - Each revision is a new version of the question: v1 as first asked, then v2
    and on, shown beside a revised question's id on its card (`q3 (v2)`). An
    answer to a revised question names the version it answers, `q3 (v2): yes`,
    so Claude can tell an answer to a version it has since revised from one to
    the latest.
  - Revising, Claude says in one line what the new version changes, and the card
    shows it under the question (`Changed in v2: Added Redis.`). The book keeps
    every version a revision replaced, with what it asked and when.
  - When you change your answer to a question Claude already settled, or take up
    a retracted one again, Claude asks it again in place: `revise` with
    `reopen: true`. It becomes a new version that waits on you, and the version
    before it keeps how it was settled (the answer or the reason, the picks and
    what you sent). Picking that version in the card's **Version** list shows
    its options ticked as you answered them, and its discussion and the thread
    say **Reopened as v2**. `revise` on a settled question without `reopen`, and
    `reopen` on an open question, are refused.
  - While your answer to a question is on its way (sent while Claude's turn
    runs, or sent from the browser and not yet delivered to it), Claude cannot
    revise the question: it waits for the answer. A browser answer counts as
    sent, and as on its way (`onItsWay` on the question), from the moment the
    session takes it from the outbox until its prompt row arrives. Until then,
    neither the end-of-turn check nor another prompt's context quotes it to
    Claude: the prompt that carries it delivers it.
  - A draft made on a version the card no longer asks says so on the card
    (**Drafted for v2: check it against this version**), and its marks in the
    band turn the warning color. Changing it makes it a draft of the latest
    version; sent as it is, it names the version it was made on.
  - What Claude waits on you to do yourself comes as a checklist of to-dos.
    Check off the ones done and send, and Claude asks again with what is left
    and anything new.
  - Threads lists AskUserQuestion behind ToolSearch, with a description that
    says to ask with the `ask` tool, and refuses every call to it in the main
    session with the same words.
- **Upkeep.** Each of your prompts carries the open threads and questions for
  Claude.
  - A thread is named idle after three prompts with no tag or change, so that
    Claude closes it if its work is done or updates a status that no longer
    holds. Claude confirms a status that still holds by setting it again
    unchanged, and is told never to write a message in a thread only to say that
    nothing changed.
  - Each time Claude sets or confirms the status of an idle thread, the thread
    stays quiet twice as long before it is named again: 6, 12, 24 prompts, up
    to 48. A tag starts it over at three. So a thread parked for long still gets
    looked at now and then, and its work finishing elsewhere is caught.
  - A prompt names at most five idle threads, those quiet longest first, so the
    list stays short enough for Claude to act on. Each comes with its title,
    status and the first line of its summary, so Claude can judge it after a
    compaction has dropped what it was waiting for.
  - Setting a status again unchanged is no change: the thread's age in the list
    stays.
  - A thread that waits on you, with an open question of its own or one its
    status names, is never idle.
  - A question is flagged stale when its thread sat idle for three prompts after
    other work finished (a thread closed or a question settled), so that Claude
    retracts it if it no longer matters.
  - The prompt asks Claude to settle what your message answers or makes moot.
  - Claude is told to say in a thread's summary what finishes it. When work
    finishes, it is told to check every open thread the work finishes, not only
    the ones the turn is tagged with.
  - The end of a turn is refused while it leaves one of these, so that Claude
    deals with it:
    - Untagged text: reply text with no tag, or an update to you that came as
      narration. Claude files the text with its file tool, naming the threads.
      The next tool result that runs quotes it to Claude too, as a hint, so that
      a note between tool calls is filed while the turn goes on. Under Claude
      Code's thinking display "updates", the API can return Claude's message to
      you as a thinking block of the kind narration, which the terminal shows as
      Claude's message. A narration carries no tag line, even when Claude wrote
      one, so it counts as untagged text, and the hint tells Claude that the
      message before the call held no reply text and to file the narration
      rather than write it again. The narration's recorded words can differ from
      the words Claude wrote, so the hint quotes them and tells Claude to quote
      from them; with one block of untagged text in the turn, it tells Claude to
      file with no quote. A quote that matches nothing is refused with the
      opening words of the turn's untagged text, each narration marked as one.
    - A tag that opened a thread without a title.
    - A reply of yours to a question, neither settled nor revised. A question
      with a reply stops showing as waiting on you, so a reply that asked about
      it instead of answering would otherwise hide it.
    - A thread whose status says it waits on you ("Waiting on the user's look")
      with no open question. Only questions show as waiting on you, so Claude
      asks one or changes the status.
    - A message of yours from the turn that is in no thread.
    - An open thread that is neither blocked nor waiting on a question to you,
      whatever its status, including one whose work is done. Claude does the
      work it can do now, then closes the thread, blocks it on what it waits
      for, or asks you what it waits on you for.
    - Background work still running (a background command, a monitor, a workflow
      or a subagent) that no open thread is blocked on. Claude blocks the thread
      whose work it does on it, opens a thread for work that has none, or stops
      work that nothing needs. Cron jobs and the wakeup are left out: they often
      only pace a loop. Work that a subagent started (another subagent, a
      background command or a monitor) is watched through it: a thread blocked
      on that subagent, or on one above it, is enough, while that one still
      runs.

    The refusal is made again at each end of the turn, until nothing is left or
    three ends of the turn come in a row with no tool call that ran between
    them: the third ends the turn whatever is left, and the refusal tells Claude
    so. A tool call that runs starts the count again; one that a hook refused
    does not. A subagent's end is never refused, and an interrupted turn or a
    failed request ends without the check. Claude Code also ends a turn itself
    after a hook refuses its end nine times in a row (checked against Claude
    Code 2.1.352).

The model's tools serve the main session only: a subagent's or background job's
work belongs to the thread of the reply that started it.

- `mcp__threads__thread`: open, update or close a thread.
- `mcp__threads__ask`: ask a question.
- `mcp__threads__settle`: answer a question, retract one that is moot or that
  the user tabled, or put one on hold (`hold`: the reason) that the user sent
  back with work for Claude to do before they can answer it. Settling it again
  the other way corrects a mistake. With an answer to a question with options,
  `picks` names the options it picks, by label or 1-based number, and the
  settled card ticks them. Without it, the card ticks the picks sent from the
  card, or else each option whose label stands whole in the answer's words, at
  its start or after a comma.
- `mcp__threads__file`: file a turn's untagged text, or the user's messages of
  the turn, under threads. Given words quoted from it, it files an earlier
  message or reply section under more threads, in its place in their history.
  With `unfile`, it takes a quoted one out of threads it was filed under by
  mistake.
- `mcp__threads__recall`: catch up on a thread from its own history, not the
  session's transcript. By default the plugin has a model write a digest: what
  the thread is for, its decisions, your constraints and preferences, what was
  tried and where it stands, each point with the time it comes from; `question`
  has it answer that first. Claude picks the model with `model` (Haiku, Sonnet,
  the default, or Opus) and the length with `words` (50 to 2000, 600 by
  default). The history goes to that model call alone, so only the digest enters
  Claude's context. With `verbatim: true` it gives the thread's entries as
  written, the newest first up to `chars` characters (1,000 to 100,000, 20,000
  by default), and `before` pages further back. Subagents may use it too. Either
  way it also reads the messages of other threads that name the thread inline
  (`[[parser]]`), marked with the thread they are in, and the messages from
  elsewhere filed under it, marked as not yours. The digest names who decided
  something only where the history says, and says so where it does not.

## Using it

- **Filtering.** Pressing a thread row filters the main view to that thread, and
  a subthread row to that question's subthread. Pressing the same row again, or
  **✕ show all** in the band, shows the whole conversation again.
  - A reply draws the sections filed under the thread: its tag lines, a section
    Claude filed there later, and a block that goes on with a section of the
    block before it. Your messages show when they are filed there. A question's
    card shows in its thread and its subthread.
  - A call of Claude's to the threads tools that changed the thread draws as a
    dim line where it was made (`◇ status: Testing the parser.`). Every other
    tool call, a turn's duration, a background task's notice and the other
    threads' messages draw nothing. The spinner stays, so you see Claude
    working. ctrl+o still shows every tool call.
  - The main view moves so that the first message you had not read sits near the
    middle of the screen, under an `─ Unread` line across the screen, with the
    rows before it above. With nothing unread it moves to the thread's latest
    row. Shown whole again, it keeps at its top the earliest row the filtered
    view had on screen.
  - A tag in a reply (`▸ plan`) filters the main view to its thread, or its
    question's subthread, keeping that reply in view. A reference in a reply's
    prose, `[[plan]]` or `q3`, filters to that thread or subthread.
  - What you type at the prompt goes to the thread the main view is filtered to,
    unless it opens with a tag or a question's id of its own, or is a slash
    command (`/name`), which runs as typed.
  - Filtering needs the fullscreen layout (the `tui` setting). On the terminal's
    main screen the transcript is printed into the scrollback, where nothing can
    draw it again: there a press on a row says so, and the main view stays
    whole.
- **The band's filter line** names the thread or subthread the main view is
  filtered to, its id inverted (`plan`, or `q3` in `plan`), with the thread's
  title and status. **▸ about** unfolds its summary, or the question for a
  subthread. Its line shows even with the `band` setting off.
  - Below it, each question waiting on you in what the filter shows has a line,
    `✓✎ q3 Which parser?`. Pressing it moves the main view to the question's
    card, where Claude asked it, to answer there.
  - The two marks before the id say what its card has drafted, in the color of
    the Send button: `✓` picks and `✎` a note. A question with neither shows
    blanks there.
  - Above the lines, while something is drafted, **Send n answers** puts the
    thread's drafted answers in the prompt box. It is the one way to send what
    the cards hold. Filtered to a question, it still takes every drafted answer
    in its thread, and n counts them.
  - Unfiltered, the band draws no such lines.
  - While filtered, the id of each question whose card (or the line it leaves
    once settled) is on screen is drawn inverted, in these lines and in the
    list's subthread rows, so the band shows where you are as you scroll.
- **The list's columns.** The list lines its rows up in columns: under `?`, the
  count of questions waiting on you (a `?` on a subthread row that waits),
  beside the toggle that unfolds them, then id, title, status and age.
  - The status is cut to fit. Its column is dropped when no thread has one or
    the band is too narrow. A closed thread shows its outcome.
  - A status's leading verb takes a color hashed from the word, one of 24 (12
    hues at two lightnesses). Verbs in use never share one: a new verb whose
    color is taken moves on to the next free one. A verb keeps its color for as
    long as some open thread's status starts with it. A closed thread's outcome
    takes its first word's hashed color without claiming one, so it may share a
    color with another word.
  - The id of what the main view is filtered to is drawn inverted (a subthread's
    own id when its row is unfolded).
- **Sorting.** Threads keep the order they were opened in until you press a
  column's title. The list then sorts by that column, and pressing it again
  turns the order round.
  - The sort column's title is bold, with ▲ for ascending or ▼ for descending.
  - Age ascends from the newest.
- **Closed threads** fold under a row at the end once you have read them. A
  closed thread with anything unread keeps its row among the open threads, dim,
  and stays there while the main view is filtered to it; it moves into the fold
  when the filter leaves it. A thread closed while the main view is filtered to
  it stays there, its row above the fold, until the filter leaves it. A read
  closed thread shows in the list only while the fold is open: folding it shows
  the whole conversation again, and filtering to one opens it.
- **Unread.** A `●` and a bold id and title mark a thread unread: it holds a
  reply or an event you have not seen.
  - Each message is read or unread on its own, and a thread is read when all of
    its messages are.
  - In the filtered main view, a message is read once its row has been on
    screen, in every other thread that holds the same message too. So is a
    question once its card has, and a change to the thread once its line has.
  - In the whole main view, nothing is read by being on screen. A reply's tag
    reads `● plan` while plan holds its sections unread. Pressing the `●` marks
    them read, and the same section where another thread holds it too, and the
    tag reads `▸ plan` again.
  - A thread the reply files sections under with no tag line drawn (its lead
    text, or a summary row) gets its mark in an `unread:` row below it instead,
    such as `○ plan`.
  - A read reply covers the events before it in its thread.
- **Folding and scrolling the list.** **▾ one line**, at the right of the stats
  line, folds the list to a single line naming the threads with questions
  waiting on you (with their counts) and the open threads you have not read,
  other than `main` and the thread the main view is filtered to; **▸ list**
  unfolds it. The band takes at most half the screen; a list taller than that
  scrolls with the wheel or the scroll keys, the filter line with it.
- **Hiding the band.** `/threads` hides the band and shows the whole
  conversation; run it again to show the band. A tag or reference pressed in the
  conversation filters it, and so shows the band again.
- **Question cards.** A question works like AskUserQuestion, except that it
  waits where it was asked instead of stopping the session.
  - Its options show their descriptions. A choice takes one pick, `( )`, and a
    checklist any number, `[ ]`. The preview of the option you picked shows
    below them.
  - **✎ Note…** adds a `q1: ` line to the prompt box for a note or an answer of
    your own. Enter there keeps the note on the card, which shows it. The ✎
    beside an option adds a `q1.2: ` line for a note on that option, which the
    card shows under it.
  - Picks are drafts until you send them. **Send answers** in the band puts
    every drafted answer of the thread in the prompt box as one message, a line
    per question (`q3: SQLite (keep a JSON export)`), below what the box holds,
    and Enter sends it. It leaves out a question whose line the box holds
    already.
  - The box holds what is sent: once an answer is there, its card says so, and a
    pick changed on the card does not change the line. Edit the line in the box,
    or take it out and press **Send answers** again. A card whose line you take
    out before sending keeps its draft.
  - A checklist ends with **None of the above**. It cannot be checked while
    another option is, and while it is checked, the others cannot be. It is sent
    as `none checked`.
  - A sent answer shows on its card until Claude settles it.
- **The `band` setting.** Turned off, the band draws no list: only the filter
  line and its question lines while the main view is filtered. A tag or a
  reference in the main view still filters it.
- **Answering at the prompt.** To say what a message typed at the prompt
  answers, start it with the thread's tag, `[[parser]] yes, go ahead`, or a
  question's id, `q3: yes`, which names its thread too.
- **Subthreads.** Each question has a subthread within its thread. It holds the
  question's events, your messages that answer it (`q3: …`) or open with
  `[[q3]]`, and the sections Claude tags `[[q3]]` beside the thread's own tag.
  - Claude can file an earlier message there by giving `q3` to
    `mcp__threads__file`.
  - In the list, **▸** by a thread with questions unfolds a row per open
    question, with `?` while it waits on you and `●` while it holds news, and a
    `▸ n settled` row for the rest.
  - On a card in the main view, **▸ q3's subthread** filters to it.
  - Typed while the main view is filtered to a subthread, a message opens with
    `[[q3]]`: it goes to the subthread without answering the question.
  - Its messages are its thread's, so reading them in either place reads them in
    both.
- **A slash command sent during a turn.** Typed in the terminal, it waits and
  runs once the turn ends. Sent from elsewhere, such as Remote Control, Claude
  Code can hand it to the running turn as text, and then it never runs. Threads
  leaves that text as sent, shows a toast saying it did not run, and tells
  Claude so, so that Claude asks you to send it again once the turn ends.
- **After a compaction.** The process that compacts keeps drawing every row. A
  process that starts on a compacted session, as `--resume` does, draws only the
  messages the compaction kept and what came after. Filtered, it draws the
  thread's other messages from before then, from what threads keeps, in an
  **Earlier** block above the first row it draws.

## State

A session's threads, with their questions and messages, are kept in the
session's plugin state and in a file of the session's own,
`~/.claude/threads/books/<session id>.json`, so `--resume` brings them back.
`/clear` starts a new session with no threads, and `/resume` brings back the
threads of the session it resumes.

- The file is written at the end of each turn, at the session's end, and a few
  seconds after a change in between. It takes up to 64 MiB, and no session's
  threads take room from another's. Where the file cannot be written at all, the
  threads go to the plugin store instead, which holds 4 MiB for every session in
  all; a save that does not fit there fails and deletes nothing.
- Claude Code's plugin state holds at most 4 MiB a value, so threads over 3.5
  MiB are kept there in 1 MiB pieces. The file's 64 MiB is the one bound on a
  session's threads.
- A session's threads that nobody touched for 30 days are dropped.
- They stay bounded:
  - Each message is kept once, however many threads hold it.
  - A thread keeps its latest 1000 entries, and a closed one its latest 200.
  - A message's text is kept whole up to 200,000 characters, so that a quote
    from anywhere in it files it and recall reads all of it; past that, its
    first 200,000 are kept. An event's detail is kept to 20,000.
  - A settled question goes once its history stops showing it.
  - A message typed while a turn ran, and never delivered to that turn, is
    dropped a turn later.

## The local server

`threads-server` is the backend for a browser view of every session's threads.
It never writes the plugin store. With the `server` setting on, the default,
each session starts it and follows its outbox (below). To run it yourself, run
`python3 -I <plugin folder>/bin/threads-server serve` (add `--detach` to leave
it running in the background; it prints its URL, and does nothing more when a
server already runs).

- It listens on 127.0.0.1 only, on `THREADS_PORT` (default 7402, or `--port`;
  port 0 takes any free port, and the URL it prints names the one it took), and
  refuses a request whose `Host` is not `127.0.0.1`, `localhost`, or a name
  listed in `config.json` in its own folder (`THREADS_DIR`, by default
  `~/.claude/threads`): `{"hosts": ["laptop.example-tailnet.ts.net"]}`. The file
  is read on each request.
- To reach it from another device, such as a phone, put a proxy in front of it
  and list the name the proxy is reached by. With Tailscale, run
  `tailscale serve --bg --https=7402 http://127.0.0.1:7402` and list this
  computer's MagicDNS name; the UI is then at `https://<that name>:7402/` on
  every device of your tailnet, and nowhere else. Anyone on a listed name can
  read every session's threads and send Claude messages as you.
- It knows every session whose book holds a thread or a question, and every
  running session whose book holds neither, but not an ended session whose
  transcript is gone, which has no conversation to show: in its book file, or in
  the plugin store, across the store files of every install of the plugin. Where
  two hold a session, the one written last wins.
  - A session is listed as soon as it starts, before anything happens in it, so
    you can write its first message from the page. So is the one a terminal goes
    on under after `/clear`, or a `/resume` typed in it. A session with no
    thread leaves the list when it ends.
  - A `claude -p` or SDK session is listed only once something happens in it.
- The entry page groups the sessions, newest first in each group: **Waits on
  you** (running, with a question open for you), **Claude working** (a turn or
  background work runs), **Idle**, and **Not running**. A group with no session
  is not shown. A row shows the session's name and folder, how many questions
  wait on you, how many threads hold something unread, and how long ago it was
  last active. It says _Working_ or _Background work_ where the group does not.
  Below a running session's row is each question that waits on you, on one line;
  a press on one opens it in its thread, and a press anywhere else on the row
  opens the session. An ended session shows only how many questions wait.
- A running session that an update left behind has a mark on its row: one for a
  plugin reload, one for a restart on a newer Claude Code, or both. The mark is
  dashed while the reload or restart is under way, and a restart that failed
  keeps its mark. A press on a mark opens a box that says what the session runs
  and what is installed, with the buttons below.
- A session's name is the one you or Claude Code gave it, else its title, else
  its first eight characters of id; its working directory comes from its
  transcript and Claude Code's registry of live processes. It runs while a
  process in that registry names it, by pid and start time.
- The server exits 5 minutes after no session with threads runs and no page or
  event stream is open, checking every 30 seconds.
- A server runs the plugin version it started with. A session whose plugin is
  newer asks it to quit (`POST /api/quit` with `{"for": "<version>"}`, which it
  obeys only for a newer version than its own, `GET /api/version`) and starts
  its own, so an update takes over within 30 seconds; an older session's never
  replaces a newer server.
- It reads its page and version when it starts, so a change to its plugin folder
  does not reach it, and a removed folder does not stop it serving. Every 30
  seconds it reads its folder's version again; when the folder no longer holds
  the version it runs (it was updated or removed; a manifest unreadable for a
  moment is read again a second later), it exits, and a session's next check
  starts a server from that session's own copy.
- Each session's hooks write the plugin version they loaded to the store. The
  box behind the session's name shows it. While the session runs a version older
  than the server's, a mark says so on its row in the entry page's list and in
  its header. A session that wrote no version shows none.
- The hooks also write the versions of the plugins the session loaded from the
  marketplace folder threads sits in (`plugins:<session id>` in the store):
  threads, and each plugin that the `marketplace.json` in the folder above
  threads lists in a folder inside it, read when the hooks load and again after
  each `/reload-plugins`. The server compares each with the manifest in that
  folder now. A threads installed from a cache folder has no `marketplace.json`
  beside it, so only its own version counts. The list covers every plugin the
  marketplace lists, whether or not the session enabled it.
- While a running session's threads is behind the server's, or another plugin it
  loaded is older than its folder holds now, the box behind its mark names those
  plugins, with a **Reload plugins** button when the session's hooks say they
  run a reload the page asks for (`reloads:<session id>` in the store); a
  session whose hooks do not say so is told to run `/reload-plugins` in its
  terminal. The button runs `/reload-plugins` in the session as if typed there:
  at once while the session is idle, and once the turn ends while Claude works.
  Until then the button reads _Reloading when idle…_; a second press asks for
  nothing more. The messages you send meanwhile wait in the queue until the
  reload has run, so the reloaded hooks take them in. A `/reload-plugins` typed
  in the terminal holds nothing back: Claude Code queues it until the session is
  idle without telling any hook, so the page's messages go in under the hooks
  that run until then.
- A running session shows the model and effort it runs, as its hooks note them
  (`model:<session id>` in the store): the model as the session starts, and both
  from each request of the main conversation. In the box behind the session's
  name it is a button, when its hooks say they run the page's choice
  (`models:<session id>`), that opens a box to pick a model (Opus, Fable,
  Sonnet, Haiku, an exact version, or another by its full id) and an effort
  (`auto`, `low`, `medium`, `high`, `xhigh`, `max`). Apply runs `/model <name>`
  and `/effort <level>` in the session as if typed there, so each also becomes
  your default for new sessions: at once while the session is idle, and once the
  turn ends while Claude works. Until then the box shows the choice after an
  arrow, and the messages you send meanwhile wait for it. The box shows the
  context's size now and at the session's first request, from its transcript:
  each the prompt tokens of a main-conversation response and its output tokens,
  which the next request sends again. Switching models loses the prompt cache,
  so once the context is at least twice its size at the first request, Apply
  asks before it changes the model. In a session with a conversation on another
  model, Claude Code asks in the terminal whether to switch (as of 2.1.354); the
  session's hooks answer yes for the model the page asked for while its `/model`
  runs (a `PreModelSwitch` hook), so the switch needs nobody at the terminal. A
  `/model` typed in the terminal still asks.
- A running session that runs an older Claude Code than the one installed now
  has a mark on its row on the entry page and in its header. The box behind it
  names both versions, with a **Restart** button. The version it runs comes from
  Claude Code's registry of its processes; the one installed is the versioned
  file that `claude` on the server's `PATH` links to, as Claude Code's own
  installer lays it out, so another install shows no button. The button shows
  only when the session's hooks say they restart it (`restarts:<session id>` in
  the store), and it works only while the session is idle and has no background
  work, since ending the process would end them. After you confirm, the hooks
  run `threads-server relaunch`, then `/exit`: `relaunch` reads the session's
  Claude Code process (its command line, environment and working folder, from
  `/proc`, so it works on Linux), waits for it to exit, then starts
  `claude --resume <session id>` with the same flags in a detached tmux session
  named after the session. Reach its terminal with `tmux attach -t <name>`. The
  terminal the session ran in is left at its shell. Until the session comes back
  the box shows _Restarting…_, then the `tmux attach` command, or why the
  restart failed, for a day. Messages you send meanwhile wait in the queue for
  the restarted session.
- The bell at the top of the page turns on notifications in that browser, even
  while the page is closed: when a question starts waiting on you, when Claude
  finishes, or both. A press on one opens its question or its session.
  - Claude has finished when its turn ended, no queued message started another,
    and no background work is left. When a question the turn asked still waits,
    its own notification stands for both.
  - A session you are looking at shows none, except in Apple's browsers, which
    require one for each push. One whose question you answered elsewhere is not
    shown, and opening a session's page takes away those that are old news.
  - They come by Web Push. The server sends an empty push to the browser's own
    push service (Google's, Mozilla's or Apple's, for instance), which wakes the
    page's service worker, and that asks your server what to show. So no text
    goes through the service. A device that cannot reach your server then says
    only that something changed.
  - The browser needs the page over HTTPS with a certificate it trusts, or at
    `localhost`. The computer needs internet access and the `openssl` command,
    which makes and uses the key that signs the pushes. On an iPhone or iPad,
    add the page to the Home Screen first and open it from there.
  - The key and the browsers' subscriptions are in `push/` in the server's
    folder. A push that did not reach its service is tried again every 30
    seconds, and a browser its service no longer knows is dropped.
- Added to a phone's Home Screen, the page colors the status bar like its
  header, in either theme. On Android, the bar at the bottom takes its color
  from the app's manifest, which holds one for both themes: it is dark in dark
  mode, and may be dark in light mode too, depending on the version of Chrome.
- The tab's title starts with the number of questions that wait on you: the
  session's on its page, and every running session's on the entry page.

Routes:

- `/`: the web UI's entry page, which lists the sessions, each linking to
  `/s/<session id>`, that session's inbox: its threads grouped by what they wait
  on. A thread that waits on you shows the text of each question that waits, a
  link to it, with a purple mark while your answer is not sent yet; any other
  shows its status. **New thread**, in the bar at the foot of the inbox, opens a
  box for a new thread's first message: sent, it goes to Claude marked as
  starting a thread, and its context tells Claude to open a thread for it, with
  an id and a title Claude chooses, and file it there. Until Claude does, the
  list shows a placeholder for it under **New, waiting for Claude**, and the
  page shows the placeholder with the message; once Claude files the message, a
  page showing the placeholder shows the thread it is in. The inbox shows one
  thread read at a time with its question cards (a question's discussion shows
  in its card, and the thread draws each message of it as one line that leads
  there). Two or more events in a row that only say how the thread is kept
  (opened, renamed, a summary, a status) show as one line, such as **3
  updates**, which opens on a press. A session's header is one row: its name,
  the views (**Inbox**, **Conversation**, the whole conversation, and
  **Background**), a mark when it needs a reload or a restart, and whether
  Claude works. A press on the name opens a box with its folder, when it
  started, its model and effort, the versions of threads and Claude Code it
  runs, and how to attach to its terminal after a restart. On a phone the views
  are in a bar at the foot of the inbox, the conversation and the Background
  view. The whole conversation shows each compaction where it came, as a rule
  naming its trigger (manual or auto), its time and the first line of what it
  left in Claude's context: Claude Code's summary, or a text that another plugin
  put in its place, such as a handoff. **Show the text** under the rule opens
  that whole text, and **Hide the text** closes it. Grips resize the layout,
  each by drag or by arrow keys once focused. On a wide screen, one is the
  divider between the thread list and the open thread, and one the divider
  between a card's question and its discussion. A card shows both in full, and
  the shorter one stays in view while you scroll through the longer one. The box
  for your note, under the options, and the discussion's message box stay at the
  foot of the view meanwhile. The top edge of a message box sets its height at
  rest: one for the thread's and the whole conversation's boxes, one for the
  discussions'. The page remembers each of these in the browser. An image or
  video has a grip in its corner, shown on hover, that drags it taller or
  shorter for the visit. A thread's or the whole conversation's message box is
  centered, up to 900 pixels wide, with its Send button beside it on the right;
  where both do not fit, the box moves left, then narrows. Every message box (a
  thread's, a question's discussion and the whole conversation's) sends on Enter
  and starts a new line on Shift-Enter. On a touch screen, Enter starts a new
  line and the Send button sends. Ctrl-Enter or Cmd-Enter sends on any device.
  An entry that has been in view for a second is read. An unread thread's blue
  dot in the inbox is a button that marks all of that thread read, and with two
  or more closed threads unread, a **Mark all N read** row under them marks them
  all read at once. What was unread when a view opened keeps a blue bar at its
  left for the visit. While the view holds unread entries, a **↓ N unread**
  button, in the thread's header or at the foot of the whole conversation, or
  the `n` key, goes to the next one in order, inside a question's discussion as
  well, and puts it in view; a press marks read the entry the last press showed.
  After a scroll by hand it starts again from the first unread entry below the
  top of the view. It stays within the thread and hides when the thread has none
  left. On a phone it follows the thread's line to a question's discussion page,
  and from there leads back to the thread while it has more. A message or answer
  sent there shows from the press on: its box empties, its Send button says
  **Sending…** and does nothing more until the server has it, and the message is
  listed as **Sending…**, then as **Waiting to be delivered**, until the session
  takes it, and then as **Going in…**, in its thread, on its question's card and
  in the whole conversation. While Claude works, it reads **Goes in at Claude's
  next step, after any message typed in the terminal** instead: the session
  hands it to Claude Code at once, and Claude reads it after the tool calls
  under way, once no message typed in the terminal waits to go first (below). A
  **Send interruptively** button beside it stops Claude's turn, so that the
  message goes in now, and reads _Stopping Claude…_ until the session takes the
  request. Until the session takes the message, a **Discard** button beside it
  takes it out of the queue, so that it never goes in; a discarded message stays
  where it was sent, dim, marked **Discarded** with the time. A send that fails
  gives the text and the drafts back and says so.

  A message that opens with the name of a slash command the session offers, such
  as `/compact`, runs in the session as if typed there, once Claude is idle. As
  you type a name, the box lists the commands it may become: arrows pick one
  out, Tab or Enter takes it, and Escape closes the list. Other text that starts
  with `/`, such as a path, goes as a message. What the command printed shows
  above the box until you close it, and in the conversation.
  - Built-in commands that open a panel in the terminal, such as `/config`,
    don't run from the page, since nobody there could answer them: the box says
    so. Some do with something after them, such as `/rename Garden plans`.
    Plugins' commands and skills all run. The page only runs the built-in
    commands that were checked to need nobody at the terminal (Claude Code
    2.1.355).
  - Messages you send after a command wait until it has run. One that still runs
    after 8 seconds is shown on every page of the session, since it may be
    waiting on a question in the terminal.
  - `/model` and `/effort` open the model box, or change the model as it does.
  - After `/clear` or `/branch`, the page goes on to the new session. `/exit`
    asks first, and does not run while Claude works or background work runs.

  With the `commands` setting on, the page also runs shell commands in the
  session's folder, as you, through no permission check of Claude Code's. A
  message that starts with `!`, in any message box (a thread's, a question's
  discussion's or the whole conversation's), is a command: the box shows it in a
  monospace font, says where it runs, and its button says **Run**. Inline code
  in a message that starts with `!` and a space, such as `` `! npm test` ``, is
  a link: a press opens a confirmation that shows the command and the folder,
  with **Run** and **Cancel**, and runs nothing until **Run**. A command runs
  with `$SHELL -c` in a process group of its own, with no time limit, and shows
  where it was run, as **Running**, until it ends. Then Claude gets a message
  from you under that thread, or that question's discussion (none from the whole
  conversation), as any message sent from the page does: the command, the
  folder, how it ended (its exit code, a signal, or that you stopped it) and its
  output, stdout and stderr together. Output of at most 10,000 characters goes
  whole; longer output goes as its first and last 5,000 characters, with how
  much was left out between them and the path of the whole log, which Claude can
  read. The **Background** view lists the session's commands, marked **Yours**,
  each with its thread, when it started and how long it took, its state, a link
  to its log in the shared folder, and, while it runs, **Stop**, which sends its
  process group SIGTERM and SIGKILL 5 seconds later. The last 16 KiB of its
  output show as they come while it runs, and once you open it after that. A
  session keeps its last 50 commands that ended, and their logs. Among them, the
  view lists the main conversation's background work: background commands,
  monitors, workflows, subagents, cron jobs and the wakeup. Those running come
  first, then the rest by when they ended. Each task shows its kind, its
  description, its id, whether it runs or how it ended, when it started and
  ended, and the threads blocked on it; a running one that no thread is blocked
  on says so. A press on one opens it, at `#/tasks/<id>`, with what it wrote: a
  command's or a monitor's output, its first 100 lines and its last 300 (each at
  most 32 KiB) with how much lies between them, read again every 2 seconds while
  it runs; a subagent's whole transcript, its prompt, its replies and its tool
  calls; a cron job's prompt. Each place the page names a task links to it
  there: its name in a blocked status and in a thread's history, its node in the
  graph, and inline code that holds just its id. The book keeps every task still
  running or named by an open thread, and the 1000 that ended most recently.
  With the setting off, a message that starts with `!` is a message, and `! cmd`
  is code. Read marks, drafted answers and messages made there go to the session
  through the outbox (below), so the browser and the terminal agree. The page
  follows the system's light or dark theme; the theme button in its header
  cycles Auto, Light and Dark, and the browser keeps the choice. A unified diff
  (a ` ```diff ` or ` ```patch ` block, an unlabeled block that starts like one,
  or an option's preview that is one) draws as a diff: a header per file with
  its added and removed counts, line numbers where hunk headers give them,
  removed and added lines colored, and the words that changed marked. The words
  of each run of removed lines are compared with those of the added lines after
  it as one stream by histogram diff (below), line breaks read as spaces, so a
  paragraph that was edited and wrapped again marks only the words that changed,
  wherever they moved. The text both sides share is dimmed on the removed rows
  and kept at full strength on the added ones, so the changed words stand out.
  In a run of as many added lines as removed ones, each removed line and the
  added line in its place draw as one row, marked ±, with the removed words
  struck out beside the added ones and the rest of the line at full strength,
  when the two keep the same unchanged words in the same order; a pair that does
  not, such as one where text moved to another line, draws as two rows, and so
  does a run whose two sides share too little to read as one. Side by side
  always draws two. A wrapped line's continuation hangs under its start. A diff
  longer than 60 lines shows its first 40 and a button for the rest, and each
  file's lines scroll within a sixth of the window's height, which the grip
  below them drags taller or shorter. **Pop out** shows any diff whole in a
  window over the page, nearly as wide as it, with the same controls, each
  file's header staying at the top while its lines scroll by; Escape, Close, a
  press outside it or the browser's Back closes it. **Wrap** breaks long lines
  at the box's width instead of scrolling them sideways, in every diff at once;
  the page remembers the choice in the browser. **Ignore whitespace** hides
  changes that only move spaces or line breaks, in every diff at once, and the
  page remembers it too: a removed line whose words match an added line's, such
  as one indented anew, draws as that added line, unchanged, and so does a run
  of changed lines whose words, run together, match on both sides, such as a
  paragraph wrapped again with no word changed. A blank line added or removed
  stays a change. **Side by side** puts the removed lines on the left and the
  added lines on the right, each run facing the run that replaced it; side by
  side, the two columns always wrap.

- The id of a root cause analysis of the rootcause plugin (such as
  `rc-20260301-0a0b0c`), bare or in code, is a link to the analysis's page. The
  server serves rootcause's web UI under `/rootcause/` by passing each request
  on to the rootcause server on the same machine (port `ROOTCAUSE_PORT`, by
  default 7391), so the page opens wherever the threads page opens. When the
  rootcause server is not running, the link says so. A subagent whose own
  transcript shows that it started an analysis (a Bash call of `rootcause start`
  that printed `Started <id>.`) links to it as well: in the Background view, and
  beside the subagent's name where a thread's status or an event names it. The
  hooks keep each id in the subagent's task in the book (`analyses`) as the
  subagent starts the analysis. For a session whose hooks did not, the server
  reads the transcripts of the subagents still running, and a subagent's that
  ended when its task is opened.
- A ` ```mermaid ` block draws as a Mermaid diagram, in the page's light or dark
  theme, with **Source** for its text; one Mermaid cannot read shows its text
  and the error. A press on a diagram opens it in a window like a popped-out
  diff's, as large as the window lets it be and never smaller than drawn, so a
  wide one on a phone scrolls sideways; it closes as a popped-out diff does. TeX
  math draws as GitHub reads it: `$$...$$` on lines of its own, or a ` ```math `
  block, as display math, and `$...$` within a line when each dollar hugs the
  math, so "$5 and $10" stays text; `\$` is a dollar, and code spans and blocks
  are never math. Mermaid runs in its strict mode, and KaTeX with `trust` off,
  so neither runs script or loads anything. Each library loads from the server
  the first time a message needs it; until then, and if it cannot load, the
  source shows. In the terminal both stay as written.

  **Graph**, in the bar at the foot of the inbox beside **New thread**, opens a
  window like a popped-out diagram's in which Mermaid draws the session's
  threads, in the page's light or dark theme. An arrow points from each open
  thread to what it is blocked on now: the members of its `blocked_by` that are
  still open, running or not yet heard from, drawn as smooth curves. A thread is
  a small box with its id over its title, in the color of its group in the
  inbox, which a key above the drawing names (each group has a color of its own:
  Waits on you red, Waits on other sessions purple, Claude working blue,
  Background work teal, Blocked amber, Closed green); a question, a background
  task, a scheduled job or the pending wakeup, and another Claude session are
  smaller rounded boxes that say which of these they are and name it. The work a
  subagent started (another subagent, a background command or a monitor) hangs
  below it: from each background task the graph shows, an arrow points to each
  piece of work it started that still runs, and on down. The hooks record that
  work when the subagent's call that starts it returns, with the subagent's id
  as the task's `parent`, and fill in a missing `parent` from Claude Code's list
  of agents at each turn end. An arrow from a thread straight to such work is
  left out when the thread has an arrow to the subagent that started it, or one
  above. The threads with no arrow in or out are drawn apart, in rows below the
  rest. The window shows open threads only until **Closed threads** is pressed;
  then a slider picks how recently a closed thread must have changed to show (1
  hour, 6 hours, 1 day, 3 days, 7 days, 14 days or 30 days), and each closed
  thread shown has dashed arrows to what it last waited on, as named by the last
  status that blocking wrote in its history (`Blocked on …`, `Running …` or
  `Awaiting …`). Such an arrow can lead to a closed thread that the slider
  leaves out, which then shows as well, and to a background task that the
  session no longer tracks, named by its description alone. Each opening starts
  with open threads only and the slider at 1 day. The pointer resting on a box,
  or the keyboard's focus on one, picks out its arrows in and out and the boxes
  at their other ends, and dims the rest, until it leaves. A press on a thread's
  box or a question's, or Enter on one focused, closes the window and opens that
  thread or question, as a link to it does. On a touch screen, a first tap on a
  box in the graph picks it out and a second opens it; a tap outside the boxes
  clears it, and a thread with no arrows opens at the first tap. On a phone the
  arrows run from left to right. The graph shrinks to fit the window when it is
  wider, down to 60% of the size Mermaid drew it at (80% on a phone), and
  scrolls sideways past that; the unlinked threads are drawn at the same scale,
  so both show their text at one size. When the drawing changes while the window
  is open (as the session changes, or with **Closed threads** or the slider),
  each box that is still drawn slides from its old place to its new one over
  about a third of a second, its arrows move with it, and the boxes and arrows
  that come or go fade in or out; with the system's reduced-motion setting on,
  the new drawing shows at once. The window closes as a popped-out diff does.

  A ` ```chart ` block draws as a chart, with Observable Plot. It may open with
  lines `kind: <kind>`, `title: <text>`, `x: <label>` and `y: <label>`, then
  holds CSV with a header row: the first column is x, and each other column is a
  series of numbers, at most 8, each with a color and, past one, a legend entry.
  A cell may be quoted to hold a comma; an empty cell, or one that holds no
  number, is a gap. The kinds are `line`, `bar` (series side by side),
  `stacked bar`, `area` (stacked) and `scatter`; without one, a chart is a bar
  chart when an x is text and a line chart when every x is a number or a date
  (`2026-03-01`, `2026-03`, `2026-03-01T14:30`; a date without a time is a day
  in UTC). Bars keep the rows' order. Hovering over a chart, or tapping it,
  shows the row nearest the pointer, with each series' value; in a scatter plot,
  the nearest point. **Data** shows the CSV as a table. A block that cannot be
  drawn shows why, and its rows as a table. The page draws charts as wide as the
  widest place one shows, in the page's light or dark theme, with eight colors
  in a fixed order chosen to stay apart for colorblind readers. Until the
  library loads, the table shows. In the terminal a chart stays as written.

  A ` ```diff-files ` block names two files on disk, one `old: <path>` and one
  `new: <path>` line, each relative to the session's directory. When the hooks
  record the message or the question holding it, they run `threads-server snap`,
  which copies each named file under the sha256 of its bytes (text up to 1 MiB)
  into `<threads dir>/files/<session id>/`, and keep what became of each path in
  the message's or the question version's `files`: `{"sha", "size"}`, or
  `{"missing": true}` (drawn as an empty file, for a file added or deleted),
  `{"large": n}`, `{"binary": true}` or `{"error": "..."}`. The page reads the
  two copies, diffs them by line with histogram diff, as `git diff --histogram`
  does, and draws the diff with three unchanged lines around each change;
  **Expand** shows the whole file and **Side by side** puts the old file and the
  new one in two columns. The copies keep showing what the block showed when
  Claude wrote it, however the files change later. A session's copies are
  deleted once it took none for 30 days. In the terminal the block shows as
  written.

  A section of Claude's instructions of its own, Showing diffs, says when to use
  each kind: ` ```diff-files ` for two files on disk, a tool's own output pasted
  unchanged in a ` ```diff ` block for a change a tool can print, and a
  ` ```diff ` block written by hand only for a change that exists nowhere yet.

  Each session has a **shared folder**, `<threads dir>/shared/<session id>/`,
  which the hooks make as the session starts (`threads-server shared`), and
  which a section of Claude's instructions, Sharing files, names by its real
  path. Claude writes files there for you, such as a report, generated pages or
  images, and links them in a message with a `shared:` address relative to the
  folder: `[the report](shared:report/)` for a folder,
  `[summary](shared:report/summary.md)` for a file. The page draws the link as
  one that opens a file browser over the page, a phone's whole screen, showing
  the folder as it is now: a path of links to each folder above, a folder's
  entries with their sizes and times, a text file with line numbers, a Markdown
  file rendered (with **Source** for its text, and its links to files beside it
  opening in the browser), an image as an image, a video (MP4, M4V, WebM, MOV,
  OGV) as a player, and anything else with a link to download it. The
  instructions tell Claude to show each picture it means you to look at in the
  message rather than link it. An image link,
  `![a chart](shared:charts/runs.png)`, draws the image in the message itself,
  as wide as the message allows, and a press opens it in the browser; one the
  folder no longer holds shows its words. A message keeps showing the version of
  each image, video or sound it showed: when the hooks record a message or a
  question that shows a shared file this way, `threads-server snap` copies the
  file, whatever its bytes and size, into the same store as the files of a
  ` ```diff-files ` block, keyed `shared:<path>` in its `files`, and the page
  draws it from that copy. Where the filesystem makes reflinks (btrfs, XFS), the
  copy shares the file's data and takes no space until one of them changes;
  elsewhere it is a full copy. A later message that shows the changed file shows
  the new version, and the earlier one keeps its own. A file not in the folder
  when the message was recorded, or one that could not be copied, shows as the
  folder holds it now, with a line under it saying so. The instructions tell
  Claude to show a changed file again in a new message. Images written on one
  line, with nothing else in the paragraph, sit side by side, each shrinking to
  fit. An image link to a video, `![the run](shared:clips/run.webm)`, plays it
  in the message with its controls, never on its own, with its words below
  linking to the browser. The server answers a player's byte ranges, so seeking
  works and a phone's browser plays it, and sends a file in pieces rather than
  reading it whole. An image link to anywhere else stays a link, so the page
  loads nothing from other sites. In the terminal an image link is a link to the
  file. Text over 1 MiB, or an image over 8 MiB, first says how big it is, with
  **Show it anyway**. **Reload** reads it again. The browser's Back steps back
  through the folders and files it showed, and from the first one closes it;
  Forward goes again. Escape, **Close** or a press outside closes it at once. In
  the terminal the link opens the file itself (`file://`). Nothing outside the
  folder is served: the server resolves each path, symlinks included, and
  refuses one that leads out, and a folder's listing leaves out entries that do.
  A file's own bytes go to the browser only as an image, a video, a sound or a
  download, under a policy that sandboxes it, so nothing a shared file holds
  runs on the page. A session's shared folder is deleted when no process runs it
  and none started it for 30 days.

  The browser opens files and folders on disk outside the shared folder too,
  when Claude names them. A path that Claude writes as inline code, such as
  `` `src/parse.ts:42` ``, or as a link's address, `[the log](/tmp/build.log)`,
  outside fenced code, counts when it reads as a path: absolute, from the home
  folder (`~/`), relative with a slash, or a file name with an extension, with
  no spaces, quotes or wildcards, and with an optional `:line` or
  `:line:column`. When the hooks record the message or question, they pass each
  such path to `threads-server snap`, which resolves a relative one against the
  working directory, which follows Claude's `cd`, and when nothing is there,
  against the folder the session started in. It follows symlinks, and, when
  something is there, grants its real path to the page in
  `<threads dir>/grants/<session id>.json` and gives the message a `files`
  entry, `local:<path as written>`, holding the real path, whether it is a
  folder, and the line. The page draws such a path as a link that opens the
  browser at that real path, and at a line, with the line marked in the middle
  of the window. A path that names nothing stays plain code. The server lets the
  page reach, by real path:

  - anything in the session's working folder (where the session started),
  - a file Claude named,
  - a folder Claude named, with its listing and the files directly in it. Its
    subfolders are listed but open only once Claude names them too.

  Never any path with a segment named `.ssh`, `.gnupg`, `.git`, `.env` or
  `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `id_dsa*`, `id_ecdsa*`, `id_ed25519*`,
  `.netrc`, `credentials*` or `.credentials*`, whatever named it: a folder's
  listing shows those entries, and the ones the page may not reach, as names
  without links. The path above the browser is a link from the highest folder
  the page may reach down, and words above that. A file on disk is sent as a
  shared file is, under the same policy. A session's grants are deleted with its
  snapshots, once it took none for 30 days. Sharing files tells Claude all this,
  and to name a file it mentions by its own path rather than copy it.

  You can attach files to a message from the page too: each message box has an
  attach button (a paper clip), and a file dropped on the page or pasted into a
  box attaches to it (a drop outside any box goes to the view's own box). Each
  file uploads at once into the shared folder's `uploads/`, at most 100 MiB, and
  shows as a chip above the box, with its size, until the message goes; × takes
  it off the message and leaves the file. Send waits until every file has
  uploaded, and adds a link to each below your words, which may be none: an
  image link for an image, a video or a sound, which draws it in your message (a
  sound as a player), and a link for any other file, which opens it in the
  browser. Sharing files tells Claude that such a link names a file in the
  shared folder, so Claude reads it there.

  Claude Code writes a session's system prompt at its start and at each
  compaction, and `/reload-plugins` does not write it again. So the hooks note
  which text of the instructions the prompt carries, when a process starts and
  after each compaction, and when the plugin runs with instructions that differ,
  your next message, typed or sent from the browser, brings each changed section
  beside it, once, marked as replacing the one in the system prompt.

- `/api/sessions`: JSON, newest write first. Each session has `session`, `name`,
  `cwd`, `running`, `working` (a turn of its main conversation runs now, in a
  running process), `background` (the background work, such as subagents and
  background commands, still in flight when its last turn ended, each
  `{"type", "description"}`; empty unless it runs), `waiting` (open questions
  that wait on you), `waitingOn` (those questions, each
  `{"id", "thread", "text"}`, the text on one line without Markdown), `unread`
  (threads with an entry you have not seen), `threads` and `updated`.
- `/api/s/<session id>`: the same row, with `book`, the session's book as the
  store holds it, `drafts`, the answers drafted on its cards by question (as the
  hooks keep them, `{"picks": [...], "note": "..."}`, with `revision` for one
  made on a revised question), `outbox`, the messages queued for it that it has
  not acked yet, each with `"taken": true` once the session has claimed it,
  `held`, `{"reason", "at"}` while Claude Code refuses those messages (below)
  and otherwise `null`, `discarded`, the messages discarded from the page,
  `{"id", "text", "at", "discarded"}` (when it was discarded), oldest first, and
  `verbs`, `compactions`, the session's compactions, oldest first, each as its
  row of the transcript (below), and `analyses`, the root cause analyses that
  each running subagent started, by its task id:
  `{"<task id>": ["<analysis id>", ...]}`. A book kept in another shape (threads
  that hold their own entries, for one) is served as it is, not converted.
  `verbs` is the first word of each status and of each closed thread's outcome,
  lower-cased, once each, in the order each first appeared in the session: the
  book's `status` and `closed` events by id, then the threads' current statuses
  and outcomes that no event shows. Every client that colors a verb by its place
  in this list agrees on the order.
- `/api/s/<session id>/task/<task id>`: a background task of the session's book,
  as `{"task": {...}, "output": {...}}`, and for a subagent `analyses`, the ids
  of the root cause analyses it started, oldest first. `task` is the book's
  record: `id`, `description`, and `kind`, `startedAt`, `endedAt`, `ended` and
  `output` (the path of its output file) where known. `output` is, for a
  subagent, `{"kind": "rows", "rows": [...], "more": 0}`, the rows of its own
  transcript (beside the session's, in `subagents/`) in the transcript route's
  form (below) with its own rows kept, the last 2000, `more` being how many came
  before them; for other work with an output file,
  `{"kind": "text", "size", "head", "tail", "omittedBytes", "omittedLines"}`:
  its first 100 lines and its last 300, each at most 32 KiB, a line rewritten
  with carriage returns as its last writing, and how much lies between them
  (`omittedLines` is `null` past 8 MiB); a file short enough is all in `head`.
  Otherwise `{"kind": "none", "reason"}`. Only the file the book names for the
  task is read, and only when it is named for the task's id with `.output`. It
  answers 404 for no such session or task.
- `/api/s/<session id>/transcript`: the conversation, from the session's
  transcript, as `{"rows": [...], "more": false}`. Each row has `n` (its place,
  counting from 1) and `kind`, and `at` (an ISO time) when the transcript gives
  one:
  - `prompt`: `text`, and `origin` (such as `human`, `plugin` or `peer`) when
    the row names one.
  - `text`: a piece of Claude's reply, with `text` and `uuid`, the transcript
    row's, which is the `uuid` of the book's message made from it.
  - `tool`: a tool call, with `id`, `name`, `summary` (its command, file,
    pattern or description, cut to 120 characters) and `error`, true when the
    result was an error. The result's output is never sent.
  - `notice`: a background task's notification or status, `text` cut to 300
    characters.
  - `compaction`: a compaction, from its boundary row and the first user row
    after it, which holds what the compaction left in Claude's context (Claude
    Code's summary, or a text that a plugin's `session.compact` hook put in its
    place), with `trigger` (`manual` or `auto`, or `null` when the transcript
    names none) and `summary`, the text's first line cut to 120 characters. That
    user row is not also a `prompt`.

  Thinking, subagents' rows and meta rows are left out, and a text is cut at
  20000 characters. `?after=<n>` returns only the rows after row `n`, and
  `?limit=<m>` (at most 2000, the default) at most `m` rows; `more` says whether
  rows remain. A page that follows a session keeps the last `n` it got and asks
  again with it. The server keeps the rows of the transcripts it read last and
  reads only the lines appended since (a line counts once it ends with a
  newline); a file that shrank, or another file in its place, is read anew. A
  tool call's `error` can turn true on a row a page already holds, so a page
  that wants it right asks again from the start. It answers 404 for a session
  without threads or a transcript.

- `/api/s/<session id>/compaction/<n>`: the compaction at row `n` of the
  transcript, `{"n", "at", "trigger", "text"}`, with the whole text it left in
  Claude's context, uncut. It answers 404 when row `n` is not a compaction.

- `/api/s/<session id>/file/<sha256>`: the copy of a file that a
  ` ```diff-files ` block named, as text; 404 when there is none.

- `/api/s/<session id>/media/<sha256>/<name>`: the copy of a shared file that a
  message showed, as `raw` sends a file, its type by the extension of `<name>`,
  with `Cache-Control: public, max-age=31536000, immutable`, since a copy's
  bytes never change; 404 when there is none.

- `/api/s/<session id>/shared/<path>`: a folder of the session's shared folder,
  as `{"kind": "dir", "entries": [{"name", "kind", "size", "mtime"}]}` (folders
  first, at most 2000, with `more` for the rest), or a file in it, as
  `{"kind": "file", "size", "mtime", "type"}`, where `type` is `text` (with
  `text`, for UTF-8), `image`, `binary`, `large` (text over 1 MiB, whose text
  comes with `?full=1`) or `other`. 403 for a path that leads out of the folder
  (a `.` or `..` segment, an encoded separator or NUL, an empty segment, or a
  symlink out), 404 for nothing there.

- `/api/s/<session id>/raw/<path>`: a file of the shared folder itself: an
  image, a video or a sound (by its extension) as its own type, with
  `Accept-Ranges: bytes` and a single `Range` answered with 206 (416 past the
  end), anything else, or any file with `?download=1`, as a download
  (`Content-Disposition: attachment`). Each is sent with
  `Content-Security-Policy: sandbox; default-src 'none'; ...`,
  `X-Content-Type-Options: nosniff` and
  `Cross-Origin-Resource-Policy: same-origin`.

- `/api/s/<session id>/local/<absolute path>`: a file or folder on disk that the
  page may reach (the session's working folder, or what Claude named), as
  `shared` gives one, with `path` (its real path) and `root` (the highest folder
  above it, or the file itself, that the page may reach); a folder's entries
  each have `open`, whether the page may reach it. 403 for a path the page may
  not reach, or one with a `.` or `..` segment, an encoded separator or NUL, or
  an empty segment; 404 for nothing there.

- `/api/s/<session id>/local-raw/<absolute path>`: such a file itself, as `raw`
  sends one.

- `/api/s/<session id>/runs`: the commands the page ran in the session, newest
  first, each `{"id", "command", "thread", "cwd", "at"}` with `pid` once it
  started, `stopped` (when Stop was pressed), and once it ended `ended`, `code`
  or `signal`, `size` (bytes of output), `cut` and `message` (the outbox entry
  that carries its output); and, for the page, `tail` (the last 16 KiB of its
  log), `log` (its path in the shared folder) and `lost` (its runner died before
  it ended).

- `/vendor/<tag>/<library>/<file>`: the libraries the page loads for diagrams,
  charts and math (Mermaid; d3 and Observable Plot; and KaTeX with its
  stylesheet and fonts), read when the server starts. The tag is a hash of their
  contents, which the server writes into the page as it reads it, so under the
  current tag a file is sent with
  `Cache-Control: public, max-age=31536000, immutable`, and under any other (a
  page from before a restart) with `no-store`. Script and stylesheets go gzipped
  to a browser that takes it.

- `/events`: server-sent events, polled twice a second. A `change` event's data
  maps each session that changed to the kinds of what did: `book`, `row` (its
  name, whether it runs or works, its background work), `drafts`, `outbox`,
  `transcript` (its size) and `runs` (each command's state, and the size of a
  running one's log). The page fetches the session again for any kind but
  `transcript` and `runs`, only the conversation's new rows for `transcript`,
  and only the commands for `runs`, one fetch at a time. An unnamed event after
  it lists the same sessions' ids.

A JSON answer longer than 64 KiB goes gzipped to a client whose
`Accept-Encoding` takes it. The server keeps a log of each POST, and of each
other request that took a second or more, in `requests.log` in its folder: a
line of JSON each, with the time, method, path, status, duration in
milliseconds, the peer's address and any `X-Forwarded-For`. Past 256 KiB the
file becomes `requests.log.1`, replacing the one before. A request that fails on
the server answers 500 and is kept too, with an `error`: the exception and the
line it was raised from.

The outbox carries what the browser sends a session: messages for its agent, and
the read marks and drafts you made there, which the session's hooks apply so
that the browser and the terminal agree. It is kept in the server's own folder
(`THREADS_DIR`, by default `~/.claude/threads`, in `outbox/<session id>.json`),
never in the plugin store. Each entry gets an `id` that counts up within the
session and is never reused, and an `at`. Delivery is at least once:

- `POST /s/<session id>/messages` with a JSON body `{"text": "..."}` (not empty,
  at most 100000 characters) queues a message and answers with it: `id`, `text`
  and `at`. A message built from question cards may also carry `"answered"`: a
  list of `{"id": "q3", "picks": [...], "note": "...", "notes": {...}}`, the
  picks and notes of each card, which the session keeps as the answer sent.
- `POST /s/<session id>/read` with `{"ids": [...]}` (1 to 10000 entry ids of the
  book) queues a read mark: `{"id", "kind": "read", "ids", "at"}`. The session
  marks those entries read, wherever another thread holds them too.
- `POST /s/<session id>/drafts` with `{"question": "q3", "draft": ...}` queues a
  draft: the session sets that card's draft to
  `{"picks": [...], "note": "..."}`, with `"none": true` for a checklist sent
  with nothing checked and `"revision": n` for a draft made on a revised
  question, or clears it with `null`.
- `POST /s/<session id>/reload` (any JSON body) queues a reload of the plugins,
  `{"id", "kind": "command", "command": "reload-plugins", "at"}`, unless one is
  queued already, which it answers with instead, and only in a session that is
  running (409 otherwise). The session acks it before it runs `/reload-plugins`,
  since the reload replaces the hooks that run it, and a session's answer from
  `GET /api/s/<session id>` says `"reloading": true` while one is queued. The
  session claims none of the messages queued after it until the reload has run.
- `POST /s/<session id>/slash` with `{"command": "/compact keep the plan"}`
  queues `{"id", "kind": "slash", "command": "compact", "args", "at"}`: only in
  a running session (409 otherwise), a command its hooks list (404) that needs
  nobody at the terminal (422). The session acks it, runs it, and claims none of
  the messages queued after it until it has run. A session's answer from
  `GET /api/s/<session id>` says `"slash"`, the commands it offers
  (`slash:<session id>` in the store, each
  `{"name", "description", "terminal"?: "always" | "bare"}`), `"slashing"`,
  those queued, and `"ran"`, the last one the page asked for:
  `{"id", "command", "args", "at", "state": "running" | "done" | "failed", "text"?}`.
- `GET /api/s/<session id>/next` gives `{"next"}`, the session its process went
  on under after `/clear`, `/branch` or `/resume`, or null.
- `GET /api/models` lists the exact versions the model box offers, each
  `{"id", "name"?, "efforts"?}`: those of the newest catalog that Claude Code
  caches for its `/model` picker and that lists any
  (`<claude>/cache/model-catalog/<id>-cc.json`, as Claude Code 2.1.354 writes
  it), with their names and effort levels, and those that answered in a
  transcript modified in the last 30 days, read in its first and last MiB. The
  box leaves out the efforts a model's catalog entry does not name.
- `POST /s/<session id>/model` with `{"model": "sonnet"}` and
  `POST /s/<session id>/effort` with `{"effort": "high"}` queue
  `{"id", "kind": "command", "command": "model" | "effort", "args", "at"}`,
  unless the same is queued already, which they answer with instead: a model by
  an alias or a full id (letters, digits and `._:[]-`), and an effort among
  `auto`, `low`, `medium`, `high`, `xhigh` and `max` (400 otherwise); only in a
  running session whose hooks say they run them (`"models": true` in its row),
  409 otherwise. The session acks each, runs `/model <name>` or
  `/effort <level>`, and claims none of the messages queued after it until it
  has run. A session's row says `"model"` and `"effort"` as its hooks noted
  them, and its answer from `GET /api/s/<session id>` says `"choosing"`, the
  choices queued and not yet run, and `"context"`,
  `{"start": tokens, "now": tokens}` from its transcript, or null.
- `POST /s/<session id>/restart` (any JSON body) queues a restart,
  `{"id", "kind": "command", "command": "restart", "at"}`, unless one is queued
  already, which it answers with instead: only in a running session whose hooks
  say they restart it (`"restarts": true` in its row), while Claude is idle and
  no background work runs; 409 otherwise. The session acks it before it starts
  the relauncher and runs `/exit`, and claims none of the messages queued after
  it. A session's answer from `GET /api/s/<session id>` says
  `"restarting": true` while one is queued. Its row says `"claude"`, the Claude
  Code version its process runs, `"claudeInstalled"` and `"claudeBehind"`, and
  `"restart"`, how its last restart went:
  `{"at", "state": "waiting" | "started" | "failed", "tmux", "error"}`, from
  `<threads dir>/restarts/<session id>.json`, for a day.
- `POST /s/<session id>/interrupt` (any JSON body) queues an interrupt,
  `{"id", "kind": "command", "command": "interrupt", "at"}`, unless one is
  queued already, which it answers with instead: only while Claude works in the
  session, and only when the session's hooks say they take one
  (`interrupts:<session id>` in the store, `"interrupts": true` in the session's
  row); 409 otherwise. The session acks it and stops its running turn. A
  session's answer from `GET /api/s/<session id>` says `"interrupting": true`
  while one is queued.
- `GET /api/push/key` gives `{"key"}`, the public key a browser subscribes to
  its push service with. Each `POST /api/push/...` names the browser by its
  subscription's `endpoint`, an `https` URL: `subscribe` with
  `{"endpoint", "kinds"}`, a list of `question` and `finished` (with `was`, the
  endpoint it replaces, whose kinds it keeps when it gives none), and `state`
  both answer `{"kinds", "error"}`, `error` being why the last push failed;
  `take` answers `{"notices"}`, what the browser is to show, each given once;
  `test` pushes a test; `unsubscribe` forgets the browser.
- `/sw.js`, `/manifest.webmanifest` and `/icons/<size>.png` are the service
  worker that shows the notifications, and what a phone needs to put the page on
  its Home Screen.
- `GET /s/<session id>/outbox` is a server-sent event stream for the one
  consumer in that session. It sends every queued entry that was not acked, each
  once per connection, as `id: <n>` and the entry as JSON in `data:`, and then
  each new one as it arrives.
- `POST /s/<session id>/outbox/<id>/discard` drops a message the session has not
  claimed, and answers `{"discarded": true, "taken": false}`; for one it has
  claimed, `{"discarded": false, "taken": true}`, and for one that is gone, both
  false. The server keeps the message, under `discarded` in the session's outbox
  file, for the page to show. In the message's place it queues
  `{"id", "kind": "discarded", "text", "at"}`, from which the session takes back
  the answers it counted as on their way.
- `POST /s/<session id>/outbox/<id>/ack` marks it applied and drops it; a second
  ack is harmless. A consumer that reconnects, or dies before it acks, is sent
  the entry again, so it keeps the ids it handled and skips repeats. The threads
  hooks keep the messages they submitted and have not acked in the session's
  state, which outlives a reload of the plugin: a message is submitted once,
  even when the plugin reloads while it waits to enter the running turn. Each
  submitted message stays there until its row comes, so the reloaded hooks still
  give it its context, and a **New thread** message keeps its placeholder until
  Claude files it.
- `POST /s/<session id>/runs` with `{"command": "...", "thread": "parser"}`
  (`thread` may be `null`) runs a command, and answers with its run: only in a
  session that is running and whose hooks say its `commands` setting is on (in
  the store, `commands:<session id>`), 403 otherwise, and 409 for a session that
  is not running or whose folder is unknown. The server starts
  `threads-server run`, apart from itself, which runs the command, writes its
  output to `commands/<id>.log` in the session's shared folder (the first 100
  MiB, then a line saying how much was left out, then the last 64 KiB), records
  how it ended in `runs/<session id>.json` in the server's folder, and queues
  the message for Claude as `POST /s/<session id>/messages` would. A command so
  outlives a restart of the server.
- `POST /s/<session id>/runs/<id>/stop` sends a running command's process group
  SIGTERM, then SIGKILL after 5 seconds, and answers `{"stopped": true}`, or
  `false` for one that is not running.
- `POST /s/<session id>/uploads?name=<file name>` with the file's bytes as
  `application/octet-stream` saves a file attached in the page, at most 100 MiB
  (413 for more), in the session's shared folder as `uploads/<name>`, and
  answers `{"path": "uploads/<name>", "size": n}`. The name keeps the given
  name's letters, digits, `.`, `_` and `-`, each other run made one `-`, at most
  100 characters with its extension; a name already taken gets `-2`, `-3` and so
  on before its extension, so no upload replaces a file.
- A POST needs a `Host` of `127.0.0.1` or `localhost`, an `Origin` that is
  absent or the server's own (`http://127.0.0.1:<port>` or
  `http://localhost:<port>`, or a listed name at any port), and
  `Content-Type: application/json` (`application/octet-stream` for an upload),
  so a page of another site cannot queue a message (its POST of either type
  needs a preflight that the server never answers). Any local process can still
  post, as any can read the store.

Each session delivers its own messages:

- At its start, with the `server` setting on, the session runs
  `threads-server follow <session id>`. That makes sure the server runs, now and
  every 30 seconds, and prints each entry the outbox holds for the session as a
  line of JSON: `{"id": 7, "text": "...", "at": ...}` for a message, `at` the
  time you sent it in milliseconds, and the entry as queued, without `at`, for a
  read mark, a draft, a discarded message or a command (a reload or an
  interrupt).
- The hooks apply each read mark and draft, then ack them together with
  `threads-server ack <session id> <id>...`. They keep the session's drafts in
  the plugin store too, as `drafts:<session id>`, half a second after each
  change, which is what `/api/s/<session id>` serves.
- The hooks submit each message as your own prompt, at once
  (`$.prompt.submit({ text, asUser: true, wait: false })`, as Claude Code
  2.1.335 offers it), so Claude reads it as words you typed. While Claude is
  idle, it starts a turn; while a turn of the main conversation runs, it joins
  that turn at its next step, after the tool calls under way, and comes in as a
  row of Claude Code's rendering that holds its text. Either way the threads'
  context goes in beside it as a row of its own. The browser builds a message's
  answers from the drafts it shows, so the drafts of the questions it answers
  are cleared first, and the prompt goes as the browser wrote it. Claude Code
  (2.1.346) takes the messages typed in the terminal first: at a step end where
  one of them waits, it leaves the plugin's message queued, even one queued
  before it, until a step end with none waiting; **Send interruptively** puts it
  in at once. Messages printed together are submitted back to back, so that
  Claude Code takes them together, each as its own prompt; the follower prints
  the entries it finds in one write, so that the hooks read them together. A
  submission resolves once its prompt enters, which can take as long as the
  running tool calls, so the hooks go on reading entries meanwhile (read marks,
  drafts, discards, interrupts). The questions a message answers are marked sent
  and on their way as soon as the follower prints it, until its row comes.
  Before submitting it, the hooks claim it
  (`threads-server claim <session id> <id>`), after which the page cannot
  discard it; when the page discarded it first, the claim fails and the hooks
  skip it. Once it has entered, `threads-server ack <session id> <id>` drops it
  from the queue. A discarded entry takes back the answers of its message that
  were on their way: their questions wait on you again.
- When Claude did things after you sent a message, as while it waited to enter,
  the message says so in its context: when you sent it and when it reached
  Claude, in UTC to the second, and how long it waited; the first words and time
  of the last reply section Claude wrote before you sent it; what Claude did
  between that reply and your message, such as asking the question it answers;
  and what Claude did after. Each list names the questions Claude asked,
  revised, settled or put on hold and the threads it opened, reopened or closed,
  the latest 10 of them and how many came before; the last one then names the
  threads Claude wrote replies in. Claude reads the message as answering what
  you had seen when you sent it. A message that reached Claude before Claude did
  anything more says none of this.
- A message Claude Code refuses is not acked. Its submission then resolves with
  a drop rather than failing: after you interrupt a turn, for one, Claude Code
  takes no plugin's prompt until you type one of your own. The message stays
  queued, held, and the messages after it wait behind it; read marks, drafts and
  interrupts still apply. A message submitted after it before the drop was known
  may go in first. The hooks keep the reason in the store as
  `held:<session id>`, say once, in a toast and a dim line in the transcript,
  that a message is held, with the reason; when the reason says the session was
  stopped, they add that you most likely interrupted a turn and that the message
  goes in after you send one yourself. They try again when a turn of the session
  ends, or a minute later. The hooks give a held message back
  (`threads-server unclaim`), and the page shows it with the reason and a
  **Discard** button.
- A message whose submission failed stays queued, and the follower, started
  again, prints it again.
- An interrupt is acked, and stops the main conversation's running turn
  (`$.turn.abort` with the id its `turn.start` carried) while a message the
  follower submitted has not entered yet; that message then starts the next
  turn. When every one has already entered the running turn, the interrupt stops
  nothing, since the message already goes in now; with no turn running it does
  nothing either. Claude Code takes a waiting message into the running turn at a
  step end, so one can enter just as the turn stops, and then sits in the
  conversation with no turn to answer it (seen on Claude Code 2.1.346 and
  2.1.353). So the hooks note which turn each of the page's messages joined, and
  once a stopped turn has ended, a message it took in gets a turn of its own: a
  note from the plugin that the message above went in as the turn stopped, and
  to answer it.
- The transcript draws a delivered message with a
  `Prompt from the threads plugin` label, which shows even where a filter hides
  the row.

## Known limits

- When a drawing of the plugin's fails, or outruns the time Claude Code gives
  it, Claude Code draws that row itself, and a prompt goes on without the
  threads' context. threads then says what failed, once, as a dim line in the
  transcript that Claude does not read.

- Filtering needs the fullscreen layout: the terminal's main screen prints the
  transcript into its scrollback, which no plugin can draw again.
- A subagent's transcript, opened from the tasks list, holds no threads. While
  one is in view, the plugin steps aside: the transcript draws whole, the band
  draws nothing of its own, and a prompt goes to the agent as typed. Back on the
  main conversation, the filter holds again. The plugin learns of the switch
  from the band, so the rows catch up a moment later.
- The main view is placed by estimating rows from text, so the Unread line lands
  near the middle of the screen, not on it.
- The tags are plain text in the replies, so a session without the plugin shows
  them as typed.
- Text Claude only thinks, and never writes as reply text, files nothing; a
  narration is the exception, filed as untagged text. When a turn is held for
  untagged text, the hold quotes that text. A narration is told apart from other
  thinking by the kind its signature's header names, which the API does not
  document.
