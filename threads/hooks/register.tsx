import { atom, memberOf, read, update } from "claude-code";
import type {
  Atom,
  EngineEventOf,
  EngineInterface,
  Register,
  RenderElement,
  RenderInput,
  Timer,
  UiScrollArgs,
} from "claude-code";

type SessionAppendInput = EngineEventOf["session.append"];
type ToolCallInput = EngineEventOf["tool.call"];

import type { Boot, RowIndex, SortKey, SubmittedText, View } from "../types";
import { statusParts, verbColors } from "./color";
import { queuedIn } from "./outbox";
import { clipOutput, slashCommands } from "./slash";
import {
  notifiedEnds,
  cronsScheduled,
  endedScheduled,
  peerNameOf,
  scheduledFired,
  sessionMessaged,
  startedTask,
  startedAnalysis,
  analysisStarted,
  taskEnded,
  hasUntold,
  lateUnblocked,
  taskOf,
  blockerKind,
  tasksInFlight,
  kindOfType,
  tasksStarted,
  type TaskSeen,
  answerMessage,
  answersIn,
  draftHas,
  draftedOn,
  isStaleDraft,
  versionOf,
  ask,
  blockShown,
  changeThread,
  displayText,
  emptyBook,
  entryText,
  fileUntagged,
  filtered,
  firstOnscreen,
  firstUnreadOf,
  holds,
  isOffscreen,
  joinTurn,
  joinPicks,
  noteCompaction,
  notesOnly,
  withNoteLines,
  holdsNoteLine,
  noteKey,
  noteQueued,
  heldNote,
  clearOnItsWay,
  unqueue,
  noteTyped,
  markRead,
  markRow,
  markNewThread,
  offscreenAt,
  optionsOf,
  ordered,
  promptsAt,
  sortedBy,
  stateOf,
  noteRelayed,
  NARRATION_RULE,
  REPLY_TEXT,
  SEVERAL,
  relayedBody,
  subagentSource,
  relayedNote,
  recallVerbatim,
  recallSource,
  noteRecalled,
  STATUS_MAX,
  CHANGED_MAX,
  promptContext,
  promptRefs,
  recordReply,
  narrationOf,
  recordNarration,
  stopTurn,
  toolCalled,
  dropReplyRow,
  attachFiles,
  embeddedFiles,
  settle,
  unfile,
  startTurn,
  lapseActive,
  rowBook,
  rowIndexOf,
  rowThreads,
  messagesByRow,
  unreadIds,
  isRead,
  subUnread,
  linkTags,
  sharedLinks,
  sectionTarget,
  threadOf,
  readBook,
  unread,
  verbsOf,
  waitingOn,
  heldQuestions,
  questionOf,
  type Book,
  type Draft,
  type Entry,
  type Filter,
  type Message,
  type Outcome,
  type FileSnap,
  type Question,
  type Ref,
  type Thread,
} from "./model";

// Each session's book is also kept in `$.store` under its id, so `--resume` in a new process finds it.
// Books untouched for this long are dropped from the store.
const KEEP_MS = 30 * 24 * 3600_000;
const INDEX = "sessions";

const book = atom({ plugin: "threads", key: "book" } as const, emptyBook(), {
  shape: "book-1",
});
const view = atom(
  { plugin: "threads", key: "view" } as const,
  { selected: null, showClosed: false } as View,
  { shape: "view-3" },
);
// What the book said of the latest compaction when this process started, set once per process: the
// state outlives a reload of the module, and a new process starts with none.
const boot = atom(
  { plugin: "threads", key: "boot" } as const,
  { before: 0, kept: [] } as Boot,
  { shape: "boot-1" },
);
const drafts = atom(
  { plugin: "threads", key: "drafts" } as const,
  {} as Record<string, Draft>,
  { shape: "drafts-1" },
);
// The outbox's messages this session's followers submitted and have not acked yet. A submission
// resolves once its prompt enters or is queued behind the running turn, or with a drop when it does not
// enter (see followOutbox). The engine keeps a queued prompt across a reload of the module, whose new
// follower is printed the entry again: the record outlives the module, so the new follower acks it
// rather than submitting it a second time. Beside the ids it keeps each submitted message until the row
// that brings it in comes (takeSubmitted), which may be after a reload too: the hooks of the module that
// loaded then give that row its context.
const submitted = atom(
  { plugin: "threads", key: "submitted" } as const,
  { session: "", ids: [] } as {
    session: string;
    ids: number[];
    texts?: SubmittedText[];
  },
  { shape: "submitted-1" },
);
// Moves on every AGE_TICK so that the thread list, which alone reads it, redraws its ages.
const AGE_TICK = 30_000;
const tick = atom({ plugin: "threads", key: "tick" } as const, 0, {
  shape: "tick-1",
});
// The questions whose rows the filtered main view has on screen, by id, as the rows last said: the band
// draws their ids inverted, to show the person's place.
const cardsShown = atom(
  { plugin: "threads", key: "cardsShown" } as const,
  [] as string[],
  { shape: "cards-shown-1" },
);
// The questions on screen as the rows last said, written to cardsShown a moment later in one write, as
// the read marks are (noteSeen): rows report from inside their drawing.
const cardsShownNow = new Set<string>();
let cardsTimer: unknown;
const flushCards = ($: EngineInterface, after = CARDS_MS) => {
  cardsTimer ??= $.clock.after(after, () => {
    cardsTimer = undefined;
    void update($, cardsShown, () => [...cardsShownNow].sort()).catch(
      (error) => {
        writeFailed($, "note which cards are on screen", error);
        flushCards($, RETRY_MS);
      },
    );
  });
};
const CARDS_MS = 50;
const noteCard = ($: EngineInterface, id: string, isShown: boolean) => {
  if (cardsShownNow.has(id) === isShown) return;
  if (isShown) cardsShownNow.add(id);
  else cardsShownNow.delete(id);
  flushCards($);
};
const clearCards = ($: EngineInterface) => {
  if (cardsShownNow.size === 0) return;
  cardsShownNow.clear();
  flushCards($);
};
// What the transcript's rows draw from, apart from the book, which none of them reads: a row's drawing
// reads its state whole on every draw, and a long session's book takes milliseconds to read. Each row
// reads the index and its own messages, written from the book after each change of it (syncRows), so a
// change redraws only the rows it changed.
const rowIndex = atom(
  { plugin: "threads", key: "rowIndex" } as const,
  // As the book's initial value is indexed.
  { threads: [], questions: [] } as RowIndex,
  { shape: "row-index-1" },
);
const ROWS_SHAPE = "rows-1";
const QUESTIONS_SHAPE = "questions-1";
// A row's member is keyed by the row's requestId; a question's by the question's id.
const rows = atom(
  { plugin: "threads", key: "rows" } as const,
  [] as Message[],
  {
    shape: ROWS_SHAPE,
  },
);
const questionsById = atom(
  { plugin: "threads", key: "questions" } as const,
  null as Question | null,
  { shape: QUESTIONS_SHAPE },
);

// Whose transcript the main view shows, as the band last said: a subagent's, opened from the tasks
// list, holds none of the threads, so while one is in view the rows draw as the engine's own, the band
// steps aside, and a prompt goes on untouched. Only the band is told the view; it writes it here a
// moment later, as it may not write while it draws.
const viewing = atom(
  { plugin: "threads", key: "viewing" } as const,
  {} as { agentId?: string },
  { shape: "viewing-1" },
);
const VIEW_MS = 50;
// What the band last said is in view. The band compares it with the note at every drawing and writes
// the note until the two agree, so a write that fails, or a module that starts anew, is made good.
let viewingWanted: string | undefined;
let viewingTimer: unknown;
const noteViewing = (
  $: EngineInterface,
  agentId: string | undefined,
  stored: string | undefined,
) => {
  viewingWanted = agentId;
  if (agentId !== stored) writeViewing($, VIEW_MS);
};
const writeViewing = ($: EngineInterface, after: number) => {
  viewingTimer ??= $.clock.after(after, () => {
    viewingTimer = undefined;
    const want = viewingWanted;
    void update($, viewing, () =>
      want === undefined ? {} : { agentId: want },
    ).then(
      (v) => {
        if (v.agentId !== viewingWanted) writeViewing($, VIEW_MS);
      },
      (error) => {
        writeFailed($, "note which transcript is in view", error);
        writeViewing($, RETRY_MS);
      },
    );
  });
};

// Says each distinct failure once in the transcript, as a dim notice the model does not read, so a
// fault in a live session shows rather than leaving rows drawn as the engine draws them.
const logged = new Set<string>();
const logOnce = ($: EngineInterface, text: string, key = text) => {
  if (logged.has(key)) return;
  logged.add(key);
  $.ui.log(text);
};
// A write made from a timer that a drawing set is refused while a drawing is under way, which in a long
// session is most of the time: such a write is tried again this much later, until it lands.
const RETRY_MS = 1000;
// Says why a write failed: in the debug log when a drawing was under way, as it is tried again; else
// once in the transcript.
const writeFailed = ($: EngineInterface, what: string, error: unknown) => {
  if (/while ui\.render is being dispatched/.test(String(error)))
    $.ui.log(
      `could not ${what} during a drawing, tries again: ${String(error)}`,
      {
        to: "debug",
      },
    );
  else logOnce($, `could not ${what}: ${String(error)}`, what);
};

// A drawing or prompt hook that failed (threw, or outran its budget) leaves its row, or the prompt, to
// the engine, and says so once for each hook and kind of failure.
const hookFailed = <E, R>(
  $: EngineInterface,
  what: string,
  e: E,
  next: ((e: E) => R) & { error: { kind: string; message?: string } },
): R => {
  const { kind, message } = next.error;
  logOnce(
    $,
    `failed ${what} (${kind}${message === undefined ? "" : `: ${message}`}), and left it to the engine`,
    `${what}:${kind}`,
  );
  return next(e);
};

const inAgentView = async ($: EngineInterface) =>
  (await read($, viewing)).agentId !== undefined;

// What this module last read or wrote of the book, the drafts and the view. A press that sends the
// person's words must call $.prompt.submit before it awaits anything, so it builds the
// message from these: what the band and cards drew, and any change already on its way.
type Tracked = typeof book | typeof drafts | typeof view;
const seen = new Map<unknown, unknown>();
const lastOf = <T,>(a: Atom<T>): T | undefined => seen.get(a) as T | undefined;
function track<T>(
  $: EngineInterface,
  a: Atom<T> & Tracked,
  fn: (value: T) => T,
): Promise<T> {
  if (a === book)
    return writeBook($, fn as never).then(({ value }) => value as T);
  if (seen.has(a)) seen.set(a, fn(seen.get(a) as T));
  // Each atom is named at its own call: the engine lists what a module reads and writes from them.
  const updating = (
    a === drafts ? update($, drafts, fn as never) : update($, view, fn as never)
  ) as Promise<T>;
  return updating.then((value) => {
    seen.set(a, value);
    if (a === drafts) publishDrafts($);
    return value;
  });
}

// The drafts in the store as well, a moment after they change, for the local server to show on the
// browser's cards what the band's cards hold.
let draftsTimer: Timer | undefined;
const DRAFTS_MS = 500;
function publishDrafts($: EngineInterface) {
  draftsTimer?.cancel();
  draftsTimer = $.clock.after(DRAFTS_MS, () => {
    draftsTimer = undefined;
    void (async () => {
      try {
        await $.store.set(
          `drafts:${await sessionIdOf($)}`,
          await look($, drafts),
        );
      } catch (error) {
        writeFailed($, "keep the drafts for the browser", error);
      }
    })();
  });
}
function look<T>($: EngineInterface, a: Atom<T> & Tracked): Promise<T> {
  const reading = (
    a === book
      ? readLive($).then((l) => l.value)
      : a === drafts
        ? read($, drafts)
        : read($, view)
  ) as Promise<T>;
  return reading.then((value) => {
    seen.set(a, value);
    return value;
  });
}

const TOOL = {
  thread: "mcp__threads__thread",
  ask: "mcp__threads__ask",
  settle: "mcp__threads__settle",
  file: "mcp__threads__file",
  recall: "mcp__threads__recall",
} as const;

// Recall: the models a digest may be written by and the one that writes it when the caller names none,
// how long the digest may be, how much of the thread's history it reads, and how much one verbatim
// recall returns.
const RECALL_MODELS = ["haiku", "sonnet", "opus"] as const;
const RECALL_MODEL = "sonnet";
const DIGEST_WORDS = { least: 50, default: 600, most: 2000 };
const DIGEST_SOURCE = 500_000;
const VERBATIM_CHARS = { least: 1000, default: 20_000, most: 100_000 };

// The size a call asked for, kept within bounds; the default when it asked for none.
const sized = (
  x: unknown,
  bounds: { least: number; default: number; most: number },
) =>
  typeof x === "number" && Number.isFinite(x)
    ? Math.min(bounds.most, Math.max(bounds.least, Math.round(x)))
    : bounds.default;

const digestSystem = (
  words: number,
) => `You write a digest of one thread of a Claude Code session, for the Claude that runs the session. It lost the thread's earlier messages when its context was compacted and must act on the thread again. From the thread's history, give in plain text:
- what the thread is for;
- the decisions made, and who made them;
- the user's constraints, preferences and corrections, quoting their words where short: these matter most, since breaking one costs the user most;
- what was tried and what it showed;
- what is open or waiting, and where the thread stands.
Mark each point with the time of the message it comes from, as [MM-DD HH:MM] (UTC). Say only what the history says; leave out what it does not. Say who decided or asked for something only as the history says it; where it does not say, write that who decided is not recorded, never guess. A message marked as from another session or source is not the user's own words, though it may pass on the user's decision; say so when you use it. A message marked as in another thread is from that thread's work. At most ${words} words. When a question is given, answer it from the history first, then give the rest briefly.`;

const RECALL_DESCRIPTION =
  "Catch up on a thread from its own history: the user's messages filed under it, your reply sections tagged with it, its questions and answers, and its status changes. Not the session's transcript, which holds every thread's tool output. By default a digest written from that history: what it is for, its decisions, the user's constraints and preferences, what was tried, and where it stands, each with the time it comes from; give question to have it answer that first. verbatim: true gives the messages as written instead, newest first up to a size, with before to page further back. Recall a thread before acting on it when its messages are no longer in your context, as after a compaction, which the prompt's context says.";

const OWN_TOOLS: ReadonlySet<string> = new Set(Object.values(TOOL));

// The one statement of what a status holds, used by the method and both tool descriptions.
const STATUS_RULE = `The status is one short line saying what is happening on the thread now, starting with a present-tense verb as if after an implied "I am" ("Testing the fix.", "Waiting on the build."); never what is done, which the history keeps; at most ${STATUS_MAX} characters.`;

// What a close's outcome holds: the list shows it as the closed thread's status.
const OUTCOME_RULE = `The outcome is one short line of what the work came to, starting with a past-tense verb, at most ${STATUS_MAX} characters, which the list shows as the closed thread's status ("Merged in #212.", "Fixed 9 typos.", "Dropped: the bug was upstream."), not a present-tense verb and not a noun ("Ledger released" draws "Ledger" as its verb).`;

const SECTION_ID = "threads:method";
const SECTION = `# Threads

This session keeps its lines of thought as threads. The user reads one thread at a time, often after being away, by filtering the conversation down to it, so each thread must make sense on its own. A thread's history holds every part of your replies tagged with it, and the user's messages filed under it.

- Tag every reply. ${REPLY_TEXT} Start the turn's first text with a line holding only a thread's tag, such as \`[[parser-errors]]\`; later text stays under that line's threads until the next tag line, so start a new tag line wherever the reply moves to another thread. When no open thread fits what the reply is about, open one for it first. A line of several tags (\`[[a]] [[b]]\`) files the section under each. Text before a turn's first tag line belongs to no thread. ${NARRATION_RULE} An inline \`[[id]]\` in a sentence refers to that thread, and a question's id (q3) to that question: in the transcript each draws as a link that filters the conversation to it, so name threads and questions that way wherever you mention them.
- No thread stands for the session as a whole: every message belongs to the thread of the work it is about. Open a thread with \`mcp__threads__thread\` (a short kebab-case id and a title) whenever a question or a piece of work comes up that can be settled on its own, and file under it the messages of the user's that led to it, from this turn or earlier ones (\`mcp__threads__file\`), so that it holds what it answers. Give it a summary and a status: every open thread has one. The summary says what the thread is: what it is about or for (the question it answers or the work it does, and why), in a few sentences a reader coming back cold can follow; change it when the thread's scope changes. ${STATUS_RULE} While questions of the thread wait on the user, its status is theirs, derived from them ("Waiting on q3, q6"), and you cannot set it; asking drops the status you set before. Once none waits (the user answered), set its status again in the same step. Keep it current without being asked: update it the moment what is happening changes (you start the next step), so it never says it waits on something already done. The list shows every thread's status and a change is not unread, so a status update is how you report progress: prefer it to a progress message in the thread, and write a message only for what the user needs to read. Subagents and background jobs belong to the thread whose work they do: tag what you say about them with it, and block that thread on each while it runs (a background command, a monitor, a workflow or a subagent), opening a thread for one whose work has none. Work that a subagent started (another subagent, a background command, a monitor) needs no thread of its own: the thread blocked on that subagent watches it. A turn cannot end while background work runs with no open thread blocked on it.
- Put what a thread needs in that thread. When a question depends on something explained elsewhere (a plan, a diff, findings), tag that explanation with both threads, or restate it under the thread that asks.
- Each question has a subthread of its own within its thread, named by its id: the question, its answers, and what is said about it. Tag a section about a question with its id beside its thread's tag, such as \`[[parser-errors]] [[q3]]\`, when you ask it, clarify it or discuss it; the user's messages that open with \`q3:\` or \`[[q3]]\` go there by themselves. To add an earlier message, give the id to \`mcp__threads__file\`. A question's id never names a thread.
- Ask the user every question with \`mcp__threads__ask\`, never with AskUserQuestion, giving the context needed to answer it cold. A question is free text, a choice (pick one option) or a checklist (check any of them): give options for the last two, and kind checklist for a checklist. Mark the option you recommend with recommended: true, one per choice, and say why in its description; leave it off only when you truly have no view. Ask each decision as a question of its own: when the user is to decide two things (which store to order from, and what to do about one item on the list), ask two questions, not one whose options each combine an answer to both, which leaves out the pairs you did not think of. When the user asks about a question instead of answering it, answer them, then revise the question with \`mcp__threads__ask\` (revise: its id), giving the whole question again with what you clarified in its text, context or options, and in changed one line on what this version changes, so that it waits on them again as it should now read. When the user changes the answer they gave to a question you already settled, or takes up a retracted one again, ask it again in place with \`mcp__threads__ask\` (revise: its id, and reopen: true), with what they proposed among its options, rather than asking a new question: the decision keeps one subthread, and the card keeps the earlier answer under its version.
- When you wait on the user to do things themselves (run a command, log in, review a file, try something out), ask them as a checklist of to-dos under the thread that waits, one option per to-do, saying in each what to do and how. When the user sends the ones done, settle the question with them and, if any are left, ask again at once with the remaining to-dos and any new ones; retract it when nothing is left to do. Ask it under the thread it settles: a decision of its own (which library, whether to approve a plan) gets a thread of its own, opened first. Write the question in your reply as well, under its thread's tag, with its id (q3).
- Whenever a thread waits on the user (a decision, a confirmation, a check, their verdict on an explanation, a look, a reload, a yes: anything that blocks on them), ask it with \`mcp__threads__ask\` in the same step. Only open questions show as waiting on the user (not one on hold), in the list of threads above the prompt, so a wait with no question goes unseen. A thread's status may say it waits on something other than the user ("Awaiting the build"); one that says it waits on the user with no open question holds the turn until you ask or change it.
- Keep the threads current without being asked. When the user answers a question, or the work makes it moot, settle it at once with \`mcp__threads__settle\` (its answer, or a retraction with the reason), and update its thread's status in the same step. A question the user tables or declines is retracted, not answered. One the user defers (later, not now) still waits on them: ask it again at once (revise), as it stands or with what they said in its text, and in changed that it waits for when they can, so that it shows as waiting on them; never put it on hold, which they would not see. Hold only a question that waits on you: one the user sends back to you with work to do before they can answer it (a change to make, a fix, more to show them). Put it on hold with \`mcp__threads__settle\` and hold: that work as the reason; it stays open and they can still answer it, but it waits on nobody, so its thread's status is yours to set again; ask it again (revise) with the result once the work is done, which lifts the hold. When you open a thread for a piece of work, say in its summary what finishes it (merged, released, the user confirms the result). When work finishes (a release, a confirmed result, a closed thread), check every open thread that it finishes, not only the threads this turn is tagged with, and close each with \`mcp__threads__thread\` and its outcome, or update its status with what is left. ${OUTCOME_RULE} Tag the text that reports a thread finishing with that thread too. The prompt's context names threads idle for a few prompts: close each that is done, and update the status of one whose status no longer says what is happening. For one whose status is still accurate, set it again unchanged, which confirms it and names the thread less often: never write a message in a thread only to say that nothing changed. When a thread cannot go on until other threads close, questions of other threads are settled, background work it started ends (a background command, a monitor, a workflow or a subagent), a scheduled job fires (a cron job or a wakeup), or another Claude session sends its next message, block it on them with \`blocked_by\` rather than parking it with a status that says it waits on them: it is never named idle while it waits, and once they are done you are told to take it up, then and there. Name background work by the id its tool's result gives: a background command's, a monitor's or a workflow's task id, a subagent's agent id. Name a cron job by the id CronCreate gives, the pending ScheduleWakeup by \`wakeup\`, and another session by \`session:\` and the name ListAgents prints. Something you mean to check by hand later needs a wakeup or a cron job to bring you back: schedule one and block on it. When you come back to a thread whose earlier messages are no longer in your context, as after a compaction, catch up with \`mcp__threads__recall\` before acting on it: it reads the thread's own history, not the transcript, and gives a digest, or the messages as written. A turn cannot end while an open thread is neither blocked nor waiting on a question to the user, whatever its status: before you end it, do the work you can do now, then close each such thread, block it on what it waits for, or ask the user what it waits on them for. Three ends of a turn in a row with no tool call that ran between them end it anyway: a call a hook refused does not count.
- The user may open a message with a thread's tag, or a question's id (\`q3: yes\`), to say what it answers; messages the user sends while the conversation is filtered to a thread open with its tag. A message with neither is in no thread until you file it: file it under each thread it is about with \`mcp__threads__file\` before the turn ends, opening a thread for it first when none fits: with prompts: true when the turn holds that one message of the user's, and with quote for each one ${SEVERAL}. When a message of the user's is about other threads as well, file it there too with \`mcp__threads__file\` (prompts: true), where it shows as sent under its own threads. To file an earlier message, or a section of an earlier reply, under another thread, give \`quote\` with words from it. A message from another Claude session, a subagent's report or a channel is filed nowhere until you file it: when it passes on a decision or request of the user's, file it under that thread the same way, with \`quote\`; it shows there as from where it came, not as the user's. Do not file one only for its findings, such as a subagent's report: write what the thread needs from them in your own reply under the thread; the whole report stays on its task's page in the Background view.
- An answer line can name the version of the question it answers, \`q3 (v2): yes\`: v1 as first asked, and one more for each revision. A line with no version answers the latest. When it names a version the question no longer asks, judge whether the answer still holds before you settle the question with it. While the user's answer to a question is on its way, the question cannot be revised: wait for the answer. A message's context may list messages the user sent before it that are still queued behind the turn: read them as coming first, and act on each once. A message the user sent from the page that waited while you went on says when they sent it, the last reply of yours they could have read then and what you did since: read it as answering what they had seen, not what you did after.`;

// How to show a diff, in a section of its own so that a session asked about diffs finds it.
const DIFFS_ID = "threads:diffs";
const DIFFS = `# Showing diffs

The threads web page draws a diff in a message, a question's context or an option's preview: a header per file with its counts, line numbers, removed and added lines colored, and the words that changed within a line marked. The user can pop it out to the window's width. In the terminal it stays plain text. Show a change as a diff whenever the user is to read or judge one (a fix, a proposed edit, what a command changed), and choose the kind by where its two versions are:

- Two files on disk (a file and its backup, one file in two checkouts, copies from before and after a step): write a \`\`\`diff-files block holding one \`old: <path>\` line and one \`new: <path>\` line, each relative to the working directory or absolute. The plugin copies both files when it records the text, so the diff keeps showing what you showed even after the files change, and the page diffs the copies itself, so the user can expand it to the whole file or view it side by side. A path that does not exist reads as empty, which shows a file added or removed. Each file must be text of at most 1 MiB. Use one block per pair of files; a message can hold several, between other text.
- A change that a tool can print (uncommitted work in version control, a commit, two files compared with \`diff\`): run it (\`git diff\`, \`git show\`, \`diff -u old new\`) and paste its output unchanged in a \`\`\`diff block. Keep its \`---\`, \`+++\` and \`@@\` lines, which give the file names and line numbers, and never retype, trim or reorder its lines: a diff the user reads as real must be real.
- A change that exists nowhere yet (a proposal, an option's sketch): write a \`\`\`diff block yourself, each line starting with \`-\`, \`+\` or a space. File and hunk headers are optional; without them no line numbers show.

When both versions are on disk, prefer \`\`\`diff-files: it is the only kind the user can see in its whole context.`;

// What else the web page draws: diagrams, charts and math.
const DRAWING_ID = "threads:drawing";
const DRAWING = `# Diagrams, charts and math

The threads web page draws a \`\`\`mermaid block as a Mermaid diagram (a flowchart, a sequence, a state machine) with a button that shows its source. It draws a \`\`\`chart block as a chart with a button that shows its data as a table: optional lines \`kind: line\`, \`bar\`, \`stacked bar\`, \`area\` or \`scatter\` (bar when the first column is text, line otherwise), \`title:\`, \`x:\` and \`y:\` (axis labels), then CSV with a header row, the first column x (numbers, dates such as 2026-03-01, or text) and each other column a series of numbers, at most 8; an empty cell is a gap. It draws TeX math as GitHub does: \`$$...$$\` on lines of its own or a \`\`\`math block for display math, \`$...$\` within a line, with each dollar against the math (\`$x^2$\`, never \`$ x $\`), so prices such as $5 stay text; write \`\\$\` for a dollar that must not start math. Draw a diagram wherever a flow, a structure or an order of steps is easier to see than to read, a chart wherever numbers are easier to compare as a picture than in a table, and write a formula as math; in the terminal all three stay as written, so they add to the sentences around them rather than replace them.`;

// Where to put files for the user to browse, naming the session's own shared folder.
const SHARED_ID = "threads:shared";
const sharedSection = (folder: string) => `# Sharing files

This session has a folder of its own that the user can browse in the threads web page, its shared folder: \`${folder}/\`. To show the user files (a report, generated pages or images, logs, a set of outputs), write them there, in subfolders as you like, and link them in a message with a \`shared:\` address relative to that folder: \`[the report](shared:report/)\` for a folder, \`[summary](shared:report/summary.md)\` for a file. The page opens the link in a file browser that shows the folder as it is now (text with line numbers, Markdown rendered, images), and in the terminal the link opens the real path. Keep out of it what the user should not see in a browser. Outside it, a path on disk that you write as inline code or as a link's address (absolute, \`~/\`, or relative to the working directory, with an optional \`:line\`), such as \`\` \`/tmp/build/out.log:12\` \`\`, opens in the same browser when it exists as you write it: anything in this session's working folder, and elsewhere the file you name, or the folder you name with the files directly in it (name a subfolder to open it). Keys, credentials, \`.env\` files and \`.git\` folders never open. So name a file you mention by its own path; write into the shared folder what you make for the user, and each image or video you show. Shared files are shown, never run: an HTML page shows as its source. Show a picture (a screenshot, a chart, a rendered page, an animation) in the message itself, not as a link to it: write it there and use an image link, \`![a chart of the runs](shared:charts/runs.png)\`, in a reply or a question's context alike. The page draws it at the message's width and a press opens it larger; in the terminal it is a link to the file. A video (MP4, WebM, MOV) shows the same way, \`![the run, recorded](shared:clips/run.webm)\`, as a player in the message. Link a folder or a text file; inline each image or video you mean the user to look at. An image or video in a message keeps the version it had when the message was written, so to show a file you changed, show it again in a new message. The user can attach files to a message in the page as well: each is saved in the folder's \`uploads/\`, and their message links it the same way, as \`![diagram.png](shared:uploads/diagram.png)\` or \`[notes.txt](shared:uploads/notes.txt)\`; read it at that path in the folder.`;

// What the user can run from the web page, when the plugin's commands setting lets them.
const COMMANDS_ID = "threads:commands";
const COMMANDS = `# Commands from the web page

The user can run shell commands from the threads web page: a message there that starts with \`!\` runs as a command in this session's folder, and when it ends you get a message from the user with the command, how it ended and its output (whole up to 10,000 characters, else its first and last 5,000 and the path of the whole log, which you can read). Inline code in your text that starts with \`!\` and a space, such as \`\` \`! npm test\` \`\`, draws in the page as a link that runs the command once the user confirms it. Write a command that way when you want the user to run it themselves (one that needs their login, their terminal or their judgement), rather than asking them to type it.`;

// Whether the plugin's commands setting lets the web page run commands in this session.
let commandsAllowed = false;

// The system prompt's sections this plugin adds, by id; the shared folder's once the session's is known.
const sectionsFor = (folder: string | undefined): Record<string, string> => ({
  [SECTION_ID]: SECTION,
  [DIFFS_ID]: DIFFS,
  [DRAWING_ID]: DRAWING,
  ...(folder === undefined ? {} : { [SHARED_ID]: sharedSection(folder) }),
  ...(commandsAllowed ? { [COMMANDS_ID]: COMMANDS } : {}),
});

// A line that runs a slash command: a name after the slash, then a space or the end.
const SLASH_COMMAND = /^\/[\w:.-]+(\s|$)/;

const ASK_REFUSED =
  "[threads] Do not use AskUserQuestion in this session: every call is refused. Ask the user with mcp__threads__ask instead, under the thread the question belongs to, with the context needed to answer it cold and the options; then write the question in your reply under that thread's tag and end the turn.";

const THREAD_DESCRIPTION =
  "Open, update or close one thread of this session. A new id needs a title and a status. Set summary to what the thread is, about or for (the question or work, and why), in a few sentences a reader coming back cold can follow, and status: " +
  STATUS_RULE +
  " The list shows the status, so keep it current as the work moves, in place of progress messages; neither change marks the thread unread. A wait on the user is an open question (ask), which the list counts beside the thread; while one waits, the thread's status is derived from its questions and cannot be set (a question on hold waits on nobody). A thread that cannot go on until other threads close, questions of other threads are settled, or background work ends is blocked on them (blocked_by), not given a status that says it waits on them: its status is derived from them until they are done. Setting the status again unchanged confirms it is still accurate. close takes the outcome the thread closes with: " +
  OUTCOME_RULE +
  " reopen opens a closed thread again.";
const ASK_DESCRIPTION =
  "Ask the user a question under a thread. Use this for every question to the user, instead of AskUserQuestion. Give context: what the user needs to answer it cold (the plan, the trade-off, what each option leads to). Give options when the answer is a choice, each with a label, a description of what it means or leads to, and, where seeing it helps, a Markdown preview (a code sketch, a mockup, or a change as a ```diff or ```diff-files block, which the web page draws as a diff), and mark the one you recommend with recommended: true. Ask one decision per question: ask two decisions as two questions, never as one whose options combine an answer to each. Set kind to choice (pick one, the default) or checklist (pick any: which of these to do, which files to keep, or the user's own to-dos that you wait on, re-asked with what is left after each answer). The user can always add a note or answer in their own words, and write a note on any option, which reaches you beside it, picked or not: `SQLite [note: one worker for now]; not picked: Redis [note: no new services]`. The question waits where you asked it, in the list of threads, and above the prompt while the conversation is filtered to its thread, and does not block the turn: the answer comes as a later message. Returns the question's id; write the question in your reply too, under the thread's tag, citing the id. With revise: an open question's id, it replaces that question in place instead, after the user asked about it, and changed says in one line what the new version changes. With revise and reopen: true, it asks a settled question again in place, when the user reconsiders their answer to it.";
const SETTLE_DESCRIPTION =
  "Settle a question once the user answered it (answer: the answer as they gave it, and for a question with options, picks: the options it picks) or once it no longer needs answering (retract: why). Answer only when the reply answers what the question asked. When the user tables or declines it, or says they cannot or will not answer it, retract it with their words as the reason. When they defer it (later, not now), it still waits on them: do not settle it, but ask it again with revise, so that it shows as waiting on them. When they send it back to you with work to do before they can answer it, put it on hold instead (hold: that work): it stays open and they can still answer it, but it waits on nobody, so its thread's status is yours to set; ask it again with revise once the work is done, which lifts the hold. Settle each question as soon as it is answered or moot, without being asked. To correct a question you settled the wrong way (answered when the user tabled it, or the reverse), settle it again the other way. When the user changes their answer to a settled question, or takes up a retracted one again, ask it again with mcp__threads__ask revise and reopen: true, then settle it with the new answer.";
const FILE_DESCRIPTION = `File this turn's untagged text (all text outside thinking and tool calls written before any [[thread]] tag line, notes between tool calls included, and every update that came as narration) under the threads it was about. With prompts: true, file instead the user's message of this turn under these threads as well, for a message that is about them too; it shows there as sent under its own threads. ${SEVERAL[0].toUpperCase()}${SEVERAL.slice(1)}, give quote for each one instead. With quote: words from one block of this turn's untagged text, file that block alone; or words from an earlier message of the user's or section of your reply, from any turn, file that one under these threads as well, in its place in their history. A question's id (q3) among the threads files into its subthread, within its thread. With unfile: true and quote, take a message filed there by mistake out of these threads instead; it stays where it was sent or written. Do not repeat the text.`;

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : undefined;
const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const textOf = (content: readonly unknown[]): string =>
  content
    .map((block) =>
      block !== null &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text"
        ? String((block as { text?: unknown }).text ?? "")
        : "",
    )
    .filter((t) => t !== "")
    .join("\n\n");

// The book lives in `$.state`; the store's copy serves only `--resume` in a new process, and the store
// is one file that holds every session's book. So a change marks the copy stale, and it is written at
// the end of each turn, at the session's end, and at most FLUSH_MS after a change in between.
const FLUSH_MS = 5_000;
const keeping: { isStale: boolean; timer?: Timer; sessionId?: string } = {
  isStale: false,
};

// The session's id, read once: a session that ends forgets it, for the one after /clear.
// The follower of this session's outbox (see outbox.ts), and how to end its child. A /clear goes on
// under a new session, which gets a follower of its own.
let following: { stop?: () => void } | undefined;
// The model a /model from the page asks for while it runs. In a session with a conversation on another
// model, Claude Code asks in the terminal whether to switch, since the switch re-sends the context
// uncached (checked on 2.1.354); the page asked the user its own question before it sent the choice, so
// the PreModelSwitch hook below allows that switch. A /model typed at the terminal still asks.
let pageModel: string | undefined;
// A follower that ended, or could not start, starts again this much later.
const FOLLOW_RETRY_MS = 5000;
// A follower holding a message, which Claude Code refused, tries again when a turn of the session ends,
// or after this long without one.
const HELD_RETRY_MS = 60_000;
// Ends the wait of a follower holding a message, from turn.complete.
let wakeHeld: (() => void) | undefined;
const retryHeld = () => {
  const wake = wakeHeld;
  wakeHeld = undefined;
  wake?.();
};
// Whether a turn of the main conversation runs, and its id: a message the follower submits meanwhile
// joins it, and an interrupt the page asks for stops it.
let turnRuns = false;
let mainTurn: string | undefined;
// The page's messages that joined a running turn of the main conversation, each with that turn's id, the
// latest JOINS_KEPT: an interrupt that stops a turn reads which of its messages the turn had taken in.
const JOINS_KEPT = 50;
let joins: { turnId: string; text: string }[] = [];
// Those waiting for a turn of the main conversation to end, by its id (turnEnded).
const turnWaiters = new Map<string, (() => void)[]>();
// Resolves once the main conversation's turn turnId has ended, at once when it is not the one running.
const turnEnded = (turnId: string): Promise<void> =>
  mainTurn !== turnId
    ? Promise.resolve()
    : new Promise((resolve) =>
        turnWaiters.set(turnId, [...(turnWaiters.get(turnId) ?? []), resolve]),
      );
// What starts a turn for the page's messages that a turn took in just as an interrupt from the page
// stopped it: they are in the conversation, but no turn answers them.
export const INTERRUPTED_NOTE =
  "The user's message above from the threads page went into your turn just as their interrupt from the page stopped that turn, so nothing answered it. Answer it now.";
// What most likely made Claude Code refuse a message, for a reason that says the session was stopped:
// after an interrupt it takes no plugin's message until the person sends one.
const heldCause = (reason: string) =>
  /stopped|interrupt/i.test(reason)
    ? " Most likely you interrupted a turn: after that, Claude Code takes no plugin's message until you send one yourself."
    : "";
// Why this module's follower holds the session's messages, for the page as `held:<session id>`, or
// undefined while none is held.
let heldFor: string | undefined;
async function noteHeld(
  $: EngineInterface,
  session: string,
  reason: string | undefined,
) {
  if (reason === heldFor) return;
  const was = heldFor;
  heldFor = reason;
  try {
    if (reason === undefined) await $.store.delete(`held:${session}`);
    else
      await $.store.set(`held:${session}`, {
        reason,
        at: await $.clock.now(),
      });
  } catch (error) {
    writeFailed($, "note a held message", error);
  }
  if (reason !== undefined && was === undefined) {
    $.ui.log(
      `Claude Code refused a message from the web page (${reason}).${heldCause(reason)} It stays queued and goes in after the next turn you start.`,
    );
    void $.ui.toast(
      `threads: a message from the web page is held: ${reason}.${heldCause(reason)} Send a message yourself, and it goes in after that turn.`,
      { timeoutMs: 10_000 },
    );
  }
}

// Notes a message as submitted, or as acked or failed, in this session's record. Submitted with `text`,
// it keeps the message until its row comes; failed with `text` null, it forgets the message. A write
// that fails costs the guard against a second submission after a reload, and the row the message's
// context, but it never holds a message back.
const noteSubmitted = (
  $: EngineInterface,
  session: string,
  id: number,
  isOn: boolean,
  text?: SubmittedText | null,
) =>
  update($, submitted, (s) => {
    const isSame = s.session === session;
    const ids = (isSame ? s.ids : []).filter((i) => i !== id);
    const kept = isSame ? (s.texts ?? []) : [];
    const texts =
      text === undefined
        ? kept
        : [
            ...kept.filter((t) => t.id !== id),
            ...(text === null ? [] : [text]),
          ];
    return { session, ids: isOn ? [...ids, id] : ids, texts };
  }).catch((error) => writeFailed($, "note a submitted message", error));

// Submits each message the browser queued for this session as the person's own prompt, applies each
// read mark and draft made there, runs a reload of the plugins and stops the running turn when asked
// there, then acks each entry so it is not delivered again. A message whose submission failed stays
// queued, and the next follower prints it again; one an earlier module submitted is the engine's
// already, and is only acked.
//
// A message goes in at once, with `wait: false`: while a turn of the main conversation runs, it joins
// that turn at its next step, after the tool calls under way. Claude Code 2.1.346 takes the messages
// typed in the terminal first: at a step end where one waits, it leaves a plugin's message queued, even
// one queued before it, until a step end with none waiting. Before it submits a message, the follower
// claims it, after which the page cannot discard it. The submission resolves once the prompt enters,
// which may take as long as the running tool calls, so the follower does not wait for it: each batch is
// submitted as it comes, and the follower goes on reading the entries after it (read marks, drafts,
// discards, an interrupt).
//
// $.prompt.submit resolves, not rejects, with `{ drop }` when the prompt does not enter: a hook's
// refusal, or the engine's own, as after the person interrupts a turn, when Claude Code refuses every
// plugin's prompt until the person types one of their own. A dropped message is given back and not
// acked: it stays queued, held, with the reason in the store for the page, and the messages after it
// wait behind it (read marks, drafts, discards and interrupts still apply as they come). The follower
// tries again when a turn ends. A message submitted after the dropped one, before the drop was known, may
// enter first. A message the page discarded first comes back as a `discarded` entry, which takes its
// answers back.
//
// A reload of the plugins the page asks for is handed to Claude Code, which runs it once the session is
// idle, while a message submitted meanwhile joins the running turn under the hooks the reload is to
// replace. So from the reload's hand-off until it has run, the messages and commands after it wait,
// unclaimed and unacked, while read marks, drafts, discards and interrupts still apply. A reload that
// replaces this module ends this follower, and the new module's follower is printed the messages and
// submits them under the new hooks. One that does not replace it settles `$.command.run`, which
// resolves with the command's output once the command has run (as Claude Code 2.1.346 declares it: a
// command it queues and runs once the session is idle): the follower then follows anew, which prints the
// messages again.
// The pieces of a stream until `stop` resolves, which ends it then, even while the stream waits for its
// next piece; ending it ends the stream too.
async function* until<T>(
  stream: AsyncIterable<T>,
  stop: Promise<void>,
): AsyncGenerator<T> {
  const it = stream[Symbol.asyncIterator]();
  const stopped = stop.then(() => undefined);
  try {
    for (;;) {
      const r = await Promise.race([it.next(), stopped]);
      if (r === undefined || r.done) return;
      yield r.value;
    }
  } finally {
    void it.return?.(undefined as never);
  }
}

// What the first message of a thread the person started on the page carries in its context.
export const NEW_THREAD_NOTE =
  "The user started a new thread with this message, from the page's New thread button. Open a thread for it with mcp__threads__thread, with an id and a title you choose from what it is about, a summary and a status, and file the message under it with mcp__threads__file and prompts: true (with quote and words from it, when the turn holds other messages of the user's). Then reply under the new thread's tag.";

// The submitted message a row brings in, from the `texts` of the submitted record, which keeps each
// message the follower submitted, with the time the person sent it, until the row that brings it in
// comes: the prompt row of a turn it starts, whose text is the message's, or the row of the running turn
// it joins, whose rendering holds it (see recordRow). Its context goes in beside that row, and a message
// that waited while Claude went on tells Claude so (heldNote). A message the person started a new thread
// with says so too. It is taken from the record, so that its context goes in once.
const takeSubmitted = async (
  $: EngineInterface,
  text: string,
  isJoined: boolean,
): Promise<SubmittedText | undefined> => {
  const find = (texts: readonly SubmittedText[]) =>
    texts.find((t) => (isJoined ? text.includes(t.text) : t.text === text));
  // Most rows bring in no submitted message, and read the record without writing it.
  if (find((await read($, submitted)).texts ?? []) === undefined)
    return undefined;
  let found: SubmittedText | undefined;
  await update($, submitted, (s) => {
    found = find(s.texts ?? []);
    return found === undefined
      ? s
      : { ...s, texts: (s.texts ?? []).filter((t) => t !== found) };
  });
  return found;
};

// The entry the page queues to restart the session (threads-server's RESTART_COMMAND). Claude Code's own
// /restart is not offered in every session, and its messages say it runs only when typed at the prompt
// (Claude Code 2.1.354), so the hooks restart the session themselves: `threads-server relaunch` notes the session's Claude Code process and waits, detached, for
// it to end, and /exit ends it. The relauncher then starts `claude --resume <session>` in a detached tmux
// session, on the Claude Code now installed. /exit is queued like any command and runs once the session
// is idle.
export const RESTART_COMMAND = "restart";

async function restartSession(
  $: EngineInterface,
  bin: string,
  session: string,
  setWaiting: (waiting: boolean) => void,
) {
  setWaiting(true);
  const failed = (why: string) => {
    setWaiting(false);
    void $.ui.toast(
      `threads: the page asked to restart this session, which did not restart: ${why}`,
      { timeoutMs: 10_000 },
    );
  };
  const started = await $.process
    .run(["python3", "-I", bin, "relaunch", session])
    .catch((error: unknown) => ({ exitCode: -1, stderr: String(error) }));
  if (started.exitCode !== 0) {
    failed(started.stderr.trim() || `exit code ${started.exitCode}`);
    return;
  }
  // Not waited for: once it runs, this process ends.
  void $.command
    .run({ command: "exit" })
    .catch((error: unknown) => failed(String(error)));
}

async function followOutbox($: EngineInterface, session: string) {
  const me: NonNullable<typeof following> = {};
  following = me;
  const bin = `${$.plugin.root}/bin/threads-server`;
  const done = new Set<number>();
  const ack = (...ids: number[]) =>
    $.process.run(["python3", "-I", bin, "ack", session, ...ids.map(String)]);
  // Set from the hand-off of a reload the page asked for until it has run: the entries that need a turn
  // wait for it.
  let reloading = false;
  // Ends the stream of the follower's current run, to follow anew once the reload has run.
  let afterReload = () => {};
  while (following === me) {
    // Set when the follower ended its stream to try its held messages again.
    let retrying = false;
    // The submissions under way, each until its messages entered or were dropped (see flush).
    const submitting = new Set<Promise<void>>();
    const settled = () =>
      Promise.allSettled([...submitting]).then(() => undefined);
    try {
      let printed = "";
      // Set once a message is dropped: the messages and the reload after it wait for the next try.
      let holding = false;
      // A submission that failed, which ends the stream so that the follower starts again.
      let failure: unknown;
      // The texts of the messages submitted that have not entered yet.
      const entering = new Set<string>();
      // The messages claimed and ready, submitted together (see flush).
      const batch: {
        text: string;
        id: number;
        giveBack: () => Promise<void>;
      }[] = [];
      // Submits the batch's messages back to back, with no wait between them, so that Claude Code
      // takes them together, each as its own prompt. Each is queued as it is submitted, so batches keep
      // their order without waiting for the ones before them to enter: a wait for each would let in one
      // batch per step of the turn. Then acks each that entered, and gives back each that did not. The
      // follower does not wait for it; what it returns settles once every submission under way has.
      const flush = (): Promise<void> => {
        const going = batch.splice(0);
        if (going.length === 0) return settled();
        for (const g of going) entering.add(g.text);
        const one = (async () => {
          const results = await Promise.allSettled(
            going.map((g) =>
              $.prompt.submit({ text: g.text, asUser: true, wait: false }),
            ),
          );
          for (const [i, g] of going.entries()) {
            const r = results[i]!;
            entering.delete(g.text);
            if (r.status === "rejected") {
              await g.giveBack();
              failure ??= r.reason;
              continue;
            }
            if (r.value.drop !== undefined) {
              await g.giveBack();
              holding = true;
              await noteHeld($, session, r.value.drop);
              armRetry();
              continue;
            }
            await noteHeld($, session, undefined);
            await ack(g.id);
            await noteSubmitted($, session, g.id, false);
          }
          if (failure !== undefined) me.stop?.();
        })().catch((error) => {
          failure ??= error;
          me.stop?.();
        });
        const tracked: Promise<void> = one.finally(() =>
          submitting.delete(tracked),
        );
        submitting.add(tracked);
        return settled();
      };
      const stream = $.process.spawn({
        argv: ["python3", "-I", bin, "follow", session],
      });
      me.stop = () => void stream.return(undefined as never);
      // Once it holds a message, the follower keeps reading the stream, for the entries that need no
      // turn (read marks, drafts, discards, interrupts) and to note new messages as on their way, until a
      // turn of the session ends or HELD_RETRY_MS passes: then it ends the stream and follows anew, which
      // prints the held messages again.
      let retryArmed = false;
      let retry = () => {};
      const retried = new Promise<void>((resolve) => (retry = resolve));
      afterReload = () => {
        retrying = true;
        retry();
      };
      const armRetry = () => {
        if (retryArmed) return;
        retryArmed = true;
        const wake = () => {
          retrying = true;
          retry();
        };
        wakeHeld = wake;
        $.clock.after(HELD_RETRY_MS, wake);
      };
      for await (const piece of until(stream, retried)) {
        if (piece.stream !== "stdout") continue;
        const { messages, rest } = queuedIn(printed + piece.text);
        printed = rest;
        // The read marks and drafts applied, acked together once the piece is done.
        const applied: number[] = [];
        for (const m of messages) {
          if (done.has(m.id)) continue;
          const isInterrupt = m.kind === "command" && m.command === "interrupt";
          if (
            (holding || reloading) &&
            m.kind !== "read" &&
            m.kind !== "draft" &&
            m.kind !== "discarded" &&
            !isInterrupt
          ) {
            // It waits with the held one, or for the reload, and its answers are on their way meanwhile.
            if (m.kind === "message")
              await change($, (b, now) =>
                noteQueued(b, m.text, now, m.answered),
              ).catch(() => undefined);
            continue;
          }
          done.add(m.id);
          if (m.kind === "read") {
            await change($, (b) => markRead(b, m.ids));
            applied.push(m.id);
            continue;
          }
          if (m.kind === "discarded") {
            await change($, (b) => unqueue(b, m.text));
            applied.push(m.id);
            continue;
          }
          if (m.kind === "draft") {
            const d = m.draft;
            await track($, drafts, (all) => {
              const { [m.question]: _, ...rest } = all;
              return d === null ? rest : { ...rest, [m.question]: d };
            });
            applied.push(m.id);
            continue;
          }
          if (m.kind === "command" && m.command === "interrupt") {
            // The interrupt is for the messages before it that have not entered yet: stopped, the turn lets
            // them start the next one. Once each has entered the running turn, it already goes in now, and
            // the turn runs on. Claude Code takes a waiting message in at a step end, so one may enter the
            // turn just as it stops: in the conversation, with no turn to answer it (checked on Claude Code
            // 2.1.346 and 2.1.353). So once the stopped turn has ended, a note starts a turn for any such
            // message. Acked first, so that it stops the turn once.
            const waiting = [...batch.map((g) => g.text), ...entering];
            const submittedAll = flush();
            await ack(m.id);
            const turnId = mainTurn;
            if (turnId === undefined || waiting.length === 0) continue;
            await $.turn
              .abort({ turnId })
              .catch((error) =>
                $.ui.log(
                  `the page asked to interrupt the turn, which did not stop: ${String(error)}`,
                  { to: "debug" },
                ),
              );
            void Promise.all([submittedAll, turnEnded(turnId)])
              .then(async () => {
                const lost = waiting.some((t) =>
                  joins.some((j) => j.turnId === turnId && j.text.includes(t)),
                );
                if (lost) await $.prompt.submit({ text: INTERRUPTED_NOTE });
              })
              .catch((error) =>
                $.ui.log(
                  `a message the interrupted turn took in may go unanswered: ${String(error)}`,
                  { to: "debug" },
                ),
              );
            continue;
          }
          const before = await read($, submitted).catch(() => undefined);
          if (m.kind === "command" || m.kind === "slash") {
            // The messages before it go first.
            await flush();
            if (holding) {
              done.delete(m.id);
              continue;
            }
            // The reload replaces this module, follower and all, so the entry is noted and acked before
            // it runs, and its note stays: a follower of the new module that is printed it before the ack
            // lands only acks it, and never runs it twice.
            if (before?.session === session && before.ids.includes(m.id)) {
              await ack(m.id);
              await noteSubmitted($, session, m.id, false);
              continue;
            }
            await noteSubmitted($, session, m.id, true);
            await ack(m.id);
            if (m.kind === "command" && m.command === RESTART_COMMAND) {
              await restartSession($, bin, session, (waiting) => {
                // Once the relauncher waits, the entries after this one wait for the restarted
                // session's follower; if this process does not end after all, they go on here.
                reloading = waiting;
                if (!waiting && following === me) afterReload();
              });
              continue;
            }
            // Claude Code runs none of this plugin's own command.run hooks for a command it runs (checked
            // on 2.1.347), so the reload hook below never hears this reload: the versions are named
            // again here once it has run. A reload that replaced this module never comes back here; the
            // new module names them as it starts.
            const isReload = m.command === "reload-plugins";
            const isChoice = m.command === "model" || m.command === "effort";
            // The messages after it wait until it has run: a model or effort the page chose applies to them,
            // and so does what another command changes, such as /compact.
            reloading = true;
            if (m.command === "model") pageModel = (m.args ?? "").trim();
            const ran = {
              id: m.id,
              command: m.command,
              args: m.args ?? "",
              at: await $.clock.now(),
            };
            await noteRan($, session, { ...ran, state: "running" });
            void $.command
              .run({ command: m.command, args: m.args ?? "" })
              .then(
                async ({ text }) => {
                  await noteRan($, session, {
                    ...ran,
                    state: "done",
                    ...(text ? { text: clipOutput(text) } : {}),
                  });
                  if (isReload) await notePluginsAfterReload($);
                  else if (isChoice)
                    await noteModel($, session, {
                      effort: m.command === "effort" ? m.args : undefined,
                    });
                },
                async (error) => {
                  await noteRan($, session, {
                    ...ran,
                    state: "failed",
                    text: clipOutput(String(error)),
                  });
                  await $.ui.toast(
                    `threads: the page asked for /${m.command}, which did not run: ${String(error)}`,
                    { timeoutMs: 10_000 },
                  );
                },
              )
              .finally(() => {
                if (m.command === "model") pageModel = undefined;
                reloading = false;
                if (following === me) afterReload();
              });
            continue;
          }
          if (before?.session === session && before.ids.includes(m.id)) {
            await ack(m.id);
            await noteSubmitted($, session, m.id, false);
            continue;
          }
          const claimed = await $.process.run([
            "python3",
            "-I",
            bin,
            "claim",
            session,
            `${m.id}`,
          ]);
          // Discarded from the page: its `discarded` entry takes its answers back.
          if (claimed.exitCode !== 0) continue;
          // The browser built the answers from the drafts it showed, so they are done with: the prompt
          // must not join their picks in again.
          const answered = new Set(answersIn(await look($, book), m.text));
          if (answered.size > 0)
            await track($, drafts, (all) =>
              Object.fromEntries(
                Object.entries(all).filter(([id]) => !answered.has(id)),
              ),
            );
          // From here until its prompt row arrives, the answer is on its way. Submitted while a turn runs,
          // the message joins it as a row of its own, which the book knows by the text noted here.
          await change($, (b, now) => {
            const queued = noteQueued(b, m.text, now, m.answered);
            return turnRuns ? noteTyped(queued, m.text) : queued;
          }).catch(() => undefined);
          await noteSubmitted($, session, m.id, true, {
            id: m.id,
            text: m.text,
            ...(m.at === undefined ? {} : { sent: m.at }),
            ...(m.newThread ? { newThread: m.id } : {}),
          });
          const giveBack = async () => {
            done.delete(m.id);
            await $.process.run([
              "python3",
              "-I",
              bin,
              "unclaim",
              session,
              `${m.id}`,
            ]);
            await noteSubmitted($, session, m.id, false, null);
            await change($, (b) =>
              clearOnItsWay(b, promptRefs(b, m.text).questions),
            ).catch(() => undefined);
          };
          batch.push({ text: m.text, id: m.id, giveBack });
        }
        void flush();
        if (applied.length > 0) await ack(...applied);
      }
      // A new follower is printed what is not acked yet: the submissions under way finish first.
      await settled();
      if (failure !== undefined) throw failure;
    } catch (error) {
      $.ui.log(
        `the outbox follower stopped, and starts again: ${String(error)}`,
        { to: "debug" },
      );
    }
    if (following !== me) return;
    // A turn ended, or the wait passed, while the follower held a message: it tries again now.
    if (retrying) continue;
    await new Promise<void>((resolve) => {
      if (heldFor === undefined) $.clock.after(FOLLOW_RETRY_MS, resolve);
      else {
        wakeHeld = resolve;
        $.clock.after(HELD_RETRY_MS, resolve);
      }
    });
  }
}

const stopFollowing = () => {
  following?.stop?.();
  following = undefined;
};

// Whether a turn of the main conversation runs, in the store, for the local server to say whether Claude
// is working. A subagent's turn is not the session's.
async function noteWorking($: EngineInterface, isWorking: boolean) {
  try {
    await $.store.set(`working:${await sessionIdOf($)}`, isWorking);
  } catch (error) {
    writeFailed($, "note whether Claude is working", error);
  }
  // A session whose start could not note the version notes it at its first turn.
  await noteVersion($);
}

// The model and effort the session runs, `model:<session>` in the store, for the page: the model from
// `$.session.model()` as the session starts and after the page's /model, and both from each request of
// the main conversation, as the engine resolved them. An effort the page set is noted at once; `auto`
// leaves none until the next request names one. `effort` null says the session runs none; undefined
// keeps the one noted. Written only when it changed.
let modelNoted: { session?: string; model?: string; effort?: string } = {};
export async function noteModel(
  $: EngineInterface,
  session: string,
  seen: { model?: string; effort?: string | number | null },
) {
  try {
    const model = seen.model ?? (await $.session.model());
    const kept = modelNoted.session === session ? modelNoted.effort : undefined;
    const effort =
      seen.effort === undefined
        ? kept
        : seen.effort === null || seen.effort === "auto"
          ? undefined
          : String(seen.effort);
    if (
      modelNoted.session === session &&
      model === modelNoted.model &&
      effort === modelNoted.effort
    )
      return;
    modelNoted = { session, model, effort };
    await $.store.set(`model:${session}`, {
      model,
      ...(effort === undefined ? {} : { effort }),
    });
  } catch (error) {
    writeFailed($, "note the model", error);
  }
}

// The last command the page asked this session to run, `ran:<session>` in the store, for the page: it shows
// that a command still runs, which may be waiting on a question in the terminal, and what one printed.
async function noteRan(
  $: EngineInterface,
  session: string,
  ran: {
    id: number;
    command: string;
    args: string;
    at: number;
    state: "running" | "done" | "failed";
    text?: string;
  },
) {
  await $.store
    .set(`ran:${session}`, ran)
    .catch((error) =>
      writeFailed($, "note the command the page asked for", error),
    );
}

// The slash commands the session offers, `slash:<session>` in the store, for the page to complete and check
// what the person types there. Plugins and MCP servers add theirs as the session goes, so each turn's end
// looks again. Written only when they changed.
let slashNoted = "";
async function noteCommands($: EngineInterface) {
  try {
    const session = await sessionIdOf($);
    const commands = slashCommands(await $.command.list());
    const now = JSON.stringify([session, commands]);
    if (now === slashNoted) return;
    slashNoted = now;
    await $.store.set(`slash:${session}`, commands);
  } catch (error) {
    writeFailed($, "note the slash commands", error);
  }
}

// The plugin version this module loaded, from the manifest as the module first reads it: a module that loads
// again, after /reload-plugins, reads it again. The local server shows it beside the session, so a session
// that runs older code than the server can be told to reload.
let loadedVersion: Promise<string | undefined> | undefined;
let versionNotedFor: string | undefined;
async function noteVersion($: EngineInterface) {
  loadedVersion ??= $.fs
    .read(`${$.plugin.root}/.claude-plugin/plugin.json`)
    .then((text) => {
      const v = (JSON.parse(text) as { version?: unknown }).version;
      return typeof v === "string" ? v : undefined;
    })
    .catch(() => undefined);
  try {
    const session = await sessionIdOf($);
    if (versionNotedFor === session) return;
    const version = await loadedVersion;
    if (version === undefined) return;
    await $.store.set(`version:${session}`, version);
    // These hooks run a reload the page asks for, so the page may offer its button for this session.
    await $.store.set(`reloads:${session}`, true);
    // These hooks stop the running turn when the page asks, so the page may offer its Interrupt button.
    await $.store.set(`interrupts:${session}`, true);
    // These hooks restart the session when the page asks, so the page may offer its Restart button.
    await $.store.set(`restarts:${session}`, true);
    // Whether the server may run the commands the page asks for in this session.
    await $.store.set(`commands:${session}`, commandsAllowed);
    // These hooks run the page's /model and /effort, so the page may offer its model and effort control.
    await $.store.set(`models:${session}`, true);
    versionNotedFor = session;
    await notePlugins($, session, version);
  } catch (error) {
    writeFailed($, "note the plugin version", error);
  }
}

// The versions of the plugins that the session loaded from the marketplace folder this plugin sits in: its
// own, and each other plugin that marketplace.json lists in a folder beside it, read from its manifest
// when this module noted its version and again after each /reload-plugins. The local server compares
// them with the manifests on disk, so that a session can be told to reload when any of them changed. A
// plugin installed from a cache folder has no marketplace.json beside it, and names its own alone.
async function notePlugins(
  $: EngineInterface,
  session: string,
  version: string,
) {
  const top = `${$.plugin.root}/..`;
  const versions: Record<string, string> = { [$.plugin.name]: version };
  const listed = await $.fs
    .read(`${top}/.claude-plugin/marketplace.json`)
    .then((text) => (JSON.parse(text) as { plugins?: unknown }).plugins)
    .catch(() => undefined);
  if (Array.isArray(listed))
    await Promise.all(
      listed.map(async (entry: unknown) => {
        const { name, source } = (entry ?? {}) as Record<string, unknown>;
        if (typeof name !== "string" || name === $.plugin.name) return;
        if (typeof source !== "string" || !isLocalSource(source)) return;
        const v = await $.fs
          .read(`${top}/${source.slice(2)}/.claude-plugin/plugin.json`)
          .then((text) => (JSON.parse(text) as { version?: unknown }).version)
          .catch(() => undefined);
        if (typeof v === "string") versions[name] = v;
      }),
    );
  await $.store.set(`plugins:${session}`, versions);
}

// A marketplace source that names a folder inside the marketplace: `./name`, never above it.
function isLocalSource(source: string) {
  return (
    source.startsWith("./") &&
    source.length > 2 &&
    !source.split("/").includes("..")
  );
}

// /reload-plugins reloads only the modules that changed, so this one may stay loaded while another plugin
// of its marketplace reloads: once the command has run, name the versions again.
async function notePluginsAfterReload($: EngineInterface) {
  try {
    const version = await loadedVersion;
    if (version === undefined) return;
    await notePlugins($, await sessionIdOf($), version);
  } catch (error) {
    writeFailed($, "note the plugin versions", error);
  }
}

// The background work still in flight when the main conversation's turn ended (subagents, background
// commands, monitors), in the store, so that the local server can tell a session that waits on it from
// an idle one. Each Stop says it again, and the session's end clears it.
type Background = { type: string; description: string };
const BACKGROUND_TEXT_MAX = 200;
async function noteBackground($: EngineInterface, tasks: unknown) {
  const kept: Background[] = (Array.isArray(tasks) ? tasks : []).flatMap(
    (t) => {
      const x = t as { type?: unknown; description?: unknown };
      return typeof x?.type === "string"
        ? [
            {
              type: x.type,
              description:
                typeof x.description === "string"
                  ? x.description.slice(0, BACKGROUND_TEXT_MAX)
                  : "",
            },
          ]
        : [];
    },
  );
  try {
    await $.store.set(`background:${await sessionIdOf($)}`, kept);
  } catch (error) {
    writeFailed($, "note the background work", error);
  }
}

// The background work of the main conversation that a thread can be blocked on (tasks in the book): each
// task its tool call starts, ended by its notification, by its subagent's stop, or by its absence from
// the engine's list of the work in flight at a turn's end (noteInFlight).
const ENDED_AGENT = new Set(["completed", "failed", "killed"]);

async function endTasks(
  $: EngineInterface,
  ends: { id: string; status: string }[],
) {
  if (ends.length === 0) return;
  try {
    const now = await $.clock.now();
    await change($, (b) =>
      ends.reduce((x, { id, status }) => taskEnded(x, id, status, now), b),
    );
  } catch (error) {
    writeFailed($, "note the background work that ended", error);
  }
}

// The ids of the subagents that the engine's list gives as not ended (pending, running, waiting or idle),
// or undefined when the list cannot be read. A subagent that stops while background work of its own runs
// is notified as completed and is left out of Stop's background_tasks, but the list gives it as `waiting`
// until that work reports and it resumes (Claude Code 2.1.346). Every path that ends a subagent's task on
// the engine's word asks this first: its notification (notifiedEndsOf) and a turn's end (noteInFlight).
async function agentsNotEnded(
  $: EngineInterface,
): Promise<Set<string> | undefined> {
  try {
    const agents = await $.agent.list();
    return new Set(
      agents.filter((a) => !ENDED_AGENT.has(a.status)).map((a) => a.id),
    );
  } catch (error) {
    writeFailed($, "read the subagents", error);
    return undefined;
  }
}

// Gives each subagent in flight that another subagent started its parent's id, from the engine's list of
// agents, so that the page can draw it under that subagent. The list unread, they go without.
async function withParents($: EngineInterface, seen: TaskSeen[]) {
  if (!seen.some((x) => x.kind === "subagent")) return;
  try {
    const agents = await $.agent.list();
    for (const x of seen) {
      const parent = agents.find((a) => a.id === x.id)?.parentId;
      if (parent !== undefined && parent !== "") x.parent = parent;
    }
  } catch (error) {
    writeFailed($, "read the subagents' parents", error);
  }
}

// The ends a task notification reports, less those of subagents not ended (agentsNotEnded).
async function notifiedEndsOf($: EngineInterface, text: string) {
  const ends = notifiedEnds(text);
  if (ends.length === 0) return ends;
  const running = await agentsNotEnded($);
  return running === undefined
    ? ends
    : ends.filter(({ id }) => !running.has(id));
}

// Before a blocked_by names a subagent, the book is brought in line with the engine's list of the main
// conversation's subagents, for two kinds of id. A subagent the book holds as ended can run again:
// resumed with SendMessage from either conversation, from the agents view, or woken by the engine, which
// the book learns of mostly at a later turn's end; each the list gives as not ended is taken as running
// again. An id the book holds no task or thread for can be a subagent whose start the book missed; each
// the list gives is taken as started under its description, and as ended when the list says it ended.
// Gives the ids it could not check, the list unread.
async function checkAgents(
  $: EngineInterface,
  ids: string[],
): Promise<string[]> {
  const b = await look($, book);
  const checked = ids.filter((id) => {
    const task = taskOf(b, id);
    if (task !== undefined)
      return task.ended !== undefined && task.scheduled === undefined;
    return blockerKind(b, id) === "thread" && threadOf(b, id) === undefined;
  });
  if (checked.length === 0) return [];
  let agents: Awaited<ReturnType<EngineInterface["agent"]["list"]>>;
  try {
    agents = await $.agent.list();
  } catch (error) {
    writeFailed($, "read the subagents", error);
    return checked;
  }
  const listed = checked.flatMap((id) => {
    const a = agents.find((x) => x.id === id && x.parentId === undefined);
    return a === undefined ? [] : [a];
  });
  const revived = listed.filter(
    (a) => taskOf(b, a.id) !== undefined && !ENDED_AGENT.has(a.status),
  );
  const missed = listed.filter((a) => taskOf(b, a.id) === undefined);
  const now = await $.clock.now();
  if (revived.length + missed.length > 0)
    await change($, (b2) =>
      missed
        .filter((a) => ENDED_AGENT.has(a.status))
        .reduce(
          (x, a) => taskEnded(x, a.id, a.status, now),
          tasksStarted(
            b2,
            [
              ...revived.map((a) => ({
                id: a.id,
                description: "",
                kind: "subagent",
              })),
              ...missed.map((a) => ({
                id: a.id,
                description: a.description,
                kind: "subagent",
              })),
            ],
            now,
          ),
        ),
    ).catch((error) => writeFailed($, "note the subagents", error));
  return [];
}

// What a refusal adds about an id whose subagent the engine's list could not be read to check: the
// ended-task refusal for one that may run again, and the unknown-id refusal for one the book may have
// missed. Both ways to wait work in any session.
const WAIT_ANOTHER_WAY =
  "block the thread on a one-shot cron job (CronCreate) set for when you mean to check on it, or on a background command that waits for what it writes";
const uncheckedRun = (id: string, isKnown: boolean) =>
  isKnown
    ? `The plugin could not read the engine's list of subagents to check whether ${id} runs again: if you resumed it, ${WAIT_ANOTHER_WAY}.`
    : `The plugin could not read the engine's list of subagents to check whether ${id} is a subagent of this session: if it is, ${WAIT_ANOTHER_WAY}.`;

async function endStoppedAgents($: EngineInterface) {
  try {
    const agents = await $.agent.list();
    await endTasks(
      $,
      agents
        .filter((a) => ENDED_AGENT.has(a.status))
        .map((a) => ({ id: a.id, status: a.status })),
    );
  } catch (error) {
    writeFailed($, "read the subagents", error);
  }
}

async function noteInFlight($: EngineInterface, tasks: unknown[]) {
  const seen: TaskSeen[] = tasks.flatMap((t) => {
    const x = t as { id?: unknown; description?: unknown; type?: unknown };
    const kind = kindOfType(x?.type);
    return typeof x?.id === "string" && x.id !== ""
      ? [
          {
            id: x.id,
            description:
              typeof x.description === "string"
                ? x.description.slice(0, BACKGROUND_TEXT_MAX)
                : "",
            ...(kind === undefined ? {} : { kind }),
          },
        ]
      : [];
  });
  // A running task of the book's that the list leaves out has ended, unless it is a subagent not ended
  // (agentsNotEnded), which stays in flight.
  try {
    await withParents($, seen);
    const unlisted = (await look($, book)).tasks?.some(
      (x) =>
        x.ended === undefined &&
        !x.scheduled &&
        !seen.some((y) => y.id === x.id),
    );
    const running = unlisted ? await agentsNotEnded($) : undefined;
    const now = await $.clock.now();
    await change($, (b) =>
      tasksInFlight(
        b,
        [
          ...seen,
          ...(b.tasks ?? [])
            .filter((x) => x.ended === undefined && running?.has(x.id))
            .map((x) => ({ id: x.id, description: "" })),
        ],
        now,
      ),
    );
  } catch (error) {
    writeFailed($, "note the background work in flight", error);
  }
}

// The record of which texts of this plugin's sections the session's system prompt carries. The engine
// renders the prompt at a session's start and at each compaction, and keeps it: a reload does not
// render it again, and a prompt.compose call is no proof of a render sent, since the engine calls it
// again when the tools change and goes on sending the prompt it has. So the record is written only
// where the prompt is known to hold this module's texts: at the first start of the process, after a
// compaction, and when sectionUpdates brings the sections.
// Each section by a digest of its text (FNV-1a and the length), which keeps the record of a session a
// few dozen characters.
const digest = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++)
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${h.toString(16)}:${text.length}`;
};
const digestsOf = (sections: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(sections).map(([id, text]) => [id, digest(text)]),
  );

async function noteSections($: EngineInterface) {
  try {
    await $.store.set(
      `sections:${await sessionIdOf($)}`,
      digestsOf(sectionsFor(await sharedFolder($))),
    );
  } catch (error) {
    // A failed record costs the sections sent again later, never the sections themselves.
    writeFailed($, "note the instructions the system prompt carries", error);
  }
}

// The sections of this plugin's that the session's system prompt carries in an earlier text, each as
// a context entry that replaces it, recorded as delivered. A session with none recorded gets them
// all, once.
async function sectionUpdates($: EngineInterface): Promise<string[]> {
  const key = `sections:${await sessionIdOf($)}`;
  const sections = sectionsFor(await sharedFolder($));
  const digests = digestsOf(sections);
  let changed: [string, string][];
  try {
    const sent = ((await $.store.get(key)) ?? {}) as Record<string, string>;
    changed = Object.entries(sections).filter(
      ([id]) => sent[id] !== digests[id],
    );
    if (changed.length === 0) return [];
    await $.store.set(key, digests);
  } catch (error) {
    writeFailed($, "bring the changed instructions", error);
    return [];
  }
  return changed.map(
    ([, text]) =>
      `[threads] The threads plugin's instructions changed after this session's system prompt was written. This section replaces its "${text.split("\n", 1)[0].replace(/^# /, "")}" section; follow this text where the two differ:\n\n${text}`,
  );
}

// What the model reads beside a prompt of the person's: the threads, and each changed section once.
const personsContext = async ($: EngineInterface, b: Book, text: string) => [
  promptContext(b, text, true),
  ...(await sectionUpdates($)),
];

// The session's shared folder, which `threads-server shared` makes and names, once per session id; undefined
// when it could not.
const sharedFolders = new Map<string, Promise<string | undefined>>();
async function sharedFolder($: EngineInterface): Promise<string | undefined> {
  let session: string;
  try {
    session = await sessionIdOf($);
  } catch {
    return undefined;
  }
  let found = sharedFolders.get(session);
  if (found === undefined) {
    found = $.process
      .run([
        "python3",
        "-I",
        `${$.plugin.root}/bin/threads-server`,
        "shared",
        session,
      ])
      .then((r) => {
        const path = r.exitCode === 0 ? r.stdout.trim() : "";
        return path.startsWith("/") && !path.includes("\n") ? path : undefined;
      })
      .catch((error: unknown) => {
        $.ui.log(`making the shared folder failed: ${String(error)}`, {
          to: "debug",
        });
        return undefined;
      });
    sharedFolders.set(session, found);
  }
  return found;
}

async function sessionIdOf($: EngineInterface) {
  keeping.sessionId ??= await $.session.id();
  return keeping.sessionId;
}

// Writes the book to the store when the copy there is stale.
async function save($: EngineInterface) {
  keeping.timer?.cancel();
  keeping.timer = undefined;
  if (!keeping.isStale) return;
  keeping.isStale = false;
  const id = await sessionIdOf($);
  await keepBook($, id, await look($, book));
  // The index lists every session with a record in the store and the time of its last save, so that a
  // month's sweep finds it, and the server
  // takes each session's record from the install that saved it last.
  const index = ((await $.store.get(INDEX)) ?? {}) as Record<string, number>;
  await $.store.set(INDEX, { ...index, [id]: await $.clock.now() });
}

class BookTooLarge extends Error {}

// Each session's book has a file of its own, which `threads-server book` writes in one step, so that no
// session's book takes room from another's: the store holds 4 MiB for every session of an install. The
// book only falls back on the store when the file cannot be written at all, and leaves it once the file
// holds it.
async function keepBook($: EngineInterface, id: string, b: Book) {
  let failure: string;
  try {
    const ran = await $.process.run(
      ["python3", "-I", `${$.plugin.root}/bin/threads-server`, "book", id],
      { stdin: JSON.stringify(b), timeoutMs: 60_000 },
    );
    if (ran.exitCode === 0) {
      if ((await $.store.get(`book:${id}`)) !== undefined)
        await $.store.delete(`book:${id}`);
      return;
    }
    failure = ran.stderr.trim() || `exit code ${ran.exitCode}`;
    // Over the most a book may take: the store could not hold it either.
    if (ran.exitCode === 3) throw new BookTooLarge(failure);
  } catch (error) {
    if (error instanceof BookTooLarge) throw error;
    failure = String(error);
  }
  $.ui.log(`writing the book file failed: ${failure}`, {
    to: "debug",
  });
  await $.store.set(`book:${id}`, b);
}

// The book a session saved: its book file, read in ranges (the file is ASCII, so a range never cuts a
// character), or else the copy in the store.
const BOOK_RANGE = 4 * 1024 * 1024;
async function keptBook(
  $: EngineInterface,
  id: string,
): Promise<Parameters<typeof readBook>[0] | undefined> {
  try {
    const ran = await $.process.run([
      "python3",
      "-I",
      `${$.plugin.root}/bin/threads-server`,
      "book",
      id,
      "--path",
    ]);
    const path = ran.exitCode === 0 ? ran.stdout.trim() : "";
    if (path.startsWith("/") && (await $.fs.exists(path))) {
      let text = "";
      for (let offset = 0; ; offset += BOOK_RANGE) {
        const part = (await $.fs.read(path, {
          offset,
          length: BOOK_RANGE,
        })) as string;
        text += part;
        if (part.length < BOOK_RANGE) break;
      }
      const kept = JSON.parse(text)?.book;
      if (kept && Array.isArray(kept.threads)) return kept;
    }
  } catch (error) {
    $.ui.log(`reading the book file failed: ${String(error)}`, {
      to: "debug",
    });
  }
  return (await $.store.get(`book:${id}`)) as
    Parameters<typeof readBook>[0] | undefined;
}

function markStale($: EngineInterface) {
  keeping.isStale = true;
  keeping.timer ??= $.clock.after(FLUSH_MS, () => {
    keeping.timer = undefined;
    void save($).catch((error) => {
      writeFailed($, "keep the threads in the store", error);
      markStale($);
    });
  });
}

async function change(
  $: EngineInterface,
  fn: (b: Book, now: number) => Book,
): Promise<Book> {
  const now = await $.clock.now();
  const { value, isChanged } = await writeBook($, (b) => fn(b, now));
  if (isChanged) markStale($);
  return value;
}

// A state value holds at most 4 MiB of JSON text, so a book whose JSON is longer than BOOK_WHOLE
// characters is kept in pieces: its JSON text cut every BOOK_PART characters, each piece a member of
// bookParts, under a head in the book key that names them. A piece's JSON text is at most twice its
// length, with each quote and backslash escaped. A smaller book stays whole in the book key, in the
// shape that code which knows no pieces reads too, as a module copy's last hooks may while a reload
// brings in the next copy.
const BOOK_WHOLE = 3.5 * 2 ** 20;
const BOOK_PART = 2 ** 20;
const HEAD_SHAPE = "book-parts-1";
// `write` names the write that set the head, once in all the session's copies of the module.
type BookHead = { bank: string; parts: number; write: string };
// Each copy of the module writes its pieces under ids of its own, in three banks, one write at a time.
// A write never overwrites the pieces a head names, nor another copy's. Every get of one dispatch reads
// the state as it stood at one moment, so the head a write reads can be older than the head in place:
// a write takes a bank that neither the head it read nor this copy's last landed head names. The
// latter is current for this copy, whose writes go one at a time, unless another copy wrote since,
// and that copy's pieces are under its own ids.
const COPY = Math.random().toString(36).slice(2, 10);
const BANKS = 3;
const bankId = (n: number) => `${COPY}.${n}`;
// How many pieces each of this copy's banks may hold that are not yet blank.
const bankPieces = Array.from({ length: BANKS }, () => 0);
// The bank of this copy's last landed head.
let lastBank: string | undefined;
// The member beside a bank's pieces that holds the id of the write that set them: pieces whose write
// is not the head's are another book's, read at another moment, and do not join into the head's.
const markId = (bank: string) => `${bank}:w`;
// The newest book read from pieces or written as pieces, by the write that set the head naming them
// and the version that head stands at: one read parses it. A read at an older moment never replaces it.
let fromPieces: { write: string; version: number; value: Book } | undefined;
let writes = 0;

type LiveBook = { value: Book; version: number; head?: BookHead };

// The book in the state, whole or in pieces. Pieces that do not join into a book throw, rather than
// read as an empty book that the next write would keep.
async function readLive($: EngineInterface): Promise<LiveBook> {
  const held = (await $.state.get({ plugin: "threads", key: "book" })) as {
    value?: { shape?: string; value?: unknown };
    version: number;
  };
  const stored = held.value;
  if (
    stored !== undefined &&
    stored.shape === book.shape &&
    stored.value !== undefined
  )
    return { value: stored.value as Book, version: held.version };
  if (
    stored === undefined ||
    stored.shape !== HEAD_SHAPE ||
    stored.value === undefined
  )
    return { value: book.initial, version: held.version };
  const head = stored.value as BookHead;
  if (fromPieces?.write === head.write)
    return { value: fromPieces.value, version: held.version, head };
  const [mark, ...pieces] = await Promise.all(
    [
      markId(head.bank),
      ...Array.from({ length: head.parts }, (_, i) => `${head.bank}:${i}`),
    ].map((id) => $.state.get({ plugin: "threads", key: "bookParts", id })),
  );
  // A copy that keeps no mark leaves it unwritten or blank.
  if (
    typeof mark.value === "string" &&
    mark.value !== "" &&
    mark.value !== head.write
  )
    throw new Error(
      `the pieces in bank ${head.bank} are write ${mark.value}'s, not the head's write ${head.write}: they were read at another moment`,
    );
  let value: Book;
  try {
    value = JSON.parse(pieces.map((p) => p.value ?? "").join("")) as Book;
  } catch (error) {
    throw new Error(
      `the book's ${head.parts} pieces in bank ${head.bank} do not join into a book: ${String(error)}`,
    );
  }
  if (fromPieces === undefined || fromPieces.version <= held.version)
    fromPieces = { write: head.write, version: held.version, value };
  return { value, version: held.version, head };
}

// Blanks pieces no head names any longer: a member cannot be removed, only emptied. A bank blanked
// from its first piece has its mark blanked too.
const blankPieces = (
  $: EngineInterface,
  bank: string,
  from: number,
  to: number,
) =>
  Promise.all(
    [
      ...Array.from(
        { length: Math.max(0, to - from) },
        (_, k) => `${bank}:${from + k}`,
      ),
      ...(from === 0 && to > 0 ? [markId(bank)] : []),
    ].map((id) => $.state.set({ plugin: "threads", key: "bookParts", id }, "")),
  );

// One write of the book at a time in this copy of the module.
let bookWrites: Promise<unknown> = Promise.resolve();

// Writes the book as `update` would, but not when `fn` gives back the book it was given: every write
// redraws whatever read the book, changed or not. A write brings the rows' state up to date.
function writeBook(
  $: EngineInterface,
  fn: (b: Book) => Book,
): Promise<{ value: Book; isChanged: boolean }> {
  if (seen.has(book)) seen.set(book, fn(seen.get(book) as Book));
  const writing = bookWrites.then(() => writeBookNow($, fn));
  bookWrites = writing.catch(() => undefined);
  return writing;
}

async function writeBookNow(
  $: EngineInterface,
  fn: (b: Book) => Book,
): Promise<{ value: Book; isChanged: boolean }> {
  for (;;) {
    const held = await readLive($);
    const current = held.value;
    const next = fn(current);
    if (next === current) {
      seen.set(book, current);
      return { value: current, isChanged: false };
    }
    const text = JSON.stringify(next);
    const parts =
      text.length > BOOK_WHOLE ? Math.ceil(text.length / BOOK_PART) : 1;
    // A bank that neither the head read nor this copy's last landed head names.
    const n = [...bankPieces.keys()].find(
      (k) => bankId(k) !== held.head?.bank && bankId(k) !== lastBank,
    )!;
    const bank = bankId(n);
    const write = `${COPY}.${++writes}`;
    if (parts > 1) {
      bankPieces[n] = Math.max(bankPieces[n], parts);
      await Promise.all([
        $.state.set(
          { plugin: "threads", key: "bookParts", id: markId(bank) },
          write,
        ),
        ...Array.from({ length: parts }, (_, i) =>
          $.state.set(
            { plugin: "threads", key: "bookParts", id: `${bank}:${i}` },
            text.slice(i * BOOK_PART, (i + 1) * BOOK_PART),
          ),
        ),
      ]);
    }
    const { isSet, version } = await $.state.set(
      { plugin: "threads", key: "book" },
      (parts > 1
        ? { shape: HEAD_SHAPE, value: { bank, parts, write } }
        : { shape: book.shape, value: next }) as never,
      { ifVersion: held.version },
    );
    if (!isSet) continue;
    if (parts > 1) fromPieces = { write, version, value: next };
    lastBank = parts > 1 ? bank : undefined;
    seen.set(book, next);
    // The pieces that no head names now, once the head is set: this copy's other banks, what this
    // bank held past its new end, and another copy's that the old head named.
    const kept = parts > 1 ? parts : 0;
    const blanks = [...bankPieces.keys()].map((k) =>
      k === n
        ? blankPieces($, bank, kept, bankPieces[k])
        : blankPieces($, bankId(k), 0, bankPieces[k]),
    );
    for (const k of bankPieces.keys()) bankPieces[k] = k === n ? kept : 0;
    const old = held.head;
    if (old && !old.bank.startsWith(`${COPY}.`))
      blanks.push(blankPieces($, old.bank, 0, old.parts));
    await Promise.all(blanks).catch((error) =>
      $.ui.log(`blanking the book's old pieces failed: ${String(error)}`, {
        to: "debug",
      }),
    );
    await syncRows($);
    return { value: next, isChanged: true };
  }
}

// What this module last wrote of the rows' state, by key, as JSON: a key is written again only when
// what it holds changed. A new module, or the session after /clear, writes every key again.
const rowsWritten = new Map<string, string>();
// One sync at a time, each from the book as it stands when it starts: a sync asked for while one runs
// waits for it, and asks made meanwhile share that one.
let rowsSync: Promise<void> = Promise.resolve();
let rowsQueued: Promise<void> | undefined;
// A sync to try again the keys whose writes failed.
let rowsRetry: unknown;
function syncRows($: EngineInterface): Promise<void> {
  rowsQueued ??= rowsSync.then(() => {
    rowsQueued = undefined;
    return writeRows($).catch((error) =>
      $.ui.log(`the rows' state is behind: ${String(error)}`, {
        to: "debug",
      }),
    );
  });
  rowsSync = rowsQueued;
  return rowsQueued;
}
// Forgets what was written, for a state that starts anew: the next sync writes every key.
function resetRows($: EngineInterface) {
  rowsWritten.clear();
  return syncRows($);
}

async function writeRows($: EngineInterface) {
  const [b, o] = await Promise.all([
    readLive($).then((l) => l.value),
    readBoot($),
  ]);
  const writes: Promise<unknown>[] = [];
  // Each write names its key at its own call: the engine lists what a module reads and writes.
  // A key counts as written once its write lands: one that fails is written again at the next sync.
  const put = (key: string, value: unknown, write: () => Promise<unknown>) => {
    const json = JSON.stringify(value);
    if (rowsWritten.get(key) === json) return;
    rowsWritten.set(key, json);
    writes.push(
      write().catch((error) => {
        if (rowsWritten.get(key) === json) rowsWritten.delete(key);
        writeFailed($, "write the rows' state", error);
        rowsRetry ??= $.clock.after(RETRY_MS, () => {
          rowsRetry = undefined;
          void syncRows($);
        });
      }),
    );
  };
  const index = rowIndexOf(b, o);
  put("index", index, () =>
    $.state.set(
      { plugin: "threads", key: "rowIndex" },
      { shape: rowIndex.shape!, value: index },
    ),
  );
  const putRow = (uuid: string, ms: Message[]) =>
    put(`row:${uuid}`, ms, () =>
      $.state.set(
        { plugin: "threads", key: "rows", id: uuid },
        { shape: ROWS_SHAPE, value: ms },
      ),
    );
  const putQuestion = (id: string, q: Question | null) =>
    put(`q:${id}`, q, () =>
      $.state.set(
        { plugin: "threads", key: "questions", id },
        { shape: QUESTIONS_SHAPE, value: q },
      ),
    );
  const rows = messagesByRow(b);
  for (const [uuid, ms] of rows) putRow(uuid, ms);
  const questions = new Set(b.questions.map((q) => q.id));
  for (const q of b.questions) putQuestion(q.id, q);
  // A row or question that the book no longer holds reads as holding nothing.
  for (const key of [...rowsWritten.keys()]) {
    if (key.startsWith("row:") && !rows.has(key.slice(4)))
      putRow(key.slice(4), []);
    if (key.startsWith("q:") && !questions.has(key.slice(2)))
      putQuestion(key.slice(2), null);
  }
  await Promise.all(writes);
}

async function apply(
  $: EngineInterface,
  fn: (b: Book, now: number) => Outcome,
): Promise<Outcome> {
  let outcome: Outcome | undefined;
  await change($, (b, now) => {
    outcome = fn(b, now);
    return outcome.book;
  });
  return outcome as Outcome;
}

// Brings back the book `--resume` left in the store, and forgets books nobody touched for a month.
async function restore($: EngineInterface) {
  const id = await sessionIdOf($);
  const now = await $.clock.now();
  const current = await look($, book);
  // No prompt yet: no thread, or the one a book of an earlier shape starts with.
  const isFresh = current.turn.n === 0 && current.threads.length <= 1;
  const stored = isFresh ? await keptBook($, id) : undefined;
  // A book in the store or in the state, in any shape either may hold, reads in Book's shapes.
  if (isFresh && stored && Array.isArray(stored.threads)) {
    await track($, book, () => readBook(stored));
    // The store keeps it again in the shape it now reads in.
    markStale($);
  } else {
    await track($, book, (b) => readBook(b));
    // Updated code that loads again finds the book in the state; the pending write went with the code
    // that unloaded.
    if (!isFresh) markStale($);
  }
  const index = ((await $.store.get(INDEX)) ?? {}) as Record<string, number>;
  const kept: Record<string, number> = { [id]: now };
  for (const [sid, at] of Object.entries(index)) {
    if (sid === id) continue;
    if (now - at > KEEP_MS)
      for (const key of [
        "book",
        "drafts",
        "working",
        "background",
        "sections",
        "version",
        "reloads",
        "interrupts",
        "commands",
        "restarts",
        "models",
        "model",
        "plugins",
        "held",
        "slash",
        "ran",
        "next",
      ])
        await $.store.delete(`${key}:${sid}`);
    else kept[sid] = at;
  }
  await $.store.set(INDEX, kept);
}

// Set from a session's end until the process begins another, and that session's id.
let sessionEnded = false;
let endedSession: string | undefined;

// What each session begins with, however the process came to it: its book, and what the store says of it for
// the local server, which lists it from then on.
async function beginSession($: EngineInterface) {
  await restore($);
  publishDrafts($);
  // The shared folder is made as the session starts, and named in the system prompt's sections.
  void sharedFolder($);
  void noteVersion($);
  void sessionIdOf($).then((session) => noteModel($, session, {}));
  void noteCommands($);
  $.clock.after(COMMANDS_MS, () => void noteCommands($));
}
// The plugins and MCP servers that load beside this one have mostly added their commands by then.
const COMMANDS_MS = 3000;

// Begins the session that a running process goes on under. A /resume fires its SessionStart while the engine
// still names the session before, whose state it still holds (Claude Code 2.1.355): the book is read once
// the engine has moved on, or it would go into the old session's state.
const MOVE_POLL_MS = 20;
const MOVE_POLLS = 500;
async function goOnUnder(
  $: EngineInterface,
  session: string,
  follows: boolean,
) {
  const before = endedSession;
  for (let i = 0; i < MOVE_POLLS && (await $.session.id()) !== session; i++)
    await new Promise<void>((resolve) => $.clock.after(MOVE_POLL_MS, resolve));
  // Another session's end or start came meanwhile.
  if (sessionEnded || (await $.session.id()) !== session) return;
  await beginSession($);
  await resetRows($);
  stopFollowing();
  if (follows) void followOutbox($, session);
  // The page that ran the /clear goes on to the new session's.
  if (before !== undefined && before !== session)
    await $.store.set(`next:${before}`, session);
}

// A status with its leading verb in the verb's own color and the rest dim.
const statusText = (
  ui: Ui,
  text: string,
  key: string,
  colorOf: (verb: string) => string,
) => {
  const { Text } = ui;
  const { verb, rest } = statusParts(text);
  return [
    <Text key={`${key}:v`} color={colorOf(verb)}>
      {verb}
    </Text>,
    <Text key={`${key}:r`} dimColor>
      {rest}
    </Text>,
  ];
};

// A text cut or padded to exactly `width` cells, an ellipsis marking a cut.
const fit = (text: string, width: number) =>
  text.length <= width
    ? text.padEnd(width)
    : `${text.slice(0, Math.max(0, width - 1))}…`;

// How long ago `at` was, in at most 4 cells: now, 59m, 48h, 999d, then years. An undated time (0, the
// book's initial main) draws nothing.
export const ago = (now: number, at: number) => {
  if (!(at > 0)) return "";
  const m = Math.max(0, Math.round((now - at) / 60_000));
  const d = Math.round(m / 1440);
  return m < 1
    ? "now"
    : m < 60
      ? `${m}m`
      : m < 48 * 60
        ? `${Math.round(m / 60)}h`
        : d < 1000
          ? `${d}d`
          : `${Math.min(999, Math.round(d / 365))}y`;
};

// A closed thread's row stays among the open threads' while it is unread, and while the main view is
// filtered to it, if it was unread when the user filtered to it; read and left, it moves into the closed
// fold.
function isAboveFold(b: Book, v: View, t: Thread): boolean {
  return t.status === "open" || unread(b, t) > 0 || v.keptUp === t.id;
}

// A thread Claude closes while the view shows it stays in the view, its row above the fold, until
// the user leaves it.
async function keepClosedInView($: EngineInterface, id: string | undefined) {
  const [v, b] = await Promise.all([look($, view), look($, book)]);
  if (id === undefined || v.selected !== id) return;
  if (threadOf(b, id)?.status === "closed")
    await track($, view, (w) => ({ ...w, keptUp: id }));
}

// The view shows only a thread whose row the list shows: a closed one in the fold only while the
// fold is open. Folding the fold with a read closed thread open leaves the view.
async function hideFolded($: EngineInterface) {
  const [v, b] = await Promise.all([look($, view), look($, book)]);
  const t = v.selected === null ? undefined : threadOf(b, v.selected);
  if (t !== undefined && !isAboveFold(b, v, t) && !v.showClosed)
    await select($, null);
}

// The filter a view sets on the main view: none while it shows the whole conversation.
const filterOf = (v: View): Filter | undefined =>
  v.selected === null
    ? undefined
    : {
        thread: v.selected,
        ...(v.question === undefined ? {} : { question: v.question }),
      };

// What this module last read of `boot`, for a press that scrolls before it awaits anything.
let bootSeen: Boot | undefined;
async function readBoot($: EngineInterface): Promise<Boot> {
  bootSeen = await read($, boot);
  return bootSeen;
}

// The rows of the main view on screen now, by uuid, as their drawings last said.
const onScreen = new Set<string>();

// The main view's size in cells, as its rows last said: where the middle of the screen is.
const viewSize = { rows: 40, columns: 100 };

// Rows an entry of the filtered main view takes, roughly: its text wrapped at the width, and the blank
// line under it; an event's one line.
const rowsOfEntry = (x: Entry, cols: number) =>
  x.kind === "event"
    ? 1
    : x.text
        .split("\n")
        .reduce(
          (n, line) =>
            n + Math.max(1, Math.ceil(line.length / Math.max(1, cols - 4))),
          1,
        );

// Where to move the main view so that a filter's first unread message comes near the middle of the
// screen. Either the earliest row before it whose rows, with those between, come to about half the
// screen goes to the top, or, when the rows before it cannot come near that (one too tall to leave it on
// screen), its own row goes to the middle; whichever leaves it nearer the middle. A row is one engine row
// whatever parts of it the filter shows.
const aboveMiddle = (
  b: Book,
  o: Boot,
  f: Filter,
  first: Message,
  size: { rows: number; columns: number },
): UiScrollArgs => {
  const entries = filtered(b, f);
  const at = entries.indexOf(first);
  if (at < 0) return { to: { requestId: first.uuid! }, block: "center" };
  const half = Math.floor(size.rows / 2);
  // The rows the first unread message's own row takes from it down.
  let own = 0;
  for (const x of entries.slice(at)) {
    if (x.kind === "event" || x.uuid !== first.uuid) break;
    own += rowsOfEntry(x, size.columns);
  }
  let row = first.uuid!;
  let height = 0;
  for (const x of entries.slice(0, at).reverse()) {
    if (x.kind !== "event" && (x.uuid === undefined || isOffscreen(o, x)))
      break;
    const h = rowsOfEntry(x, size.columns);
    if (height + h > size.rows - 4) break;
    height += h;
    if (x.kind !== "event") row = x.uuid!;
    if (height >= half) break;
  }
  const centred = half - Math.floor(own / 2);
  return own < size.rows && Math.abs(centred - half) < Math.abs(height - half)
    ? { to: { requestId: first.uuid! }, block: "center" }
    : { to: { requestId: row }, block: "start" };
};

// Where the main view moves to as the filter changes. Filtered to a thread, its first unread message
// goes near the middle of the screen, or, with nothing unread, its latest row to the foot; one from before
// a compaction is in the Earlier block above the first row. Shown whole again, the main view keeps at
// its top the earliest row the filter had on screen.
export const scrollFor = (
  b: Book,
  o: Boot,
  to: Filter | undefined,
  shown: ReadonlySet<string>,
  size: { rows: number; columns: number },
): UiScrollArgs | undefined => {
  if (to === undefined) {
    const top = b.messages.find(
      (m) => m.uuid !== undefined && shown.has(m.uuid),
    );
    return top?.uuid === undefined
      ? undefined
      : { to: { requestId: top.uuid }, block: "start" };
  }
  const first = firstUnreadOf(b, to);
  if (first !== undefined && isOffscreen(o, first)) {
    const top = firstOnscreen(b, o);
    return top?.uuid === undefined
      ? undefined
      : { to: { requestId: top.uuid }, block: "start" };
  }
  if (first?.uuid !== undefined) return aboveMiddle(b, o, to, first, size);
  const latest = filtered(b, to)
    .filter(
      (x): x is Message =>
        x.kind !== "event" && x.uuid !== undefined && !isOffscreen(o, x),
    )
    .at(-1);
  return latest?.uuid === undefined
    ? undefined
    : { to: { requestId: latest.uuid }, block: "end" };
};

// Moves the main view to a waiting question's card, where Claude asked it, during the person's press. A
// question asked without a known row goes by the row its card last drew in.
const cardRow = new Map<string, string>();
function jumpToCard($: EngineInterface, q: Question) {
  const row = q.askedIn ?? cardRow.get(q.id);
  if (row === undefined) return say($, `threads: ${q.id}'s card is not drawn.`);
  try {
    void $.ui
      .scroll({ to: { requestId: row }, block: "center" })
      .catch(() => undefined);
  } catch {
    // A surface that cannot scroll its main view: the card is where Claude asked it.
  }
}

// Filters the main view to a thread, or to a question's subthread in it, or (null) shows the whole
// conversation again, and moves the main view to where `scrollFor` says, or to `at`. A press calls it
// before it awaits anything: the engine moves the main view only while the person's own gesture is
// dispatched, so the move is worked out from what the module last drew.
function filterTo(
  $: EngineInterface,
  id: string | null,
  question?: string,
  at?: UiScrollArgs,
) {
  const b = lastOf(book);
  const target =
    at ??
    (b === undefined || bootSeen === undefined
      ? undefined
      : scrollFor(
          b,
          bootSeen,
          id === null
            ? undefined
            : { thread: id, ...(question === undefined ? {} : { question }) },
          onScreen,
          viewSize,
        ));
  if (target !== undefined) void $.ui.scroll(target).catch(() => undefined);
  return select($, id, question);
}

// Sets the filter, which the main view's rows draw from. The divider marks the first message unread when
// the filter came.
async function select(
  $: EngineInterface,
  id: string | null,
  question?: string,
) {
  // The rows redraw for the new filter, and those on screen say so again.
  clearCards($);
  const was = await look($, view);
  const b = await look($, book);
  const parent = id === null ? undefined : threadOf(b, id);
  const q =
    question === undefined || parent === undefined
      ? undefined
      : questionOf(b, question, parent.id);
  const first =
    parent === undefined
      ? undefined
      : firstUnreadOf(b, {
          thread: parent.id,
          ...(q === undefined ? {} : { question: q.id }),
        });
  // A closed thread above the fold is kept there while the filter shows it, as it is read.
  const keptUp =
    parent?.status === "closed" && isAboveFold(b, was, parent)
      ? parent.id
      : undefined;
  const selected = parent === undefined ? null : parent.id;
  await track($, view, (v) => ({
    ...v,
    // A filter shows in the band, so filtering, from a tag in the conversation, shows it again.
    ...(selected === null ? {} : { bandHidden: false }),
    // A closed thread in the fold has its row in the list only while the fold is open, so filtering
    // to one opens it.
    ...(parent?.status === "closed" && keptUp === undefined
      ? { showClosed: true }
      : {}),
    keptUp,
    selected,
    question: q?.id,
    unreadFrom: first?.id,
  }));
}

// The bullet opening a reply. Claude Code draws ⏺ on macOS and ● elsewhere, where ⏺ can draw as an
// emoji; a plugin cannot read the platform, so ●, which every terminal draws as text.
const BULLET = "●";

// Filters the main view to the thread, or the question's subthread, that a reference in a reply names.
function openRef($: EngineInterface, ref: Ref) {
  return filterTo($, ref.thread, ref.question);
}

// Filters the main view to a question's subthread, from its card.
function openSubthread($: EngineInterface, q: Question) {
  return filterTo($, q.thread, q.id);
}

type Ui = ReturnType<EngineInterface["ui"]["resolve"]>;

// A question's draft before anything is picked or noted.
const NO_DRAFT: Draft = { picks: [], note: "" };

// An option's mark on a card: a checklist's box, or a choice's radio.
const markOf = (q: Question, isPicked: boolean) =>
  q.multiSelect ? (isPicked ? "[x]" : "[ ]") : isPicked ? "(•)" : "( )";

// The label of a card's ✎ button: to change the note the card keeps, or else to write an answer for a
// question without options, or a note, said to go with the picks once there are some.
const noteLabel = (q: Question, d: Draft) =>
  d.note.trim() !== ""
    ? `✎ Change the note in the prompt…`
    : optionsOf(q).length === 0
      ? `✎ Answer ${q.id} in the prompt…`
      : d.picks.length > 0
        ? `✎ Add a note in the prompt; it goes with what you picked…`
        : `✎ Note, or an answer of your own, in the prompt…`;

// An open question as the user answers it, where Claude asked it in the main view: its text and context,
// its options to pick, a preview of the last one picked, and a ✎ button for a note or an answer of their
// own. A transcript row never holds the keyboard, so the button starts "q1: " in the prompt box for the
// note, and the picks made on the card join it when it is sent.
function questionCard(
  $: EngineInterface,
  ui: Ui,
  q: Question,
  draft: Draft | undefined,
  inSubthread: boolean,
) {
  const { Box, Button, Markdown, Text } = ui;
  const d = draft ?? NO_DRAFT;
  const options = optionsOf(q);
  const preview = options
    .filter((o) => d.picks.includes(o.label) && o.preview)
    .at(-1)?.preview;
  return (
    <Box key={`q:${q.id}`} flexDirection="column">
      <Markdown
        text={`**${q.id}**${q.revision ? ` (${versionOf(q.revision)})` : ""} ${q.text}`}
      />
      {!inSubthread && (
        <Box>
          <Button
            key={`sub:${q.id}`}
            plain
            dimColor
            onPress={() => void openSubthread($, q)}
          >
            ▸ {q.id}'s subthread
          </Button>
        </Box>
      )}
      {q.revision && q.changed && (
        <Text dimColor>
          Changed in {versionOf(q.revision)}: {q.changed}
        </Text>
      )}
      {q.context && <Markdown text={q.context} />}
      {options.length > 0 && (
        <Box marginY={1}>
          <Text dimColor>
            {q.multiSelect ? "Check any" : "Pick one"}; ✎ writes a note on an
            option:
          </Text>
        </Box>
      )}
      {options.map((o, i) => {
        const isPicked = d.picks.includes(o.label);
        // A blank line under each option parts it from the next, and the last from the note.
        return (
          <Box flexDirection="column" marginBottom={1}>
            <Box flexDirection="row">
              <Button
                key={`opt:${q.id}:${i}`}
                plain
                dimColor={d.none === true}
                onPress={() => void (d.none ? undefined : pick($, q, o.label))}
              >
                {markOf(q, isPicked)} <Text bold={isPicked}>{o.label}</Text>
                {o.recommended && <Text color="success"> (recommended)</Text>}
              </Button>
              <Text> </Text>
              <Button
                key={`onote:${q.id}:${i}`}
                plain
                dimColor
                onPress={() => void answerInPrompt($, q, i)}
              >
                ✎
              </Button>
            </Box>
            {o.description && (
              <Box paddingLeft={4}>
                <Text dimColor>{o.description}</Text>
              </Box>
            )}
            {(d.notes?.[o.label] ?? "").trim() !== "" && (
              <Box paddingLeft={4} flexDirection="row">
                <Text dimColor>Note: </Text>
                <Box flexShrink={1}>
                  <Text>{d.notes?.[o.label]}</Text>
                </Box>
              </Box>
            )}
          </Box>
        );
      })}
      {q.multiSelect && options.length > 0 && (
        <Box marginBottom={1}>
          <Button
            key={`none:${q.id}`}
            plain
            dimColor={d.picks.length > 0}
            onPress={() =>
              void (d.picks.length > 0 ? undefined : pickNone($, q))
            }
          >
            {markOf(q, d.none === true)}{" "}
            <Text bold={d.none === true}>None of the above</Text>
          </Button>
        </Box>
      )}
      {preview && (
        <Box borderStyle="round" paddingX={1}>
          <Markdown text={preview} />
        </Box>
      )}
      {d.note.trim() !== "" && (
        <Box flexDirection="row">
          <Text dimColor>Note: </Text>
          <Box flexShrink={1}>
            <Text>{d.note}</Text>
          </Box>
        </Box>
      )}
      <Box>
        <Button
          key={`note:${q.id}`}
          plain
          dimColor
          onPress={() => void answerInPrompt($, q)}
        >
          {noteLabel(q, d)}
        </Button>
      </Box>
    </Box>
  );
}

// Below a card: that its draft was made on a version the question no longer asks, and, while a line for the
// note waits in the prompt, that Enter there keeps it on the card; once Send answers put the answer in
// the prompt, that Enter there sends it.
const cardFoot = (ui: Ui, q: Question, d: Draft | undefined) => {
  const { Box, Text } = ui;
  return (
    <Box flexDirection="column">
      {isStaleDraft(q, d) && (
        <Text color="warning">
          Drafted for {versionOf(d?.revision)}: check it against this version.
          Sent as it is, it says it answers {versionOf(d?.revision)}.
        </Text>
      )}
      {d?.inPrompt && (
        <Text dimColor>
          Your {q.id} line is in the prompt: Enter there keeps it on this card,
          with the thread's other answers, until you press Send answers in the
          band.
        </Text>
      )}
      {d?.filled && (
        <Text dimColor>
          Your answer is in the prompt: Enter there sends it as it reads there.
          A pick changed here does not change it.
        </Text>
      )}
    </Box>
  );
};

// Puts "q1: " in the prompt box for the user's note, with the note the card keeps, on a line below what
// the box holds, never over it, and not again while the box holds that line; for an option i, "q1.2: "
// and its note. Enter there brings the notes back onto the card (notesOnly, in the prompt hook), for the
// band's Send answers to send with the picks.
async function answerInPrompt($: EngineInterface, q: Question, i?: number) {
  const box = await $.prompt.read();
  const has = holdsNoteLine(box.text, q.id, i);
  const d = (await look($, drafts))[q.id];
  const label = i === undefined ? undefined : optionsOf(q)[i]?.label;
  const note =
    label === undefined ? (d?.note ?? "") : (d?.notes?.[label] ?? "");
  const line = `${noteKey(q.id, i)}: ${note}`;
  const filled = has
    ? { isFilled: true }
    : box.text.trim() === ""
      ? await $.prompt.fill({ text: line })
      : await $.prompt.fill({
          text: `${box.text.endsWith("\n") ? "" : "\n"}${line}`,
          mode: "append",
        });
  if (filled.isFilled)
    await track($, drafts, (all) => ({
      ...all,
      [q.id]: {
        ...(all[q.id] ?? NO_DRAFT),
        inPrompt: true as const,
      },
    }));
}

// Empties the prompt box of the notes a dropped prompt put back there, unless the person changed it
// since. Claude Code 2.1.331 puts a dropped prompt's text back into the box once the hook has answered.
async function emptyBox($: EngineInterface, text: string) {
  const box = await $.prompt.read();
  if (box.text.trim() === text.trim()) await $.prompt.fill({ text: "" });
}

// A draft with its picks about to change: all it holds but the picks, None of the above and the
// version they were made on, which the change sets anew. Spread, so that a field a draft gains is kept.
const pickedAnew = (d: Draft) => {
  const { picks: _, none: __, revision: ___, ...rest } = d;
  return rest;
};

async function pick($: EngineInterface, q: Question, label: string) {
  await track($, drafts, (all) => {
    const d = all[q.id] ?? NO_DRAFT;
    const isPicked = d.picks.includes(label);
    const picks = q.multiSelect
      ? isPicked
        ? d.picks.filter((p) => p !== label)
        : [...d.picks, label]
      : isPicked
        ? []
        : [label];
    return {
      ...all,
      [q.id]: { ...pickedAnew(d), picks, ...draftedOn(q) },
    };
  });
}

// Checks a checklist's None of the above, or unchecks it, keeping the note.
async function pickNone($: EngineInterface, q: Question) {
  await track($, drafts, (all) => {
    const d = all[q.id] ?? NO_DRAFT;
    return {
      ...all,
      [q.id]: {
        ...pickedAnew(d),
        picks: [],
        ...(d.none ? {} : { none: true as const }),
        ...draftedOn(q),
      },
    };
  });
}

// Puts the thread's drafted answers in the prompt box as one message, on lines below what the box holds,
// never over it, for the person's Enter to send. A prompt a plugin sends itself draws in the main view
// under a label of the plugin's that no filter hides, so the person sends it as typed. A question the
// box holds a line for already is left out. The drafts it put there are marked: Enter sends their lines
// as they read, without the picks joined in again, and they stay on their cards until then.
async function sendAnswers($: EngineInterface, thread: string) {
  const [b, ds, box] = await Promise.all([
    look($, book),
    look($, drafts),
    $.prompt.read(),
  ]);
  const inBox = new Set(answersIn(b, box.text));
  const message = answerMessage(
    b,
    thread,
    Object.fromEntries(Object.entries(ds).filter(([id]) => !inBox.has(id))),
  );
  if (message === undefined) {
    say(
      $,
      "threads: the prompt holds these answers already: Enter sends them.",
    );
    return;
  }
  const filled =
    box.text.trim() === ""
      ? await $.prompt.fill({ text: message.text })
      : await $.prompt.fill({
          text: `${box.text.endsWith("\n") ? "" : "\n"}${message.text}`,
          mode: "append",
        });
  if (!filled.isFilled) {
    say(
      $,
      "threads: the prompt box did not take your answers: they are still on their cards.",
    );
    return;
  }
  const ids = message.answered.map((a) => a.id);
  await track($, drafts, (all) => ({
    ...all,
    ...Object.fromEntries(
      ids.map((id) => {
        const { inPrompt: _, ...d } = all[id] ?? NO_DRAFT;
        return [id, { ...d, filled: true as const }];
      }),
    ),
  }));
}

// Tells the person something the band did not do: a toast, where the surface draws one.
function say($: EngineInterface, text: string) {
  try {
    $.ui.toast(text);
  } catch {
    // A surface with no toasts: what the band shows says it too.
  }
}

// Whether a drawing of the main view filters it: everywhere but the terminal's main screen, where the
// rows already printed into scrollback cannot be drawn again.
const filters = (e: { viewport?: { isFullscreen?: boolean } }) =>
  e.viewport?.isFullscreen !== false;

// What the band's list says to a press where the main view cannot be filtered.
const NO_FILTER =
  "threads: the main view filters to a thread only in the fullscreen layout (the tui setting).";

// The entries the user saw on screen in the filtered main view, kept a moment and marked read together.
// A row names them, or how to find them in the book (`ids` a function), from inside its drawing, which
// reads no book; those the book last seen holds as read already are left out, so a row drawn again
// with nothing new on it writes nothing.
const SEEN_MS = 500;
const seenIds = new Set<number>();
const seenLater: ((b: Book) => number[])[] = [];
let seenTimer: Timer | undefined;
function noteSeen(
  $: EngineInterface,
  ids: readonly number[] | ((b: Book) => number[]),
) {
  const b = lastOf(book);
  if (typeof ids === "function" && b === undefined) seenLater.push(ids);
  else {
    const named = typeof ids === "function" ? ids(b!) : ids;
    let isNew = false;
    for (const id of b === undefined ? named : unreadIds(b, named))
      if (!seenIds.has(id)) {
        seenIds.add(id);
        isNew = true;
      }
    if (!isNew) return;
  }
  flushSeen($, SEEN_MS);
}
// Marks what was on screen read, a moment later in one change; a change that fails keeps the entries
// for the next try.
function flushSeen($: EngineInterface, after: number) {
  seenTimer ??= $.clock.after(after, () => {
    seenTimer = undefined;
    const all = [...seenIds];
    const later = seenLater.splice(0);
    seenIds.clear();
    void change($, (b) =>
      markRead(b, [...all, ...later.flatMap((find) => find(b))]),
    ).catch((error) => {
      writeFailed($, "mark what was on screen read", error);
      for (const id of all) seenIds.add(id);
      seenLater.push(...later);
      flushSeen($, RETRY_MS);
    });
  });
}

// Notes whether a row of the main view is on screen, for `scrollFor`, from its drawing's report.
const noteOnScreen = (e: {
  requestId: string;
  props: { onScreen?: unknown };
}) => {
  if (e.props.onScreen === undefined || e.props.onScreen === null)
    onScreen.delete(e.requestId);
  else onScreen.add(e.requestId);
};

// The line above the first message that was unread when the filter came, across the row's width: a
// rule longer than any row, wrapped and clipped to its first line.
const unreadLine = (ui: Ui) => {
  const { Box, Text } = ui;
  return (
    <Box key="unread" flexDirection="row" height={1} overflow="hidden">
      <Text color="suggestion">─ Unread </Text>
      <Box flexGrow={1} height={1} overflow="hidden">
        <Text color="suggestion">{"─".repeat(1000)}</Text>
      </Box>
    </Box>
  );
};

// Above the first row the main view draws while it is filtered: the filter's entries from before a
// compaction that this process does not draw as rows, from the book.
function earlierBlock(
  ui: Ui,
  b: Book,
  f: Filter,
  o: Boot,
  unreadFrom: number | undefined,
) {
  const entries = filtered(b, f).filter((x) => isOffscreen(o, x));
  if (entries.length === 0) return undefined;
  const { Box, Markdown, Text } = ui;
  return (
    <Box
      key="earlier"
      flexDirection="column"
      borderStyle="round"
      borderDimColor
      paddingX={1}
      marginBottom={1}
      gap={1}
    >
      <Text dimColor>
        Earlier in [[{f.question ?? f.thread}]], before the conversation was
        compacted
      </Text>
      {entries.map((x) => (
        <Box key={`earlier:${x.id}`} flexDirection="column">
          {x.id === unreadFrom && unreadLine(ui)}
          {x.kind === "event" ? (
            <Text dimColor>· {entryText(x)}</Text>
          ) : x.kind !== "reply" ? (
            <Box flexDirection="row">
              <Box width={2} flexShrink={0}>
                <Text dimColor>❯</Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Markdown text={x.text} />
              </Box>
            </Box>
          ) : (
            <Box flexDirection="row">
              <Box width={2} flexShrink={0}>
                <Text>{BULLET}</Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Markdown text={displayText(x.text)} />
              </Box>
            </Box>
          )}
        </Box>
      ))}
    </Box>
  );
}

// What a threads call did to the filter's thread, for its row in the filtered main view; undefined when
// it changed none of what the filter shows.
const callLine = (
  b: Book,
  f: Filter,
  tool: string,
  input: Record<string, unknown>,
): string | undefined => {
  if (tool === TOOL.thread) {
    if (str(input.id) !== f.thread || f.question !== undefined)
      return undefined;
    const parts = [
      input.reopen === true ? "reopened" : undefined,
      str(input.title) === undefined ? undefined : `titled ${input.title}`,
      str(input.status) === undefined ? undefined : `status: ${input.status}`,
      str(input.summary) === undefined ? undefined : "summary updated",
      str(input.close) === undefined ? undefined : `closed: ${input.close}`,
    ].filter((x): x is string => x !== undefined);
    return parts.length === 0 ? undefined : parts.join(" · ");
  }
  if (tool === TOOL.settle) {
    const q = questionOf(b, str(input.question) ?? "");
    if (q === undefined || q.thread !== f.thread) return undefined;
    if (f.question !== undefined && f.question !== q.id) return undefined;
    const answer = str(input.answer);
    const hold = str(input.hold);
    return answer !== undefined
      ? `${q.id} answered: ${answer}`
      : hold !== undefined
        ? `${q.id} on hold: ${hold}`
        : `${q.id} retracted: ${str(input.retract) ?? ""}`;
  }
  return undefined;
};

// The events of a thread that a threads call's row shows: a question's for a question's call, the
// thread's own for the thread tool's.
const callEvents = (
  b: Book,
  thread: string,
  question: string | undefined,
): number[] =>
  (threadOf(b, thread)?.events ?? [])
    .filter((x) => x.question === question)
    .map((x) => x.id);

// Whether a prompt is the person's own words: typed, sent from their phone or the SDK host, or
// sent by a plugin as theirs. A background task's notification, another
// session's message or a scheduled prompt arrives as a prompt too, and is no one's message.
// The messages this plugin delivers from the browser are the person's too, but its prompt.submit
// hook leaves them alone: the engine need not run a plugin's own hooks on its own calls, so their
// context goes in at their prompt row instead (session.append).
const isPersons = (origin: { kind: string; asUser?: true }) =>
  origin.kind === "composer" ||
  origin.kind === "bridge" ||
  origin.kind === "sdk" ||
  (origin.kind === "plugin" && origin.asUser === true);

// Where a prompt came from, in words, when it is a message from elsewhere that a thread may need: another
// Claude session's, a subagent's report, a relay, a channel's. Undefined for the person's own, a
// notification, a schedule, or anything else. A subagent's report comes as another session's message,
// framed as <agent-message from="<agent id>"> where another session's is <cross-session-message>. Its
// transcript row's origin also names the task (senderTaskId), but the origin a hook gets does not (Claude
// Code 2.1.346), so the frame in its text tells it apart.
const relayedFrom = (
  origin: { kind: string; server?: string } | undefined,
  text = "",
  b?: Book,
): string | undefined => {
  if (origin === undefined) return undefined;
  const given = (origin as { senderTaskId?: unknown }).senderTaskId;
  const frame =
    /<(agent-message|cross-session-message)\b[^>]*?(?:\sfrom="([^"]*)")?[^>]*>/.exec(
      text,
    );
  const task =
    typeof given === "string"
      ? given
      : frame?.[1] === "agent-message"
        ? (frame[2] ?? "")
        : undefined;
  return origin.kind === "peer" || origin.kind === "peer-send-message"
    ? typeof task === "string"
      ? b === undefined
        ? "a subagent"
        : subagentSource(b, task)
      : "another Claude session"
    : origin.kind === "projects-relay"
      ? "a relayed delivery"
      : origin.kind === "coordinator"
        ? "a coordinating session"
        : origin.kind === "observer"
          ? "an observer agent"
          : origin.kind === "channel"
            ? `the ${origin.server ?? "MCP"} channel`
            : undefined;
};

// Whether a prompt row is a turn's prompt, read from its origin before its isMeta flag. The rows the engine
// and plugins append (context, compaction notes) are isMeta and start nothing. Claude Code 2.1.346 also marks
// isMeta a scheduled job's firing and a message from elsewhere (another session's, a subagent's report),
// which do start a turn: they get the threads context, and the book starts a turn at their row. Both the
// prompt.submit hook and the row's record (session.append) ask this.
const startsTurn = (
  isMeta: boolean | undefined,
  origin: { kind: string; server?: string } | undefined,
) =>
  isMeta !== true ||
  origin?.kind === "scheduled-trigger" ||
  relayedFrom(origin) !== undefined;

// Whether a prompt is one this plugin submitted: a message the browser queued.
const isOwn = (
  $: EngineInterface,
  origin: { kind: string; name?: string } | undefined,
) => origin?.kind === "plugin" && origin.name === $.plugin.name;

// The main conversation's last reply row, and when it came: Claude Code appends the text it shows in
// place of a reply when a request fails just before StopFailure, as a reply row with no mark of its own.
let lastReply: { uuid: string; at: number } | undefined;
const FAILED_ROW_MS = 10_000;

// A failed request of the main conversation: its stand-in reply goes, so that no thread files it and the
// stop check does not ask to file it.
async function dropFailedReply($: EngineInterface) {
  const row = lastReply;
  lastReply = undefined;
  if (row === undefined || (await $.clock.now()) - row.at > FAILED_ROW_MS)
    return;
  await change($, (b) => dropReplyRow(b, row.uuid));
}

async function recordRow($: EngineInterface, e: SessionAppendInput) {
  const m = e.message;
  // The prompt row holds the text as typed: the context a hook attaches is a row of its own.
  // A message from elsewhere is kept for filing by its origin, whether it starts a turn (a prompt row) or
  // joins the running one (a queued_command attachment), with its words and not Claude Code's frame.
  const relayed = (b: Book, now: number) => {
    const source = relayedFrom(e.origin, textOf(m.content), b);
    return source === undefined
      ? b
      : noteRelayed(
          b,
          relayedBody(e.origin, textOf(m.content)),
          e.uuid,
          now,
          source,
        );
  };
  if (
    e.door === "prompt" &&
    m.type === "user" &&
    startsTurn(m.isMeta, e.origin)
  ) {
    const text = isPersons(e.origin) ? textOf(m.content) : undefined;
    // A status Claude gave a blocked thread lasts no longer than its turn, should turn.complete not have come.
    await change($, (b, now) =>
      relayed(startTurn(lapseActive(b, now), text, e.uuid, now), now),
    );
  } else if (m.type === "attachment" && m.name === "queued_command") {
    if (relayedFrom(e.origin, textOf(m.content)) !== undefined)
      await change($, (b, now) => relayed(b, now));
    else {
      const rendered = textOf(m.content);
      await change($, (b, now) => joinTurn(b, rendered, e.uuid, now));
    }
  } else if (e.door === "response" && m.type === "assistant") {
    const text = textOf(m.content);
    if (text.trim() === "") {
      // An update to the user that came as narration: untagged text, for Claude to file by quote.
      const narration = narrationOf(m.content);
      if (narration !== undefined)
        await change($, (b, now) => recordNarration(b, narration, e.uuid, now));
      // Thinking with text of another kind is recorded nowhere: the log shows when one first comes.
      else if (
        m.content.some(
          (x) =>
            x !== null &&
            typeof x === "object" &&
            (x as { type?: unknown }).type === "thinking" &&
            String((x as { thinking?: unknown }).thinking ?? "").trim() !== "",
        )
      )
        await $.ui.log(
          `the row ${e.uuid} holds thinking with text that is not a narration, which no thread records`,
          { to: "debug" },
        );
      return;
    }
    await change($, (b, now) => recordReply(b, text, e.uuid, now));
    if (e.uuid !== undefined)
      lastReply = { uuid: e.uuid, at: await $.clock.now() };
    const paths = embeddedFiles(text);
    if (paths.length > 0 && e.uuid !== undefined) {
      const files = await snapFiles($, paths);
      const uuid = e.uuid;
      await change($, (b) => attachFiles(b, uuid, files));
    }
  }
}

// Copies the files a message embeds (threads-server snap): the files its diff-files blocks name, so that
// a diff keeps showing what it showed when Claude wrote it, and the shared files its image, video and audio
// links show (shared:<path>), so that each keeps the version it showed; by path, as written. A file with
// no copy shows as it is now.
async function snapFiles(
  $: EngineInterface,
  paths: string[],
): Promise<Record<string, FileSnap>> {
  try {
    const r = await $.process.run([
      "python3",
      "-I",
      `${$.plugin.root}/bin/threads-server`,
      "snap",
      await $.session.id(),
      "--",
      ...paths,
    ]);
    const found: unknown = r.exitCode === 0 ? JSON.parse(r.stdout) : {};
    if (found === null || typeof found !== "object") return {};
    return Object.fromEntries(
      Object.entries(found).filter(
        ([path, snap]) =>
          paths.includes(path) && snap !== null && typeof snap === "object",
      ),
    ) as Record<string, FileSnap>;
  } catch (error) {
    $.ui.log(`copying the files a message embeds failed: ${String(error)}`, {
      to: "debug",
    });
    return {};
  }
}

// The model's tools serve the main conversation alone: a subagent's work belongs to the thread of the
// reply that started it. Each reads its call's fields, applies its change to the book, and answers
// with the outcome's message, an error as a refusal, and its note as context only the model reads.
async function modelTool(
  $: EngineInterface,
  e: ToolCallInput,
  fn: (x: Record<string, unknown>, b: Book, now: number) => Outcome,
) {
  if (e.agentId !== undefined)
    return {
      deny: "Only the main session keeps threads. Report back to it instead.",
    };
  const x = e as Record<string, unknown>;
  const out = await apply($, (b, now) => fn(x, b, now));
  return out.isError
    ? { deny: out.message }
    : {
        result: out.message,
        ...(out.note === undefined ? {} : { context: [out.note] }),
      };
}

// A model tool's call the plugin failed on.
const failed = () => ({
  deny: "[threads] The threads plugin failed on this call; go on without it and tell the user.",
});

// The band's list of threads, in columns, each with its subthreads when unfolded.
async function listView(
  $: EngineInterface,
  cols: number,
  ui: Ui,
  b: Book,
  v: View,
  now: number,
  colorOf: (verb: string) => string,
  // Whether a press can filter the main view: not on the terminal's main screen.
  canFilter: boolean,
  // What the stats line ends with, at the far right.
  trailing: RenderElement,
) {
  const { Box, Button, Text } = ui;
  const [, cards] = await Promise.all([read($, tick), read($, cardsShown)]);
  // While filtered, the questions whose rows are on screen: their ids are drawn inverted too.
  const isOnScreen = (id: string) => v.selected !== null && cards.includes(id);
  const all = sortedBy(b, v.sort);
  const above = all.filter((x) => isAboveFold(b, v, x));
  const openCount = all.filter((x) => x.status === "open").length;
  const folded = all.filter((x) => !isAboveFold(b, v, x));
  const waiting = waitingOn(b).length;
  // Columns: a toggle for the thread's subthreads, the questions waiting beside it, id, title, age;
  // the title takes what the others leave. A subthread's id is indented under its thread's.
  const idW = Math.min(
    24,
    Math.max(
      4,
      ...all.map((x) => x.id.length),
      ...b.questions.map((q) => q.id.length + 2),
    ),
  );
  const waitW = 3;
  const ageW = 4;
  // Title and status share what the other columns leave. Titles come first: a title is never cut
  // to make room for a status, so the status column shows only when some thread has a status and
  // at least `minW` cells are left past the longest title.
  const rest = Math.max(8, cols - 4 - idW - waitW - ageW - 3);
  const minW = 16;
  const hasStatus = all.some((x) => stateOf(b, x) !== "");
  const titleNeed = Math.max(minW, ...all.map((x) => x.title.length));
  const statusShown = hasStatus && rest - 1 - titleNeed >= minW;
  const titleW = statusShown ? titleNeed : rest;
  const statusW = statusShown ? rest - 1 - titleW : 0;
  const firstLine = (text: string) => text.split("\n")[0];
  const fresh = above.filter((x) => unread(b, x) > 0).length;
  const expanded = v.expanded ?? [];
  const settledShown = v.settledShown ?? [];
  const toggle = (list: "expanded" | "settledShown", id: string) =>
    void track($, view, (w) => {
      const ids = w[list] ?? [];
      return {
        ...w,
        [list]: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
      };
    });
  // A column's title, a button that sorts the list by it: pressed again, it turns the order round.
  // The sort column's title is bold and carries ▲ ascending or ▼ descending.
  const header = (by: SortKey, name: string, width: number, right = false) => {
    const isSorted = v.sort?.by === by;
    const label = `${name}${isSorted ? (v.sort!.desc ? "▼" : "▲") : ""}`;
    return (
      <Button
        key={`sort:${by}`}
        plain
        dimColor={!isSorted}
        onPress={() =>
          void track($, view, (w) => ({
            ...w,
            sort: {
              by,
              desc: w.sort?.by === by ? !w.sort.desc : false,
            },
          }))
        }
      >
        <Text bold={isSorted}>
          {right ? label.padStart(width) : fit(label, width)}
        </Text>
      </Button>
    );
  };
  // The list draws the id of what the main view is filtered to inverted: the subthread's row when it
  // is shown, its thread's otherwise.
  const shown = (q: Question | undefined) =>
    q !== undefined &&
    expanded.includes(q.thread) &&
    (q.status === "open" || settledShown.includes(q.thread));
  const isHere = (id: string) =>
    v.question === undefined
      ? v.selected === id
      : v.question === id ||
        (v.selected === id && !shown(questionOf(b, v.question)));
  // A press filters the main view, or shows it whole again from the row it is filtered to. Where the
  // main view cannot be filtered, it says so.
  const press = (thread: string, question?: string) => () => {
    if (!canFilter) return say($, NO_FILTER);
    const here = isHere(question ?? thread);
    void filterTo($, here ? null : thread, here ? undefined : question);
  };
  const subRow = (q: Question) => {
    const isNew = subUnread(b, q) > 0;
    const isWaiting =
      q.status === "open" && q.sent === undefined && q.hold === undefined;
    const isHeld =
      q.status === "open" && q.sent === undefined && q.hold !== undefined;
    const isSettled = q.status !== "open";
    return (
      <Box key={`srow:${q.id}`} flexDirection="row">
        <Text>{"  "}</Text>
        <Button key={`s:${q.id}`} plain onPress={press(q.thread, q.id)}>
          <Text color="warning">{fit(isWaiting ? "?" : "", waitW)}</Text>{" "}
          <Text color="suggestion">{isNew ? "● " : "  "}</Text>
          <Text>{"  "}</Text>
          <Text dimColor={isSettled} inverse={isHere(q.id) || isOnScreen(q.id)}>
            {fit(q.id, idW - 2)}
          </Text>{" "}
          <Text bold={isNew} dimColor={isSettled || isHeld}>
            {fit(
              `${isHeld ? "on hold · " : ""}${firstLine(q.text)}`,
              statusShown ? rest : titleW,
            )}
          </Text>{" "}
          <Text dimColor>{ago(now, q.askedAt).padStart(ageW)}</Text>
        </Button>
      </Box>
    );
  };
  const row = (x: Thread) => {
    const n = waitingOn(b, x.id).length;
    const isClosed = x.status === "closed";
    const isNew = unread(b, x) > 0;
    const qs = b.questions.filter((q) => q.thread === x.id);
    const isOpen = expanded.includes(x.id);
    const live = qs.filter((q) => q.status === "open");
    const settled = qs.filter((q) => q.status !== "open");
    // One row each: the thread's, then when unfolded its open questions', the settled toggle's and
    // the settled ones'.
    return [
      <Box key={`trow:${x.id}`} flexDirection="row">
        {qs.length > 0 ? (
          <Button
            key={`x:${x.id}`}
            plain
            dimColor
            onPress={() => toggle("expanded", x.id)}
          >
            {isOpen ? "▾ " : "▸ "}
          </Button>
        ) : (
          <Text>{"  "}</Text>
        )}
        <Button key={`t:${x.id}`} plain onPress={press(x.id)}>
          <Text color="warning">{fit(n > 0 ? `${n}` : "", waitW)}</Text>{" "}
          <Text color="suggestion">{isNew ? "● " : "  "}</Text>
          <Text bold={isNew} dimColor={isClosed} inverse={isHere(x.id)}>
            {fit(x.id, idW)}
          </Text>{" "}
          <Text bold={isNew} dimColor={isClosed}>
            {fit(x.title, titleW)}
          </Text>{" "}
          {statusShown && <Text>{"  "}</Text>}
          {statusShown &&
            statusText(
              ui,
              `${fit(firstLine(stateOf(b, x)), statusW - 2)} `,
              `st:${x.id}`,
              // A verb cut to fit keeps its whole word's color.
              () => colorOf(statusParts(stateOf(b, x)).verb),
            )}
          <Text dimColor>{ago(now, x.updatedAt).padStart(ageW)}</Text>
        </Button>
      </Box>,
      ...(isOpen ? live.map(subRow) : []),
      ...(isOpen && settled.length > 0
        ? [
            <Box key={`xsrow:${x.id}`} flexDirection="row">
              <Text>{" ".repeat(7 + waitW)}</Text>
              <Button
                key={`xs:${x.id}`}
                plain
                dimColor
                onPress={() => toggle("settledShown", x.id)}
              >
                {settledShown.includes(x.id) ? "▾" : "▸"} {settled.length}{" "}
                settled
              </Button>
            </Box>,
          ]
        : []),
      ...(isOpen && settledShown.includes(x.id) ? settled.map(subRow) : []),
    ];
  };
  // Every row under the column titles, one row each.
  const lines: ReturnType<typeof row> = [];
  const add = (x: Thread) => {
    lines.push(...row(x));
  };
  above.forEach(add);
  if (folded.length > 0)
    lines.push(
      <Box key="closedrow" flexDirection="row">
        <Button
          key="closed"
          plain
          onPress={() =>
            void track($, view, (v) => ({
              ...v,
              showClosed: !v.showClosed,
            })).then(() => hideFolded($))
          }
        >
          {v.showClosed ? "▾" : "▸"} {folded.length} closed
        </Button>
      </Box>,
    );
  if (v.showClosed) folded.forEach(add);
  const stats = (
    <Box flexDirection="row">
      <Text dimColor>
        {openCount} open · {fresh} unread · {waiting} waiting on you ·{" "}
        {all.length - openCount} closed
      </Text>
      <Box key="band:gap" flexGrow={1} minWidth={1} />
      {trailing}
    </Box>
  );
  const titles = (
    <Box flexDirection="row">
      <Text>{"  "}</Text>
      {header("waiting", "?", waitW)}
      <Text>{"   "}</Text>
      {header("id", "id", idW)}
      <Text> </Text>
      {header("title", "title", titleW)}
      <Text> </Text>
      {statusShown && <Text>{"  "}</Text>}
      {statusShown && header("status", "status", statusW - 2)}
      {statusShown && <Text> </Text>}
      {header("age", "age", ageW, true)}
    </Box>
  );
  // Taller than the band's rows, the band scrolls the whole list, as the engine scrolls it.
  return (
    <Box flexDirection="column">
      {stats}
      {titles}
      {lines}
    </Box>
  );
}

export const register: Register = (on, options) => {
  // The band above the prompt shows unless the user turns it off: off, it draws nothing.
  const showsBand = options.band !== false;
  commandsAllowed = options.commands === true;
  on("session.start", async ($, e, next) => {
    const result = await next(e);
    sessionEnded = false;
    await beginSession($);
    // Once per process: what the main view this process draws holds of a compacted session.
    if ((await read($, boot)).isSet !== true) {
      // The process rendered the system prompt with this module's sections.
      await noteSections($);
      const o = offscreenAt(await look($, book));
      await update($, boot, () => ({
        isSet: true as const,
        before: o.before,
        kept: [...o.kept],
      }));
    }
    // The rows' state is new after /clear, and a module that loads again knows nothing it wrote.
    await resetRows($);
    $.clock.every(AGE_TICK, () => void update($, tick, (n) => n + 1));
    // The local server runs for the browser, and what the browser sends this session reaches Claude.
    // A start ends any follower an earlier start left, whose $ is no longer this one.
    stopFollowing();
    if (options.server !== false) void followOutbox($, await sessionIdOf($));
    const object = (
      properties: Record<string, unknown>,
      required: string[],
    ) => ({
      type: "object",
      properties,
      required,
    });
    // The model's tools and the command, registered together: each is its own dispatch.
    await Promise.all([
      $.tool.register({
        name: "thread",
        description: THREAD_DESCRIPTION,
        isDeferred: false,
        inputSchema: object(
          {
            id: {
              type: "string",
              description: "Short kebab-case id, such as parser-errors.",
            },
            title: {
              type: "string",
              description: "What the thread is about, in a few words.",
            },
            summary: {
              type: "string",
              description:
                "What the thread is: what it is about or for, and why, in a few sentences a reader coming back cold can follow. Not where it stands; that is status.",
            },
            status: {
              type: "string",
              description:
                STATUS_RULE +
                " The list shows it, so update it whenever the work moves on, in place of a progress message; a change is not unread. A blocked thread's status names what blocks it; give one a status when you take up work on it while it still waits (alone or with blocked_by), and it shows with what it waits on until the turn ends.",
            },
            close: {
              type: "string",
              description: OUTCOME_RULE,
            },
            reopen: {
              type: "boolean",
              description: "Open a closed thread again.",
            },
            blocked_by: {
              type: "array",
              items: { type: "string" },
              description:
                'The threads (by id, such as parser), questions of other threads (such as q12) and running background work (by the id its tool\'s result gives: a background command\'s, a monitor\'s or a workflow\'s task id, a subagent\'s agent id), scheduled jobs (a cron job by the id CronCreate gives, the pending ScheduleWakeup by wakeup) and other Claude sessions (session: and the name ListAgents prints, such as session:docs-site) that this thread cannot go on without. A thread named here must exist already: open it in an earlier call, not in the same batch of parallel calls. While any is open, running or not yet heard from, its status is derived from them ("Blocked on [[parser]], q12, "Run the test suite""; "Running "Run the test suite"" while it waits on background work alone, "Awaiting …" when that includes a scheduled job), and it is never named idle. A status given while it is blocked (in the same call, or later) shows with them instead, until this turn ends or you block it again with blocked_by alone: give one when you work on the thread while it waits. Once the last is closed, settled, ended or fired, or the session\'s next message comes, you are told to take it up. A recurring cron job unblocks it at each firing: block it again to wait for the next. An empty list unblocks it. Work named here that ended already is left out when others are named too, and the result says so. A closed thread is blocked only with reopen: true in the same call.',
            },
          },
          ["id"],
        ),
      }),
      $.tool.register({
        name: "ask",
        description: ASK_DESCRIPTION,
        isDeferred: false,
        inputSchema: object(
          {
            thread: {
              type: "string",
              description: "The id of the thread the question belongs to.",
            },
            question: {
              type: "string",
              description: "The question, in one or two sentences.",
            },
            context: {
              type: "string",
              description: "Markdown: what the user needs to answer it cold.",
            },
            options: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  label: {
                    type: "string",
                    description: "The choice, in 1-5 words.",
                  },
                  description: {
                    type: "string",
                    description: "What it means or leads to.",
                  },
                  preview: {
                    type: "string",
                    description:
                      "Optional Markdown shown while it is picked: a code sketch, a mockup, or a change as a ```diff or ```diff-files block.",
                  },
                  recommended: {
                    type: "boolean",
                    description:
                      "True on the option you recommend: one per choice, unless you truly have no view.",
                  },
                },
                required: ["label"],
              },
              description: "The choices, when the answer is a choice: 2-6.",
            },
            kind: {
              type: "string",
              enum: ["choice", "checklist"],
              description:
                "choice: the user picks one option (the default). checklist: the user checks any of them.",
            },
            revise: {
              type: "string",
              description:
                "The id of an open question to replace in place, keeping its id, once you clarified it: give the whole question again as it should now read. A settled question takes reopen: true as well.",
            },
            reopen: {
              type: "boolean",
              description:
                "With revise: true asks a settled (answered or retracted) question again, when the user reconsiders the answer they gave or takes it up again. Its card keeps the version it replaces, with that version's answer. False, the default, revises only an open question.",
            },
            changed: {
              type: "string",
              description: `With revise: what this version changes, in one line of at most ${CHANGED_MAX} characters ("Added Redis; recommend Postgres for several workers."). The card shows it under the question.`,
            },
          },
          ["thread", "question"],
        ),
      }),
      $.tool.register({
        name: "settle",
        description: SETTLE_DESCRIPTION,
        isDeferred: false,
        inputSchema: object(
          {
            question: {
              type: "string",
              description: "The question's id, such as q3.",
            },
            answer: {
              type: "string",
              description:
                "The user's answer, only when it answers what the question asked.",
            },
            retract: {
              type: "string",
              description:
                "Why the question no longer needs an answer: it is moot, or the user tabled or declined it (their words).",
            },
            picks: {
              type: "array",
              items: { type: ["string", "integer"] },
              description:
                "With answer, for a question with options: the options the answer picks, by label or 1-based number. The page ticks them on the settled card.",
            },
            hold: {
              type: "string",
              description:
                'The work of yours the question waits on, when the user sent it back to you with work to do before they can answer it ("Until the fix is released"): it stays open and the user can answer it, but it waits on nobody, so the thread\'s status is yours to set. Asking it again (revise) lifts the hold. Never hold a question the user deferred: it still waits on them.',
            },
          },
          ["question"],
        ),
      }),
      $.tool.register({
        name: "file",
        description: FILE_DESCRIPTION,
        isDeferred: false,
        inputSchema: object(
          {
            threads: {
              type: "array",
              items: { type: "string" },
              description: "The ids of the threads the text was about.",
            },
            prompts: {
              type: "boolean",
              description:
                "File the user's messages of this turn, not your untagged text.",
            },
            quote: {
              type: "string",
              description:
                "Words quoted exactly from one block of this turn's untagged text, or from an earlier message of the user's or section of your reply, from any turn: file that one instead. With prompts: true, only the user's messages count.",
            },
            unfile: {
              type: "boolean",
              description:
                "With quote: take that message out of these threads, where it was filed by mistake, instead of filing it.",
            },
          },
          ["threads"],
        ),
      }),
      $.tool.register({
        name: "recall",
        description: RECALL_DESCRIPTION,
        isDeferred: false,
        inputSchema: object(
          {
            thread: {
              type: "string",
              description: "The id of the thread, open or closed.",
            },
            question: {
              type: "string",
              description:
                "What you need to know of it, for the digest to answer first.",
            },
            model: {
              type: "string",
              enum: [...RECALL_MODELS],
              description:
                "The model that writes the digest: haiku for a quick fact, sonnet (the default) to pick a thread back up, opus for a long thread where missing a decision or a constraint of the user's would cost most.",
            },
            words: {
              type: "number",
              description: `How many words the digest may take, from ${DIGEST_WORDS.least} to ${DIGEST_WORDS.most}; ${DIGEST_WORDS.default} when not given. Fewer for a quick fact, more to pick a long thread back up.`,
            },
            chars: {
              type: "number",
              description: `With verbatim: how many characters to give, from ${VERBATIM_CHARS.least} to ${VERBATIM_CHARS.most.toLocaleString("en")}; ${VERBATIM_CHARS.default.toLocaleString("en")} when not given.`,
            },
            verbatim: {
              type: "boolean",
              description:
                "Give its messages and events as written, newest first, in place of a digest.",
            },
            before: {
              type: "number",
              description:
                "With verbatim: the entry a previous recall said to page back from.",
            },
          },
          ["thread"],
        ),
      }),
      $.command.register({
        name: "threads",
        description: "Hide or show the threads band above the prompt",
        immediate: true,
      }),
    ]);
    return result;
  });

  // A /reload-plugins the person runs. The one the page asks for never reaches this hook, and
  // followOutbox names the versions after it.
  on("command.run", { command: "reload-plugins" }, async ($, e, next) => {
    const result = await next(e);
    await notePluginsAfterReload($);
    return result;
  });

  // /threads hides the band, and shows the whole conversation with it, or shows the band again.
  on("command.run", { command: "threads" }, async ($) => {
    const isHidden = (await look($, view)).bandHidden !== true;
    if (isHidden) await select($, null);
    await track($, view, (v) => ({ ...v, bandHidden: isHidden }));
    return {
      text: isHidden
        ? "threads: the band is hidden and the conversation shown whole. /threads shows the band again."
        : "threads: the band is shown.",
      isTextDisplayOnly: true,
    };
  });

  // The sections, in each render of the system prompt; a person's prompt brings any that changed since
  // the session's prompt was rendered (sectionUpdates).
  on("prompt.compose", async ($, e, next) => {
    const result = await next(e);
    if (e.traits.includes("bare")) return result;
    return {
      sections: [
        ...result.sections,
        ...Object.entries(sectionsFor(await sharedFolder($))).map(
          ([id, text]) => ({
            id,
            text,
            scope: "session" as const,
          }),
        ),
      ],
    };
  });

  // The background work each of the main conversation's tool calls starts, which a thread can then be
  // blocked on. A failure to note it leaves the call's result as it is: the call never runs twice.
  on("tool.call", async ($, e, next) => {
    let done = await next(e);
    // A tool call that runs clears the stop check's count of refused turn ends, and tells Claude of untagged
    // text (reply text with no tag line, or an update that came as narration) and of threads unblocked over a
    // minute ago that Claude gave no status since. A failure to note it leaves the call's result as it is.
    if (e.agentId === undefined) {
      const b = await look($, book).catch(() => undefined);
      const now = await $.clock.now();
      if (
        b !== undefined &&
        (b.turn.quietStops !== undefined ||
          hasUntold(b) ||
          lateUnblocked(b, now).length > 0)
      ) {
        let note: string | undefined;
        await change($, (b) => {
          // A refused call keeps the count, and has no context: the note waits for the next call that runs.
          const out = toolCalled(b, done.deny === undefined, now);
          note = out.note;
          return out.book;
        }).catch((error) => writeFailed($, "note the tool call", error));
        if (note !== undefined && done.deny === undefined)
          done = { ...done, context: [...(done.context ?? []), note] };
      }
    }
    // The background work a call starts: any the main conversation starts, and a subagent, a background
    // command or a monitor that a subagent starts, under that subagent, so that the page draws it there from
    // its start, whether or not a turn of the main conversation ends while it runs, and the turn-end check
    // counts it watched through that subagent. A subagent's scheduled jobs are not the session's to watch.
    if (done.result !== undefined) {
      const seen = startedTask(e as Record<string, unknown>, done.result);
      const parent = e.agentId;
      const kept =
        seen === undefined
          ? undefined
          : parent === undefined
            ? seen
            : seen.scheduled === undefined && e.tool !== "SendMessage"
              ? { ...seen, parent }
              : undefined;
      if (kept !== undefined) {
        const now = await $.clock.now();
        await change($, (b) => tasksStarted(b, [kept], now)).catch((error) =>
          writeFailed($, "note the background work started", error),
        );
      }
      if (parent === undefined) {
        const ended = endedScheduled(e as Record<string, unknown>, done.result);
        if (ended !== undefined) await endTasks($, [ended]);
      }
    }
    // A subagent that starts a root cause analysis: its task keeps the analysis's id, which the page links.
    const agent = e.agentId;
    if (agent !== undefined && done.result !== undefined) {
      const analysis = startedAnalysis(
        e as Record<string, unknown>,
        done.result,
      );
      if (analysis !== undefined)
        await change($, (b) => analysisStarted(b, agent, analysis)).catch(
          (error) => writeFailed($, "note the analysis started", error),
        );
    }
    return done;
  });

  on("tool.call", { tool: TOOL.thread }, async ($, e) => {
    const x0 = e as Record<string, unknown>;
    const unchecked = Array.isArray(x0.blocked_by)
      ? await checkAgents(
          $,
          x0.blocked_by.filter((y): y is string => typeof y === "string"),
        )
      : [];
    const result = await modelTool($, e, (x, b, now) =>
      changeThread(
        b,
        {
          id: str(x.id) ?? "",
          title: str(x.title),
          summary: str(x.summary),
          state: str(x.status),
          close: str(x.close),
          reopen: x.reopen === true,
          blockedBy: Array.isArray(x.blocked_by)
            ? x.blocked_by.filter((y): y is string => typeof y === "string")
            : undefined,
        },
        now,
      ),
    );
    await keepClosedInView($, str((e as Record<string, unknown>).id));
    if (!("deny" in result) || result.deny === undefined) return result;
    // The refusal names the id it is about, as the ended-task or the unknown-id refusal.
    const about = unchecked.filter(
      (id) =>
        result.deny!.includes(` ${id} (`) || result.deny!.includes(`[[${id}]]`),
    );
    if (about.length === 0) return result;
    const b = await look($, book);
    return {
      deny: [
        result.deny,
        ...about.map((id) => uncheckedRun(id, taskOf(b, id) !== undefined)),
      ].join(" "),
    };
  }).catch(failed);

  // The band's list is left as the user left it: the question draws in the transcript, and in the band when
  // it is on.
  on("tool.call", { tool: TOOL.ask }, async ($, e) => {
    // The answers Claude has not seen yet: those typed over the turn.
    const b0 = await look($, book);
    const pending = [
      ...(b0.turn.typed ?? []).flatMap((t) => answersIn(b0, t.text)),
      ...b0.questions.filter((q) => q.onItsWay).map((q) => q.id),
    ];
    const input = e as Record<string, unknown>;
    const previews = (Array.isArray(input.options) ? input.options : []).map(
      (o: unknown) =>
        o !== null && typeof o === "object"
          ? str((o as Record<string, unknown>).preview)
          : undefined,
    );
    const paths = [str(input.context), ...previews].flatMap((t) =>
      t === undefined ? [] : embeddedFiles(t),
    );
    const files = paths.length > 0 ? await snapFiles($, paths) : {};
    return modelTool($, e, (x, b, now) =>
      ask(
        b,
        {
          thread: str(x.thread) ?? "",
          question: str(x.question) ?? "",
          context: str(x.context),
          options: Array.isArray(x.options) ? x.options : undefined,
          kind: str(x.kind),
          revise: str(x.revise),
          reopen: x.reopen === true,
          changed: str(x.changed),
          row: str(x.tool_use_id),
          pending,
          files,
        },
        now,
      ),
    );
  }).catch(failed);

  on("tool.call", { tool: TOOL.settle }, async ($, e) =>
    modelTool($, e, (x, b, now) =>
      settle(
        b,
        {
          question: str(x.question) ?? "",
          answer: str(x.answer),
          retract: str(x.retract),
          hold: str(x.hold),
          picks: Array.isArray(x.picks)
            ? x.picks.filter(
                (p): p is string | number =>
                  typeof p === "string" || typeof p === "number",
              )
            : undefined,
        },
        now,
      ),
    ),
  ).catch(failed);

  on("tool.call", { tool: TOOL.file }, async ($, e) =>
    modelTool($, e, (x, b, now) => {
      const quote = str(x.quote);
      const ids = strings(x.threads) ?? [];
      if (x.unfile !== true)
        return fileUntagged(b, ids, now, x.prompts === true, quote);
      return quote === undefined
        ? {
            book: b,
            isError: true,
            message: "To unfile, give quote: words from the message.",
          }
        : unfile(b, ids, quote, now, x.prompts === true);
    }),
  ).catch(failed);

  // A recall reads the thread's own history; a digest is written by a model call of the plugin's, so the
  // history never enters the session's context. Either way the thread counts as caught up since the
  // latest compaction. A subagent may recall too.
  on("tool.call", { tool: TOOL.recall }, async ($, e) => {
    const x = e as Record<string, unknown>;
    const id = str(x.thread) ?? "";
    const b = await look($, book);
    if (x.verbatim === true) {
      const before = typeof x.before === "number" ? x.before : undefined;
      const text = recallVerbatim(
        b,
        id,
        sized(x.chars, VERBATIM_CHARS),
        before,
      );
      if (text === undefined) return { deny: `No thread [[${id}]].` };
      await change($, (b2) => noteRecalled(b2, id));
      return { result: text };
    }
    const source = recallSource(b, id, DIGEST_SOURCE);
    if (source === undefined) return { deny: `No thread [[${id}]].` };
    const question = str(x.question);
    const model = RECALL_MODELS.find((m) => m === x.model) ?? RECALL_MODEL;
    const words = sized(x.words, DIGEST_WORDS);
    const r = await $.model.complete({
      model,
      system: digestSystem(words),
      prompt: `${question === undefined ? "" : `Question: ${question}\n\n`}The thread's history, oldest first:\n\n${source}`,
      maxTokens: Math.ceil(words * 2.5),
    });
    if (!r.isAnswered)
      return {
        deny: `The digest could not be written (${r.reason}). Recall with verbatim: true for the messages as written.`,
      };
    await change($, (b2) => noteRecalled(b2, id));
    return {
      result: `Digest of [[${id}]], written from its history by ${r.model ?? model}; recall with verbatim: true for exact words.\n\n${r.text}`,
    };
  }).catch(failed);

  // AskUserQuestion stays out of the model's way: listed behind ToolSearch, its description says to ask
  // with mcp__threads__ask, and a call in the main session is refused with the same words.
  on("tool.describe", { tool: "AskUserQuestion" }, async ($, e, next) => {
    await next(e);
    return { description: ASK_REFUSED, isDeferred: true };
  }).catch(($, e, next) => next(e));

  on("tool.call", { tool: "AskUserQuestion" }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e);
    return { deny: ASK_REFUSED };
  }).catch(($, e, next) => next(e));

  on("prompt.submit", async ($, e0, next) => {
    // A task notification ends the background tasks it reports on, before the prompt's context is read.
    if (e0.origin?.kind === "task-notification")
      await endTasks($, await notifiedEndsOf($, e0.text));
    // A scheduled job that fired, or another session's message, ends what threads waited on.
    if (e0.origin?.kind === "scheduled-trigger") {
      const now = await $.clock.now();
      await change($, (b) => scheduledFired(b, e0.text, now)).catch((error) =>
        writeFailed($, "note the scheduled job that fired", error),
      );
    }
    const peer =
      e0.origin === undefined ? undefined : peerNameOf(e0.origin, e0.text);
    if (peer !== undefined) {
      const now = await $.clock.now();
      await change($, (b) => sessionMessaged(b, peer, now)).catch((error) =>
        writeFailed($, "note the session's message", error),
      );
    }
    // A message from the browser gets its context at its row (session.append), whether or not the engine
    // runs this hook on it. Of the prompts the engine makes, only those that can unblock a thread get it.
    if (
      isOwn($, e0.origin) ||
      e0.command !== undefined ||
      !startsTurn(e0.isMeta, e0.origin)
    )
      return next(e0);
    // A slash command that arrives while a turn runs with no command set is handed to the running turn
    // as text and never runs (one sent from elsewhere than the terminal, such as Remote Control; one
    // typed in the terminal waits for the turn's end and runs then, coming here with its command set).
    // Its text stays as is, and both the person and Claude are told it did not run.
    if (SLASH_COMMAND.test(e0.text)) {
      if (e0.turnId === undefined) return next(e0);
      const name = e0.text.trim().split(/\s/)[0];
      $.ui.toast(
        `threads: ${name} reached Claude as text while it worked, so it did not run. Send it again once the turn ends.`,
        { timeoutMs: 10_000 },
      );
      return next({
        ...e0,
        context: [
          ...(e0.context ?? []),
          `[threads] The user sent ${name} while this turn ran. Claude Code handed it to this turn as this text instead of running it: it did not run and will not. Do not act as if it ran or will run; tell the user it did not run and to send ${name} again once the turn ends.`,
        ],
      });
    }
    if (await inAgentView($)) return next(e0);
    const [b, ds] = await Promise.all([look($, book), look($, drafts)]);
    // An answer typed at the prompt takes the picks still drafted on its question's card.
    let e = e0;
    // Typed in the prompt box: not a message another plugin sends as the person's.
    const isTyped = isPersons(e0.origin) && e0.origin?.kind !== "plugin";
    const notes = isTyped ? notesOnly(b, e0.text, ds) : undefined;
    if (notes !== undefined) {
      // Nothing but notes started with a card's ✎ button: they go onto their cards, and the prompt
      // stays out of the conversation. The box gets the text back after a drop, so it is emptied then.
      await track($, drafts, (all) => ({
        ...all,
        ...Object.fromEntries(
          Object.entries(notes).map(([id, lines]) => {
            const { inPrompt: _, revision: __, ...d } = all[id] ?? NO_DRAFT;
            const q = questionOf(b, id);
            return [
              id,
              {
                ...withNoteLines(d, lines),
                ...(q === undefined ? {} : draftedOn(q)),
              },
            ];
          }),
        ),
      }));
      $.clock.after(200, () => void emptyBox($, e0.text));
      const ids = Object.keys(notes);
      return {
        drop: `threads kept ${ids.length === 1 ? `the note on ${ids[0]}'s card` : `the notes on the cards of ${ids.join(", ")}`}: Send answers in the band puts ${ids.length === 1 ? "it" : "them"} in the prompt with the picks.`,
      };
    }
    if (isPersons(e0.origin)) {
      // A line Send answers put in the box holds its answer already: it goes as it reads.
      const answered = answersIn(b, e0.text);
      const joined = joinPicks(
        b,
        e0.text,
        Object.fromEntries(Object.entries(ds).filter(([, d]) => !d.filled)),
      );
      if (joined.used.length > 0) e = { ...e0, text: joined.text };
      // The drafts it sent, and those whose answer was started or put in the prompt, are done with.
      const done = new Set([
        ...joined.used,
        ...answered.filter((id) => ds[id]?.inPrompt || ds[id]?.filled),
      ]);
      // A message typed in the box empties it: no line started or put there for a card waits there any
      // more, and a card whose line the person took out keeps its draft.
      if (done.size > 0 || isTyped)
        await track($, drafts, (all) =>
          Object.fromEntries(
            Object.entries(all).flatMap(([id, d]) => {
              if (done.has(id)) return [];
              if (!isTyped || (d.inPrompt !== true && d.filled !== true))
                return [[id, d]];
              const { inPrompt: _, filled: __, ...kept } = d;
              return [[id, kept]];
            }),
          ),
        );
    }
    // While the main view is filtered, a message of the person's that names no thread goes to the
    // filter's: it opens with the tag, as Claude reads it.
    const v = await look($, view);
    if (
      isPersons(e.origin) &&
      v.selected !== null &&
      threadOf(b, v.selected) !== undefined &&
      e.text.trim() !== "" &&
      promptRefs(b, e.text).threads.length === 0
    )
      e = { ...e, text: `[[${v.question ?? v.selected}]] ${e.text}` };
    // A message typed over a running turn joins it as an attachment row, which holds the text only
    // inside the engine's rendering: note the text, to know the row when it comes.
    if (e.turnId !== undefined && isPersons(e.origin))
      await change($, (b) => noteTyped(b, e.text));
    return next({
      ...e,
      context: [
        ...(e.context ?? []),
        ...(isPersons(e.origin)
          ? await personsContext($, b, e.text)
          : [
              promptContext(b, e.text, false),
              ...[relayedFrom(e.origin, e.text, b)].flatMap((from) =>
                from === undefined ? [] : [relayedNote(from)],
              ),
            ]),
      ],
    });
  }).catch(($, e, next) => hookFailed($, "reading a prompt", e, next));

  on("turn.step", async function* ($, e, next) {
    if (e.agentId === undefined)
      void sessionIdOf($).then((session) =>
        noteModel($, session, { model: e.model, effort: e.effort ?? null }),
      );
    return yield* next(e);
  });
  on("turn.start", async ($, e, next) => {
    const started = await next(e);
    if (e.agentId === undefined) {
      turnRuns = true;
      mainTurn = e.turnId;
      await noteWorking($, true);
    }
    return started;
  }).catch(($, e, next) => next(e));
  on("turn.complete", async ($, e, next) => {
    const done = await next(e);
    // A background subagent whose turn ended may have ended with it.
    if (e.agentId !== undefined) await endStoppedAgents($);
    if (e.agentId === undefined) {
      const ended = mainTurn;
      turnRuns = false;
      mainTurn = undefined;
      for (const wake of (ended === undefined ? [] : turnWaiters.get(ended)) ??
        [])
        wake();
      if (ended !== undefined) turnWaiters.delete(ended);
      await noteWorking($, false);
      retryHeld();
      // Claude works on a thread only while a turn runs: a blocked thread it gave a status goes back to
      // waiting.
      await change($, (b, now) => lapseActive(b, now)).catch(() => undefined);
    }
    return done;
  }).catch(($, e, next) => next(e));

  // The process goes on under another session after /clear or a /resume typed in it: Claude Code 2.1.355
  // then fires no session.start, only SessionStart, after the session.end of the one before. As a process
  // starts, SessionStart comes before session.start, which begins that session.
  on("classic.SessionStart", async ($, e, next) => {
    const result = await next(e);
    if (!sessionEnded) return result;
    sessionEnded = false;
    void goOnUnder($, e.session_id, options.server !== false).catch((error) =>
      writeFailed($, "begin the session's threads", error),
    );
    return result;
  }).catch(($, e, next) => next(e));

  on("session.end", async ($, e, next) => {
    sessionEnded = true;
    turnRuns = false;
    mainTurn = undefined;
    for (const wakes of turnWaiters.values()) for (const wake of wakes) wake();
    turnWaiters.clear();
    await noteWorking($, false);
    await noteBackground($, []);
    await save($);
    endedSession = keeping.sessionId;
    if (keeping.sessionId !== undefined) {
      await noteHeld($, keeping.sessionId, undefined);
      // A session that ended runs no command, and its list is the largest thing the store keeps of it.
      slashNoted = "";
      await $.store.delete(`slash:${keeping.sessionId}`).catch(() => undefined);
    }
    keeping.sessionId = undefined;
    stopFollowing();
    return next(e);
  }).catch(($, e, next) => next(e));

  // A compaction of the main conversation: the book notes which of its messages the compacted
  // transcript still holds, for the process that starts on it next. A precomputed one has not come yet.
  on("session.compact", async ($, e, next) => {
    const result = await next(e);
    if (
      e.agentId !== undefined ||
      e.trigger === "precompute" ||
      result.skip !== undefined
    )
      return result;
    // The first message is the summary; the rest are the messages it kept.
    const kept = result.messages.slice(1).map((m) => m.text);
    await change($, (b) => noteCompaction(b, kept)).catch(() => undefined);
    // The compacted session goes on under a system prompt rendered with this module's sections.
    await noteSections($);
    return result;
  }).catch(($, e, next) => next(e));

  on("session.append", async ($, e, next) => {
    const result = await next(e);
    if (e.agentId !== undefined) return result;
    // A message from the browser: the context a typed prompt gets from the prompt.submit hook goes in
    // as a row of its own, which the request of its turn carries. It is read from the book as the
    // prompt found it, before the row starts a turn there. A message that joined the running turn comes
    // as a row of the engine's rendering, which holds its text.
    const m = e.message;
    const isPrompt =
      e.door === "prompt" &&
      m.type === "user" &&
      !m.isMeta &&
      isOwn($, e.origin);
    const isJoined = m.type === "attachment" && m.name === "queued_command";
    if (isJoined && mainTurn !== undefined)
      joins = [...joins, { turnId: mainTurn, text: textOf(m.content) }].slice(
        -JOINS_KEPT,
      );
    const own: Omit<SubmittedText, "id"> | undefined =
      isPrompt || isJoined
        ? ((await takeSubmitted($, textOf(m.content), isJoined).catch(
            (error) => {
              $.ui.log(
                `the message ${e.uuid} goes without what the follower kept of it: ${String(error)}`,
                { to: "debug" },
              );
              return undefined;
            },
          )) ?? (isPrompt ? { text: textOf(m.content) } : undefined))
        : undefined;
    const context =
      own === undefined
        ? []
        : await look($, book)
            .then(async (b) => {
              const held =
                own.sent === undefined
                  ? undefined
                  : heldNote(b, own.sent, await $.clock.now());
              return [
                ...(await personsContext($, b, own.text)),
                ...(held === undefined ? [] : [`[threads] ${held}`]),
                ...(own.newThread !== undefined
                  ? [`[threads] ${NEW_THREAD_NOTE}`]
                  : []),
              ];
            })
            .catch((error) => {
              $.ui.log(
                `the message ${e.uuid} goes without its threads context: ${String(error)}`,
                { to: "debug" },
              );
              return [];
            });
    // The row is stored by now: a failure here costs the book this row, never the row itself.
    try {
      await recordRow($, e);
      // A message the user started a thread with keeps the outbox id the page knows it by.
      if (own?.newThread !== undefined && e.uuid !== undefined) {
        const outboxId = own.newThread;
        const uuid = e.uuid;
        await change($, (b) => markNewThread(b, uuid, outboxId));
      }
    } catch (error) {
      $.ui.log(
        `row ${e.uuid} (${e.door}) is missing from the threads: ${String(error)}`,
        { to: "debug" },
      );
    }
    if (context.length > 0)
      await $.session
        .append({
          message: {
            type: "user",
            content: context.map((text) => ({ type: "text" as const, text })),
          },
        })
        .catch((error) =>
          $.ui.log(
            `the message ${e.uuid} goes without its threads context: ${String(error)}`,
            { to: "debug" },
          ),
        );
    return result;
  }).catch(($, e, next) => next(e));

  // The switch a /model from the page asks for goes ahead without Claude Code's question in the
  // terminal, which nobody at the page can see or answer (see pageModel).
  on("classic.PreModelSwitch", async ($, e, next) => {
    const asked = pageModel;
    if (
      asked !== undefined &&
      e.source === "command" &&
      (e.requested_model ?? "").toLowerCase() === asked.toLowerCase()
    )
      return {
        permissionDecision: "allow",
        permissionDecisionReason: "Chosen on the threads page",
      };
    return next(e);
  });

  // StopFailure fires for a subagent's failed request too, with agent_id; its rows are not the book's.
  on("classic.StopFailure", async ($, e, next) => {
    if (e.agent_id === undefined)
      await dropFailedReply($).catch(() => undefined);
    return next(e);
  });

  on("classic.Stop", async ($, e, next) => {
    const result = await next(e);
    await noteBackground($, e.background_tasks);
    if (e.agent_id === undefined) void noteCommands($);
    if (e.agent_id === undefined && Array.isArray(e.background_tasks))
      await noteInFlight($, e.background_tasks);
    if (e.agent_id === undefined && Array.isArray(e.session_crons)) {
      const crons = e.session_crons;
      const now = await $.clock.now();
      await change($, (b) => cronsScheduled(b, crons, now)).catch((error) =>
        writeFailed($, "note the scheduled jobs", error),
      );
    }
    await save($).catch(() => undefined);
    // A subagent's turn end is not the main conversation's, and another hook's refusal stands alone.
    // The check refuses whether or not stop_hook_active is set (Claude Code sets it on every turn end
    // after a refusal, tool calls between or not): stopTurn ends the turn after QUIET_STOPS ends in a
    // row with no tool call that ran between them. A refusal whose count was not kept is never made.
    if (result.block !== undefined || e.agent_id !== undefined) return result;
    let refusal: string | undefined;
    await change($, (b) => {
      const out = stopTurn(b, {
        inFlightKnown: Array.isArray(e.background_tasks),
      });
      refusal = out.refusal;
      return out.book;
    }).catch(() => {
      refusal = undefined;
    });
    return refusal === undefined ? result : { ...result, block: refusal };
  }).catch(($, e, next) => next(e));

  // The transcript's rows draw from their own state and the index, never the book, which only the band
  // reads: see rowIndex.
  //
  // In the main view, each tag line of a reply draws as a marker naming its threads, and below a reply
  // the threads hold, a mark per thread that the user presses to mark its sections read, or unread again.
  // Filtered, a reply block draws only the parts the filter shows, under the Unread line when the first
  // unread message is among them, and nothing when the filter shows none; what is on screen is read.
  on("ui.render", { component: "AssistantMessage" }, async ($, e, next) => {
    if (await inAgentView($)) return next(e);
    noteOnScreen(e);
    if (e.viewport !== undefined) {
      // The surface's rows, less the prompt and the band below the main view.
      viewSize.rows = Math.max(10, e.viewport.rows - 8);
      viewSize.columns = e.viewport.columns;
    }
    const ui = $.ui.resolve(e);
    const { Box } = ui;
    // The row draws from its own messages and the index, never the book (see rowIndex).
    const [v, own, index] = await Promise.all([
      look($, view),
      read($, memberOf(rows, e)),
      read($, rowIndex),
    ]);
    const b0 = rowBook(index, own);
    const f = filters(e) ? filterOf(v) : undefined;
    // What the row draws above its text while filtered: the Earlier block, the Unread line.
    const above: RenderElement[] = [];
    let text = e.props.text;
    if (f !== undefined) {
      if (e.props.isSummary === true) {
        // A summary's text is not the reply's: it shows whole while the filter shows any of the row.
        const own = b0.messages.filter(
          (m) => m.kind === "reply" && m.uuid === e.requestId,
        );
        if (!own.some((m) => holds(f, m))) return <Box key="hidden" />;
      } else {
        const shown = blockShown(b0, e.requestId, text, f);
        // The first row the main view draws reads the book, for the Earlier block above it.
        const isTop = shown.all.some((m) => m.id === index.top);
        const [b, o] = isTop
          ? await Promise.all([look($, book), readBoot($)])
          : [undefined, undefined];
        if (b !== undefined) {
          const earlier = earlierBlock(ui, b, f, o!, v.unreadFrom);
          if (earlier !== undefined) above.push(earlier);
        }
        if (shown.text === "" && above.length === 0)
          return <Box key="hidden" />;
        if (shown.messages.some((m) => m.id === v.unreadFrom))
          above.push(unreadLine(ui));
        if (e.props.onScreen !== undefined && e.props.onScreen !== null)
          noteSeen($, [
            ...shown.messages.map((m) => m.id),
            ...(b === undefined
              ? []
              : filtered(b, f)
                  .filter((x) => isOffscreen(o!, x))
                  .map((x) => x.id)),
          ]);
        text = shown.text;
      }
    }
    const shown = displayText(text);
    // The threads whose sections of the reply are unread: marked on their tags, or, for one the reply
    // names by no tag (or a summary's), in a row below it. Filtered, they are read as they show.
    const unread =
      f !== undefined
        ? []
        : rowThreads(b0, e.requestId).filter((x) => !x.isRead);
    const tagged = linkTags(text, b0, new Set(unread.map((x) => x.id)));
    // A link into the shared folder opens the file itself, from the terminal.
    const folder = text.includes("](shared:")
      ? await sharedFolder($)
      : undefined;
    const linked =
      folder === undefined
        ? tagged
        : { ...tagged, text: sharedLinks(tagged.text, folder) };
    // A reply with tag lines, or one that names a thread or question in its prose, draws its text here,
    // the tags as links to the section in each thread; a summary of a reply keeps the engine's drawing,
    // which marks it so, with the tags as plain markers.
    const isOwn =
      e.props.isSummary !== true &&
      (shown !== text ||
        text !== e.props.text ||
        linked.text !== tagged.text ||
        Object.keys(linked.refs).length > 0);
    const row =
      text === ""
        ? undefined
        : !isOwn
          ? await next(
              shown === e.props.text
                ? e
                : { ...e, props: { ...e.props, text: shown } },
            )
          : (() => {
              const { Markdown, Text } = ui;
              return (
                <Box flexDirection="row">
                  <Box width={2} flexShrink={0}>
                    <Text>{e.props.isFirstOfReply ? BULLET : ""}</Text>
                  </Box>
                  <Box flexDirection="column" flexGrow={1} flexShrink={1}>
                    <Markdown
                      key="tags"
                      text={linked.text}
                      pressableLinks={[
                        ...Object.keys(linked.links),
                        ...Object.keys(linked.marks),
                        ...Object.keys(linked.refs),
                      ]}
                      onLinkPress={(link) => {
                        const ref = linked.refs[link.href];
                        if (ref !== undefined) {
                          void openRef($, ref);
                          return;
                        }
                        const mark = linked.marks[link.href];
                        if (mark !== undefined) {
                          void change($, (b) =>
                            markRow(b, e.requestId, mark, true),
                          );
                          return;
                        }
                        const to = linked.links[link.href];
                        if (to === undefined) return;
                        // A tag filters the main view to its thread, or its question's subthread,
                        // keeping this row in view.
                        const target = sectionTarget(
                          b0,
                          e.requestId,
                          text,
                          to.section,
                          to.id,
                        );
                        if (target === undefined) return;
                        void filterTo($, target.thread, target.question, {
                          to: { requestId: e.requestId },
                          block: "nearest",
                        });
                      }}
                    />
                  </Box>
                </Box>
              );
            })();
    // A mark per thread whose sections of the reply are unread and have no tag drawn to mark; pressed,
    // they are read and it goes.
    const below = unread.filter((x) => !isOwn || !linked.tagged.includes(x.id));
    if (below.length === 0 && above.length === 0 && row !== undefined)
      return row;
    const { Button, Text } = ui;
    return (
      <Box flexDirection="column">
        {above}
        {row}
        {below.length > 0 && (
          <Box flexDirection="row" justifyContent="flex-end" gap={2}>
            <Text dimColor>unread:</Text>
            {below.map(({ id }) => (
              <Button
                key={`read:${id}`}
                plain
                onPress={() =>
                  void change($, (b) => markRow(b, e.requestId, id, true))
                }
              >
                ○ {id}
              </Button>
            ))}
          </Box>
        )}
      </Box>
    );
  }).catch(($, e, next) =>
    hookFailed($, "drawing an AssistantMessage row", e, next),
  );

  // Filtered, a message of the user's draws while the filter shows it, and every other user-role row (a
  // task's notification, another session's message) draws nothing.
  on("ui.render", { component: "UserMessage" }, async ($, e, next) => {
    if (await inAgentView($)) return next(e);
    noteOnScreen(e);
    const v = await look($, view);
    const f = filters(e) ? filterOf(v) : undefined;
    if (f === undefined) return next(e);
    // As a reply's row, it draws from its own messages and the index; the first row reads the book.
    const [own, index] = await Promise.all([
      read($, memberOf(rows, e)),
      read($, rowIndex),
    ]);
    const ps = promptsAt(rowBook(index, own), e.requestId);
    const ui = $.ui.resolve(e);
    const { Box } = ui;
    const [b, o] = ps.some((m) => m.id === index.top)
      ? await Promise.all([look($, book), readBoot($)])
      : [undefined, undefined];
    const earlier =
      b !== undefined ? earlierBlock(ui, b, f, o!, v.unreadFrom) : undefined;
    const isShown = ps.some((m) => holds(f, m));
    if (!isShown && earlier === undefined) return <Box key="hidden" />;
    if (b !== undefined && earlier !== undefined && e.props.onScreen != null)
      noteSeen(
        $,
        filtered(b, f)
          .filter((x) => isOffscreen(o!, x))
          .map((x) => x.id),
      );
    const row = isShown ? await next(e) : undefined;
    return earlier === undefined ? (
      row!
    ) : (
      <Box flexDirection="column">
        {earlier}
        {row}
      </Box>
    );
  }).catch(($, e, next) => hookFailed($, "drawing a UserMessage row", e, next));

  // The main view draws nothing for a threads call that went through: the tagged reply and the band
  // show what it did. Filtered, a call that changed the filter's thread draws a dim line saying how,
  // and every other tool's row draws nothing. A failed call keeps its row, and the full transcript
  // (ctrl+o) shows every call.
  const quiet = (p: {
    tool: string;
    isErrored: boolean;
    isInterrupted?: boolean;
    isExpanded?: boolean;
  }) =>
    OWN_TOOLS.has(p.tool) &&
    !p.isErrored &&
    p.isInterrupted !== true &&
    p.isExpanded !== true;

  // An ask that went through draws its question where Claude asked it, to answer there: open, the card
  // with its options; settled, a line saying how.
  on("ui.render", { component: "ToolUse" }, async ($, e, next) => {
    if (await inAgentView($)) return next(e);
    noteOnScreen(e);
    const v = await look($, view);
    const f =
      filters(e) && e.props.isExpanded !== true ? filterOf(v) : undefined;
    const ui = $.ui.resolve(e);
    const { Box, Button, Text } = ui;
    if (!quiet(e.props)) return f === undefined ? next(e) : <Box />;
    const input = (e.props.input ?? {}) as Record<string, unknown>;
    const isOnScreen =
      e.props.onScreen !== undefined && e.props.onScreen !== null;
    // The row draws from the index, and an ask's from its question, never the book (see rowIndex).
    if (e.props.tool !== TOOL.ask) {
      if (f === undefined) return <Box />;
      const line = callLine(
        rowBook(await read($, rowIndex), []),
        f,
        e.props.tool,
        input,
      );
      if (line === undefined) return <Box />;
      if (isOnScreen)
        noteSeen($, (b) =>
          callEvents(
            b,
            f.thread,
            e.props.tool === TOOL.settle ? str(input.question) : undefined,
          ),
        );
      return <Text dimColor>◇ {line}</Text>;
    }
    // The question by the id its result names, or else the latest one asked with the call's words,
    // which only a result naming no id reads the book for.
    const id = /(?:Asked|Revised) (q\d+) in/.exec(
      JSON.stringify(e.props.output ?? ""),
    )?.[1];
    // A member the rows' state lacks is read from the book instead, and said once, to find why.
    const member =
      id === undefined
        ? undefined
        : ((await read($, memberOf(questionsById, { requestId: id }))) ??
          undefined);
    if (id !== undefined && member === undefined)
      logOnce(
        $,
        `drew ${id}'s card from the book: the rows' state had no copy of it`,
      );
    const q =
      member ??
      (await look($, book)).questions.findLast((q) =>
        id !== undefined
          ? q.id === id
          : q.thread === input.thread && q.text === input.question,
      );
    if (q === undefined) return <Box />;
    if (
      f !== undefined &&
      (q.thread !== f.thread ||
        (f.question !== undefined && f.question !== q.id))
    )
      return <Box />;
    if (f !== undefined && isOnScreen)
      noteSeen($, (b) => callEvents(b, q.thread, q.id));
    // The row of an earlier revision points down to the latest, which draws the question.
    // Its result names the version it asked, `(v2)`, or, in a transcript of copies, `(revision 1)`.
    const named = /\((?:revision (\d+)|v(\d+))\)/.exec(
      JSON.stringify(e.props.output ?? ""),
    );
    const revision =
      named === null
        ? 0
        : named[1] !== undefined
          ? Number(named[1])
          : Number(named[2]) - 1;
    if (q.status === "open" && revision === (q.revision ?? 0))
      cardRow.set(q.id, e.requestId);
    if (f !== undefined && revision === (q.revision ?? 0))
      noteCard($, q.id, isOnScreen);
    const where = <Text dimColor> in [[{q.thread}]]</Text>;
    if (q.status !== "open")
      return (
        <Box flexDirection="row">
          <Text dimColor>
            {q.status === "answered" ? "✓" : "✗"} {q.id}
          </Text>
          {where}
          <Text dimColor>
            {" "}
            {q.status}: {q.resolution ?? ""}
          </Text>
        </Box>
      );
    if (revision !== (q.revision ?? 0))
      return (
        <Box flexDirection="row">
          <Text dimColor>↓ {q.id}</Text>
          {where}
          <Text dimColor> was revised below</Text>
        </Box>
      );
    if (q.sent !== undefined)
      return (
        <Box flexDirection="row">
          <Text dimColor>↻ {q.id}</Text>
          {where}
          <Text dimColor>
            {" "}
            you replied: {q.sent.text} · Claude has not settled it yet
          </Text>
        </Box>
      );
    // Unfiltered, a waiting question is one line; a press filters to its subthread, its card in the
    // middle of the main view, to answer there.
    if (f === undefined)
      return (
        <Box flexDirection="row">
          <Button
            key={`brief:${q.id}`}
            plain
            onPress={() =>
              void filterTo($, q.thread, q.id, {
                to: { requestId: e.requestId },
                block: "center",
              })
            }
          >
            <Text wrap="truncate-end">
              <Text color="warning">?</Text> <Text bold>{q.id}</Text>
              <Text dimColor> in [[{q.thread}]]</Text> {q.text.split("\n")[0]}
            </Text>
          </Button>
        </Box>
      );
    const ds = await look($, drafts);
    return (
      <Box flexDirection="column" paddingLeft={2}>
        <Box flexDirection="row">
          <Text color="warning">? Waiting on you</Text>
          {where}
        </Box>
        {questionCard($, ui, q, ds[q.id], f.question === q.id)}
        {cardFoot(ui, q, ds[q.id])}
      </Box>
    );
  }).catch(($, e, next) => hookFailed($, "drawing a ToolUse row", e, next));

  on("ui.render", { component: "ToolResult" }, async ($, e, next) => {
    if (await inAgentView($)) return next(e);
    const v = await look($, view);
    const isFiltered =
      filters(e) && e.props.isExpanded !== true && v.selected !== null;
    if (!quiet(e.props) && !isFiltered) return next(e);
    const { Box } = $.ui.resolve(e);
    return <Box />;
  }).catch(($, e, next) => hookFailed($, "drawing a ToolResult row", e, next));

  // Filtered, the rows that belong to no thread draw nothing: groups of tool calls, their progress, a
  // command's output and a turn's duration. The spinner stays, so the person sees Claude working.
  on("ui.render", { component: "ToolGroup" }, async ($, e, next) => {
    if (await inAgentView($)) return next(e);
    const v = await look($, view);
    if (!filters(e) || e.props.isExpanded || v.selected === null)
      return next(e);
    const { Box } = $.ui.resolve(e);
    return <Box />;
  }).catch(($, e, next) => hookFailed($, "drawing a ToolGroup row", e, next));
  on("ui.render", { component: "ToolProgress" }, async ($, e, next) => {
    if (await inAgentView($)) return next(e);
    const v = await look($, view);
    if (!filters(e) || v.selected === null) return next(e);
    const { Box } = $.ui.resolve(e);
    return <Box />;
  }).catch(($, e, next) =>
    hookFailed($, "drawing a ToolProgress row", e, next),
  );
  on("ui.render", { component: "CommandOutput" }, async ($, e, next) => {
    if (await inAgentView($)) return next(e);
    const v = await look($, view);
    if (!filters(e) || v.selected === null) return next(e);
    const { Box } = $.ui.resolve(e);
    return <Box />;
  }).catch(($, e, next) =>
    hookFailed($, "drawing a CommandOutput row", e, next),
  );
  on("ui.render", { component: "TurnDuration" }, async ($, e, next) => {
    if (await inAgentView($)) return next(e);
    const v = await look($, view);
    if (!filters(e) || e.props.isExpanded === true || v.selected === null)
      return next(e);
    const { Box } = $.ui.resolve(e);
    return <Box />;
  }).catch(($, e, next) =>
    hookFailed($, "drawing a TurnDuration row", e, next),
  );

  // The band says what the main view is filtered to: the thread's title and status, its summary when
  // unfolded, and a button that shows the whole conversation again. Below that, unless the band setting
  // turns them off, it names the threads waiting on the user, with their questions, and the threads they
  // have not read. Main is left out of the unread, since every reply lands there, and so is the thread
  // the main view is filtered to.
  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    noteViewing($, e.props.view?.agentId, (await read($, viewing)).agentId);
    if (e.props.hasSurvey || e.props.view?.agentId !== undefined)
      return next(e);
    const shownIds = await read($, cardsShown);
    const b = await look($, book);
    const v = await look($, view);
    // /threads hid the band, and the view with it is unfiltered.
    if (v.bandHidden === true) return next(e);
    const f = filters(e) ? filterOf(v) : undefined;
    const ft = f === undefined ? undefined : threadOf(b, f.thread);
    const fq =
      f?.question === undefined ? undefined : questionOf(b, f.question);
    // The list shows unless the band is turned off.
    const listed = showsBand;
    const waiting = listed ? waitingOn(b) : [];
    const byThread = new Map<string, Question[]>();
    for (const q of waiting)
      byThread.set(q.thread, [...(byThread.get(q.thread) ?? []), q]);
    const isNew = (t: Thread) =>
      listed && t.status === "open" && t.id !== v.selected && unread(b, t) > 0;
    const fresh = new Set(
      ordered(b)
        .filter(isNew)
        .map((t) => t.id),
    );
    for (const id of fresh) if (!byThread.has(id)) byThread.set(id, []);
    if (!listed && ft === undefined) return next(e);
    const ui = $.ui.resolve(e);
    const { Box, Button, Text } = ui;
    const cols = e.props.bodyColumns;
    // The filter's line: what it shows, then its controls at the far right.
    const colorOf = verbColors(verbsOf(b), b.verbSlots);
    const about = fq !== undefined ? fq.text : (ft?.summary ?? "");
    const head =
      ft === undefined ? undefined : (
        <Box key="band:filter" flexDirection="column">
          <Box flexDirection="row">
            {/* What the view is filtered to stands out inverted, as its id does in the list. */}
            {fq === undefined ? (
              <Text bold inverse>
                {` ${ft.id} `}
              </Text>
            ) : (
              <Text>
                <Text bold inverse>{` ${fq.id} `}</Text>
                <Text dimColor> in </Text>
                <Text bold>{ft.id}</Text>
              </Text>
            )}
            <Text>
              {" "}
              {fit(ft.title, Math.max(8, Math.floor(cols / 3))).trimEnd()}
            </Text>
            {fq === undefined && stateOf(b, ft) !== "" && (
              <Text dimColor> · </Text>
            )}
            {fq === undefined &&
              stateOf(b, ft) !== "" &&
              statusText(
                ui,
                fit(
                  stateOf(b, ft).split("\n")[0],
                  Math.max(8, Math.floor(cols / 3)),
                ).trimEnd(),
                "band:st",
                () => colorOf(statusParts(stateOf(b, ft)).verb),
              )}
            <Box flexGrow={1} minWidth={1} />
            {about !== "" && (
              <Button
                key="band:about"
                plain
                dimColor
                onPress={() =>
                  void track($, view, (w) => ({
                    ...w,
                    bandSummary: !w.bandSummary,
                  }))
                }
              >
                {v.bandSummary ? "▾ about" : "▸ about"}
              </Button>
            )}
            <Text> </Text>
            <Button key="band:all" plain onPress={() => void filterTo($, null)}>
              ✕ show all
            </Button>
          </Box>
          {v.bandSummary && about !== "" && (
            <Box paddingLeft={2}>
              <Text dimColor>{about}</Text>
            </Box>
          )}
        </Box>
      );
    // Filtered, the questions waiting in what the filter shows draw below its line, one line each; a
    // press moves the main view to the question's card, where Claude asked it. Two marks before the id
    // say what its card has drafted, ✓ picks and ✎ a note, in the Send button's color, or in the warning
    // color while the draft was made on a version the question no longer asks; and above the
    // lines Send answers puts the thread's drafted answers in the prompt box, the one way to send what
    // the cards hold.
    const own =
      ft === undefined
        ? []
        : waitingOn(b, ft.id).filter((q) => fq === undefined || q.id === fq.id);
    // Its questions on hold follow, dim, with the reason: open, but waiting on nobody.
    const held =
      ft === undefined
        ? []
        : heldQuestions(b, ft.id).filter(
            (q) => fq === undefined || q.id === fq.id,
          );
    for (const q of own) {
      const rest = (byThread.get(q.thread) ?? []).filter((x) => x !== q);
      if (rest.length > 0 || fresh.has(q.thread)) byThread.set(q.thread, rest);
      else byThread.delete(q.thread);
    }
    const ds = ft === undefined ? {} : await look($, drafts);
    const sending = ft === undefined ? undefined : answerMessage(b, ft.id, ds);
    const n = sending?.answered.length ?? 0;
    const cards =
      own.length === 0 &&
      held.length === 0 &&
      sending === undefined ? undefined : (
        <Box key="band:cards" flexDirection="column">
          {ft !== undefined && sending !== undefined && (
            <Box>
              <Button
                key="band:send"
                variant="primary"
                label={`Send ${n} ${n === 1 ? "answer" : "answers"}`}
                onPress={() => void sendAnswers($, ft.id)}
              />
            </Box>
          )}
          {own.map((q) => {
            const has = draftHas(q, ds[q.id]);
            return (
              <Box key={`band:line:${q.id}`} flexDirection="row">
                <Button
                  key={`band:jump:${q.id}`}
                  plain
                  onPress={() => jumpToCard($, q)}
                >
                  <Text
                    color={isStaleDraft(q, ds[q.id]) ? "warning" : "suggestion"}
                  >
                    {has.picks ? "✓" : " "}
                    {has.note ? "✎" : " "}
                  </Text>{" "}
                  <Text bold inverse={shownIds.includes(q.id)}>
                    {q.id}
                  </Text>{" "}
                  {fit(q.text.split("\n")[0], Math.max(8, cols - 13)).trimEnd()}
                </Button>
              </Box>
            );
          })}
          {held.map((q) => (
            <Box key={`band:held:${q.id}`} flexDirection="row">
              <Button
                key={`band:jump:${q.id}`}
                plain
                onPress={() => jumpToCard($, q)}
              >
                <Text dimColor>
                  {"   "}
                  {q.id} on hold ·{" "}
                  {fit(
                    q.hold?.reason ?? "",
                    Math.max(8, cols - 13 - q.id.length),
                  ).trimEnd()}
                </Text>
              </Button>
            </Box>
          ))}
        </Box>
      );
    const top =
      cards === undefined || head === undefined ? (
        head
      ) : (
        <Box flexDirection="column">
          {head}
          {cards}
        </Box>
      );
    // A rule across the band's top parts it from the transcript, in the color of the prompt box's own
    // rule below it, so the two frame the band; a dim one parts the filter's section from the list.
    const rule = (key: string, isDim: boolean) => (
      <Text
        key={key}
        {...(isDim ? { dimColor: true } : { color: "promptBorder" })}
      >
        {"─".repeat(Math.max(1, cols))}
      </Text>
    );
    if (!listed)
      return (
        <Box flexDirection="column">
          {rule("band:rule", false)}
          {top}
        </Box>
      );
    const folded = v.bandFolded === true;
    // How many questions of a thread wait on the user, as the list counts them.
    const ids = (qs: Question[]) => (qs.length > 0 ? `?${qs.length}` : "");
    // A thread's marks after its id: its count of questions waiting, then a dot when unread.
    const marks = (id: string, qs: Question[]) =>
      [ids(qs), fresh.has(id) ? "●" : ""].filter((x) => x !== "").join(" ");
    const markText = (id: string, qs: Question[]) => [
      qs.length > 0 && (
        <Text key="q" dimColor>
          {" "}
          {ids(qs)}
        </Text>
      ),
      fresh.has(id) && (
        <Text key="new" color="suggestion">
          {" ●"}
        </Text>
      ),
    ];
    const icon =
      waiting.length > 0 ? (
        <Text color="warning">? </Text>
      ) : fresh.size > 0 ? (
        <Text color="suggestion">● </Text>
      ) : (
        <Text dimColor>≡ </Text>
      );
    // The toggle sits at the far right of the band's first row in both layouts, after a gap
    // that takes what the row leaves, so folding and unfolding it reads as one button that stays in
    // place.
    const gap = <Box key="band:gap" flexGrow={1} minWidth={1} />;
    const toggle = (
      <Button
        key="band:fold"
        plain
        dimColor
        onPress={() =>
          void track($, view, (v) => ({ ...v, bandFolded: !folded }))
        }
      >
        {folded ? "▸ list" : "▾ one line"}
      </Button>
    );
    // A thread's name filters the main view to it.
    const open = (id: string, label: string) => (
      <Button key={`band:${id}`} plain onPress={() => void filterTo($, id)}>
        {label}
      </Button>
    );
    const withHead = (rows: RenderElement) =>
      top === undefined ? (
        <Box flexDirection="column">
          {rule("band:rule", false)}
          {rows}
        </Box>
      ) : (
        <Box flexDirection="column">
          {rule("band:rule", false)}
          {top}
          {rule("band:split", true)}
          {rows}
        </Box>
      );

    if (folded) {
      // One line: "? Waiting on you  parser q2 · docs q7 q8 ● · plan ●  +2 more  ▸ list",
      // with as many threads as fit the width.
      const openCount = b.threads.filter((t) => t.status === "open").length;
      const label =
        waiting.length > 0
          ? "Waiting on you "
          : fresh.size > 0
            ? "Unread "
            : `${openCount} open thread${openCount === 1 ? "" : "s"}`;
      const more = (n: number) => `  +${n} more`;
      let width = 2 + label.length + "  ▸ list".length;
      const shown: [string, Question[]][] = [];
      for (const [id, qs] of byThread) {
        const m = marks(id, qs);
        const w =
          (shown.length > 0 ? 3 : 0) + id.length + (m ? 1 + m.length : 0);
        const left = byThread.size - shown.length - 1;
        const reserve = left > 0 ? more(left).length : 0;
        if (shown.length > 0 && width + w + reserve > cols) break;
        shown.push([id, qs]);
        width += w;
      }
      const hidden = byThread.size - shown.length;
      return withHead(
        <Box flexDirection="row">
          {icon}
          <Text dimColor>{label}</Text>
          {shown.map(([id, qs], i) => (
            <Box key={`band:row:${id}`} flexDirection="row">
              {i > 0 && <Text dimColor> · </Text>}
              {open(id, id)}
              {markText(id, qs)}
            </Box>
          ))}
          {hidden > 0 && <Text dimColor>{more(hidden)}</Text>}
          {gap}
          {toggle}
        </Box>,
      );
    }

    // Unfolded, the list of threads, under its stats line and column titles.
    return withHead(
      await listView(
        $,
        cols,
        ui,
        b,
        v,
        await $.clock.now(),
        colorOf,
        filters(e),
        toggle,
      ),
    );
  }).catch(($, e, next) => hookFailed($, "drawing the band", e, next));
};
