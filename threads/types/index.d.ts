// The contract of the threads plugin's state: the session's book of threads, and what the band shows.
// Self-contained, as the engine requires; hooks/model.ts imports these.

// A message, kept once in the book whatever holds it: the user's prompt, or a section of Claude's reply.
export type Message = {
  // Its place in the order of all that happened in the session, which is the order of every history
  // that holds it: a message's or an event's id is the book's `nextEntry` when it came.
  id: number;
  // A relayed message came from elsewhere (another Claude session, a subagent's report, a channel), not
  // from the user, and is in a thread only once Claude filed it there.
  kind: "prompt" | "reply" | "relayed";
  // Where a relayed message came from, in words ("another Claude session").
  source?: string;
  text: string;
  at: number;
  // The transcript row it came from, for scrolling to it.
  uuid?: string;
  // The threads that hold it.
  threads: string[];
  // The threads it was sent or written under: none for a message of the user's that opened with no tag, or
  // one from elsewhere, which are in a thread only once Claude filed them there. In a thread Claude filed
  // it under as well, it shows as from these.
  home: string[];
  // The questions whose subthreads hold it as well as their threads: a section tagged [[q3]], a message
  // answering q3, or one Claude filed under q3.
  sub?: string[];
  // When Claude filed it, after the fact, under a thread that did not hold it: the time by the thread's id.
  filedAt?: Record<string, number>;
  // The files it embeds, as copied when it was recorded: each path a diff-files block names, as written, and
  // each shared:<path> an image, video or audio link of it shows.
  files?: Record<string, FileSnap>;
  // The user has seen it (opened a thread or subthread holding it, or marked its transcript row read),
  // or marked it unread again; absent, they have not.
  read?: boolean;
  // The user started a thread with it from the page: the id the page's outbox gave it, by which the page
  // finds the thread Claude opened for it.
  newThread?: number;
};

// What happened to a thread, which its history shows as an event. "reopened" is the thread tool's,
// "reopened-by-ask" a question's asked in a closed thread; "note" is an event stored in words that
// name none of these, shown as it was written.
export type EventType =
  | "opened"
  | "reopened"
  | "reopened-by-ask"
  | "renamed"
  | "summary"
  | "status"
  | "closed"
  | "asked"
  | "revised"
  | "answered"
  | "retracted"
  | "held"
  | "note";

// An event of a thread's history, its text drawn from its type and detail.
export type ThreadEvent = {
  // As a message's: its place in the order of all that happened.
  id: number;
  kind: "event";
  event: EventType;
  at: number;
  // What the event says beyond its type: the new title, summary or status, the outcome a thread closed
  // with, the question asked or revised, the answer or the reason a question was retracted, or a
  // note's words. A summary event without one was stored with no summary, and draws without it.
  detail?: string;
  // A status event that blocking wrote, its detail naming the blockers after its lead ("Blocked on",
  // "Running" or "Awaiting"). A stored one without it is read by its words, "Blocked on …".
  blocked?: true;
  // The question an asked, revised, answered, retracted or held event is about.
  question?: string;
  // As a message's: the user has seen it, or marked it unread again; absent, they have not.
  read?: boolean;
};

export type Entry = Message | ThreadEvent;

export type Thread = {
  id: string;
  title: string;
  summary: string;
  // One short line: where the thread stands now, as Claude set it. Its changes are news; the summary's are
  // not. Absent while questions of the thread wait on the user, whose status it then is (derivedStatus).
  state?: string;
  status: "open" | "closed";
  outcome?: string;
  createdAt: number;
  updatedAt: number;
  // The user prompt count when the thread was last tagged or changed.
  touchedTurn: number;
  // The user prompt count when Claude last set its status, or set it again unchanged to confirm it;
  // absent in a record that never noted it.
  stateTurn?: number;
  // How many times its status was set or confirmed while it was idle since it was last tagged: each
  // makes it stay quiet for longer before it is idle again. A tag clears it.
  reviews?: number;
  // The threads, questions and background tasks it waits on, as ids (`parser`, `q12`, a task's id):
  // while any of them is open or running, its status is derived from them (derivedStatus). Cleared once
  // the last of them closes, is settled or ends.
  blockedBy?: string[];
  // What unblocked it (its last blocker closing, being settled or ending), until Claude next changes or
  // tags it.
  unblocked?: string;
  // When it was unblocked, and whether a tool result reminded Claude since that it has no status of
  // Claude's: both go with unblocked.
  unblockedAt?: number;
  unblockReminded?: true;
  // The latest compaction's `before` when Claude last recalled the thread: it was caught up since.
  recalled?: number;
  // Opened by a tag, not by the thread tool, so it still needs a title.
  isUntitled?: true;
  // What happened to the thread. Its history is these and the messages it holds, in the order of their
  // ids.
  events: ThreadEvent[];
};

// One choice of a question: its label, what it means, and a Markdown preview shown while it is picked.
export type QuestionOption = {
  label: string;
  description?: string;
  preview?: string;
  // The option Claude recommends: at most one of a choice's, any of a checklist's.
  recommended?: true;
};

export type Question = {
  id: string;
  thread: string;
  text: string;
  context?: string;
  options?: QuestionOption[];
  multiSelect?: true;
  status: "open" | "answered" | "retracted";
  askedAt: number;
  // The transcript row of the call that asked it, or of its latest revision: the tool call's id, which the
  // row draws under.
  askedIn?: string;
  // What the user last sent as the answer: its words, and, in a record that has them, the picks and note
  // it was made of on the card.
  sent?: {
    text: string;
    at: number;
    picks?: string[];
    note?: string;
    notes?: Record<string, string>;
  };
  // The answer sent from the browser is queued and has not reached Claude yet: set when the plugin
  // takes the message from the outbox, cleared when its prompt row arrives. Claude cannot revise the
  // question meanwhile. Absent, no answer is on its way from the browser.
  onItsWay?: true;
  resolution?: string;
  // The options Claude named as picked when it settled the answer, by label, in the options' order;
  // absent, the page reads them from the sent record or from the answer's words.
  picks?: string[];
  settledAt?: number;
  // Put on hold by Claude, with the reason: it is not expected to be answered yet, so it waits on nobody
  // and leaves the thread's status to Claude. It stays open; the user can still answer it, and asking it
  // again (a revision) lifts the hold. Absent, it is not on hold.
  hold?: { reason: string; at: number };
  // How many times Claude revised it in place, after the user asked about it; absent, never.
  revision?: number;
  // When its latest revision was made, and the one line Claude gave on what that revision changed.
  revisedAt?: number;
  changed?: string;
  // The versions its revisions replaced, oldest first, so versions[0] is v1; absent in a record that kept
  // none.
  versions?: QuestionVersion[];
  // The files the diff-files blocks of its context and previews name, as copied when this version was
  // asked, by the path as written.
  files?: Record<string, FileSnap>;
};

// What became of a file a diff-files block names (old: and new: paths, relative to the session's
// directory), copied by the hooks when the message or question holding the block was recorded: its copy,
// by the sha256 of its bytes, which the local server serves; or why there is none.
export type FileSnap =
  | { sha: string; size: number }
  | { missing: true }
  | { large: number }
  | { binary: true }
  | { error: string }
  // A path on disk the message names (local:<path>, as written): not copied, but granted to the page, which
  // opens the live file or folder at its real path, at the line when one was written.
  | { local: string; dir: boolean; line?: number };

// A version of a question that a revision replaced: what it asked, when it was asked, and what it changed
// from the version before it.
export type QuestionVersion = {
  text: string;
  context?: string;
  options?: QuestionOption[];
  multiSelect?: true;
  at: number;
  changed?: string;
  files?: Record<string, FileSnap>;
  // How this version was settled, when a revision with reopen asked the question again after it.
  settled?: QuestionSettled;
};

// What a settled version of a question came to: answered or retracted, the answer or the reason, the
// options Claude named as picked, what the user sent, and when it was settled.
export type QuestionSettled = {
  status: "answered" | "retracted";
  resolution?: string;
  picks?: string[];
  sent?: Question["sent"];
  at?: number;
};

// The user's answer to a question while they compose it on its card: the options picked and a note,
// which is the whole answer when nothing is picked; none marks a checklist sent with nothing checked.
// notes: the notes the user wrote on single options, by the option's label, picked or not.
// inPrompt: the user started the answer in the prompt box from the main view, so it goes from there.
// filled: Send answers put the whole answer in the prompt box, so Enter there sends the line as it reads.
// revision: the question's revision when the user last changed the draft; absent, its first.
export type Draft = {
  picks: string[];
  note: string;
  notes?: Record<string, string>;
  none?: true;
  inPrompt?: true;
  filled?: true;
  revision?: number;
};

// A piece of text with the transcript row it came from.
export type Piece = { text: string; uuid?: string; at: number };

// The turn in progress: its prompt, the threads its replies are filed under now, the threads it touched,
// and the reply text that came before any tag line.
export type Turn = {
  n: number;
  active: string[];
  touched: string[];
  // `told` once a tool result has hinted that it has no tag line; `narration` for an update to the user
  // that came as narration (a thinking block the terminal shows as Claude's message), which has none.
  untagged: (Piece & { told?: true; narration?: true })[];
  // The threads this turn's reply text was tagged with, or went on under; absent, none yet.
  replied?: string[];
  prompt?: Piece;
  // Messages the user typed while a turn ran, by their text and the turn's number, until their row
  // joins the turn; past the turn after it, a message that never joined is let go.
  typed?: { text: string; turn: number }[];
  // The user's messages of the turn, by id, which Claude may file under other threads too.
  loose?: number[];
  // The turn's ends the stop check refused since Claude's last tool call: at QUIET_STOPS, the turn ends.
  quietStops?: number;
};

export type BackgroundTask = {
  id: string;
  // What its tool call said it does (the call's description, or the workflow's name).
  description: string;
  // How it ended (`completed`, `failed`, `killed`, `fired`, `deleted`, `stopped`, or `ended` when it was
  // found gone), once it has.
  ended?: string;
  // What it is: `command` (a background command), `monitor`, `workflow`, `subagent`, `cron` (a cron job)
  // or `wakeup`; another word the engine's list of work in flight gave; absent when not known.
  kind?: string;
  // When it was first seen running, and when it was seen ended, in epoch ms.
  startedAt?: number;
  endedAt?: number;
  // The file its output goes to, as its tool's result gave it.
  output?: string;
  // A subagent's: the root cause analyses of the rootcause plugin it started, by id, oldest first.
  analyses?: string[];
  // A subagent's that another subagent started: that subagent's id, as the engine's list of agents gives it.
  parent?: string;
  // A scheduled job's: a cron job by the id CronCreate gives, or the session's pending wakeup
  // (ScheduleWakeup), by the id `wakeup`. Its prompt is the text it submits when it fires; a recurring
  // one goes on after each firing.
  scheduled?: { prompt: string; recurring: boolean };
};

export type Book = {
  threads: Thread[];
  // Every message any thread holds, each once, in the order of their ids.
  messages: Message[];
  // The id the next message or event takes.
  nextEntry: number;
  questions: Question[];
  nextQuestion: number;
  turn: Turn;
  // The user prompt count when a thread last closed or a question was last settled: the events that can
  // finish other work, after which a quiet thread may be done.
  finishedTurn?: number;
  // Each status verb in use and its palette slot, by the lowercased verb. A verb keeps its slot while
  // any thread's status starts with it; once none does, it is dropped and may get another on return.
  verbSlots?: Record<string, number>;
  // Set once the book's closed threads were marked read on loading; see closedRead in model.ts.
  closedRead?: true;
  // The latest compaction: the id the next entry took when it came, and the messages from before it that
  // the compacted conversation kept. Absent, the session was never compacted.
  compacted?: { before: number; kept: number[] };
  // The main conversation's background work that a thread can be blocked on: background commands,
  // monitors, workflows and subagents, by the id their tool's result gives. Those still running, those an
  // open thread names, and the latest that ended (ENDED_TASKS_KEPT in hooks/model.ts).
  tasks?: BackgroundTask[];
  // The latest messages that came from elsewhere, not filed under any thread yet, each with the entry id
  // it took when it came: filed, it goes into each thread's history at that place.
  relayed?: {
    id: number;
    text: string;
    at: number;
    uuid?: string;
    source: string;
  }[];
  // The latest messages of the user's that opened with no tag and that no thread holds yet, each with the
  // entry id it took when it came: filed, it goes into each thread's history at that place.
  unfiled?: {
    id: number;
    text: string;
    at: number;
    uuid?: string;
    // As a message's newThread: the outbox id of a message the user started a thread with.
    newThread?: number;
  }[];
};

// A column the thread list can be sorted by.
export type SortKey = "waiting" | "id" | "title" | "status" | "age";

// What the main view is filtered to, and how the band is drawn.
export type View = {
  // The thread the main view is filtered to; null, the main view shows the whole conversation.
  selected: string | null;
  showClosed: boolean;
  // A closed thread the user filtered to while it was unread: its row stays above the closed fold
  // until the filter leaves it.
  keptUp?: string;
  // The band draws one line instead of a list.
  bandFolded?: boolean;
  // /threads hid the band; a filter shows it again.
  bandHidden?: boolean;
  // The band shows the filtered thread's whole summary, not its first line.
  bandSummary?: boolean;
  // The first entry the filter showed that was unread when the user filtered to it, by its id, where a
  // divider marks the boundary in the main view.
  unreadFrom?: number;
  // The question whose subthread the main view is filtered to, within the selected thread.
  question?: string;
  // The threads whose subthreads the list shows, and those showing their settled ones too.
  expanded?: string[];
  settledShown?: string[];
  // The column the list is sorted by, and whether descending; absent, the order threads were opened in.
  sort?: { by: SortKey; desc: boolean };
};

// What the book said of the latest compaction when this process started: the entries from before it
// that the compaction did not keep are not rows of the main view this process draws.
export type Boot = { isSet?: true; before: number; kept: number[] };

// A message the outbox follower submitted, kept until the row that brings it in comes: its outbox id,
// its text, the time the person sent it, and its outbox id again when the person started a new thread
// with it.
export type SubmittedText = {
  id: number;
  text: string;
  sent?: number;
  newThread?: number;
};

// What every transcript row draws from besides its own messages, kept apart from the book: a row's
// drawing reads its state whole on every draw, and the book is large. The threads' ids in the book's
// order, the thread of each question, and, when this process draws no rows for some entries from before
// a compaction, the first message it draws, above which the Earlier block goes.
export type RowIndex = {
  threads: string[];
  questions: { id: string; thread: string }[];
  top?: number;
};

declare module "claude-code" {
  interface PluginState {
    threads: {
      // The book, whole; or a head that names its pieces in bookParts (`{ bank, parts }`).
      book: Shaped<Book>;
      // A large book's JSON text in pieces, by `bank:index`; a piece no head names is blank.
      bookParts: StateFamily<string>;
      view: Shaped<View>;
      boot: Shaped<Boot>;
      drafts: Shaped<Record<string, Draft>>;
      // The outbox messages this session submitted and has not acked, by entry id, and each submitted
      // message whose row has not come yet (a record without `texts` holds none).
      submitted: Shaped<{
        session: string;
        ids: number[];
        texts?: SubmittedText[];
      }>;
      // Counts the list's age ticks; its value means nothing.
      tick: Shaped<number>;
      // The questions whose rows the filtered main view has on screen, by id.
      cardsShown: Shaped<string[]>;
      // The subagent whose transcript the main view shows; none while it shows the main conversation.
      viewing: Shaped<{ agentId?: string }>;
      // What each transcript row draws from: the index, and by row uuid the book's messages from it.
      rowIndex: Shaped<RowIndex>;
      rows: StateFamily<Shaped<Message[]>>;
      // Each question, by its id, for the row of the call that asked it.
      questions: StateFamily<Shaped<Question | null>>;
    };
  }
}
