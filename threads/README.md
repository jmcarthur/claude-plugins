# threads

Threads keeps a Claude Code session's lines of thought apart. Claude files each
part of its replies under a thread, and a page in your browser gathers the
threads of every session on your computer into one inbox. You can come back
after being away, see what's waiting on you, and pick up any thread without
scrolling past the others. The terminal shows the same threads in a band above
the prompt.

Here it is on a desktop and on a phone, coming back to a session that has been
running for a while. Threads sorts everything in the session by whether it's
waiting on you or on Claude, and marks what you haven't read. You answer the
question Claude left for you, Claude picks it up, and you catch up on the rest.
[Tour in the browser](#tour-in-the-browser) has more.

<table><tr>
<td><img src="../media/threads-tour/1-coming-back-desktop.gif" width="560" alt="In a session's inbox, the person finds the question that waits on them, answers it, watches Claude take it up, and reads what's new in another thread."></td>
<td><img src="../media/threads-tour/1-coming-back-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

## Install

```
claude plugin marketplace add jmcarthur/claude-plugins
claude plugin install threads@jmcarthur
```

Then run `/reload-plugins` in each open session. The
[top-level README](../README.md#install) covers updating.

## Quick start

1. Work in Claude Code as usual. Claude files each part of its replies under a
   thread and starts it with a tag line such as `[[parser]]`.
2. Open <http://127.0.0.1:7402/> in a browser. Each session starts the page's
   server for you (the `server` setting, on by default), and the page lists
   every session on your computer.
3. Pick a session. The ones waiting on you come first, with their questions:
   press one to open it. In a session, Threads sorts its threads by whether
   they're waiting on you, Claude is working on them, or they're done, and marks
   what you haven't read.
4. Open a thread to read just that thread. When Claude asks you something, it
   lists the options on the question's card; pick one, add a note if you like,
   and send it. Anything you type in the box at the bottom goes to Claude as a
   message in that thread, and a slash command such as `/compact` runs in the
   session.
5. To use it from your phone, put the page behind a proxy such as Tailscale.
   [The local server](docs/reference.md#the-local-server) explains how. Press
   the bell there to be notified when a question starts waiting on you or Claude
   finishes, even with the page closed.
6. Press a session's name in its header to see its folder, its model and effort,
   and the versions it runs. Press the model to pick another; the page asks
   first when switching models would re-send a context that has grown past twice
   its starting size without the prompt cache.
7. After an update, a session that still runs older plugins or an older Claude
   Code has a mark on its row and in its header. Press the mark to see what it
   runs, with **Reload plugins** or **Restart**: a restarted session exits and
   comes back in a detached tmux session (`tmux attach -t <name>`, on Linux with
   tmux installed).

In the terminal, the band above the prompt lists the same threads. Press a
thread's row to filter the conversation down to it, then pick answers on its
questions' cards and press **Send answers**, or type `q3: yes` at the prompt.
**✕ show all** brings the whole conversation back, and `/threads` hides the
band. Filtering needs the fullscreen layout (the `tui` setting); on the main
screen the band can only list the threads.

## Tour in the browser

These were recorded in a made-up session, so none of the projects or questions
are real. The desktop version is on the left and the phone version on the right.

**Answering a question.** When Claude needs a decision, it asks you on a card,
lists the options and marks the one it would pick. You choose one and send it.
Claude doesn't see your answer until you press Send, so you can change your mind
first, or add a note to the option it's about.

<table><tr>
<td><img src="../media/threads-tour/2-answer-desktop.gif" width="560" alt="A question card with options; one is picked, a note is added to it, and Claude records the answer."></td>
<td><img src="../media/threads-tour/2-answer-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Reading a fix.** Claude shows its changes as diffs right in the message. When
one is too cramped, pop it out to read it at full width, wrap the long lines, or
look at a two-file change side by side or as the whole file. With the `commands`
setting on, Claude can also hand you a command, such as the tests for the fix:
press it, check what runs and where, and its output goes to Claude.

<table><tr>
<td><img src="../media/threads-tour/3-diffs-desktop.gif" width="560" alt="A diff in a message, popped out, wrapped, then two files side by side and whole; then a test command from Claude's reply is confirmed and run, and its output goes to Claude."></td>
<td><img src="../media/threads-tour/3-diffs-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Keeping up.** When Claude mentions another thread, the page turns its name
into a link. Hover over it, or tap it on a phone, to peek at that thread without
losing your place. A thread that waits only on background work or a scheduled
job sits under Background work, one that waits on other threads or a question
sits under Blocked, and each names what it waits on and goes back to work once
they are done. One that waits on another Claude session's next message sits
under Waits on other sessions. A group with no threads is not shown. To find a
thread, start typing in the search box. To see how the threads depend on each
other, press **Graph** at the foot of the inbox: it draws an arrow from each
thread to what it waits on, colors each thread as its inbox group, can add the
threads closed lately, and opens a thread you press.

<table><tr>
<td><img src="../media/threads-tour/4-keeping-up-desktop.gif" width="560" alt="A thread link opens a peek of that thread; the person starts a thread with New thread, and Claude opens it blocked on two others. Graph draws the threads with arrows to what each waits on; pointing at one picks out its arrows, and pressing one opens it. The new thread returns to work once the two close; typing in search narrows the list."></td>
<td><img src="../media/threads-tour/4-keeping-up-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Talking it through.** You don't have to answer a question straight away. You
can ask Claude about it on its card, and when Claude rewords it you can flip
between the versions. You'll also see a checklist, a question Claude holds while
it fixes what you asked, and the switch between light and dark.

<table><tr>
<td><img src="../media/threads-tour/5-talking-desktop.gif" width="560" alt="The theme switches; the person asks about a question, Claude rewords it, a checklist is ticked, and a question goes on hold while Claude fixes what the person asked."></td>
<td><img src="../media/threads-tour/5-talking-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Sharing files.** Claude can save files in a folder for you and put pictures
right in its replies. Press the chart and the page opens a file browser. It
renders Markdown and shows web pages as source code, so it never runs anything
in the folder. A path Claude writes in its reply, such as `src/parse.ts:42` or
`/tmp/build/`, opens in the same browser: anything in the session's working
folder, and elsewhere just the file or folder Claude named. You can attach files
the same way: press the paper clip by a message box, or drop or paste files onto
it, and images, videos and sounds show in your message.

<table><tr>
<td><img src="../media/threads-tour/6-sharing-desktop.gif" width="560" alt="A chart in Claude's reply opens the shared folder, where a Markdown summary and a page's source are browsed; then the person attaches a screenshot to a message, which shows in it, and presses a file and line that Claude names, which opens at that line."></td>
<td><img src="../media/threads-tour/6-sharing-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Diagrams and math.** Claude can draw a flowchart or write out a formula when
that's clearer than a paragraph. Press a diagram to open it full size. On a
phone, you can scroll sideways across a wide one.

**Charts.** Claude can draw a line, bar, area or scatter chart from a table of
numbers. Hover over or tap a chart to read the values there, and press **Data**
to see the numbers as a table.

<table><tr>
<td><img src="../media/threads-tour/7-diagrams-desktop.gif" width="560" alt="Claude answers with a flowchart and a formula; the diagram's source is shown, then the diagram opens larger. Then Claude charts a year of spending against the budget; a month's values show under the pointer, and Data shows the numbers as a table."></td>
<td><img src="../media/threads-tour/7-diagrams-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Background work.** The **Background** view lists the commands, monitors,
workflows, subagents and scheduled jobs that Claude runs in the background, with
the threads that wait on each, and the commands you run from the page. Open one
to read its output as it comes, or a subagent's whole transcript. Wherever the
page names a task, the name links there. A subagent that started a root cause
analysis of the rootcause plugin links to the analysis's page beside its name.

## How it works

- Claude opens a thread for each question or piece of work that can be settled
  on its own, keeps a one-line status of what is happening on it, and closes it
  with its outcome ("Merged in #212"), which then stands in for the status. No
  thread stands for the session as a whole: Claude files each message under the
  thread of the work it is about. **New thread** on the page starts one with a
  first message of yours, and Claude opens and names it.
- A thread holds every reply section tagged with it, your messages filed under
  it, and its events. A message you start with `[[parser]]` or `q3:` goes to
  that thread.
- Filtered to a thread, the conversation shows its sections of each reply, your
  messages filed under it, its questions, and a dim line for each change to it.
  Tool calls and the other threads' messages are hidden. A line marks the first
  message you had not read.
- Claude asks a question as a card where it asks it, with the context you need
  to answer it cold and options with previews. In the whole conversation the
  card is one line that takes you to it in its thread. The question does not
  block the session, and your answer arrives as a later message.
- The band lists the threads, with a count of questions waiting on you and `●`
  for unread news, and sorts them by any column. A closed thread moves into a
  fold once you have read it. Taller than its half of the screen, the band
  scrolls.
- Each prompt reminds Claude of the open threads and questions. If a turn would
  end with text or a message of yours untagged, one of your answers unsettled,
  an open thread that is neither blocked nor waiting on you, or background work
  running that no open thread is blocked on, threads refuses the end so that
  Claude files, settles, closes, blocks or asks. Three ends in a row with no
  tool call between them end the turn anyway.
- A question you send back with work for Claude to do first goes on hold: it
  stays open for your answer, but no longer counts as waiting on you, so the
  thread's status says what Claude is doing meanwhile. One you only put off
  keeps waiting on you.
- A thread that waits on other threads, on questions in them, or on background
  work Claude started (a background command, a monitor, a workflow or a
  subagent) can be marked blocked on them. Its status names them, it gets no
  idle reminders, and it sits in its own group in the list. Once they are done,
  Claude is told to take the thread up right away.

Threads are saved with the session, so `--resume` brings them back. Resumed
after a compaction, the conversation no longer holds what came before it; a
thread's messages from then show in an **Earlier** block at the top of the
filtered conversation.

Claude catches up on a thread with the `recall` tool, which reads the thread's
own history instead of the whole transcript. A digest of the thread's decisions,
your constraints and where it stands is written by a separate model call, so the
full history never fills Claude's context; Claude can also ask for the messages
as written. The first time you come back to a thread after a compaction, Claude
is told to recall it before acting on it.

Tags and references such as `q3` are links that threads handles itself. Where
Claude Code does not detect hyperlinks in the terminal, as over SSH when
`TERM_PROGRAM` is not passed on, it prints each link's placeholder address after
its text (`q3 (https://threads.invalid/ref/q3)`). Setting `FORCE_HYPERLINK=1` in
the environment Claude Code starts in draws them as plain names again.

## Settings

Set these in `/config`, or under `pluginConfigs["threads@jmcarthur"].options` in
`~/.claude/settings.json`.

| Setting    | Default | Meaning                                                                                                      |
| ---------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| `band`     | on      | List the threads in the band above the prompt.                                                               |
| `server`   | on      | Run the local server for a browser view of every session's threads, and deliver what it sends to Claude.     |
| `commands` | off     | Let the browser run shell commands in the session's folder, as you, without Claude Code's permission checks. |

With `band` off, the band shows only what the conversation is filtered to, and a
tag or reference in the conversation is the way to filter it.

With `commands` on, a message in the browser that starts with `!` runs as a
shell command, and a command Claude writes as `` `! npm test` `` is a link that
runs it once you confirm. When the command ends, Claude gets its output. The
**Background** view shows each command's output as it comes, and stops one.
Anyone who can open the page can then run commands as you, so turn it on only
where only you can reach the page.

## More

The [reference](docs/reference.md) covers the details: the parts of the screen,
how replies and messages are filed, filtering, questions and subthreads, unread
marks, the model's tools, and what is kept.
