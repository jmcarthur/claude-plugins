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
<td><img src="../media/threads-tour/1-coming-back-desktop.gif" width="560" alt="In a session's inbox, the person opens the thread waiting on them, answers Claude's question, watches Claude take it up, and reads what's new in another thread."></td>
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
3. Pick a session. Threads sorts its threads by whether they're waiting on you,
   Claude is working on them, or they're done, and marks what you haven't read.
4. Open a thread to read just that thread. When Claude asks you something, it
   lists the options on the question's card; pick one, add a note if you like,
   and send it. Anything you type in the box at the bottom goes to Claude as a
   message in that thread.
5. To use it from your phone, put the page behind a proxy such as Tailscale.
   [The local server](docs/reference.md#the-local-server) explains how.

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
or add a note first.

<table><tr>
<td><img src="../media/threads-tour/2-answer-desktop.gif" width="560" alt="A question card with options; one is picked and sent, and Claude records the answer."></td>
<td><img src="../media/threads-tour/2-answer-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Reading a fix.** Claude shows its changes as diffs right in the message. When
one is too cramped, pop it out to read it at full width, wrap the long lines, or
look at a two-file change side by side or as the whole file.

<table><tr>
<td><img src="../media/threads-tour/3-diffs-desktop.gif" width="560" alt="A diff in a message, popped out, wrapped, then two files side by side and whole."></td>
<td><img src="../media/threads-tour/3-diffs-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Keeping up.** When Claude mentions another thread, the page turns its name
into a link. Hover over it, or tap it on a phone, to peek at that thread without
losing your place. To find a thread, start typing in the search box.

<table><tr>
<td><img src="../media/threads-tour/4-keeping-up-desktop.gif" width="560" alt="A thread link opens a peek of that thread; typing in search narrows the list."></td>
<td><img src="../media/threads-tour/4-keeping-up-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Talking it through.** You don't have to answer a question straight away. You
can ask Claude about it on its card, and when Claude rewords it you can flip
between the versions. You'll also see a checklist, a question Claude puts on
hold, and the switch between light and dark.

<table><tr>
<td><img src="../media/threads-tour/5-talking-desktop.gif" width="560" alt="The theme switches; the person asks about a question, Claude rewords it, a checklist is ticked and a question goes on hold."></td>
<td><img src="../media/threads-tour/5-talking-phone.gif" width="162" alt="The same on a phone."></td>
</tr></table>

**Sharing files.** Claude can save files in a folder for you and put pictures
right in its replies. Press the chart and the page opens a file browser. It
renders Markdown and shows web pages as source code, so it never runs anything
in the folder.

<table><tr>
<td><img src="../media/threads-tour/6-sharing-desktop.gif" width="560" alt="A chart in Claude's reply opens the shared folder, where a Markdown summary and a page's source are browsed."></td>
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

## How it works

- Claude opens a thread for each question or piece of work that can be settled
  on its own, keeps a one-line status of what is happening on it, and closes it
  with its outcome ("Merged in #212"), which then stands in for the status.
  `main` is the session as a whole.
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
- Each prompt reminds Claude of the open threads and questions. If a turn leaves
  text untagged, leaves one of your answers unsettled, or works under a thread
  whose status Claude has not set for a few prompts, threads holds the turn once
  so that Claude can file, settle, or update or confirm the status.
- A question you put off but still want goes on hold: it stays open for your
  answer, but no longer counts as waiting on you, so the thread's status says
  what Claude is doing meanwhile.

Threads are saved with the session, so `--resume` brings them back. Resumed
after a compaction, the conversation no longer holds what came before it; a
thread's messages from then show in an **Earlier** block at the top of the
filtered conversation.

Tags and references such as `q3` are links that threads handles itself. Where
Claude Code does not detect hyperlinks in the terminal, as over SSH when
`TERM_PROGRAM` is not passed on, it prints each link's placeholder address after
its text (`q3 (https://threads.invalid/ref/q3)`). Setting `FORCE_HYPERLINK=1` in
the environment Claude Code starts in draws them as plain names again.

## Settings

Set these in `/config`, or under `pluginConfigs["threads@jmcarthur"].options` in
`~/.claude/settings.json`.

| Setting  | Default | Meaning                                                                                                  |
| -------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `band`   | on      | List the threads in the band above the prompt.                                                           |
| `server` | on      | Run the local server for a browser view of every session's threads, and deliver what it sends to Claude. |

With `band` off, the band shows only what the conversation is filtered to, and a
tag or reference in the conversation is the way to filter it.

## More

The [reference](docs/reference.md) covers the details: the parts of the screen,
how replies and messages are filed, filtering, questions and subthreads, unread
marks, the model's tools, and what is kept.
