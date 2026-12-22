import type {
  BackgroundTask,
  Book,
  Draft,
  Entry,
  EventType,
  FileSnap,
  Message,
  Question,
  QuestionOption,
  QuestionSettled,
  QuestionVersion,
  RowIndex,
  Piece,
  SortKey,
  Thread,
  ThreadEvent,
  Turn,
} from "../types";
import { claimSlots, statusParts } from "./color";

export type {
  BackgroundTask,
  Book,
  Draft,
  Entry,
  EventType,
  FileSnap,
  Message,
  Question,
  Piece,
  QuestionOption,
  QuestionSettled,
  QuestionVersion,
  Thread,
  ThreadEvent,
  Turn,
} from "../types";

// The threads of one session, as plain data, and every change to them as a pure function of the book and
// the time. The hooks module holds the book in `$.state` and calls these; the tests call them directly.

// The thread that a stored book may hold for the session as a whole: it holds the messages that book
// kept waiting, and is otherwise an ordinary thread.
const MAIN = "main";
// An open thread that nobody has touched for this many prompts is named idle in the
// context each prompt carries, and an open question on such a thread is called stale, so that the
// session closes or retracts what is done (see idleFor and isStale).
const STALE_PROMPTS = 3;
// How many of the latest messages from elsewhere, and of the user's messages that no thread holds, the
// book keeps for Claude to file.
const RELAYED_KEPT = 300;
// Each review of an idle thread (its status set while it is idle) doubles how long it then stays quiet,
// up to MAX_QUIET_PROMPTS; a tag starts it over. One prompt's context names at most IDLE_SHOWN idle
// threads, those quiet longest first, so that the line stays one Claude acts on.
const MAX_QUIET_PROMPTS = 48;
const IDLE_SHOWN = 5;
// Each idle thread the line names shows the first line of its summary, cut to this many characters.
const IDLE_SUMMARY = 300;
// One event's text, and one thread's history, are kept to these, so a long session's state stays small.
const MAX_ENTRY = 20_000;
// A message's text (the user's, a section of Claude's reply, a message from elsewhere) is kept whole up to
// this, far above any report a subagent writes, for filing by quote and recall read it: only a pasted log
// is cut. The number of messages, not their length, is what keeps the state small.
const MAX_MESSAGE = 200_000;
const MAX_ENTRIES = 1000;
// A closed thread keeps its latest entries alone: its outcome and what led to it.
const MAX_CLOSED_ENTRIES = 200;

// A thread's id, as a pattern's source: every pattern below that names a thread builds on it.
const TAG_ID = "[a-z0-9][a-z0-9-]{0,47}";
const ID = new RegExp(`^${TAG_ID}$`);
const TAG = new RegExp(`\\[\\[(${TAG_ID})\\]\\]`, "g");
const TAG_LINE = new RegExp(`^[ \\t]*(?:\\[\\[${TAG_ID}\\]\\][ \\t]*)+$`);
// What a prompt opens with to say what it answers: thread tags and question ids, as `[[parser]] q3: yes`.
const PROMPT_REF = new RegExp(
  `^[ \\t]*(?:\\[\\[(${TAG_ID})\\]\\]|(q\\d+)\\b(?:[ \\t]*\\(v\\d+\\))?)[ \\t]*[:,]?`,
);
// A line answering a question by its id, after any tags: the tags and id, with the version it answers
// when it names one (`q3 (v2):`), the id, and the answer.
const ANSWER = `^([ \\t]*(?:\\[\\[${TAG_ID}\\]\\][ \\t]*)*(q\\d+)(?:[ \\t]*\\(v\\d+\\))?[ \\t]*:)(.*)$`;
// A line holding a note on one option of a question, after any tags: `q3.2: too slow` for q3's second
// option; the id, the option's number, and the note.
const OPTION_NOTE = `^[ \\t]*(?:\\[\\[${TAG_ID}\\]\\][ \\t]*)*(q\\d+)\\.(\\d+)[ \\t]*:(.*)$`;

// The line a card's ✎ button starts in the prompt box for a note: on the question, `q3: `, or on its
// option i (from 0), `q3.2: `.
export const noteKey = (id: string, option?: number) =>
  option === undefined ? id : `${id}.${option + 1}`;

// Whether the prompt box holds a line for a question's note, or for one of its option's.
export const holdsNoteLine = (text: string, id: string, option?: number) =>
  option === undefined
    ? [...text.matchAll(new RegExp(ANSWER, "gm"))].some((m) => m[2] === id)
    : [...text.matchAll(new RegExp(OPTION_NOTE, "gm"))].some(
        (m) => m[1] === id && Number(m[2]) === option + 1,
      );

// What a model tool answers. `note` goes to the model alone, after the message: for a routine
// refusal that the user need not see as an error.
export type Outcome = {
  book: Book;
  message: string;
  isError?: true;
  note?: string;
};

// A stored book in other shapes than Book's, which `readBook` reads: each thread holds a copy of
// every message it holds, marked with the threads it came from when filed there by Claude, and events
// have no id.
type StoredMessage = Omit<Message, "id" | "threads" | "home"> & {
  from?: string[] | string;
};
type StoredEvent = Omit<ThreadEvent, "id">;
type StoredEntry =
  | StoredMessage
  | StoredEvent
  // An event kept as its words, naming its question in the words and perhaps on the entry too.
  | {
      kind: "event";
      text: string;
      at: number;
      question?: string;
      read?: boolean;
    };
type StoredThread = Omit<Thread, "events"> & {
  entries: StoredEntry[];
  // When the user last had the thread open: entries before it were seen.
  seenAt?: number;
};
type StoredBook = Omit<
  Book,
  "threads" | "questions" | "turn" | "messages" | "nextEntry"
> & {
  threads: StoredThread[];
  // An option kept as its label alone.
  questions: (Omit<Question, "options"> & {
    options?: (QuestionOption | string)[];
  })[];
  turn: Omit<Turn, "untagged" | "loose" | "typed"> & {
    // A typed message kept as its text alone.
    typed?: (string | { text: string; turn: number })[];
    // Untagged text kept alone, without its row.
    untagged: (Piece | string)[];
    // The turn's messages of the user's as pieces, with the threads each was filed under; one kept
    // with no threads was untagged.
    loose?: (Piece & { in?: string[] })[];
    // Untagged messages kept here until a section was filed.
    waiting?: Piece[];
  };
};

// An event kept in words, by its type and detail: the words of each type, the detail being the rest.
// Words matching none are kept as a note.
const WORDED_EVENTS: [RegExp, EventType][] = [
  [/^Opened\.$/, "opened"],
  [/^Reopened\.$/, "reopened"],
  [/^Reopened by a question asked in it\.$/, "reopened-by-ask"],
  [/^Renamed to “([\s\S]*)”\.$/, "renamed"],
  [/^Renamed to ([\s\S]*)$/, "renamed"],
  [/^Summary updated\.$/, "summary"],
  [/^Summary updated:\n([\s\S]*)$/, "summary"],
  [/^Status: ([\s\S]*)$/, "status"],
  [/^Closed: ([\s\S]*)$/, "closed"],
];
const WORDED_QUESTION_EVENT =
  /^(Asked|Revised|Answered|Retracted) (q\d+): ([\s\S]*)$/;

const typedEvent = (x: {
  text: string;
  at: number;
  question?: string;
  read?: boolean;
}): StoredEvent => {
  const base = {
    kind: "event" as const,
    at: x.at,
    ...(x.read === undefined ? {} : { read: x.read }),
  };
  const q = WORDED_QUESTION_EVENT.exec(x.text);
  if (q !== null)
    return {
      ...base,
      event: q[1].toLowerCase() as EventType,
      question: x.question ?? q[2],
      detail: q[3],
    };
  for (const [pattern, event] of WORDED_EVENTS) {
    const m = pattern.exec(x.text);
    if (m !== null)
      return {
        ...base,
        event,
        ...(m[1] === undefined ? {} : { detail: m[1] }),
      };
  }
  return { ...base, event: "note", detail: x.text };
};

// A thread's copy of an entry, read into one shape: an event typed, a message's `from` a list.
type Copy =
  | StoredEvent
  | (Omit<StoredMessage, "from"> & {
      kind: "prompt" | "reply" | "relayed";
      from?: string[];
    });

const readEntry = (x: StoredEntry, seenAt: number | undefined): Copy => {
  let y: Copy;
  if (x.kind === "event") y = "text" in x ? typedEvent(x) : x;
  else {
    const { from, ...rest } = x;
    y = from === undefined ? rest : { ...rest, from: [from].flat() };
  }
  // A thread's seenAt read every entry before it as seen; each entry keeps its own now.
  if (
    seenAt !== undefined &&
    y.kind !== "prompt" &&
    y.read === undefined &&
    y.at <= seenAt
  )
    y = { ...y, read: true };
  return y;
};

// A message's copies in a book of copies are the same message: the same part of the same row.
const copyKey = (x: { kind: string; uuid?: string; text: string }) =>
  `${x.kind}\n${x.uuid ?? ""}\n${x.text}`;

// The threads of a book that kept a copy of each message per thread, as threads of events and the
// messages kept once: each copy's thread holds the message, and the threads it was sent or written
// under are those holding a copy that names none it came from. Every message and event takes an id
// in the order of their times, ties in the order the threads held them.
const keptOnce = (
  threads: { id: string; entries: Copy[] }[],
): {
  messages: Message[];
  events: Map<string, ThreadEvent[]>;
  next: number;
} => {
  type Item = { at: number; ti: number; ei: number; copy: Copy };
  const items: Item[] = [];
  const groups = new Map<string, { first: Item; holders: [string, Copy][] }>();
  threads.forEach((t, ti) =>
    t.entries.forEach((copy, ei) => {
      const item = { at: copy.at, ti, ei, copy };
      if (copy.kind === "event") {
        items.push(item);
        return;
      }
      const k = copyKey(copy);
      const g = groups.get(k);
      if (g === undefined) {
        groups.set(k, { first: item, holders: [[t.id, copy]] });
        items.push(item);
      } else if (!g.holders.some(([id]) => id === t.id))
        g.holders.push([t.id, copy]);
    }),
  );
  items.sort((a, b) => a.at - b.at || a.ti - b.ti || a.ei - b.ei);
  const messages: Message[] = [];
  const events = new Map<string, ThreadEvent[]>();
  let id = 1;
  for (const item of items) {
    const { copy } = item;
    if (copy.kind === "event") {
      const tid = threads[item.ti].id;
      events.set(tid, [...(events.get(tid) ?? []), { ...copy, id: id++ }]);
      continue;
    }
    const { holders } = groups.get(copyKey(copy))!;
    const home = holders.filter(([, c]) => c.kind !== "event" && !c.from);
    const sub = [
      ...new Set(
        holders.flatMap(([, c]) => (c.kind === "event" ? [] : (c.sub ?? []))),
      ),
    ];
    const reads = holders.map(([, c]) => c.read);
    const read = reads.includes(true)
      ? true
      : reads.includes(false)
        ? false
        : undefined;
    const { from, sub: _, read: __, ...rest } = copy;
    messages.push({
      ...rest,
      id: id++,
      threads: holders.map(([tid]) => tid),
      home:
        home.length > 0 ? home.map(([tid]) => tid) : (from ?? [holders[0][0]]),
      ...(sub.length > 0 ? { sub } : {}),
      ...(read === undefined ? {} : { read }),
    });
  }
  return { messages, events, next: id };
};

// A book in Book's shapes, from any shape the store or the state may hold: a book `--resume` finds
// in the store, or the one in the plugin's state when the plugin's code is updated and loads again.
// One already in Book's shapes comes back as it was.
export const readBook = (book: StoredBook | KeptOnce): Book => {
  const b =
    "messages" in book && Array.isArray(book.messages)
      ? (book as KeptOnce)
      : keptOnceBook(book as StoredBook);
  const { typed, ...turn } = b.turn;
  return closedRead({
    ...b,
    turn: {
      ...turn,
      // A message typed while a turn ran, kept by its text alone, was typed in the turn the book is at.
      ...(typed === undefined
        ? {}
        : {
            typed: typed.map((t) =>
              typeof t === "string" ? { text: t, turn: b.turn.n } : t,
            ),
          }),
    },
  });
};

// A closed thread with unread entries keeps its row above the closed fold. A book without
// `closedRead` marks the closed threads it holds read once, so that they do not all come back
// above the fold together.
const closedRead = (book: Book): Book => {
  const b = bounded(book);
  if (b.closedRead === true) return b;
  const closed = b.threads.filter((t) => t.status === "closed");
  return {
    ...(closed.length > 0
      ? markSeen(
          b,
          closed.map((t) => t.id),
        )
      : b),
    closedRead: true,
  };
};

// A book that keeps each message once, with a typed message perhaps as its text alone.
type KeptOnce = Omit<Book, "turn"> & {
  turn: Omit<Turn, "typed"> & {
    typed?: (string | { text: string; turn: number })[];
  };
};

// A book that keeps a copy of each message per thread, read as one that keeps each message once.
const keptOnceBook = (stored: StoredBook): KeptOnce => {
  // A turn kept with `narrated`, narrations apart from the untagged text: they join it, as narrations.
  const { waiting, loose, narrated, ...turn } =
    stored.turn as StoredBook["turn"] & { narrated?: Piece[] };
  const copies = stored.threads.map(({ seenAt, ...t }) => ({
    id: t.id,
    entries: [
      ...t.entries.map((x) => readEntry(x, seenAt)),
      // Messages kept waiting go under the thread for the session as a whole.
      ...(t.id === MAIN
        ? (waiting ?? []).map((w): Copy => ({ kind: "prompt", ...w }))
        : []),
    ],
  }));
  const { messages, events, next } = keptOnce(copies);
  // The turn's messages of the user's, by id: the one with the piece's text and row.
  const looseIds = (loose ?? []).flatMap((p) => {
    const m = messages.find(
      (m) => m.kind === "prompt" && m.text === p.text && m.uuid === p.uuid,
    );
    return m === undefined ? [] : [m.id];
  });
  return {
    ...stored,
    threads: stored.threads.map(({ seenAt: _, entries: __, ...t }) => ({
      ...t,
      events: events.get(t.id) ?? [],
    })),
    messages,
    nextEntry: next,
    questions: stored.questions.map(({ options, ...q }) => ({
      ...q,
      ...(options === undefined
        ? {}
        : {
            options: options.map((o) =>
              typeof o === "string" ? { label: o } : o,
            ),
          }),
      // A book of copies may keep an answer typed at the prompt with no picks, as a card's send of
      // nothing picked: only a checklist sent with none checked is that, with its own words.
      ...(q.sent?.picks?.length === 0 &&
      q.sent.note === undefined &&
      q.sent.notes === undefined &&
      q.sent.text !== "none checked"
        ? { sent: { text: q.sent.text, at: q.sent.at } }
        : {}),
    })),
    turn: {
      ...turn,
      untagged: [
        ...turn.untagged.map((p) =>
          typeof p === "string" ? { text: p, at: 0 } : p,
        ),
        ...(narrated ?? []).map((p) => ({ ...p, narration: true as const })),
      ],
      ...(loose === undefined ? {} : { loose: looseIds }),
    },
  };
};

export const emptyBook = (): Book => ({
  threads: [],
  messages: [],
  nextEntry: 1,
  closedRead: true,
  questions: [],
  nextQuestion: 1,
  turn: { n: 0, active: [], touched: [], untagged: [] },
});

const isId = (id: string) => ID.test(id);

const tagsIn = (text: string): string[] => [
  ...new Set([...text.matchAll(TAG)].map((m) => m[1])),
];

// The threads and questions a prompt opens with, as `[[parser]] yes, go ahead`. A question's id names its thread too, so `q3: yes` is
// filed under q3's thread; an id that names no question is left as text.
export const promptRefs = (
  book: Book,
  text: string,
): { threads: string[]; questions: string[]; subs: string[] } => {
  const threads: string[] = [];
  const questions: string[] = [];
  // Questions a tag names, as `[[q3]] about this`: their subthreads, which the message does not answer.
  const subs: string[] = [];
  let rest = text;
  for (;;) {
    const m = PROMPT_REF.exec(rest);
    if (m === null) break;
    const named = m[1] === undefined ? undefined : questionNamed(book, m[1]);
    if (named !== undefined) {
      subs.push(named.id);
      threads.push(named.thread);
    } else if (m[1] !== undefined) threads.push(m[1]);
    else {
      const q = questionOf(book, m[2]);
      if (q === undefined) break;
      questions.push(q.id);
      threads.push(q.thread);
    }
    rest = rest.slice(m[0].length);
  }
  for (const id of answersIn(book, text)) {
    const q = questionOf(book, id);
    if (q === undefined) continue;
    questions.push(id);
    threads.push(q.thread);
  }
  return {
    threads: [...new Set(threads)],
    questions: [...new Set(questions)],
    subs: [...new Set(subs)],
  };
};

// A question's id names its subthread: `[[q3]]` is q3's thread, within q3's subthread.
const questionNamed = (book: Book, id: string) =>
  /^q\d+$/.test(id) ? questionOf(book, id) : undefined;

// The threads that ids name, each once, with the subthreads of it they name, and whether one names the
// thread itself, not only its subthreads.
const targets = (
  book: Book,
  ids: string[],
): { thread: string; subs: string[]; whole: boolean }[] => {
  const out = new Map<string, { subs: string[]; whole: boolean }>();
  for (const id of ids) {
    const q = questionNamed(book, id);
    const thread = q?.thread ?? id;
    const at = out.get(thread) ?? { subs: [], whole: false };
    if (q === undefined) at.whole = true;
    else if (!at.subs.includes(q.id)) at.subs.push(q.id);
    out.set(thread, at);
  }
  return [...out].map(([thread, x]) => ({ thread, ...x }));
};

// Whether a question's subthread holds an entry: one filed under it, or one of the question's events.
const inSub = (x: Entry, question: string) =>
  x.kind === "event"
    ? x.question === question
    : x.sub?.includes(question) === true;

// Each thread's history, by its id: the messages it holds and its events, in the order of their ids.
// Found once per version of the book, whose values are never changed in place.
const histories = new WeakMap<Book, ReadonlyMap<string, Entry[]>>();
const historyIndex = (book: Book): ReadonlyMap<string, Entry[]> => {
  const found = histories.get(book);
  if (found !== undefined) return found;
  const held = new Map<string, Message[]>();
  for (const m of book.messages)
    for (const id of m.threads) {
      const ms = held.get(id);
      if (ms === undefined) held.set(id, [m]);
      else ms.push(m);
    }
  const index = new Map<string, Entry[]>();
  for (const t of book.threads) {
    const ms = held.get(t.id) ?? [];
    const es = t.events;
    const out: Entry[] = [];
    let i = 0;
    let j = 0;
    while (i < ms.length || j < es.length)
      out.push(
        j >= es.length || (i < ms.length && ms[i].id < es[j].id)
          ? ms[i++]
          : es[j++],
      );
    index.set(t.id, out);
  }
  histories.set(book, index);
  return index;
};

// A thread's history: the messages it holds and its events, in the order they came.
export const historyOf = (book: Book, id: string): Entry[] =>
  historyIndex(book).get(id) ?? [];

// A question's subthread: the entries of its thread that it holds.
export const subEntries = (book: Book, q: Question): Entry[] =>
  historyOf(book, q.thread).filter((x) => inSub(x, q.id));

// How many of a subthread's entries the user has not seen, in its thread, which they share.
export const subUnread = (book: Book, q: Question): number => {
  const t = threadOf(book, q.thread);
  return t === undefined
    ? 0
    : subEntries(book, q).filter((x) => !isRead(book, t, x)).length;
};

// The threads a message shows as from in a thread that holds it: those it was sent or written under,
// when Claude filed it there as well; none where it was sent or written.
export const fromOf = (m: Message, thread: string): string[] | undefined =>
  m.home.includes(thread) ? undefined : m.home;

// A place that holds a message: a thread, or a subthread within it.
export type Holder = { thread: string; question?: string };

// The places that hold a message, in the book's order of threads: each thread holding it, then each
// subthread it is in there. An event has none.
export const holdersOf = (book: Book, x: Entry): Holder[] =>
  x.kind === "event"
    ? []
    : book.threads
        .filter((t) => x.threads.includes(t.id))
        .flatMap((t) => [
          { thread: t.id },
          ...(x.sub ?? [])
            .filter((q) => questionOf(book, q)?.thread === t.id)
            .map((q) => ({ thread: t.id, question: q })),
        ]);

// Where an entry the view holds on is in a history, by its id: that entry, or else the first one after
// it.
export const findIn = (entries: Entry[], id: number | undefined): number => {
  if (id === undefined) return -1;
  const i = entries.findIndex((x) => x.id === id);
  return i >= 0 ? i : entries.findIndex((x) => x.id > id);
};

const withSubs = (x: Message, subs: string[]): Message => {
  const all = [...new Set([...(x.sub ?? []), ...subs])];
  return all.length > 0 ? { ...x, sub: all } : x;
};

const ANSWER_LINE = new RegExp(ANSWER, "gm");

// The questions a message answers line by line, each line opening with its id: `q3: yes`.
export const answersIn = (book: Book, text: string): string[] =>
  [...text.matchAll(ANSWER_LINE)]
    .map((m) => m[2])
    .filter((id) => book.questions.some((q) => q.id === id));

// A message's answer lines with the picks the user drafted on each question's card joined in, so that
// "q3: my note" goes out as "q3: JSON, SQLite (my note)"; and the questions whose drafts it used.
export const joinPicks = (
  book: Book,
  text: string,
  drafts: Record<string, Draft>,
): { text: string; used: string[] } => {
  const used: string[] = [];
  const lines = text.split("\n").map((line) => {
    const m = new RegExp(ANSWER).exec(line);
    if (m === null) return line;
    const q = questionOf(book, m[2]);
    const d = drafts[m[2]];
    if (q?.status !== "open" || d === undefined || used.includes(q.id))
      return line;
    if (
      d.picks.length === 0 &&
      d.none !== true &&
      optionNotes(q, d).length === 0
    )
      return line;
    const answer = answerOf(q, { ...d, note: m[3].trim() });
    if (answer === undefined) return line;
    used.push(q.id);
    return `${m[1]} ${answer}`;
  });
  return { text: lines.join("\n"), used };
};

// The notes of a message that holds nothing but lines the user started with a card's ✎ buttons, by
// question: the note on the question (`q3: …`) and those on its options (`q3.2: …`, by the option's
// label), each line at most once and only for an open question: they go back onto their cards, to send
// with Send answer; undefined when the message holds anything else, which goes to Claude as typed.
export type NoteLines = { note?: string; notes?: Record<string, string> };
export const notesOnly = (
  book: Book,
  text: string,
  drafts: Record<string, Draft>,
): Record<string, NoteLines> | undefined => {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const out: Record<string, NoteLines> = {};
  const seen = new Set<string>();
  for (const line of lines) {
    const a = new RegExp(ANSWER).exec(line);
    const o = a === null ? new RegExp(OPTION_NOTE).exec(line) : null;
    const id = a?.[2] ?? o?.[1];
    if (id === undefined) return undefined;
    const q = questionOf(book, id);
    if (q?.status !== "open" || drafts[id]?.inPrompt !== true) return undefined;
    const key = a !== null ? id : `${id}.${o![2]}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const x = (out[id] ??= {});
    if (a !== null) x.note = a[3].trim();
    else {
      const label = optionsOf(q)[Number(o![2]) - 1]?.label;
      if (label === undefined) return undefined;
      x.notes = { ...x.notes, [label]: o![3].trim() };
    }
  }
  return lines.length === 0 ? undefined : out;
};

// A draft with the notes of a prompt's ✎ lines in place: a note line given replaces the note, and an
// option's line its note, an empty one taking it away.
export const withNoteLines = (d: Draft, lines: NoteLines): Draft => {
  const notes = Object.fromEntries(
    Object.entries({ ...d.notes, ...lines.notes }).filter(
      ([, n]) => n.trim() !== "",
    ),
  );
  const { notes: _, ...rest } = d;
  return {
    ...rest,
    note: lines.note ?? d.note,
    ...(Object.keys(notes).length === 0 ? {} : { notes }),
  };
};

export const optionsOf = (q: Question): QuestionOption[] => q.options ?? [];

// A note as typed, trimmed, with its line breaks and no spaces at the ends of its lines.
const noteText = (text: string) =>
  text
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .join("\n");

// The notes a draft holds on the question's options, in the options' order; a note
// on a label the question no longer offers, or of only white space, is none.
export const optionNotes = (
  q: Question,
  d: Pick<Draft, "notes"> | undefined,
): [string, string][] =>
  optionsOf(q).flatMap((o): [string, string][] => {
    const note = noteText(d?.notes?.[o.label] ?? "");
    return note === "" ? [] : [[o.label, note]];
  });

// A draft's answer: the picks, each with its note as `[note: …]`, then the note in parentheses, then
// the options not picked that have a note; undefined when it says nothing. A note's later lines go on
// lines of their own, indented by two spaces, under the answer's line.
// "Market [note: no frozen food] (by noon); not picked: Corner [note: closed Fridays]".
export const answerOf = (q: Question, d: Draft | undefined) => {
  if (d === undefined) return undefined;
  const labels = new Set(optionsOf(q).map((o) => o.label));
  const notes = new Map(optionNotes(q, d));
  const withNote = (label: string) => {
    const note = notes.get(label);
    return note === undefined ? label : `${label} [note: ${note}]`;
  };
  const picked = d.picks.filter((p) => labels.has(p));
  const picks =
    picked.map(withNote).join(", ") ||
    (q.multiSelect && d.none === true ? "none checked" : "");
  const note = noteText(d.note);
  const head = picks && note ? `${picks} (${note})` : picks || note;
  const others = [...notes.keys()].filter((l) => !picked.includes(l));
  const tail =
    others.length === 0
      ? ""
      : `${q.multiSelect ? "not checked" : "not picked"}: ${others.map(withNote).join(", ")}`;
  const text = head && tail ? `${head}; ${tail}` : head || tail;
  return text === "" ? undefined : text.replace(/\n/g, "\n  ");
};

// A question's version as the user and Claude name it: v1 as first asked, and one more for each
// revision.
export const versionOf = (revision?: number) => `v${(revision ?? 0) + 1}`;

// What a draft records of the question it was made on: its revision, absent for the first.
export const draftedOn = (q: Question) =>
  q.revision === undefined || q.revision === 0 ? {} : { revision: q.revision };

// Whether a draft was made on a version of its question other than the one it asks now.
export const isStaleDraft = (q: Question, d: Draft | undefined) =>
  d !== undefined && (d.revision ?? 0) !== (q.revision ?? 0);

// What a draft holds: picks among the question's options, and a note.
export const draftHas = (q: Question, d: Draft | undefined) => {
  const labels = new Set(optionsOf(q).map((o) => o.label));
  return {
    picks: (d?.picks.some((p) => labels.has(p)) ?? false) || d?.none === true,
    note: (d?.note.trim() ?? "") !== "" || optionNotes(q, d).length > 0,
  };
};

// The message answering a thread's drafted questions: its tag, then a line per answer. A question
// Claude revised names the version its draft answers, `q3 (v2): yes`, so a draft made on an earlier
// one says so.
export const answerMessage = (
  book: Book,
  thread: string,
  drafts: Record<string, Draft>,
): { text: string; answered: Sent[] } | undefined => {
  const lines: string[] = [];
  const answered = openQuestions(book, thread).flatMap((q) => {
    const d = drafts[q.id];
    const text = answerOf(q, d);
    if (text === undefined || d === undefined) return [];
    const labels = new Set(optionsOf(q).map((o) => o.label));
    const note = noteText(d.note);
    const notes = optionNotes(q, d);
    const stamp = q.revision ? ` (${versionOf(d.revision)})` : "";
    lines.push(`${q.id}${stamp}: ${text}`);
    return [
      {
        id: q.id,
        text,
        picks: d.picks.filter((p) => labels.has(p)),
        ...(note === "" ? {} : { note }),
        ...(notes.length === 0 ? {} : { notes: Object.fromEntries(notes) }),
      },
    ];
  });
  if (answered.length === 0) return undefined;
  return {
    text:
      lines.length === 1
        ? `[[${thread}]] ${lines[0]}`
        : `[[${thread}]]\n${lines.join("\n")}`,
    answered,
  };
};

// What the page sends along with a message it built from cards: each answered question's picks and
// notes, by its id.
export type Card = {
  id: string;
  picks: string[];
  note?: string;
  notes?: Record<string, string>;
};

// An answer as sent: from a card with the picks and notes it was made of, or typed at the prompt
// with none.
type Sent = {
  id: string;
  text: string;
  picks?: string[];
  note?: string;
  notes?: Record<string, string>;
};

export const markSent = (book: Book, answered: Sent[], now: number): Book => ({
  ...book,
  questions: book.questions.map((q) => {
    const a = answered.find((a) => a.id === q.id);
    return a
      ? {
          ...q,
          sent: {
            text: a.text,
            at: now,
            ...(a.picks === undefined ? {} : { picks: a.picks }),
            ...(a.note === undefined ? {} : { note: a.note }),
            ...(a.notes === undefined ? {} : { notes: a.notes }),
          },
        }
      : q;
  }),
});

// The options an answer in words names, in the options' order: each label that stands as a whole item
// of the answer as a card writes one (answerOf), at its start or after ", ", and is followed by its end,
// ", ", a note " [note: …]" or " (…)". Longer labels are tried first, so a label that holds a comma
// ("Resize, then crop") is read whole. The answer stops at its "; not checked:" or "; not picked:" tail.
// Words that only contain a label ("Nobody asked for that" holds "No") name none. Case is ignored.
// The page holds a copy (labelsIn in web/index.html); tests/answer-cases.mjs checks both.
export const labelsIn = (text: string, labels: readonly string[]): string[] => {
  const said = text.toLowerCase();
  const tail = /; not (?:checked|picked):/.exec(said);
  const head = tail === null ? said : said.slice(0, tail.index);
  const byLength = [...new Set(labels)]
    .map((l) => [l, l.toLowerCase()] as const)
    .filter(([, l]) => l !== "")
    .sort((a, b) => b[1].length - a[1].length);
  const ends = (at: number) =>
    at === head.length ||
    head.startsWith(", ", at) ||
    head.startsWith(" [note:", at) ||
    head.startsWith(" (", at);
  // Past a bracketed group that opens at `at`: `[…]` or `(…)`, nested ones counted; -1 when it never
  // closes.
  const past = (at: number) => {
    let depth = 0;
    for (let i = at; i < head.length; i++) {
      const c = head[i];
      if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    return -1;
  };
  // The next item's start after `at`: past ", " outside brackets, or -1 when there is none.
  const nextItem = (at: number) => {
    let depth = 0;
    for (let i = at; i < head.length; i++) {
      const c = head[i];
      if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
      else if (depth === 0 && head.startsWith(", ", i)) return i + 2;
    }
    return -1;
  };
  const found = new Set<string>();
  let at = 0;
  while (at >= 0 && at < head.length) {
    const hit = byLength.find(
      ([, l]) => head.startsWith(l, at) && ends(at + l.length),
    );
    if (hit === undefined) {
      at = nextItem(at);
      continue;
    }
    found.add(hit[0]);
    at += hit[1].length;
    // Its notes, each a bracketed group after a space.
    while (head.startsWith(" [", at) || head.startsWith(" (", at)) {
      const end = past(at + 1);
      if (end < 0) return labels.filter((l) => found.has(l));
      at = end;
    }
    at = head.startsWith(", ", at) ? at + 2 : nextItem(at);
  }
  return labels.filter((l) => found.has(l));
};

// How an answered question reads back: the options picked, and the words beside them. The picks Claude
// gave when it settled come first, then those of a sent record that has them, which keeps its note;
// any other shows the options its answer names, and the answer as Claude settled it.
export const answerShape = (
  q: Question,
): {
  picks: string[];
  note?: string;
  notes?: Record<string, string>;
  answer?: string;
} => {
  const sent = q.sent;
  if (sent?.picks !== undefined)
    return {
      picks: q.picks ?? sent.picks,
      ...(sent.note === undefined ? {} : { note: sent.note }),
      ...(sent.notes === undefined ? {} : { notes: sent.notes }),
    };
  return {
    picks:
      q.picks ??
      labelsIn(
        q.resolution ?? "",
        optionsOf(q).map((o) => o.label),
      ),
    ...(q.resolution === undefined ? {} : { answer: q.resolution }),
  };
};

export const threadOf = (book: Book, id: string) =>
  book.threads.find((t) => t.id === id);

// A question by its id, and within a thread when one is given.
export const questionOf = (
  book: Book,
  id: string | undefined,
  thread?: string,
): Question | undefined =>
  book.questions.find(
    (q) => q.id === id && (thread === undefined || q.thread === thread),
  );

// Threads as tags, `[[a]] [[b]]`, to name them in a message.
export const tagList = (ids: readonly string[]) =>
  ids.map((id) => `[[${id}]]`).join(" ");

// A line cut to `n` characters at most, an ellipsis marking a cut.
const clipLine = (text: string, n: number) =>
  text.length > n ? `${text.slice(0, n - 1)}…` : text;

// An event's text, as the history shows it: its type's words and its detail.
export const eventText = (e: ThreadEvent): string => {
  const d = e.detail ?? "";
  switch (e.event) {
    case "opened":
      return "Opened.";
    case "reopened":
      return "Reopened.";
    case "reopened-by-ask":
      return "Reopened by a question asked in it.";
    case "renamed":
      return `Renamed to “${d}”.`;
    case "summary":
      return e.detail === undefined
        ? "Summary updated."
        : `Summary updated:\n${d}`;
    case "status":
      return `Status: ${d}`;
    case "closed":
      return `Closed: ${d}`;
    case "asked":
      return `Asked ${e.question}: ${d}`;
    case "revised":
      return `Revised ${e.question}: ${d}`;
    case "answered":
      return `Answered ${e.question}: ${d}`;
    case "retracted":
      return `Retracted ${e.question}: ${d}`;
    case "held":
      return `Put ${e.question} on hold: ${d}`;
    case "note":
      return d;
  }
};

// An entry's text: a message's own, or an event's as drawn.
export const entryText = (x: Entry): string =>
  x.kind === "event" ? eventText(x) : x.text;

// Opening, reopening or renaming a thread is bookkeeping, not news: the list shows it, and what Claude
// says there comes as a reply. So are a summary edit, which says what the thread is, and a status
// change, which the list's status column shows already. A close's outcome is news, and so are a
// question's events and a reopening by a question.
const BOOKKEEPING: ReadonlySet<EventType> = new Set<EventType>([
  "opened",
  "reopened",
  "renamed",
  "summary",
  "status",
]);

// Whether the user has seen an entry; a thread's read status is its entries'. Their own messages are never
// news to them. A reply or an event is read once they marked it so: by opening a thread that holds it, or
// a reply by its mark in the main view, unless they marked it unread since. An event also counts read
// once a reply that came at or after it in the thread is read, so marking the replies read in the main
// view covers the events between them.
export const isRead = (book: Book, t: Thread, x: Entry): boolean => {
  if (x.kind === "prompt") return true;
  if (x.read !== undefined) return x.read;
  if (x.kind === "event" && BOOKKEEPING.has(x.event)) return true;
  return x.kind === "event" && x.at <= latestReadReply(book, t.id);
};

// The time of each thread's latest reply the user has read, found once per version of the book: the
// book's values are never changed in place, so a changed book is another object.
const latestRead = new WeakMap<Book, Map<string, number>>();
const latestReadReply = (book: Book, thread: string): number => {
  let byThread = latestRead.get(book);
  if (byThread === undefined) {
    byThread = new Map();
    latestRead.set(book, byThread);
  }
  let at = byThread.get(thread);
  if (at === undefined) {
    at = -Infinity;
    for (const r of historyOf(book, thread))
      if (r.kind === "reply" && r.read === true && r.at > at) at = r.at;
    byThread.set(thread, at);
  }
  return at;
};

// How many of the thread's entries the user has not seen.
export const unread = (book: Book, t: Thread): number =>
  historyOf(book, t.id).filter((x) => !isRead(book, t, x)).length;

// What the main view shows while it is filtered: one thread, or a question's subthread within it.
export type Filter = { thread: string; question?: string };

// Whether a filter shows a message: its thread holds it, and its subthread too when it names one.
export const holds = (f: Filter, m: Message): boolean =>
  m.threads.includes(f.thread) &&
  (f.question === undefined || m.sub?.includes(f.question) === true);

// The entries a filter shows, in their order: its thread's history, or its question's subthread.
export const filtered = (book: Book, f: Filter): Entry[] => {
  const q = f.question === undefined ? undefined : questionOf(book, f.question);
  return q === undefined ? historyOf(book, f.thread) : subEntries(book, q);
};

// One block of a reply row as the main view draws it filtered: the lines of its parts that the filter
// shows (the text before its first tag line, and each tag line with its section), and the messages they
// were filed as. A part is the message of the row whose text it is, or holds, as a section a block
// continues from the one before: the threads Claude filed it under since count as well as its tags. A
// tag line with nothing under it shows when it names the filter's thread or question. The text is empty
// when the filter shows none of the block; `all` is every message the block's parts were filed as.
export const blockShown = (
  book: Book,
  uuid: string,
  text: string,
  f: Filter,
): { text: string; messages: Message[]; all: Message[] } => {
  const own = book.messages.filter(
    (m) => m.kind === "reply" && m.uuid === uuid,
  );
  const parts: { tags: string[]; lines: string[] }[] = [
    { tags: [], lines: [] },
  ];
  for (const line of text.split("\n"))
    if (TAG_LINE.test(line)) parts.push({ tags: tagsIn(line), lines: [line] });
    else parts[parts.length - 1].lines.push(line);
  const lines: string[] = [];
  const messages: Message[] = [];
  const all: Message[] = [];
  for (const part of parts) {
    const body = clipMessage(
      part.lines
        .filter((l) => !TAG_LINE.test(l))
        .join("\n")
        .trim(),
    );
    if (body === "") {
      if (
        part.tags.includes(f.question ?? f.thread) ||
        (f.question === undefined &&
          part.tags.some((id) => questionNamed(book, id)?.thread === f.thread))
      )
        lines.push(...part.lines);
      continue;
    }
    const m =
      own.find((m) => m.text === body) ??
      own.find((m) => m.text.includes(body));
    if (m !== undefined && !all.includes(m)) all.push(m);
    if (m === undefined || !holds(f, m)) continue;
    lines.push(...part.lines);
    if (!messages.includes(m)) messages.push(m);
  }
  return { text: lines.join("\n").trim(), messages, all };
};

// The first message a filter shows that the user has not seen and that is a row of the main view: where
// the Unread divider goes.
export const firstUnreadOf = (book: Book, f: Filter): Message | undefined => {
  const t = threadOf(book, f.thread);
  if (t === undefined) return undefined;
  return filtered(book, f).find(
    (x): x is Message =>
      x.kind !== "event" && x.uuid !== undefined && !isRead(book, t, x),
  );
};

// The messages a prompt row holds: the user's, one or several queued into one row, or one from elsewhere
// that Claude filed.
export const promptsAt = (book: Book, uuid: string): Message[] =>
  book.messages.filter((m) => m.kind !== "reply" && m.uuid === uuid);

// The entries from before the latest compaction that the main view no longer draws: a process that
// starts on a compacted session draws only the compacted transcript, while the process that compacted
// it still draws every row. `boot` is what the book said of the compaction when this process started.
export type Offscreen = { before: number; kept: readonly number[] };

export const offscreenAt = (book: Book): Offscreen => ({
  before: book.compacted?.before ?? 0,
  kept: book.compacted?.kept ?? [],
});

export const isOffscreen = (o: Offscreen, x: Entry): boolean =>
  x.id < o.before && !o.kept.includes(x.id);

// The first message the main view draws: the row an Earlier block draws above.
export const firstOnscreen = (book: Book, o: Offscreen): Message | undefined =>
  book.messages.find((m) => m.uuid !== undefined && !isOffscreen(o, m));

// The threads holding sections of each transcript row's reply, by the row's uuid, in the book's order,
// each with whether it has read them all.
export const rowThreadsIndex = (
  book: Book,
): ReadonlyMap<string, { id: string; isRead: boolean }[]> => {
  const index = new Map<string, { id: string; isRead: boolean }[]>();
  for (const t of book.threads) {
    const own = new Map<string, boolean>();
    for (const x of historyOf(book, t.id))
      if (x.kind === "reply" && x.uuid !== undefined)
        own.set(x.uuid, (own.get(x.uuid) ?? true) && isRead(book, t, x));
    for (const [uuid, read] of own)
      index.set(uuid, [...(index.get(uuid) ?? []), { id: t.id, isRead: read }]);
  }
  return index;
};

// The threads holding sections of a transcript row's reply; empty when no thread holds one.
export const rowThreads = (
  book: Book,
  uuid: string,
): { id: string; isRead: boolean }[] => rowThreadsIndex(book).get(uuid) ?? [];

// Messages with a change made to those that `is` picks.
const withMessages = (
  book: Book,
  is: (m: Message) => boolean,
  change: (m: Message) => Message,
): Book =>
  book.messages.some(is)
    ? { ...book, messages: book.messages.map((m) => (is(m) ? change(m) : m)) }
    : book;

// The user marked a thread's sections of a transcript row read or unread, from the main view: those
// sections, which every other thread holding them shares.
export const markRow = (
  book: Book,
  uuid: string,
  thread: string,
  read: boolean,
): Book =>
  withMessages(
    book,
    (m) => m.kind === "reply" && m.uuid === uuid && m.threads.includes(thread),
    (m) => ({ ...m, read }),
  );

// The user opened these threads or subthreads: every entry they hold is read, and so each of those
// messages is wherever another thread holds it too. The other parts of the same row they have not seen.
export const markSeen = (book: Book, ids: string[]): Book => {
  // A subthread's id opens only the entries it holds.
  const scope = targets(book, ids);
  const inView = (thread: string, x: Entry) =>
    scope.some(
      (s) =>
        s.thread === thread && (s.whole || s.subs.some((q) => inSub(x, q))),
    );
  const isSeen = (x: Entry) => x.kind !== "prompt" && x.read !== true;
  const b = withMessages(
    book,
    (m) => isSeen(m) && m.threads.some((t) => inView(t, m)),
    (m) => ({ ...m, read: true }),
  );
  return {
    ...b,
    threads: b.threads.map((t) =>
      t.events.some((x) => isSeen(x) && inView(t.id, x))
        ? {
            ...t,
            events: t.events.map((x) =>
              isSeen(x) && inView(t.id, x) ? { ...x, read: true } : x,
            ),
          }
        : t,
    ),
  };
};

// The user saw these entries, by their ids, in the main view filtered to a thread: each is read,
// wherever another thread holds the same message too.
export const markRead = (book: Book, ids: readonly number[]): Book => {
  const seen = new Set(ids);
  const isNew = (x: Entry) => seen.has(x.id) && x.read !== true;
  const b = withMessages(book, isNew, (m) => ({ ...m, read: true }));
  return b.threads.some((t) => t.events.some(isNew))
    ? {
        ...b,
        threads: b.threads.map((t) =>
          t.events.some(isNew)
            ? {
                ...t,
                events: t.events.map((x) =>
                  isNew(x) ? { ...x, read: true } : x,
                ),
              }
            : t,
        ),
      }
    : b;
};

// The open questions that wait on the user: an answer sent from the prompt, a card's or typed, leaves
// nothing for them to do until Claude settles it or revises it, and one on hold is not expected yet.
export const waitingOn = (book: Book, thread?: string) =>
  openQuestions(book, thread).filter(
    (q) => q.sent === undefined && q.hold === undefined,
  );

// The open questions Claude put on hold, with no answer sent.
export const heldQuestions = (book: Book, thread?: string) =>
  openQuestions(book, thread).filter(
    (q) => q.hold !== undefined && q.sent === undefined,
  );

// The user's reply to a question once it has reached Claude. `sent` is set as soon as the browser's
// answer is queued, for the page and the band to show it as sent; what speaks to Claude reads this, so
// that it never quotes a reply that is still on its way and reaches Claude as a prompt of its own.
export const deliveredReply = (q: Question) =>
  q.onItsWay ? undefined : q.sent;

export const openQuestions = (book: Book, thread?: string) =>
  book.questions.filter(
    (q) => q.status === "open" && (thread === undefined || q.thread === thread),
  );

// How many prompts a thread has gone without a tag or a change; none for a thread that is not there.
const idleTurns = (book: Book, t: Thread | undefined) =>
  t === undefined ? 0 : book.turn.n - t.touchedTurn;

// Whether a thread's status names an open question, of any thread, that it waits on.
const namesOpenQuestion = (book: Book, t: Thread) =>
  t.state !== undefined &&
  openQuestions(book).some((q) => new RegExp(`\\b${q.id}\\b`).test(t.state!));

const finishedTurn = (book: Book) => book.finishedTurn ?? -1;

// How many prompts a thread goes without a tag or a change before it is idle: STALE_PROMPTS, doubled for
// each review since its last tag, up to MAX_QUIET_PROMPTS.
const quietFor = (t: Thread) =>
  Math.min(STALE_PROMPTS * 2 ** (t.reviews ?? 0), MAX_QUIET_PROMPTS);

// How many prompts an open thread has gone without a tag or a change, when that makes it
// idle; undefined when it does not. Idleness catches a thread whose work finished elsewhere and that
// nobody closed. A thread that waits on the user (an open question of its own, or one its status names)
// is not such a thread, nor is one blocked on open threads or questions, which is taken up when they are
// done (unblock). Each review stretches the time before the thread is idle again (quietFor),
// so a thread parked for long is looked at now and then, not on every prompt.
export const idleFor = (book: Book, t: Thread): number | undefined => {
  const n = idleTurns(book, t);
  if (t.status !== "open" || n < quietFor(t)) return undefined;
  if (waitingOn(book, t.id).length > 0 || namesOpenQuestion(book, t))
    return undefined;
  if (blockersOf(book, t).length > 0) return undefined;
  return n;
};

// An open question is stale when its thread sat untouched for STALE_PROMPTS prompts after a thread
// closed or a question was settled since its thread was last touched: work moved on, and it may no
// longer matter. A question that only waits, with nothing finished since, is not stale, nor is one on
// hold, which is not expected to be answered yet.
export const isStale = (book: Book, q: Question) => {
  const t = threadOf(book, q.thread);
  return (
    q.status === "open" &&
    q.hold === undefined &&
    t !== undefined &&
    blockersOf(book, t).length === 0 &&
    idleTurns(book, t) >= STALE_PROMPTS &&
    finishedTurn(book) >= t.touchedTurn
  );
};

// A thread's group in the list: the open threads, the blocked ones, and the closed ones.
const rank = (book: Book, t: Thread) =>
  t.status !== "open" ? 2 : blockersOf(book, t).length > 0 ? 1 : 0;

// The open threads, then the blocked ones and the closed ones, each in the order they were
// opened: work on a thread never moves its row, so the list holds still under the person's pointer, and
// a new thread comes last. Blocking, unblocking or closing moves it to its group.
export const ordered = (book: Book): Thread[] =>
  [...book.threads].sort(
    (a, b) => rank(book, a) - rank(book, b) || a.createdAt - b.createdAt,
  );

// The threads sorted by a list column, ascending or descending: open, then blocked, then closed, and
// within each the column's order, ties in the order they were opened. Age ascends from the newest.
export const sortedBy = (
  book: Book,
  sort?: { by: SortKey; desc: boolean },
): Thread[] => {
  const base = ordered(book);
  if (sort === undefined) return base;
  const key = (t: Thread): string | number =>
    sort.by === "waiting"
      ? waitingOn(book, t.id).length
      : sort.by === "id"
        ? t.id
        : sort.by === "title"
          ? t.title.toLowerCase()
          : sort.by === "status"
            ? stateOf(book, t).toLowerCase()
            : -t.updatedAt;
  const cmp = (a: Thread, b: Thread) => {
    const x = key(a);
    const y = key(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };
  return [...base].sort(
    (a, b) =>
      rank(book, a) - rank(book, b) ||
      (sort.desc ? -cmp(a, b) : cmp(a, b)) ||
      a.createdAt - b.createdAt,
  );
};

// A reply's text split at its tag lines: what comes before the first one, and each section after one, with
// the threads its tag line names. The tag lines themselves are dropped.
export const sections = (
  text: string,
): { lead: string; sections: { ids: string[]; text: string }[] } => {
  const lines = text.split("\n");
  const out: { ids: string[]; text: string[] }[] = [];
  const lead: string[] = [];
  for (const line of lines) {
    if (TAG_LINE.test(line)) out.push({ ids: tagsIn(line), text: [] });
    else (out.length > 0 ? out[out.length - 1].text : lead).push(line);
  }
  return {
    lead: lead.join("\n").trim(),
    sections: out.map((s) => ({ ids: s.ids, text: s.text.join("\n").trim() })),
  };
};

const clip = (text: string, max = MAX_ENTRY) =>
  text.length <= max
    ? text
    : `${text.slice(0, max)}\n\n${CLIPPED_LEAD}${text.length - max} more characters in the transcript)`;
const CLIPPED_LEAD = "…(";
const clipMessage = (text: string) => clip(text, MAX_MESSAGE);
// Whether a message's text was cut (clip): the words of its tail cannot be quoted.
const isClipped = (text: string) =>
  text.length > MAX_MESSAGE &&
  /\n\n…\(\d+ more characters in the transcript\)$/.test(text);

const withThread = (
  book: Book,
  id: string,
  change: (t: Thread) => Thread,
): Book => ({
  ...book,
  threads: book.threads.map((t) => (t.id === id ? change(t) : t)),
});

// A thread changed now, and tagged or changed this turn: work on it goes on, so its reviews start over.
const touched = (book: Book, id: string, now: number): Book =>
  withThread(
    book,
    id,
    ({
      reviews: _,
      unblocked: __,
      unblockedAt: ___,
      unblockReminded: ____,
      ...t
    }) => ({
      ...t,
      updatedAt: now,
      touchedTurn: book.turn.n,
    }),
  );

// A message's subthreads set to a list, none when it is empty.
const withSub = (m: Message, sub: string[]): Message => {
  const { sub: _, ...rest } = m;
  return sub.length > 0 ? { ...rest, sub } : rest;
};

// Keeps each of these threads' histories to MAX_ENTRIES, or MAX_CLOSED_ENTRIES once closed, so a long
// session's state stays small: past that a thread lets go of its oldest messages and events, a message
// no thread holds any more goes, and so does a settled question no history shows any more.
const trimmed = (book: Book, ids: string[]): Book => {
  let b = book;
  let isCut = false;
  for (const id of new Set(ids)) {
    const t = threadOf(b, id);
    const limit = t?.status === "closed" ? MAX_CLOSED_ENTRIES : MAX_ENTRIES;
    const h = historyOf(b, id);
    if (h.length <= limit) continue;
    isCut = true;
    const keep = h[h.length - limit].id;
    const left = (m: Message) => m.id < keep && m.threads.includes(id);
    b = withThread(
      withMessages(b, left, (m) => ({
        ...withSub(
          m,
          (m.sub ?? []).filter((q) => questionOf(b, q)?.thread !== id),
        ),
        threads: m.threads.filter((t) => t !== id),
      })),
      id,
      (t) => ({ ...t, events: t.events.filter((e) => e.id >= keep) }),
    );
    b = { ...b, messages: b.messages.filter((m) => m.threads.length > 0) };
  }
  return isCut ? pruned(b) : b;
};

// The book without the settled questions that no event of its thread's history names any more. A
// question kept after its asked event was cut is drawn where it was asked (`askedAt`) among the entries
// left, before them all when it is older. An open question stays whatever its history holds; ids are
// never reused, as `nextQuestion` only grows.
const pruned = (book: Book): Book => {
  const shown = new Set(
    book.threads.flatMap((t) =>
      t.events.flatMap((e) => (e.question === undefined ? [] : [e.question])),
    ),
  );
  const gone = new Set(
    book.questions
      .filter((q) => q.status !== "open" && !shown.has(q.id))
      .map((q) => q.id),
  );
  if (gone.size === 0) return book;
  return withMessages(
    { ...book, questions: book.questions.filter((q) => !gone.has(q.id)) },
    (m) => m.sub?.some((q) => gone.has(q)) === true,
    (m) =>
      withSub(
        m,
        (m.sub ?? []).filter((q) => !gone.has(q)),
      ),
  );
};

// A book kept to its bounds, as `trimmed` keeps each change: a stored book that is past them is
// bounded once when it is read.
const bounded = (book: Book): Book =>
  pruned(
    trimmed(
      book,
      book.threads.map((t) => t.id),
    ),
  );

// An event of a thread as it happens now, its detail kept to MAX_ENTRY.
type NewEvent = Omit<ThreadEvent, "id" | "kind" | "at">;

// Adds events to a thread's history, in order.
const addEvents = (
  book: Book,
  thread: string,
  events: NewEvent[],
  now: number,
): Book => {
  if (events.length === 0) return book;
  const made: ThreadEvent[] = events.map((e, i) => ({
    kind: "event",
    ...e,
    ...(e.detail === undefined ? {} : { detail: clip(e.detail) }),
    at: now,
    id: book.nextEntry + i,
  }));
  return trimmed(
    {
      ...withThread(book, thread, (t) => ({
        ...t,
        events: [...t.events, ...made],
      })),
      nextEntry: book.nextEntry + made.length,
    },
    [thread],
  );
};

// Makes sure each thread exists and is open: a tag naming an unknown thread opens it untitled, and one
// naming a closed thread files under it and leaves it closed (a closing note is tagged with its thread),
// unless `reopen` says the change needs the thread open, as a new question does.
const ensure = (
  book: Book,
  ids: string[],
  now: number,
  reopen = false,
): Book => {
  let b = book;
  for (const { thread: id } of targets(book, ids)) {
    const t = threadOf(b, id);
    if (t === undefined) {
      b = {
        ...b,
        threads: [
          ...b.threads,
          {
            id,
            title: id,
            summary: "",
            status: "open",
            createdAt: now,
            updatedAt: now,
            touchedTurn: b.turn.n,
            isUntitled: true,
            events: [],
          },
        ],
      };
    } else if (t.status === "closed" && reopen) {
      b = withThread(b, id, (t) => ({
        ...t,
        status: "open",
        outcome: undefined,
        updatedAt: now,
      }));
      b = addEvents(b, id, [{ event: "reopened-by-ask" }], now);
    }
  }
  return b;
};

// A new message, before the book gives it an id and threads.
type NewMessage = Omit<Message, "id" | "threads" | "home" | "sub">;

// Files a new message under threads, which it was sent or written under, noting each thread the turn
// touched. An id that names a question files under its thread, in its subthread.
const file = (
  book: Book,
  ids: string[],
  entry: NewMessage,
  now: number,
): Book => {
  const to = targets(book, ids);
  if (to.length === 0) return book;
  const threads = to.map((x) => x.thread);
  let b = ensure(book, threads, now);
  const m = withSubs(
    {
      ...entry,
      text: clipMessage(entry.text),
      id: b.nextEntry,
      threads,
      home: threads,
    },
    to.flatMap((x) => x.subs),
  );
  b = { ...b, messages: [...b.messages, m], nextEntry: b.nextEntry + 1 };
  for (const id of threads) {
    b = touched(b, id, now);
    if (!b.turn.touched.includes(id))
      b = { ...b, turn: { ...b.turn, touched: [...b.turn.touched, id] } };
  }
  return trimmed(b, threads);
};

// A user prompt in the main conversation starts a turn. A prompt that opens with tags is filed
// under its threads at once; an untagged one is kept unfiled, for Claude to file under the threads it
// is about. Claude's replies go where its own tag lines say: the prompt's tags set none of them.
// A turn starts with a prompt row: the person's text, or undefined for a row that is not their
// words (a background task's notification, another session's message), which no thread files.
export const startTurn = (
  book: Book,
  text: string | undefined,
  uuid: string | undefined,
  now: number,
): Book => {
  const said = text?.trim();
  const refs = text === undefined ? undefined : promptRefs(book, text);
  const tagged = refs?.threads ?? [];
  // The subthreads it is filed in: those its tags name, and those of the questions it answers.
  const subs = refs === undefined ? [] : [...refs.subs, ...refs.questions];
  const piece = said === undefined ? undefined : { text: said, uuid, at: now };
  // A message typed while the last turn ran that came too late to join it starts this turn instead.
  // One typed before that never joined, and never will: it is let go.
  const typed = (book.turn.typed ?? []).filter(
    (t) => t.turn === book.turn.n && t.text !== said,
  );
  let b: Book = {
    ...book,
    turn: {
      n: book.turn.n + 1,
      active: [],
      touched: [],
      untagged: [],
      prompt: piece,
      typed: typed.length > 0 ? typed : undefined,
    },
  };
  if (piece !== undefined && piece.text !== "") {
    const id = b.nextEntry;
    b =
      tagged.length > 0
        ? file(b, [...tagged, ...subs], { kind: "prompt", ...piece }, now)
        : keepUnfiled(b, piece);
    b = { ...b, turn: { ...b.turn, loose: [id] } };
  }
  // A message that answers a question by its id leaves it waiting on Claude, not the user. It is marked
  // with its words alone, so the question reads back as Claude settled it.
  if (refs !== undefined && said !== undefined) {
    // The row of an answer the browser queued has come: it is no longer on its way.
    b = clearOnItsWay(b, refs.questions);
    const words = said.replace(/\s+/g, " ");
    const reply = clipLine(words, 200);
    b = markSent(
      b,
      refs.questions
        .filter((id) => questionOf(b, id)?.sent === undefined)
        .map((id) => ({ id, text: reply })),
      now,
    );
  }
  return b;
};

// A message of the user's that opens with no tag: kept, with the entry id it takes now, for Claude to file
// under the threads it is about. The latest RELAYED_KEPT.
const keepUnfiled = (book: Book, piece: Piece): Book => {
  const m = {
    id: book.nextEntry,
    text: clipMessage(piece.text),
    at: piece.at,
    ...(piece.uuid === undefined ? {} : { uuid: piece.uuid }),
  };
  return {
    ...book,
    nextEntry: book.nextEntry + 1,
    unfiled: [...(book.unfiled ?? []), m].slice(-RELAYED_KEPT),
  };
};

// The user's message of a transcript row, kept unfiled or filed, was one they started a thread with from
// the page: it keeps the outbox id the page knows it by.
export const markNewThread = (
  book: Book,
  uuid: string,
  outboxId: number,
): Book => ({
  ...book,
  ...(book.unfiled === undefined
    ? {}
    : {
        unfiled: book.unfiled.map((m) =>
          m.uuid === uuid ? { ...m, newThread: outboxId } : m,
        ),
      }),
  messages: book.messages.map((m) =>
    m.kind === "prompt" && m.uuid === uuid ? { ...m, newThread: outboxId } : m,
  ),
});

// A message that came from elsewhere (another Claude session, a subagent's report, a channel): kept, with
// the entry id it takes now, for Claude to file under the threads it is about. The latest RELAYED_KEPT.
export const noteRelayed = (
  book: Book,
  text: string,
  uuid: string | undefined,
  now: number,
  source: string,
): Book => {
  const said = text.trim();
  if (said === "") return book;
  const r = {
    id: book.nextEntry,
    text: clipMessage(said),
    at: now,
    ...(uuid === undefined ? {} : { uuid }),
    source,
  };
  return {
    ...book,
    nextEntry: book.nextEntry + 1,
    relayed: [...(book.relayed ?? []), r].slice(-RELAYED_KEPT),
  };
};

// What a message from elsewhere carries in its context: whose it is, and to file it where it belongs when
// it passes on the user's decision or request. Findings alone (a subagent's report) are not filed: the
// thread holds Claude's reply about them, and the report stays on its task's page.
export const relayedNote = (source: string) =>
  `This message came from ${source}, not from the user. If it passes on a decision or request of the user's that a thread needs, file it under that thread with mcp__threads__file and quote: words from it, so the thread's history and recall hold it, marked as from ${source}. Do not file it only for its findings: write what a thread needs from them in your own reply under that thread.`;

// At most this many of the things Claude did after a held message was sent are named in its note.
const HELD_SHOWN = 10;

// What a thread's event says Claude did, in a few words; undefined for one that changes nothing the
// user's message could have counted on (a status, a summary, a title, a note).
const didWhat = (t: Thread, x: ThreadEvent): string | undefined => {
  switch (x.event) {
    case "opened":
      return `opened [[${t.id}]]`;
    case "reopened":
    case "reopened-by-ask":
      return `reopened [[${t.id}]]`;
    case "closed":
      return `closed [[${t.id}]]`;
    case "asked":
      return `asked ${x.question} in [[${t.id}]]`;
    case "revised":
      return `revised ${x.question}`;
    case "answered":
      return `settled ${x.question} with an answer`;
    case "retracted":
      return `retracted ${x.question}`;
    case "held":
      return `put ${x.question} on hold`;
    default:
      return undefined;
  }
};

// A time as a held message's note gives it, in UTC to the second.
const heldTime = (at: number) =>
  `${new Date(at).toISOString().slice(0, 19).replace("T", " ")} UTC`;

// How long a message waited, in seconds, or minutes and seconds.
const waited = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 120 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

// The latest HELD_SHOWN of things Claude did, saying how many came before them.
const latest = (did: string[]) => {
  const cut = did.length - HELD_SHOWN;
  return [
    ...(cut > 0 ? [`${cut} earlier ${cut === 1 ? "thing" : "things"}`] : []),
    ...did.slice(-HELD_SHOWN),
  ];
};

// What a message from the page carries in its context when it reached Claude after things Claude did
// since the user sent it (it waited for a turn to end): when it was sent and when it came, to the second;
// the last reply the user could have read when they sent it, and what Claude did between that reply and
// the send, such as asking the question the message answers; and what Claude did after, each list the
// latest HELD_SHOWN. Undefined when Claude did nothing after: the message is not stale.
export const heldNote = (
  book: Book,
  sent: number,
  now: number,
): string | undefined => {
  const acts = book.threads
    .flatMap((t) =>
      t.events.flatMap((x) => {
        const what = didWhat(t, x);
        return what === undefined ? [] : [{ id: x.id, at: x.at, what }];
      }),
    )
    .sort((a, b) => a.id - b.id);
  const did = acts.filter((x) => x.at > sent).map((x) => x.what);
  const replies = book.messages.filter((m) => m.kind === "reply");
  const wrote = [
    ...new Set(replies.filter((m) => m.at > sent).flatMap((m) => m.home)),
  ];
  if (did.length === 0 && wrote.length === 0) return undefined;
  const seen = replies.filter((m) => m.at <= sent).at(-1);
  const since = acts
    .filter((x) => x.at <= sent && (seen === undefined || x.at > seen.at))
    .map((x) => x.what);
  const after = [
    ...latest(did),
    ...(wrote.length > 0
      ? [`wrote replies in ${wrote.map((id) => `[[${id}]]`).join(", ")}`]
      : []),
  ];
  return [
    `The user sent this message from the page at ${heldTime(sent)}, and it reached you at ${heldTime(now)}, ${waited(now - sent)} later: it answers what they had seen by then, not what you did after.`,
    ...(seen === undefined
      ? []
      : [
          `The last reply of yours they could have read begins "${clipLine(seen.text.trim().split("\n", 1)[0], 80)}" (${heldTime(seen.at)}).`,
        ]),
    ...(since.length === 0
      ? []
      : [
          `${seen === undefined ? "Before" : "After that reply and before"} they sent it, you: ${latest(since).join("; ")}.`,
        ]),
    `After they sent it, you: ${after.join("; ")}.`,
  ].join(" ");
};

// A message from the browser that the plugin holds until Claude can take it: the open questions it
// answers count as answered and on their way, so that Claude does not revise them meanwhile. Their
// answers are marked sent as a row that starts a turn would mark them, with the picks and notes of the
// cards the page built them from, when it sent those along.
export const noteQueued = (
  book: Book,
  text: string,
  now: number,
  cards: readonly Card[] = [],
): Book => {
  const ids = promptRefs(book, text).questions.filter(
    (id) => questionOf(book, id)?.status === "open",
  );
  if (ids.length === 0) return book;
  const reply = clipLine(text.trim().replace(/\s+/g, " "), 200);
  const b = markSent(
    book,
    ids
      .filter((id) => questionOf(book, id)?.sent === undefined)
      .map((id) => {
        const card = cards.find((c) => c.id === id);
        return card === undefined
          ? { id, text: reply }
          : { ...card, text: reply };
      }),
    now,
  );
  return {
    ...b,
    questions: b.questions.map((q) =>
      ids.includes(q.id) ? { ...q, onItsWay: true } : q,
    ),
  };
};

// A message from the browser that the person discarded before it reached Claude: the questions it
// answered are no longer answered, and their answer is not on its way. A question whose sent answer is
// another message's keeps it.
export const unqueue = (book: Book, text: string): Book => {
  const ids = promptRefs(book, text).questions;
  const reply = clipLine(text.trim().replace(/\s+/g, " "), 200);
  return book.questions.some((q) => q.onItsWay && ids.includes(q.id))
    ? {
        ...book,
        questions: book.questions.map((q) => {
          if (!q.onItsWay || !ids.includes(q.id)) return q;
          const { onItsWay: _, sent, ...rest } = q;
          return sent === undefined || sent.text === reply
            ? rest
            : { ...rest, sent };
        }),
      }
    : book;
};

// The questions whose queued answer reached Claude, or was given up.
export const clearOnItsWay = (book: Book, ids: readonly string[]): Book =>
  book.questions.some((q) => q.onItsWay && ids.includes(q.id))
    ? {
        ...book,
        questions: book.questions.map((q) => {
          if (!q.onItsWay || !ids.includes(q.id)) return q;
          const { onItsWay: _, ...rest } = q;
          return rest;
        }),
      }
    : book;

// A message the user typed while a turn runs, as `prompt.submit` sees it, kept until its row joins.
export const noteTyped = (book: Book, text: string): Book =>
  text.trim() === ""
    ? book
    : {
        ...book,
        turn: {
          ...book.turn,
          typed: [
            ...(book.turn.typed ?? []),
            { text: text.trim(), turn: book.turn.n },
          ],
        },
      };

// The row of a message that joined the running turn: the engine's rendering of it, which holds the typed
// text. It is filed as a prompt under the threads it opens with, or the turn's own; with neither, it waits
// for the turn's next section. A rendering that holds no noted text is left alone.
export const joinTurn = (
  book: Book,
  rendered: string,
  uuid: string | undefined,
  now: number,
): Book => {
  const typed = book.turn.typed ?? [];
  const at = typed.findIndex((t) => rendered.includes(t.text));
  if (at === -1) return book;
  const { text } = typed[at];
  const left = typed.filter((_, i) => i !== at);
  let b: Book = {
    ...book,
    turn: { ...book.turn, typed: left.length > 0 ? left : undefined },
  };
  const named = promptRefs(b, text);
  // The row of an answer the browser queued has come: it is no longer on its way.
  b = clearOnItsWay(b, named.questions);
  const id = b.nextEntry;
  b =
    named.threads.length > 0
      ? file(
          b,
          [...named.threads, ...named.subs, ...named.questions],
          { kind: "prompt", text, uuid, at: now },
          now,
        )
      : keepUnfiled(b, { text, uuid, at: now });
  return { ...b, turn: { ...b.turn, loose: [...(b.turn.loose ?? []), id] } };
};

// The paths the diff-files blocks of a text name, each once, in order: a block is a fence whose info
// string is diff-files, holding an old: and a new: line, each a path relative to the session's directory.
export const diffFilesPaths = (text: string): string[] => {
  const found: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,}|~{3,})\s*diff-files\s*$/.exec(lines[i]);
    if (!open) continue;
    const close = new RegExp(`^\\s*${open[1][0]}{${open[1].length},}\\s*$`);
    for (i++; i < lines.length && !close.test(lines[i]); i++) {
      const m = /^\s*(?:old|new)\s*:\s*(.*?)\s*$/.exec(lines[i]);
      if (m && m[1] !== "" && !found.includes(m[1])) found.push(m[1]);
    }
  }
  return found;
};

// The shared files that a text's image, video and audio links show, each once, in order, as
// `shared:<path>` with the path as written: `![words](shared:<path>)` outside code, as the page draws it.
export const sharedMediaLinks = (text: string): string[] => {
  const found: string[] = [];
  const lines = text.split(/\r?\n/);
  let fence: RegExp | undefined;
  for (const line of lines) {
    if (fence !== undefined) {
      if (fence.test(line)) fence = undefined;
      continue;
    }
    const open = /^\s*(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = new RegExp(`^\\s*${open[1][0]}{${open[1].length},}\\s*$`);
      continue;
    }
    const prose = line.replace(/(`+)[^`]*?\1/g, "");
    for (const m of prose.matchAll(
      /!\[[^\]\n]*\]\(shared:((?:[^()\s]|\([^()\s]*\))*)\)/g,
    )) {
      const link = `shared:${m[1]}`;
      if (m[1] !== "" && !found.includes(link)) found.push(link);
    }
  }
  return found;
};

// What reads as a path on disk: absolute, from the home folder, relative with a slash, or a file name with an
// extension, with an optional :line or :line:column; nothing with spaces, quotes, globs or placeholders.
const LOCAL_PATH =
  /^(?:~?\/|\.{1,2}\/)?(?:[\w.@+-]+\/)*(?:[\w.@+-]+\/?)?(?::\d+(?::\d+)?)?$/;
const looksLikePath = (s: string): boolean =>
  s.length <= 1024 &&
  LOCAL_PATH.test(s) &&
  !/^[a-z][\w+.-]*:/i.test(s) &&
  (/^(?:~\/|\/|\.{1,2}\/)/.test(s) ||
    /\w\/[\w.@+-]/.test(s) ||
    /^[\w@+-][\w.@+-]*\.[A-Za-z][\w]*(?::\d+(?::\d+)?)?$/.test(s));

// The paths on disk a text names, each once, in order, as `local:<path>` with the path as written: an
// inline code span that reads as a path, or a link's address that does, outside fenced code. The hooks ask
// the server which of them are there; the page links those, and the server lets the page reach them.
export const localPaths = (text: string): string[] => {
  const found: string[] = [];
  const add = (s: string) => {
    const link = `local:${s}`;
    if (looksLikePath(s) && !found.includes(link)) found.push(link);
  };
  let fence: RegExp | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (fence !== undefined) {
      if (fence.test(line)) fence = undefined;
      continue;
    }
    const open = /^\s*(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = new RegExp(`^\\s*${open[1][0]}{${open[1].length},}\\s*$`);
      continue;
    }
    for (const m of line.matchAll(/(`+)([^`]+?)\1(?!`)/g)) add(m[2].trim());
    const prose = line.replace(/(`+)[^`]*?\1/g, "");
    for (const m of prose.matchAll(
      /(?<!!)\[[^\]\n]*\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g,
    ))
      add(m[1]);
  }
  return found;
};

// Every file a text embeds, which a message keeps as it was when recorded: the paths its diff-files
// blocks name, then the shared files its media links show, then the paths on disk it names.
export const embeddedFiles = (text: string): string[] => [
  ...diffFilesPaths(text),
  ...sharedMediaLinks(text),
  ...localPaths(text),
];

// The snapshots of the files that the texts embed, or undefined for none.
export const filesOf = (
  texts: (string | undefined)[],
  files: Record<string, FileSnap>,
): Record<string, FileSnap> | undefined => {
  const named = texts.flatMap((t) => (t === undefined ? [] : embeddedFiles(t)));
  const kept = Object.fromEntries(
    Object.entries(files).filter(([path]) => named.includes(path)),
  );
  return Object.keys(kept).length > 0 ? kept : undefined;
};

// Gives each message of the transcript row uuid the snapshots of the files it embeds.
export const attachFiles = (
  book: Book,
  uuid: string,
  files: Record<string, FileSnap>,
): Book => {
  let changed = false;
  const messages = book.messages.map((m) => {
    if (m.uuid !== uuid) return m;
    const own = filesOf([m.text], files);
    if (own === undefined) return m;
    changed = true;
    return { ...m, files: { ...m.files, ...own } };
  });
  return changed ? { ...book, messages } : book;
};

// One block of a reply in the main conversation. Text before its first tag line continues the threads
// of Claude's last tag line this turn; with none yet, it is the turn's untagged text, which the stop
// check asks to have filed. A user's tagged prompt does not count: the topic may have moved.
export const recordReply = (
  book: Book,
  text: string,
  uuid: string | undefined,
  now: number,
): Book => {
  const { lead, sections: parts } = sections(text);
  let b = book;
  const replied = (ids: string[]) => {
    const was = b.turn.replied ?? [];
    const more = ids.filter((id) => !was.includes(id));
    if (more.length > 0)
      b = { ...b, turn: { ...b.turn, replied: [...was, ...more] } };
  };
  if (lead !== "") {
    if (b.turn.active.length > 0) {
      b = file(
        b,
        b.turn.active,
        { kind: "reply", text: lead, uuid, at: now },
        now,
      );
      replied(b.turn.active);
    } else
      b = {
        ...b,
        turn: {
          ...b.turn,
          untagged: [...b.turn.untagged, { text: lead, uuid, at: now }],
        },
      };
  }
  for (const part of parts) {
    if (part.text !== "") {
      b = file(
        b,
        part.ids,
        { kind: "reply", text: part.text, uuid, at: now },
        now,
      );
      replied(part.ids);
    } else b = ensure(b, part.ids, now);
    b = { ...b, turn: { ...b.turn, active: part.ids } };
  }
  return b;
};

// Takes back the reply of a transcript row that was no reply: the text Claude Code writes in place of
// one when a request fails ("Login reached its time limit"). It leaves every thread it was filed under,
// and the turn's untagged text.
export const dropReplyRow = (book: Book, uuid: string): Book => {
  const isRow = (x: { uuid?: string }) => x.uuid === uuid;
  const messages = book.messages.filter(
    (m) => !(m.kind === "reply" && isRow(m)),
  );
  const untagged = book.turn.untagged.filter((u) => !isRow(u));
  return messages.length === book.messages.length &&
    untagged.length === book.turn.untagged.length
    ? book
    : { ...book, messages, turn: { ...book.turn, untagged } };
};

// The refusal of a call that names no thread, or a thread by a malformed id; undefined when it is fine.
const idsRefusal = (book: Book, ids: string[]): Outcome | undefined =>
  ids.length === 0 || ids.some((id) => !isId(id))
    ? {
        book,
        isError: true,
        message:
          "Give one or more thread ids: lowercase letters, digits and hyphens.",
      }
    : undefined;

// The message of an id, as the book holds it now.
// A record without one key; undefined once nothing is left.
const withoutKey = <T>(
  r: Record<string, T>,
  key: string,
): Record<string, T> | undefined => {
  const { [key]: _, ...rest } = r;
  return Object.keys(rest).length > 0 ? rest : undefined;
};

const messageOf = (book: Book, id: number) =>
  book.messages.find((m) => m.id === id);

// Files a message the book holds already under more threads and subthreads, in its place in their
// histories: a thread that holds it takes it into the subthreads named, and one that does not takes it
// too, where it shows as from the threads it was sent or written under. Says where it went, by the
// names given.
const fileAgain = (
  book: Book,
  ids: string[],
  id: number,
  now: number,
): { book: Book; to: string[] } => {
  let b = book;
  const to: string[] = [];
  const is = (m: Message) => m.id === id;
  for (const { thread, subs, whole } of targets(book, ids)) {
    const m = messageOf(b, id);
    if (m === undefined) break;
    const isHeld = m.threads.includes(thread);
    if (isHeld || m.home.includes(thread)) {
      const missing = subs.filter((q) => m.sub?.includes(q) !== true);
      if (!isHeld || missing.length === 0) continue;
      b = withMessages(b, is, (x) => withSubs(x, missing));
      b = touched(b, thread, now);
      to.push(...missing);
      continue;
    }
    b = ensure(b, [thread], now);
    b = withMessages(b, is, (x) =>
      withSubs(
        {
          ...x,
          threads: [...x.threads, thread],
          filedAt: { ...x.filedAt, [thread]: now },
        },
        subs,
      ),
    );
    b = trimmed(touched(b, thread, now), [thread]);
    to.push(...(whole ? [thread] : []), ...subs);
  }
  return { book: b, to };
};

// Files the user's messages of this turn under threads: one no thread holds yet goes into each at its
// place, and one sent under threads shows in the others as from those.
const filePrompts = (book: Book, ids: string[], now: number): Outcome => {
  const loose = (book.turn.loose ?? []).flatMap((id) => {
    const m = messageOf(book, id) ?? unfiledOf(book, id);
    return m === undefined ? [] : [m];
  });
  if (loose.length === 0)
    return { book, message: "This turn has no message of the user's to file." };
  // Messages sent while the turn runs join it: which of them a thread is about is the model's to say.
  if (loose.length > 1)
    return {
      book,
      message: "Filed nothing yet.",
      note: `[threads] mcp__threads__file filed nothing: this turn holds ${loose.length} messages of the user's: ${loose
        .map((p) => `"${clipLine(p.text.replace(/\s+/g, " "), 60)}"`)
        .join(
          ", ",
        )}. File each one the thread is about with quote: words from it (prompts: true with quote, to file only the user's).`,
    };
  let b = book;
  let filed = 0;
  for (const m of loose) {
    // Each thread takes a message once: not where it was sent, nor where it was filed before.
    const out = fileAgain(placed(b, m), ids, m.id, now);
    b = unplaced(out.book);
    if (out.to.length > 0) filed += 1;
  }
  return {
    book: b,
    message:
      filed === 0
        ? "Those threads hold this turn's messages already."
        : `Filed ${filed} of the user's messages under ${tagList(ids)} too.`,
  };
};

const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

// A compaction replaced the conversation with its summary and the messages it kept, whose texts these
// are: the book notes where it came, and which of its messages from before then the compacted
// transcript still holds. Only the latest counts.
export const noteCompaction = (book: Book, kept: readonly string[]): Book => {
  const texts = kept.map(squash).filter((t) => t !== "");
  return {
    ...book,
    compacted: {
      before: book.nextEntry,
      kept: book.messages
        .filter((m) => {
          const words = squash(m.text);
          return words !== "" && texts.some((t) => t.includes(words));
        })
        .map((m) => m.id),
    },
  };
};

// The one message of the user's, or section of Claude's reply, whose text holds the quoted words; or the
// refusal saying why there is not one.
const findQuoted = (
  book: Book,
  quote: string,
  prompts: boolean,
  // To take a message out of threads: only one that a thread holds.
  held = false,
): { entry: Message } | { refusal: string } => {
  const words = squash(quote);
  if (words === "") return { refusal: "Give some words from the message." };
  const matches = [
    ...book.messages,
    // The user's messages that no thread holds yet.
    ...(held ? [] : (book.unfiled ?? [])).map((m) => unfiledOf(book, m.id)!),
  ].filter(
    (m) => (!prompts || m.kind === "prompt") && squash(m.text).includes(words),
  );
  // A message from elsewhere that no thread holds yet: as a message, at the place it came.
  if (matches.length === 0 && !prompts && !held) {
    const from = (book.relayed ?? []).filter((r) =>
      squash(r.text).includes(words),
    );
    if (from.length === 1) {
      const r = from[0];
      return {
        entry: {
          id: r.id,
          kind: "relayed",
          text: r.text,
          at: r.at,
          ...(r.uuid === undefined ? {} : { uuid: r.uuid }),
          source: r.source,
          threads: [],
          home: [],
          read: true,
        },
      };
    }
    if (from.length > 1)
      return {
        refusal: `${from.length} messages from elsewhere hold "${quote}". Quote more of the one you mean.`,
      };
  }
  if (matches.length === 0) {
    // Where else the words could be: this turn's untagged text, as recorded (a narration's words are not
    // the ones Claude wrote), and the tails of messages too long to keep whole.
    const untagged = prompts ? [] : book.turn.untagged;
    const opens =
      untagged.length === 0
        ? ""
        : ` This turn's untagged text, which a quote can name, opens: ${untagged
            .map(
              (p) =>
                `“${clipLine(p.text.replace(/\s+/g, " "), 80)}”${p.narration === true ? " (a narration, in its recorded words, which can differ from what you wrote)" : ""}`,
            )
            .join("; ")}.`;
    const cut = [...book.messages, ...(book.relayed ?? [])].some((m) =>
      isClipped(m.text),
    )
      ? ` A message longer than ${MAX_MESSAGE} characters is kept to its first ${MAX_MESSAGE}: quote from its first part.`
      : "";
    return {
      refusal: prompts
        ? `No message of the user's in any thread holds "${quote}". Quote its words exactly as they were written.${cut}`
        : `No message or reply section in any thread holds "${quote}", nor any of the ${(book.relayed ?? []).length} messages from other sessions and subagents kept for filing. Quote its words exactly as they were written.${opens}${cut}`,
    };
  }
  // Several hold the words when the user sent the same text again: the one this turn holds is meant, else
  // the one no thread holds yet.
  const loose = new Set(book.turn.loose ?? []);
  const unfiled = new Set((book.unfiled ?? []).map((m) => m.id));
  for (const nearer of [
    matches.filter((m) => loose.has(m.id)),
    matches.filter((m) => unfiled.has(m.id)),
  ])
    if (matches.length > 1 && nearer.length === 1) return { entry: nearer[0] };
  if (matches.length > 1)
    return {
      refusal: `${matches.length} messages hold "${quote}". Quote more of the one you mean:\n${matches
        .slice(0, 5)
        .map((x) => {
          const w = x.text.replace(/\s+/g, " ");
          const where =
            x.threads.length > 0 ? `in ${tagList(x.threads)}` : "in no thread";
          return `- ${x.kind === "prompt" ? "the user's" : "yours"} ${where}: ${clipLine(w, 80)}`;
        })
        .join("\n")}`,
    };
  return { entry: matches[0] };
};

// A message of the user's that no thread holds yet, as a message, at the place it came.
const unfiledOf = (book: Book, id: number): Message | undefined => {
  const u = (book.unfiled ?? []).find((m) => m.id === id);
  return u === undefined
    ? undefined
    : { ...u, kind: "prompt", threads: [], home: [] };
};

// A message that no thread holds yet (the user's, or one from elsewhere) goes into the book's messages at
// its place, once a thread takes it.
const placed = (book: Book, entry: Message): Book =>
  messageOf(book, entry.id) !== undefined
    ? book
    : {
        ...book,
        messages: [...book.messages, entry].sort((x, y) => x.id - y.id),
        relayed: (book.relayed ?? []).filter((r) => r.id !== entry.id),
        unfiled: (book.unfiled ?? []).filter((m) => m.id !== entry.id),
      };

const whoOf = (x: Message) =>
  x.kind === "prompt"
    ? "the user's message"
    : x.kind === "relayed"
      ? `the message from ${x.source ?? "elsewhere"}`
      : "that section of your reply";

// Files an earlier message of the user's, or a section of Claude's reply, under more threads: the one
// whose text holds the quoted words. It goes where its time puts it in each thread's history, shown as
// from the threads it was sent or written under, and keeps its read state.
const fileEarlier = (
  book: Book,
  ids: string[],
  quote: string,
  now: number,
  prompts: boolean,
): Outcome => {
  const hit = findQuoted(book, quote, prompts);
  if ("refusal" in hit) return { book, isError: true, message: hit.refusal };
  const { entry } = hit;
  const out = fileAgain(placed(book, entry), ids, entry.id, now);
  if (out.to.length === 0)
    return { book, message: `Those threads hold ${whoOf(entry)} already.` };
  return {
    book: out.book,
    message: `Filed ${whoOf(entry)} under ${tagList(out.to)} too.`,
  };
};

// Takes a message or reply section filed under threads by mistake out of them: the one whose text holds
// the quoted words. It stays where it was sent or written; a question's id takes it out of that subthread.
export const unfile = (
  book: Book,
  ids: string[],
  quote: string,
  now: number,
  prompts = false,
): Outcome => {
  const refused = idsRefusal(book, ids);
  if (refused !== undefined) return refused;
  const hit = findQuoted(book, quote, prompts, true);
  if ("refusal" in hit) return { book, isError: true, message: hit.refusal };
  const { entry } = hit;
  const kept: string[] = [];
  const out: string[] = [];
  let b = book;
  for (const { thread, subs, whole } of targets(book, ids)) {
    const m = messageOf(b, entry.id);
    if (m === undefined || !m.threads.includes(thread)) continue;
    if (whole && m.home.includes(thread)) kept.push(thread);
    const dropWhole = whole && !m.home.includes(thread);
    // Taken out of a thread, it leaves the thread's subthreads too.
    const leaves = (q: string) =>
      dropWhole ? questionOf(b, q)?.thread === thread : subs.includes(q);
    b = withMessages(
      b,
      (x) => x.id === m.id,
      (x) => ({
        ...withSub(
          x,
          (x.sub ?? []).filter((q) => !leaves(q)),
        ),
        threads: dropWhole ? x.threads.filter((t) => t !== thread) : x.threads,
        ...(dropWhole && x.filedAt?.[thread] !== undefined
          ? { filedAt: withoutKey(x.filedAt, thread) }
          : {}),
      }),
    );
    b = withThread(b, thread, (t) => ({ ...t, updatedAt: now }));
    if (dropWhole) out.push(thread);
    out.push(...subs.filter((q) => m.sub?.includes(q)));
  }
  b = unplaced(b);
  const parts = [
    out.length > 0 && `Took ${whoOf(entry)} out of ${tagList(out)}.`,
    kept.length > 0 &&
      `It stays in ${tagList(kept)}, where it was ${entry.kind === "prompt" ? "sent" : "written"}.`,
  ].filter((x): x is string => typeof x === "string");
  return {
    book: b,
    message:
      parts.length > 0
        ? parts.join(" ")
        : `Those threads do not hold ${whoOf(entry)}.`,
  };
};

// The book without the messages that no thread holds any more: a message of the user's goes back to those
// kept unfiled, for Claude to file where it belongs.
const unplaced = (book: Book): Book => {
  const gone = book.messages.filter((m) => m.threads.length === 0);
  if (gone.length === 0) return book;
  const back = gone
    .filter((m) => m.kind === "prompt")
    .map((m) => ({
      id: m.id,
      text: m.text,
      at: m.at,
      ...(m.uuid === undefined ? {} : { uuid: m.uuid }),
      ...(m.newThread === undefined ? {} : { newThread: m.newThread }),
    }));
  return {
    ...book,
    messages: book.messages.filter((m) => m.threads.length > 0),
    ...(back.length > 0
      ? {
          unfiled: [...(book.unfiled ?? []), ...back]
            .sort((x, y) => x.id - y.id)
            .slice(-RELAYED_KEPT),
        }
      : {}),
  };
};

export const fileUntagged = (
  book: Book,
  ids: string[],
  now: number,
  prompts = false,
  quote?: string,
): Outcome => {
  const refused = idsRefusal(book, ids);
  if (refused !== undefined) return refused;
  if (quote !== undefined && !prompts) {
    const hit = findUntagged(book, quote);
    if ("refusal" in hit) return { book, isError: true, message: hit.refusal };
    if (hit.piece !== undefined) return fileBlocks(book, ids, [hit.piece], now);
  }
  if (quote !== undefined) return fileEarlier(book, ids, quote, now, prompts);
  if (prompts) return filePrompts(book, ids, now);
  if (book.turn.untagged.length === 0)
    return { book, message: "This turn has no untagged text to file." };
  return fileBlocks(book, ids, book.turn.untagged, now);
};

// The one block of this turn's untagged text that holds the quoted words, the refusal when several do,
// or neither when none does, for the quote to look among filed messages instead.
const findUntagged = (
  book: Book,
  quote: string,
): { piece?: Piece } | { refusal: string } => {
  const words = squash(quote);
  if (words === "") return {};
  const matches = book.turn.untagged.filter((p) =>
    squash(p.text).includes(words),
  );
  if (matches.length > 1)
    return {
      refusal: `${matches.length} blocks of this turn's untagged text hold "${quote}". Quote more of the one you mean:\n${matches
        .slice(0, 5)
        .map((p) => `- ${clipLine(p.text.replace(/\s+/g, " "), 80)}`)
        .join("\n")}`,
    };
  return { piece: matches[0] };
};

// Files blocks of this turn's untagged text under threads as one reply section, and takes them out of
// the untagged text. Once none is left, the turn's later replies go under these threads too.
const fileBlocks = (
  book: Book,
  ids: string[],
  pieces: Piece[],
  now: number,
): Outcome => {
  let b = file(
    book,
    ids,
    {
      kind: "reply",
      text: pieces.map((p) => p.text).join("\n\n"),
      uuid: pieces.find((p) => p.uuid)?.uuid,
      at: pieces.length === 1 ? pieces[0].at : now,
    },
    now,
  );
  const untagged = book.turn.untagged.filter((p) => !pieces.includes(p));
  b = {
    ...b,
    turn: {
      ...b.turn,
      untagged,
      ...(untagged.length === 0 ? { active: ids } : {}),
    },
  };
  const left =
    untagged.length === 0
      ? ""
      : ` ${untagged.length} more ${untagged.length === 1 ? "block is" : "blocks are"} still untagged.`;
  return { book: b, message: `Filed under ${tagList(ids)}.${left}` };
};

export type ThreadArgs = {
  id: string;
  title?: string;
  summary?: string;
  state?: string;
  close?: string;
  reopen?: boolean;
  // The threads, questions and background tasks it is blocked on; an empty list unblocks it.
  blockedBy?: string[];
};

const isQuestionId = (id: string) => /^q\d+$/.test(id);

export const taskOf = (book: Book, id: string): BackgroundTask | undefined =>
  (book.tasks ?? []).find((x) => x.id === id);

// A subagent whose report came back, in words: by the description it was started with, when the book has it.
export const subagentSource = (book: Book, id: string): string => {
  const said = id === "" ? undefined : taskOf(book, id)?.description?.trim();
  return said ? `the subagent "${said}"` : "a subagent";
};

// The words of a message from elsewhere without the frame Claude Code puts around them: the body its origin
// carries, else what its <cross-session-message> or <agent-message> tags hold, else the text as it came. A
// subagent's report also loses the notice before it (up to "The report follows:") and the indent Claude Code
// gives each of its lines.
export const relayedBody = (origin: object, text: string): string => {
  const given = (origin as { body?: unknown }).body;
  let body =
    typeof given === "string" && given.trim() !== ""
      ? given
      : (/<(cross-session-message|agent-message)\b[^>]*>\n?([\s\S]*?)\n?<\/\1>/.exec(
          text,
        )?.[2] ?? text);
  const notice = /^\[Subagent hand-back\][^\n]*The report follows:\n/.exec(
    body,
  );
  if (notice !== null) {
    const lines = body.slice(notice[0].length).split("\n");
    body = (
      lines.every((l) => l === "" || l.startsWith("  "))
        ? lines.map((l) => l.slice(2))
        : lines
    ).join("\n");
  }
  return body;
};

// Another Claude session, as a blocker: `session:` and the name it goes by, as ListAgents prints it.
export const SESSION_BLOCKER = "session:";
const sessionNameOf = (id: string) =>
  id.startsWith(SESSION_BLOCKER) ? id.slice(SESSION_BLOCKER.length) : undefined;

// What an id in blocked_by names: a question (q12), else another session (session:name), else a thread
// of that id, else a background task or scheduled job of that id, else a thread that does not exist.
export const blockerKind = (
  book: Book,
  id: string,
): "question" | "thread" | "task" | "session" =>
  isQuestionId(id)
    ? "question"
    : sessionNameOf(id) !== undefined
      ? "session"
      : threadOf(book, id) === undefined && taskOf(book, id) !== undefined
        ? "task"
        : "thread";

const isBlockerOpen = (book: Book, id: string): boolean => {
  switch (blockerKind(book, id)) {
    case "question":
      return questionOf(book, id)?.status === "open";
    case "task":
      return taskOf(book, id)?.ended === undefined;
    // Waited on until its next message, which takes it out of blocked_by.
    case "session":
      return true;
    case "thread":
      return threadOf(book, id)?.status === "open";
  }
};

// The ids in a thread's blocked_by that are still open: threads not closed, questions not settled,
// background tasks still running.
export const blockersOf = (book: Book, t: Thread): string[] =>
  (t.blockedBy ?? []).filter((id) => isBlockerOpen(book, id));

// A background task's description in quotes: in a status, cut to fit beside others; `whole`, as the
// thread's history and Claude's notes name it, in full.
const TASK_NAME_MAX = 30;
const taskName = (x: BackgroundTask, whole = false): string => {
  const d =
    x.description.trim().replace(/\s+/g, " ").replace(/"/g, "'") || x.id;
  return `"${!whole && d.length > TASK_NAME_MAX ? `${d.slice(0, TASK_NAME_MAX - 1).trimEnd()}…` : d}"`;
};

// A blocker as a status or a message names it: a question by its id, a thread by its tag, a background
// task by its description in quotes, cut unless `whole`. The web page's graph reads a closed thread's
// last blockers back from the whole form in its history (lastBlockerKeys in web/index.html), so change
// them together.
const blockerRef = (book: Book, id: string, whole = false): string => {
  const kind = blockerKind(book, id);
  return kind === "question"
    ? id
    : kind === "task"
      ? taskName(taskOf(book, id)!, whole)
      : kind === "session"
        ? `the session ${sessionNameOf(id)}`
        : `[[${id}]]`;
};

// The first that fits in a status of "<verb> on a, b and n more", from as many names as fit down to one.
const namedStatus = (lead: string, names: string[]): string => {
  for (let n = names.length; n > 1; n--) {
    const more = names.length - n;
    const text = `${lead} ${names.slice(0, n).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
    if (text.length <= STATUS_MAX) return text;
  }
  return names.length === 1
    ? `${lead} ${names[0]}`
    : `${lead} ${names[0]} and ${names.length - 1} more`;
};

// How a blocked thread's status leads into what it waits on: "Running" when every blocker is background
// work still running, "Awaiting" when every one is background work or a scheduled job (which go on
// without anyone acting) and one is a scheduled job, else "Blocked on". The web page's graph reads a
// closed thread's last blockers back after each of them (lastBlockerKeys in web/index.html).
export const blockedLead = (book: Book, ids: string[]): string => {
  const tasks = ids.map((id) =>
    blockerKind(book, id) === "task" ? taskOf(book, id) : undefined,
  );
  if (tasks.length === 0 || tasks.some((x) => x === undefined))
    return "Blocked on";
  return tasks.every((x) => !x!.scheduled) ? "Running" : "Awaiting";
};

// Why blocked_by cannot be what a call gives for thread `id`; undefined when it can. Each blocker is an
// open thread other than this one, an open question of another thread, or a background task still
// running, and no thread ends up
// blocked on itself through others. The thread is open, or reopened by the same call: blocked while
// closed, it would be blocked on threads the walk below skips as closed, and reopening it could then
// make a cycle that nothing unblocks.
const blockedByProblem = (
  book: Book,
  id: string,
  blockedBy: string[],
  args: ThreadArgs,
): string | undefined => {
  if (blockedBy.length === 0) return undefined;
  if (args.close !== undefined)
    return "Give close or blocked_by, not both: a closed thread is blocked on nothing.";
  if (threadOf(book, id)?.status === "closed" && !args.reopen)
    return `[[${id}]] is closed: reopen it in the same call (reopen: true) to block it.`;
  for (const x of blockedBy) {
    if (isQuestionId(x)) {
      const q = questionOf(book, x);
      if (q === undefined) return `No question ${x}.`;
      if (q.status !== "open") return `${x} is ${q.status} already.`;
      if (q.thread === id)
        return `${x} is a question of [[${id}]] itself, whose status already waits on it.`;
    } else if (blockerKind(book, x) === "session") {
      if (sessionNameOf(x)!.trim() === "")
        return `Give the session's name after ${SESSION_BLOCKER}, as ListAgents prints it.`;
    } else if (blockerKind(book, x) === "task") {
      const task = taskOf(book, x)!;
      if (task.ended !== undefined)
        return `The ${task.scheduled ? "scheduled job" : "background task"} ${x} (${taskName(task, true)}) ended already (${task.ended}): what it was for is done or its result is in. Take the thread up now, or block it on what it waits for next.`;
    } else {
      if (x === id) return `[[${id}]] cannot be blocked on itself.`;
      const t = threadOf(book, x);
      if (t === undefined)
        return `No thread [[${x}]], and no running background task or scheduled job ${x}: a background task is named by the id its tool's result gives (a background command's, a monitor's or a workflow's task id, a subagent's agent id, a cron job's id), the session's pending wakeup by ${WAKEUP}, and another Claude session by ${SESSION_BLOCKER} and its name. A thread is blocked on another only once that one is open: open it in an earlier call, not in the same batch of parallel calls.`;
      if (t.status !== "open") return `[[${x}]] is closed already.`;
    }
  }
  // A thread reached from the new blockers through the threads they are blocked on. A blocker that is
  // this thread counts though it is closed now, since the call reopens it.
  const seen = new Set<string>();
  const queue = blockedBy.filter((x) => !isQuestionId(x));
  while (queue.length > 0) {
    const x = queue.pop()!;
    if (x === id)
      return `[[${id}]] would be blocked on itself through the threads it waits on.`;
    if (seen.has(x)) continue;
    seen.add(x);
    const t = threadOf(book, x);
    if (t !== undefined)
      queue.push(
        ...(t.blockedBy ?? []).filter(
          (y) =>
            !isQuestionId(y) &&
            (y === id || threadOf(book, y)?.status === "open"),
        ),
      );
  }
  return undefined;
};

// A thread closed, a question settled or a background task ended (`done`): each open thread it was the
// last open blocker of is
// unblocked, with no status, and noted with `how`, so that Claude takes it up now. The note is for the
// result of the call that finished it.
const unblock = (
  book: Book,
  done: string,
  how: string,
  now: number,
): { book: Book; note: string } => {
  const freed = book.threads.filter(
    (t) =>
      t.status === "open" &&
      (t.blockedBy ?? []).includes(done) &&
      blockersOf(book, t).length === 0,
  );
  let b = book;
  for (const t of freed) b = freeThread(b, t.id, how, now);
  return {
    book: b,
    note: freed
      .map((t) => ` [[${t.id}]] is unblocked (${how}). ${TAKE_UP}`)
      .join(""),
  };
};

// A thread freed by `how`: no longer blocked, its status drawn from what freed it until Claude changes the
// thread, its history saying so, and the time it was freed, for the reminder a minute later
// (lateUnblocked).
const freeThread = (book: Book, id: string, how: string, now: number): Book =>
  addEvents(
    withThread(
      book,
      id,
      // A status Claude gave it while it was active lapses: the thread now waits on Claude to take it up.
      ({ blockedBy: _, unblockReminded: __, state: ___, ...rest }) => ({
        ...rest,
        unblocked: how,
        unblockedAt: now,
      }),
    ),
    id,
    [{ event: "status", detail: unblockedStatus(how) }],
    now,
  );

// The status of a thread freed by `how` and not taken up yet: "Taking up after" and the event, without the
// words of an outcome or answer it quotes, cut to STATUS_MAX.
export const unblockedStatus = (how: string): string => {
  const text = `Taking up after ${how.replace(/ with "[\s\S]*$|: "[\s\S]*$/, "")}`;
  return text.length <= STATUS_MAX
    ? text
    : `${text.slice(0, STATUS_MAX - 1).trimEnd()}…`;
};

const TAKE_UP =
  "Take it up now: work out what it needs next, then set its status with mcp__threads__thread, or close it.";

// ---- Background work: the main conversation's background commands, monitors, workflows and subagents,
// which a thread can be blocked on by id. The hooks module notes each one its tool call starts, ends one
// when its notification comes or its subagent stops, and at each turn's end ends any the engine no longer
// lists as in flight.

export type TaskSeen = {
  id: string;
  description: string;
  scheduled?: BackgroundTask["scheduled"];
  kind?: string;
  output?: string;
  parent?: string;
};

// A task's kind by the tool that started it, and by the type the engine's list of work in flight gives.
const KIND_OF_TOOL: Record<string, string> = {
  Bash: "command",
  Monitor: "monitor",
  Agent: "subagent",
  Task: "subagent",
  SendMessage: "subagent",
  Workflow: "workflow",
  CronCreate: "cron",
  ScheduleWakeup: "wakeup",
};
export const kindOfType = (type: unknown): string | undefined =>
  typeof type !== "string" || type === ""
    ? undefined
    : type === "shell" || type === "local_bash"
      ? "command"
      : type === "local_agent"
        ? "subagent"
        : type;

// The id of the session's pending wakeup (ScheduleWakeup), whose result gives no id of its own. A session
// has one pending at a time: a new one replaces it.
export const WAKEUP = "wakeup";

// How many ended tasks the book keeps beside the running ones and those an open thread names, so that
// blocking on one that just ended says so.
export const ENDED_TASKS_KEPT = 1000;

const prunedTasks = (book: Book, tasks: BackgroundTask[]): BackgroundTask[] => {
  const named = new Set(
    book.threads
      .filter((t) => t.status === "open")
      .flatMap((t) => t.blockedBy ?? []),
  );
  const ended = tasks.filter((x) => x.ended !== undefined && !named.has(x.id));
  const dropped = new Set(
    ended.slice(0, Math.max(0, ended.length - ENDED_TASKS_KEPT)),
  );
  return tasks.filter((x) => !dropped.has(x));
};

// Background tasks seen running at `now`: each new one is added, and a known one takes the description,
// kind and output given, keeping its own where none is. One that ended runs again from now.
export const tasksStarted = (
  book: Book,
  seen: TaskSeen[],
  now?: number,
): Book => {
  if (seen.length === 0) return book;
  let tasks = [...(book.tasks ?? [])];
  for (const x of seen) {
    const known = tasks.find((y) => y.id === x.id);
    const scheduled = x.scheduled ?? known?.scheduled;
    const kind = x.kind ?? known?.kind;
    const output = x.output ?? known?.output;
    const parent = x.parent ?? known?.parent;
    const startedAt =
      known !== undefined && known.ended === undefined
        ? known.startedAt
        : (now ?? known?.startedAt);
    // A task seen again keeps every field the book has for it, such as the analyses it started; only its
    // end goes, since it runs again. The fields a sighting gives are laid over them.
    const { ended: _ended, endedAt: _endedAt, ...kept } = known ?? {};
    const task: BackgroundTask = {
      ...kept,
      id: x.id,
      description: x.description || known?.description || "",
      ...(kind === undefined ? {} : { kind }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(output === undefined ? {} : { output }),
      ...(scheduled === undefined ? {} : { scheduled }),
      ...(parent === undefined ? {} : { parent }),
    };
    tasks = known
      ? tasks.map((y) => (y === known ? task : y))
      : [...tasks, task];
  }
  return { ...book, tasks: prunedTasks(book, tasks) };
};

// A root cause analysis of the rootcause plugin that a subagent's tool call started: a Bash call that runs
// `rootcause start` (as the rootcause plugin's hook matches it), and the id its reply names.
const ROOTCAUSE_START = /^\s*rootcause\s+start\b/;
const ROOTCAUSE_STARTED = /Started (rc-\d{8}-[0-9a-f]{6})\./;
export const startedAnalysis = (
  call: Record<string, unknown>,
  result: unknown,
): string | undefined => {
  if (
    call.tool !== "Bash" ||
    typeof call.command !== "string" ||
    !ROOTCAUSE_START.test(call.command) ||
    typeof result !== "object" ||
    result === null
  )
    return undefined;
  const stdout = (result as Record<string, unknown>).stdout;
  return typeof stdout === "string"
    ? ROOTCAUSE_STARTED.exec(stdout)?.[1]
    : undefined;
};

// The subagent task `id` started the root cause analysis `analysis`. An unknown task changes nothing.
export const analysisStarted = (
  book: Book,
  id: string,
  analysis: string,
): Book => {
  const task = taskOf(book, id);
  if (task === undefined || task.analyses?.includes(analysis)) return book;
  return {
    ...book,
    tasks: (book.tasks ?? []).map((x) =>
      x === task ? { ...x, analyses: [...(x.analyses ?? []), analysis] } : x,
    ),
  };
};

// A background task ended with `status`: each thread it was the last open blocker of is unblocked.
// An unknown task, or one that ended already, changes nothing.
export const taskEnded = (
  book: Book,
  id: string,
  status: string,
  now: number,
): Book => {
  const task = taskOf(book, id);
  if (task === undefined || task.ended !== undefined) return book;
  const how = status.trim() || "ended";
  const b: Book = {
    ...book,
    tasks: (book.tasks ?? []).map((x) =>
      x.id === id ? { ...x, ended: how, endedAt: now } : x,
    ),
  };
  const { book: freed } = unblock(
    b,
    id,
    `the ${task.scheduled ? "scheduled job" : "background task"} ${taskName(task, true)} ${how}`,
    now,
  );
  return { ...freed, tasks: prunedTasks(freed, freed.tasks ?? []) };
};

// The engine's list of the background work in flight at a turn's end: each listed task is running, and
// each known running task it leaves out has ended. Scheduled jobs are not on it (cronsScheduled).
export const tasksInFlight = (
  book: Book,
  inFlight: TaskSeen[],
  now: number,
): Book => {
  const listed = new Set(inFlight.map((x) => x.id));
  let b = tasksStarted(book, inFlight, now);
  for (const x of b.tasks ?? [])
    if (x.ended === undefined && !x.scheduled && !listed.has(x.id))
      b = taskEnded(b, x.id, "ended", now);
  return b;
};

// The engine's list of the session's scheduled jobs at a turn's end (Stop's session_crons): each known
// cron job it leaves out has ended. The pending wakeup is on it under an id of the engine's that its tool
// never gave, so it has ended only when the list holds no one-shot job besides the known cron jobs.
export const cronsScheduled = (
  book: Book,
  crons: readonly { id: string; recurring?: boolean }[],
  now: number,
): Book => {
  const listed = new Set(crons.map((x) => x.id));
  const known = new Set((book.tasks ?? []).map((x) => x.id));
  let b = book;
  for (const x of book.tasks ?? []) {
    if (x.ended !== undefined || !x.scheduled) continue;
    const gone =
      x.id === WAKEUP
        ? !crons.some((c) => c.recurring === false && !known.has(c.id))
        : !listed.has(x.id);
    if (gone) b = taskEnded(b, x.id, "ended", now);
  }
  return b;
};

// A scheduled job fired, submitting `text`: the running jobs whose prompt it is, else the pending wakeup
// (whose prompt the engine may stand in for). A one-shot job has ended; a recurring one goes on, and each
// thread it was the last open blocker of is unblocked, for Claude to block again on its next firing.
export const scheduledFired = (book: Book, text: string, now: number): Book => {
  const running = (book.tasks ?? []).filter(
    (x) => x.ended === undefined && x.scheduled !== undefined,
  );
  const words = squash(text);
  const byText = running.filter((x) => squash(x.scheduled!.prompt) === words);
  const fired =
    byText.length > 0 ? byText : running.filter((x) => x.id === WAKEUP);
  let b = book;
  for (const x of fired) {
    if (!x.scheduled!.recurring) {
      b = taskEnded(b, x.id, "fired", now);
      continue;
    }
    b = stopWaiting(
      b,
      x.id,
      `the scheduled job ${taskName(x, true)} fired`,
      now,
    );
  }
  return b;
};

// Another Claude session, by its name, sent a message: each thread waiting on its next message stops
// waiting on it, and each that waited on nothing else is unblocked.
export const sessionMessaged = (book: Book, name: string, now: number): Book =>
  stopWaiting(
    book,
    `${SESSION_BLOCKER}${name}`,
    `a message came from the session ${name}`,
    now,
  );

// Each open thread blocked on `id`, an event that happened (`how`) and may happen again, stops waiting
// on it; each that has no other open blocker is unblocked, for Claude to take up.
const stopWaiting = (
  book: Book,
  id: string,
  how: string,
  now: number,
): Book => {
  let b = book;
  for (const t of book.threads) {
    if (t.status !== "open" || !(t.blockedBy ?? []).includes(id)) continue;
    const rest = t.blockedBy!.filter((y) => y !== id);
    const done = blockersOf(b, { ...t, blockedBy: rest }).length === 0;
    b = done
      ? freeThread(b, t.id, how, now)
      : withThread(b, t.id, (x) => ({ ...x, blockedBy: rest }));
  }
  return b;
};

// The name of the Claude session a prompt came from, when another session sent it: the origin's name,
// else the sender its text names (`<cross-session-message from-name="…">`, `<agent-message from="…">`).
export const peerNameOf = (
  origin: { kind: string; name?: unknown },
  text: string,
): string | undefined => {
  if (origin.kind !== "peer" && origin.kind !== "peer-send-message")
    return undefined;
  if (typeof origin.name === "string" && origin.name.trim() !== "")
    return origin.name.trim();
  return (
    /<cross-session-message\b[^>]*\bfrom-name="([^"]+)"/.exec(text)?.[1] ??
    /<agent-message\s+from="([^"]+)"/.exec(text)?.[1]
  );
};

// A scheduled job a main-conversation tool call ended: CronDelete's job, or the wakeup ScheduleWakeup
// stopped.
export const endedScheduled = (
  call: Record<string, unknown>,
  result: unknown,
): { id: string; status: string } | undefined => {
  if (typeof result !== "object" || result === null) return undefined;
  const r = result as Record<string, unknown>;
  if (call.tool === "CronDelete" && typeof r.id === "string" && r.id !== "")
    return { id: r.id, status: "deleted" };
  if (call.tool === "ScheduleWakeup" && r.stopped === true)
    return { id: WAKEUP, status: "stopped" };
  return undefined;
};

// The background task a main-conversation tool call started, by the id its result gives: a background
// command's (run in the background, or moved there), a background subagent's, a workflow's or a
// monitor's. `call` is the call's input, `result` its tool's result.
export const startedTask = (
  call: Record<string, unknown>,
  result: unknown,
): TaskSeen | undefined => {
  if (typeof result !== "object" || result === null) return undefined;
  const r = result as Record<string, unknown>;
  const text = (x: unknown) =>
    typeof x === "string" && x.trim() !== "" ? x.trim() : undefined;
  const prompt = text(call.prompt);
  const kind =
    typeof call.tool === "string" ? KIND_OF_TOOL[call.tool] : undefined;
  if (call.tool === "CronCreate" && text(r.id) && prompt !== undefined)
    return {
      id: text(r.id)!,
      description: prompt,
      kind,
      scheduled: { prompt, recurring: r.recurring !== false },
    };
  if (
    call.tool === "ScheduleWakeup" &&
    typeof r.scheduledFor === "number" &&
    r.stopped !== true
  )
    return {
      id: WAKEUP,
      description: text(call.reason) ?? "the scheduled wakeup",
      kind,
      scheduled: { prompt: prompt ?? "", recurring: false },
    };
  // A subagent resumed with SendMessage runs again, under the description it was started with.
  if (call.tool === "SendMessage" && text(r.resumedAgentId) !== undefined)
    return { id: text(r.resumedAgentId)!, description: "", kind };
  const launched =
    r.status === "async_launched" || r.status === "remote_launched";
  const id =
    text(r.backgroundTaskId) ??
    (launched ? (text(r.agentId) ?? text(r.taskId)) : undefined) ??
    (call.tool === "Monitor" ? text(r.taskId) : undefined);
  if (id === undefined) return undefined;
  const output = text(r.backgroundOutputPath) ?? text(r.outputFile);
  return {
    id,
    description:
      text(call.description) ??
      text(r.description) ??
      text(r.workflowName) ??
      String(call.tool ?? ""),
    ...(kind === undefined ? {} : { kind }),
    ...(output === undefined ? {} : { output }),
  };
};

// The tasks a task notification reports on, each with how it ended: `<task-id>` and `<status>` in each
// `<task-notification>` block. A status of running reports no end.
export const notifiedEnds = (text: string): { id: string; status: string }[] =>
  [
    ...text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g),
  ].flatMap(([, body]) => {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(body)?.[1]?.trim();
    const status = /<status>([^<]+)<\/status>/.exec(body)?.[1]?.trim() ?? "";
    return id && status !== "running" && status !== "pending"
      ? [{ id, status: status || "ended" }]
      : [];
  });

// The status of an open thread with questions waiting on the user: theirs, not Claude's, as in
// "Waiting on q3, q6"; undefined when none waits (a question on hold does not). Else, while threads or
// questions it is blocked on are open, it names them: "Blocked on [[parser]], q12", or "Running "Run the
// test suite"" for background work alone (blockedLead). It names as many as fit in a status. A blocked
// thread that Claude gave a status this turn is active (isActive): its status is Claude's, not derived.
export const derivedStatus = (book: Book, t: Thread): string | undefined => {
  if (t.status !== "open") return undefined;
  // An answer on its way from the browser has not reached Claude yet, so its question still waits.
  const ids = openQuestions(book, t.id)
    .filter((q) => (q.sent === undefined && q.hold === undefined) || q.onItsWay)
    .map((q) => q.id);
  if (ids.length > 0) return namedStatus("Waiting on", ids);
  if (t.state !== undefined) return undefined;
  const blockers = blockersOf(book, t);
  return blockers.length > 0
    ? namedStatus(
        blockedLead(book, blockers),
        blockers.map((x) => blockerRef(book, x)),
      )
    : undefined;
};

// A blocked thread is inactive: it waits, and its status names what it waits on. Claude can give one a
// status while it works on the thread (say, building a fix while a test batch runs): the thread is then
// active, and keeps its blockers, whose ends Claude is still told of. The status lasts until the turn
// ends (lapseActive), until Claude blocks the thread again with blocked_by alone, or until the last
// blocker is done (freeThread), so a status Claude forgets to take back never outlives the turn.
export const isActive = (book: Book, t: Thread): boolean =>
  t.status === "open" &&
  t.state !== undefined &&
  blockersOf(book, t).length > 0 &&
  waitingOn(book, t.id).length === 0;

// An active thread's status as drawn: Claude's, without the full stop that ends it, then what the thread
// still waits on.
const ownPart = (state: string): string => state.replace(/\.\s*$/, "");
const activeStatus = (book: Book, t: Thread): string =>
  `${ownPart(t.state!)}; ${namedStatus(
    "waits on",
    blockersOf(book, t).map((x) => blockerRef(book, x)),
  )}`;

// A thread's status as drawn: a closed thread's is its outcome, and one with questions waiting on the
// user has theirs.
export const stateOf = (book: Book, t: Thread): string =>
  t.status === "closed"
    ? (t.outcome ?? t.state ?? "")
    : (derivedStatus(book, t) ??
      (isActive(book, t) ? activeStatus(book, t) : undefined) ??
      t.state ??
      (t.unblocked !== undefined ? unblockedStatus(t.unblocked) : ""));

// At a turn's end, each active thread goes back to waiting: Claude's status lapses, and its history
// records the status its blockers give it again.
export const lapseActive = (book: Book, now: number): Book => {
  let b = book;
  for (const t of book.threads.filter(
    (x) =>
      x.status === "open" &&
      x.state !== undefined &&
      blockersOf(book, x).length > 0,
  )) {
    const blockers = blockersOf(b, t);
    b = addEvents(
      withThread(b, t.id, ({ state: _, ...rest }) => rest),
      t.id,
      [
        {
          event: "status",
          blocked: true,
          detail: `${blockedLead(b, blockers)} ${blockers.map((x) => blockerRef(b, x, true)).join(", ")}`,
        },
      ],
      now,
    );
  }
  return b;
};

// The open threads with no status: none Claude set, and no question waiting on the
// user to give them one.
export const statusless = (book: Book): Thread[] =>
  book.threads.filter(
    (t) => t.status === "open" && !t.isUntitled && stateOf(book, t) === "",
  );

// The leading verb of each open thread's status, "" for a thread with none. A closed thread's outcome
// claims no slot: its first word takes its own hashed color, so the open threads' verbs stay distinct.
export const verbsOf = (book: Book): string[] =>
  book.threads.map((t) =>
    t.status === "closed" ? "" : statusParts(stateOf(book, t)).verb,
  );

// -ing words that are not verbs, so a status cannot start with them.
const ING_NOUNS = new Set([
  "nothing",
  "something",
  "anything",
  "everything",
  "pending",
  "morning",
  "string",
  "thing",
]);

// The longest status or outcome, in characters, so that the list can show it whole on a wide band.
export const STATUS_MAX = 60;

// Why a status or an outcome is longer than one short line, or undefined when it is not.
// A question's change note is one line of at most this many characters, as the ask tool tells Claude.
// The check takes up to CHANGED_LIMIT, so that a note a little over the length Claude was told does not
// cost the whole call.
export const CHANGED_MAX = 120;
export const CHANGED_LIMIT = 200;

const lengthProblem = (
  what: string,
  text: string,
  max = STATUS_MAX,
  limit = max,
): string | undefined => {
  const t = text.trim();
  if (/\n/.test(t))
    return `A ${what} is one line: give it again without line breaks, and put any detail in your reply.`;
  if (t.length > limit)
    return `A ${what} is at most ${max} characters, and "${t}" has ${t.length}: give it again shorter, and put any detail in your reply.`;
  return undefined;
};

// Why a status does not start with what is happening on the thread now, or is too long, or undefined
// when it is fine.
export const statusProblem = (state: string): string | undefined => {
  const long = lengthProblem("status", state);
  if (long !== undefined) return long;
  const verb = statusParts(state.trim()).verb;
  if (
    state.trim() === "" ||
    (/ing$/i.test(verb) && !ING_NOUNS.has(verb.toLowerCase()))
  )
    return undefined;
  return `A status says what is happening on the thread now, starting with a present-tense verb as if after an implied "I am" ("Testing the fix.", "Waiting on the build."), never what is done: the history keeps that. "${state.trim()}" starts with "${verb || state.trim().split(/\s/)[0]}". Give it again in that form.`;
};

export const changeThread = (
  book: Book,
  args: ThreadArgs,
  now: number,
): Outcome => {
  const { id } = args;
  const fail = (message: string): Outcome => ({ book, isError: true, message });
  if (!isId(id))
    return fail(
      "A thread id is lowercase letters, digits and hyphens, at most 48.",
    );
  if (args.close !== undefined && args.reopen)
    return fail("Give close or reopen, not both.");
  const existing = threadOf(book, id);
  if (existing === undefined && /^q\d+$/.test(id))
    return fail(
      `${id} is how questions are named, and a question's id names its subthread: give the thread another id.`,
    );
  if (existing === undefined && !args.title?.trim())
    return fail(`No thread [[${id}]] yet: give a title to open it.`);
  const problem =
    args.state === undefined ? undefined : statusProblem(args.state);
  if (problem !== undefined) return fail(problem);
  // While questions wait on the user, the status is theirs; a thread closing takes its outcome instead.
  const derived =
    existing === undefined
      ? undefined
      : derivedStatus(
          book,
          args.blockedBy === undefined
            ? existing
            : { ...existing, blockedBy: args.blockedBy },
        );
  // A blocked thread takes a status: it is then active until the turn ends (isActive).
  if (
    args.state !== undefined &&
    derived?.startsWith("Waiting on") &&
    args.close === undefined
  )
    return fail(
      `[[${id}]] has questions waiting on the user, so its status is theirs: "${derived}". Set a status once they are answered; leave status out to change the rest.`,
    );

  if (args.close !== undefined && !args.close.trim())
    return fail("Give the outcome the thread closes with.");
  const longOutcome =
    args.close === undefined ? undefined : lengthProblem("outcome", args.close);
  if (longOutcome !== undefined) return fail(longOutcome);
  const named =
    args.blockedBy === undefined
      ? undefined
      : [...new Set(args.blockedBy.map((x) => x.trim()).filter(Boolean))];
  // Background work that ended already is left out when the call names other blockers as well: the
  // thread is blocked on the rest, and the result says that the ended work's result is in. Named alone,
  // it is refused.
  const ended = (named ?? []).filter(
    (x) =>
      blockerKind(book, x) === "task" && taskOf(book, x)?.ended !== undefined,
  );
  const blockedBy =
    named === undefined || ended.length === named.length
      ? named
      : named.filter((x) => !ended.includes(x));
  const leftOut = blockedBy === named ? [] : ended;
  if (blockedBy !== undefined) {
    const blockProblem = blockedByProblem(book, id, blockedBy, args);
    if (blockProblem !== undefined) return fail(blockProblem);
  }
  let b = existing === undefined ? ensure(book, [id], now) : book;
  const events: NewEvent[] = [];
  b = withThread(
    b,
    id,
    ({ unblocked: _, unblockedAt: __, unblockReminded: ___, ...t }) => {
      // Any change takes up a thread that was unblocked.
      let next: Thread = { ...t, touchedTurn: b.turn.n };
      if (args.title?.trim()) {
        if (existing !== undefined && t.title !== args.title.trim())
          events.push({ event: "renamed", detail: args.title.trim() });
        next = { ...next, title: args.title.trim(), isUntitled: undefined };
      }
      // Each edit of the summary or the status shows in the history, so the thread's age follows it.
      if (args.summary !== undefined) {
        if (existing !== undefined && t.summary !== args.summary.trim())
          events.push({ event: "summary", detail: args.summary.trim() });
        next = { ...next, summary: args.summary.trim() };
      }
      if (blockedBy !== undefined) {
        const {
          blockedBy: _,
          unblocked: __,
          unblockedAt: ___,
          unblockReminded: ____,
          ...rest
        } = next;
        next = rest;
        // Blocking takes the place of the status Claude set, as a question waiting on the user does,
        // unless the same call gives a status, which makes the thread active (isActive).
        if (blockedBy.length > 0) {
          next = { ...next, blockedBy, state: undefined };
          // The history names every blocker, each task by its whole description: it has room for them.
          events.push({
            event: "status",
            blocked: true,
            detail: `${blockedLead(b, blockedBy)} ${blockedBy.map((x) => blockerRef(b, x, true)).join(", ")}`,
          });
        }
      }
      if (args.state !== undefined) {
        const state = args.state.trim();
        // After a block in the same call, the history shows the status again, which the block replaced.
        if (
          existing !== undefined &&
          ((t.state ?? "") !== state || (blockedBy?.length ?? 0) > 0)
        )
          events.push({ event: "status", detail: state });
        // Set again unchanged, it is confirmed: either way it was looked at this turn (stateTurn).
        next = {
          ...next,
          state: state === "" ? undefined : state,
          stateTurn: b.turn.n,
        };
        // A status set or confirmed for an idle thread reviews it: it then stays quiet for longer.
        if (existing !== undefined && idleFor(book, existing) !== undefined)
          next = { ...next, reviews: (t.reviews ?? 0) + 1 };
      }
      if (args.reopen && t.status === "closed") {
        const { reviews: _, ...reopened } = next;
        next = { ...reopened, status: "open", outcome: undefined };
        events.push({ event: "reopened" });
      }
      if (args.close !== undefined) {
        const {
          blockedBy: _,
          unblocked: __,
          unblockedAt: ___,
          unblockReminded: ____,
          ...rest
        } = next;
        next = { ...rest, status: "closed", outcome: args.close.trim() };
        events.push({ event: "closed", detail: args.close.trim() });
      }
      if (existing === undefined) events.unshift({ event: "opened" });
      // Its age in the list is the time of its latest change: a status confirmed unchanged leaves it.
      return events.length > 0 ? { ...next, updatedAt: now } : next;
    },
  );
  b = addEvents(b, id, events, now);
  let unblockedNote = "";
  if (args.close !== undefined) {
    b = { ...b, finishedTurn: b.turn.n };
    ({ book: b, note: unblockedNote } = unblock(
      b,
      id,
      `[[${id}]] closed with "${args.close.trim()}"`,
      now,
    ));
  }
  let message =
    existing === undefined
      ? `Opened [[${id}]].`
      : args.close !== undefined
        ? `Closed [[${id}]].`
        : `Updated [[${id}]].`;
  // A new thread holds the messages that led to it, as well as what comes next.
  if (
    args.close === undefined &&
    (existing === undefined || existing.isUntitled)
  )
    message += ` If messages of the user's led to it, file them under it: mcp__threads__file with prompts: true when this turn holds one message of the user's (${TURN_MESSAGES}), or with quote for each one it is about.`;
  if (args.close !== undefined) {
    const left = openQuestions(b, id);
    if (left.length > 0)
      message += ` It still has open questions (${left.map((q) => q.id).join(", ")}): settle them.`;
    message += unblockedNote;
  }
  const waits = (ids: string[]) =>
    namedStatus(
      blockedLead(b, ids),
      ids.map((x) => blockerRef(b, x)),
    );
  const after = threadOf(b, id);
  if (after !== undefined && args.close === undefined && isActive(b, after))
    message += ` It is active while this turn runs: its status shows with what it waits on. When the turn ends, or when you block it again with blocked_by alone, its status goes back to "${waits(blockersOf(b, after))}"; once they are done, you are told to take it up.`;
  else if (blockedBy !== undefined)
    message +=
      blockedBy.length > 0
        ? ` Its status is "${waits(blockedBy)}" until they are done; then you are told to take it up.`
        : ` It is no longer blocked: set its status now, to what is happening on it, or close it.`;
  for (const x of leftOut) {
    const task = taskOf(b, x)!;
    message += ` It is not blocked on the ${task.scheduled ? "scheduled job" : "background task"} ${x} (${taskName(task, true)}), which ended already (${task.ended}): what it was for is done or its result is in, so take that up now.`;
  }
  // A status change may bring a verb into use or end one's use: the verbs' color slots follow.
  b = {
    ...b,
    verbSlots: claimSlots(b.verbSlots, verbsOf(b)),
  };
  return { book: b, message };
};

export type AskArgs = {
  thread: string;
  question: string;
  context?: string;
  // Each a label, or an object with a label; anything else is dropped.
  options?: unknown[];
  // `checklist` lets the user pick any of the options; `choice`, the default, one.
  kind?: string;
  // The id of a question this one replaces in place, as clarified: an open one, or, with reopen, a
  // settled one, which asks it again.
  revise?: string;
  // With revise: the question is settled, and the user reconsidered their answer or took it up again.
  reopen?: boolean;
  // The tool call's id, under which its transcript row draws.
  row?: string;
  // The questions whose answers the user sent and Claude has not seen yet: none of them is revised.
  pending?: readonly string[];
  // With revise: one line on what this version changes.
  changed?: string;
  // The files the diff-files blocks of its context and previews name, as the hooks copied them.
  files?: Record<string, FileSnap>;
};

const optionArg = (o: unknown): QuestionOption | undefined => {
  if (typeof o === "string")
    return o.trim() === "" ? undefined : { label: o.trim() };
  if (o === null || typeof o !== "object") return undefined;
  const { label, description, preview, recommended } = o as Record<
    string,
    unknown
  >;
  if (typeof label !== "string" || label.trim() === "") return undefined;
  return {
    label: label.trim(),
    description:
      typeof description === "string" && description.trim() !== ""
        ? description.trim()
        : undefined,
    preview:
      typeof preview === "string" && preview.trim() !== ""
        ? preview
        : undefined,
    ...(recommended === true ? { recommended: true as const } : {}),
  };
};

// What a settled question came to, as its version keeps it once the question is reopened.
const settledOf = (q: Question): QuestionSettled | undefined =>
  q.status === "open"
    ? undefined
    : {
        status: q.status,
        ...(q.resolution === undefined ? {} : { resolution: q.resolution }),
        ...(q.picks === undefined ? {} : { picks: q.picks }),
        ...(q.sent === undefined ? {} : { sent: q.sent }),
        ...(q.settledAt === undefined ? {} : { at: q.settledAt }),
      };

// What a version of a question asked, as kept once a revision replaces it, and how it was settled when
// the revision reopened it.
const versionAsked = (q: Question): QuestionVersion => {
  const settled = settledOf(q);
  return {
    text: q.text,
    ...(q.context === undefined ? {} : { context: q.context }),
    ...(q.options === undefined ? {} : { options: q.options }),
    ...(q.multiSelect ? { multiSelect: q.multiSelect } : {}),
    at: q.revisedAt ?? q.askedAt,
    ...(q.changed === undefined ? {} : { changed: q.changed }),
    ...(q.files === undefined ? {} : { files: q.files }),
    ...(settled === undefined ? {} : { settled }),
  };
};

export const ask = (book: Book, args: AskArgs, now: number): Outcome => {
  const fail = (message: string): Outcome => ({ book, isError: true, message });
  if (!isId(args.thread))
    return fail("Give the id of the thread the question belongs to.");
  if (!args.question?.trim()) return fail("Give the question.");
  const t = threadOf(book, args.thread);
  if (t === undefined)
    return fail(
      `No thread [[${args.thread}]]: open it with mcp__threads__thread first, or ask under an open one.`,
    );
  if (
    args.kind !== undefined &&
    args.kind !== "choice" &&
    args.kind !== "checklist"
  )
    return fail("kind is choice (pick one) or checklist (pick any).");
  const old = questionOf(book, args.revise);
  if (args.reopen === true && args.revise === undefined)
    return fail(
      "Give reopen only with revise: the id of the settled question to ask again.",
    );
  if (args.revise !== undefined) {
    if (old === undefined) return fail(`No question ${args.revise}.`);
    if (old.status !== "open" && args.reopen !== true)
      return fail(
        `${old.id} is already ${old.status}. When the user reconsiders their answer to it, or takes it up again, revise it with reopen: true; when it is a different decision, ask a new question instead.`,
      );
    if (old.status === "open" && args.reopen === true)
      return fail(
        `${old.id} is open: revise it without reopen, which is only for a settled question.`,
      );
    if (old.thread !== args.thread)
      return fail(`${old.id} is in [[${old.thread}]], not [[${args.thread}]].`);
    // Revised now, the answer on its way would arrive to a question it was not given to.
    if (args.pending?.includes(old.id))
      return fail(
        `${old.id} has the user's answer on its way${old.sent === undefined ? "" : ` ("${old.sent.text}")`}, queued: it reaches you after this call or once the turn ends. Wait for it before revising ${old.id}, and revise it then if it still needs it.`,
      );
    if (!args.changed?.trim())
      return fail(
        `Give changed: one line on what this version of ${old.id} changes, which its card shows under the question.`,
      );
    const long = lengthProblem(
      "change note",
      args.changed,
      CHANGED_MAX,
      CHANGED_LIMIT,
    );
    if (long !== undefined) return fail(long);
  }
  const id = old?.id ?? `q${book.nextQuestion}`;
  const options = (args.options ?? [])
    .map(optionArg)
    .filter((o): o is QuestionOption => o !== undefined)
    .filter((o, i, all) => all.findIndex((x) => x.label === o.label) === i);
  const isChecklist = args.kind === "checklist" && options.length > 0;
  const recommended = options.filter((o) => o.recommended).length;
  if (!isChecklist && recommended > 1)
    return fail(
      "A choice takes one recommended option at most: mark only the one you recommend.",
    );
  const files = filesOf(
    [args.context, ...options.map((o) => o.preview)],
    args.files ?? {},
  );
  const q: Question = {
    id,
    thread: args.thread,
    text: args.question.trim(),
    context: args.context?.trim() || undefined,
    options: options.length > 0 ? options : undefined,
    multiSelect: isChecklist ? true : undefined,
    status: "open",
    askedAt: old?.askedAt ?? now,
    ...(args.row ? { askedIn: args.row } : {}),
    ...(files === undefined ? {} : { files }),
    ...(old === undefined
      ? {}
      : {
          revision: (old.revision ?? 0) + 1,
          revisedAt: now,
          changed: args.changed?.trim(),
          versions: [...(old.versions ?? []), versionAsked(old)],
        }),
  };
  let b: Book =
    old === undefined
      ? {
          ...book,
          questions: [...book.questions, q],
          nextQuestion: book.nextQuestion + 1,
        }
      : {
          ...book,
          questions: book.questions.map((x) => (x.id === id ? q : x)),
        };
  b = ensure(b, [args.thread], now, true);
  const reopened = old !== undefined && old.status !== "open";
  // While the question waits, the thread's status is the user's: the one Claude set before is dropped,
  // and Claude sets a new one once nothing waits.
  if (old === undefined || reopened)
    b = withThread(b, args.thread, (x) => ({ ...x, state: undefined }));
  const event = old === undefined ? "asked" : "revised";
  // A choice with no recommendation leaves the user to weigh it alone: say so, so the next ask names one.
  const nudge =
    !isChecklist && options.length > 0 && recommended === 0
      ? ` No option is marked recommended: unless you truly have no view, revise ${id} with recommended: true on the one you recommend.`
      : "";
  b = addEvents(
    touched(b, args.thread, now),
    args.thread,
    [{ event, detail: q.changed ?? q.text, question: id }],
    now,
  );
  return {
    book: b,
    message:
      old === undefined
        ? `Asked ${id} in [[${args.thread}]]. Write the question in your reply too, under that thread's tag and its own, as the tag line \`[[${args.thread}]] [[${id}]]\`, citing ${id}. Tag what you say about it later with [[${id}]] too, so its subthread holds it.${nudge}`
        : reopened
          ? `Reopened ${id} in [[${args.thread}]] as ${versionOf(q.revision)}; it waits on the user again, and its card keeps the earlier ${old.status === "answered" ? "answer" : "retraction"} under ${versionOf(old.revision)}.${nudge}`
          : `Revised ${id} in [[${args.thread}]] (${versionOf(q.revision)}); it waits on the user again, and its card says what changed.${nudge}`,
  };
};

export type SettleArgs = {
  question: string;
  answer?: string;
  retract?: string;
  hold?: string;
  // With an answer to a choice or checklist: the options it picks, by label or 1-based number.
  picks?: (string | number)[];
};

// The options a settle names as picked, by label (case ignored) or 1-based number, as labels in the
// options' order; a string naming none of them.
const picksOf = (
  q: Question,
  picks: readonly (string | number)[],
): string[] | string => {
  const labels = optionsOf(q).map((o) => o.label);
  if (labels.length === 0) return `${q.id} has no options to pick.`;
  const found = new Set<string>();
  for (const p of picks) {
    const n =
      typeof p === "number" ? p : /^\d+$/.test(p.trim()) ? Number(p) : NaN;
    const label = Number.isInteger(n)
      ? labels[n - 1]
      : labels.find((l) => l.toLowerCase() === String(p).trim().toLowerCase());
    if (label === undefined)
      return `${q.id} has no option ${JSON.stringify(p)}. Its options: ${labels.map((l, i) => `${i + 1}. ${l}`).join("; ")}.`;
    found.add(label);
  }
  if (q.multiSelect !== true && found.size > 1)
    return `${q.id} is a choice: give at most one pick.`;
  return labels.filter((l) => found.has(l));
};

// What a thread's status needs once a question of it is settled or put on hold: a thread left with
// nothing waiting and no status of Claude's needs one, and a status still naming the question says the
// thread waits on what no longer waits. Empty when it needs nothing.
const statusAfter = (b: Book, q: Question): string => {
  const t = threadOf(b, q.thread);
  const state = t?.state;
  const shown = t === undefined ? "" : stateOf(b, t);
  return t !== undefined && t.status === "open" && shown === ""
    ? ` [[${q.thread}]] has no status now that nothing waits on the user: set one now with mcp__threads__thread: status, to what is happening on it now, or, when its work is done, close with its outcome alone, which becomes the status the list shows.`
    : state !== undefined &&
        shown === state &&
        new RegExp(`\\b${q.id}\\b`).test(state)
      ? ` [[${q.thread}]]'s status still reads "${state}": update it now with mcp__threads__thread: status, to what is happening on it now, or, when its work is done, close with its outcome alone, which becomes the status the list shows.`
      : "";
};

// Puts an open question on hold with the reason: it stays open, waits on nobody, and its thread's
// status is Claude's again. Held again, its reason changes. A reply of the user's is handled by the
// hold, as by a revision: the question no longer reads as replied to, until they reply again.
const holdQuestion = (
  book: Book,
  q: Question,
  reason: string,
  now: number,
): Outcome => {
  if (q.status !== "open")
    return {
      book,
      isError: true,
      message: `${q.id} is already ${q.status}: only an open question can be put on hold.`,
    };
  // Held now, the answer on its way would arrive as a reply to a question already put aside.
  if (q.onItsWay)
    return {
      book,
      isError: true,
      message: `${q.id} has the user's answer on its way${q.sent === undefined ? "" : ` ("${q.sent.text}")`}, queued: it reaches you after this call or once the turn ends. Wait for it before putting ${q.id} on hold.`,
    };
  let b: Book = {
    ...book,
    questions: book.questions.map((x) => {
      if (x.id !== q.id) return x;
      const { sent: _, ...rest } = x;
      return { ...rest, hold: { reason, at: now } };
    }),
  };
  b = addEvents(
    touched(b, q.thread, now),
    q.thread,
    [{ event: "held", detail: reason, question: q.id }],
    now,
  );
  return {
    book: b,
    message: `${q.id} ${q.hold === undefined ? "put" : "kept"} on hold: it waits on nobody until you ask it again (mcp__threads__ask revise: ${q.id}), and the user can still answer it.${statusAfter(b, q)}`,
  };
};

export const settle = (book: Book, args: SettleArgs, now: number): Outcome => {
  const fail = (message: string): Outcome => ({ book, isError: true, message });
  const q = questionOf(book, args.question);
  if (q === undefined) return fail(`No question ${args.question}.`);
  const answer = args.answer?.trim();
  const retract = args.retract?.trim();
  const hold = args.hold?.trim();
  if ([answer, retract, hold].filter(Boolean).length !== 1)
    return fail("Give one of answer, retract or hold, with its text.");
  if (args.picks !== undefined && !answer)
    return fail("Give picks only with an answer.");
  if (hold) return holdQuestion(book, q, hold, now);
  const picked = args.picks === undefined ? undefined : picksOf(q, args.picks);
  if (typeof picked === "string") return fail(picked);
  const status = answer ? "answered" : "retracted";
  const resolution = (answer ?? retract) as string;
  // The picks given, or none: an answer settled again without them no longer names the old ones.
  const withPicks = (x: Question): Question => {
    const { picks: _, ...rest } = x;
    return picked === undefined ? rest : { ...rest, picks: picked };
  };
  if (q.status === status) {
    if (picked === undefined || picked.join("\n") === q.picks?.join("\n"))
      return { book, message: `${q.id} was already ${q.status}.` };
    return {
      book: {
        ...book,
        questions: book.questions.map((x) =>
          x.id === q.id ? withPicks(x) : x,
        ),
      },
      message: `${q.id} was already ${q.status}; its picks are recorded.`,
    };
  }
  // Settled the other way before: the settle was a mistake, so its event reads as the new one. Only the
  // latest settle's event changes: a settle of a version before a reopen stands.
  if (q.status !== "open")
    return {
      book: withThread(
        {
          ...book,
          questions: book.questions.map((x) =>
            x.id === q.id ? withPicks({ ...x, status, resolution }) : x,
          ),
        },
        q.thread,
        (t) => {
          const last = t.events.findLastIndex(
            (e) =>
              e.question === q.id &&
              (e.event === "answered" || e.event === "retracted"),
          );
          return {
            ...t,
            updatedAt: now,
            events: t.events.map((e, i) =>
              i === last ? { ...e, event: status, detail: resolution } : e,
            ),
          };
        },
      ),
      message: `${q.id} was ${q.status}; now ${status}.`,
    };
  let b: Book = {
    ...book,
    questions: book.questions.map((x) =>
      x.id === q.id
        ? withPicks({ ...x, status, resolution, settledAt: now })
        : x,
    ),
    finishedTurn: book.turn.n,
  };
  b = addEvents(
    touched(b, q.thread, now),
    q.thread,
    [
      {
        event: status,
        detail: resolution,
        question: q.id,
        // Settling what the user sent records their own act, which is no news to them.
        ...(answer && q.sent !== undefined ? { read: true } : {}),
      },
    ],
    now,
  );
  const { book: unblockedBook, note } = unblock(
    b,
    q.id,
    `${q.id} was ${status}: "${resolution}"`,
    now,
  );
  return {
    book: unblockedBook,
    message: `${q.id} ${status}.${statusAfter(b, q)}${note}`,
  };
};

// ---- Recall: a thread's own history, for catching up on it without the session's transcript.

// A time as recall gives it, in UTC to the minute.
const recallTime = (at: number) =>
  new Date(at).toISOString().slice(0, 16).replace("T", " ");

// One entry of a thread's history as recall gives it: who wrote a message and when, or what happened.
const recallLine = (x: Entry, thread: string): string => {
  const time = recallTime(x.at);
  if (x.kind === "event")
    return `${time} (${x.event}${x.question === undefined ? "" : ` ${x.question}`}${x.detail === undefined ? "" : `: ${x.detail}`})`;
  const sub = x.sub?.length ? ` [${x.sub.join(", ")}]` : "";
  // A message of another thread that names this one says where it is.
  const where = x.threads.includes(thread)
    ? ""
    : ` (in ${tagList(x.threads.length > 0 ? x.threads : x.home)}, naming this thread)`;
  const who =
    x.kind === "prompt"
      ? "User"
      : x.kind === "relayed"
        ? `From ${x.source ?? "elsewhere"} (not the user's own words)`
        : "Claude";
  return `${time} ${who}${where}${sub}:\n${x.text}`;
};

// What a recall opens with: the thread's title, state and summary.
const recallHead = (book: Book, t: Thread) =>
  `[[${t.id}]] ${t.title} (${t.status === "open" ? `open: ${stateOf(book, t) || "no status"}` : `closed: ${t.outcome ?? ""}`})\nSummary: ${t.summary || "none"}`;

// A thread's history for recall: its own entries, and the messages in other threads that name it inline,
// in the order they came.
const recallEntries = (book: Book, id: string): Entry[] => {
  const tag = `[[${id}]]`;
  const mentions = book.messages.filter(
    (m) => !m.threads.includes(id) && m.text.includes(tag),
  );
  return [...historyOf(book, id), ...mentions].sort((x, y) => x.id - y.id);
};

// A thread's own messages and events as written, newest first until `limit` characters, shown oldest
// first; `before` an entry id pages further back. Undefined for no such thread.
export const recallVerbatim = (
  book: Book,
  id: string,
  limit: number,
  before?: number,
): string | undefined => {
  const t = threadOf(book, id);
  if (t === undefined) return undefined;
  const all = recallEntries(book, id).filter(
    (x) => before === undefined || x.id < before,
  );
  const shown: string[] = [];
  let size = 0;
  let oldest: number | undefined;
  for (let i = all.length - 1; i >= 0; i--) {
    const line = recallLine(all[i], id);
    if (shown.length > 0 && size + line.length > limit) break;
    shown.unshift(line.length > limit ? `${line.slice(0, limit)}…` : line);
    size += line.length;
    oldest = all[i].id;
  }
  const left = all.length - shown.length;
  return [
    recallHead(book, t),
    shown.length === 0 ? "Nothing in its history here." : shown.join("\n\n"),
    left > 0
      ? `${left} older ${left === 1 ? "entry" : "entries"} left out: recall again with before: ${oldest} for them.`
      : "That is its whole history.",
  ].join("\n\n");
};

// The thread's history for a digest: the head, then its entries oldest first, the oldest dropped to stay
// within `limit` characters. Undefined for no such thread.
export const recallSource = (
  book: Book,
  id: string,
  limit: number,
): string | undefined => {
  const t = threadOf(book, id);
  if (t === undefined) return undefined;
  const lines = recallEntries(book, id).map((x) => recallLine(x, id));
  let size = 0;
  let from = lines.length;
  while (from > 0 && size + lines[from - 1].length <= limit)
    size += lines[--from].length;
  return [
    recallHead(book, t),
    ...(from > 0 ? [`(${from} older entries left out)`] : []),
    ...lines.slice(from),
  ].join("\n\n");
};

// The thread caught up since the latest compaction: no nudge to recall it until the next.
export const noteRecalled = (book: Book, id: string): Book =>
  book.compacted === undefined
    ? book
    : withThread(book, id, (t) => ({ ...t, recalled: book.compacted!.before }));

// How many of a thread's messages the latest compaction dropped from Claude's context, when Claude has
// not caught up on it since: 0 when the compaction kept its latest message, Claude replied under it or
// recalled it since, or it held nothing before the compaction.
export const forgotten = (book: Book, t: Thread): number => {
  const c = book.compacted;
  if (c === undefined || (t.recalled ?? -1) >= c.before) return 0;
  const messages = historyOf(book, t.id).filter((x) => x.kind !== "event");
  const earlier = messages.filter((m) => m.id < c.before);
  if (earlier.length === 0 || c.kept.includes(earlier[earlier.length - 1].id))
    return 0;
  if (messages.some((m) => m.id >= c.before && m.kind === "reply")) return 0;
  return earlier.filter((m) => !c.kept.includes(m.id)).length;
};

// What the model reads beside each of the user's prompts: the open threads and the questions waiting on
// the user, so it settles what the prompt answers and drops what went stale.
export const promptContext = (
  book: Book,
  prompt: string,
  isPersons = true,
): string => {
  const open = ordered(book).filter((t) => t.status === "open");
  const lines = [
    open.length > 0
      ? `[threads] Open threads: ${open.map((t) => `[[${t.id}]] ${t.title}`).join("; ")}.`
      : "[threads] No thread is open.",
  ];
  const idle = open
    .flatMap((t) => {
      const n = idleFor(book, t);
      return n === undefined ? [] : [{ t, n }];
    })
    .sort((a, b) => b.n - a.n)
    .slice(0, IDLE_SHOWN)
    .map(({ t, n }) => {
      // What it waits for is in its status and summary, which a compaction may have dropped.
      const first = (t.summary ?? "").split("\n")[0].trim();
      const summary =
        first.length > IDLE_SUMMARY
          ? `${first.slice(0, IDLE_SUMMARY - 1)}…`
          : first;
      return `- [[${t.id}]] ${t.title} (${n} prompts). Status: ${t.state ?? "none"}${summary ? ` Summary: ${summary}` : ""}`;
    });
  if (idle.length > 0)
    lines.push(
      "Idle threads: if the work of one is done, here or under another thread, close it with its outcome. If its status no longer says what is happening on it, update the status. If it is still accurate, set it again unchanged, which confirms it, and the thread is named less often. Never write a message in a thread only to say that nothing changed.",
      ...idle,
    );
  const freed = open.filter((t) => t.unblocked !== undefined);
  if (freed.length > 0)
    lines.push(
      `Unblocked threads: ${freed.map((t) => `[[${t.id}]] (${t.unblocked})`).join("; ")}. ${TAKE_UP}`,
    );
  // The threads the prompt names whose messages the latest compaction took out of Claude's context.
  const lost = [...new Set(promptRefs(book, prompt).threads)].flatMap((id) => {
    const t = threadOf(book, id);
    const n = t === undefined ? 0 : forgotten(book, t);
    return n > 0
      ? [`[[${id}]] (${n} ${n === 1 ? "message" : "messages"})`]
      : [];
  });
  if (lost.length > 0)
    lines.push(
      `Lost to the last compaction: ${lost.join(", ")}. Before acting on such a thread, catch up with mcp__threads__recall: a digest of what it decided and where it stands, or verbatim: true for exact words.`,
    );
  const waiting = openQuestions(book);
  const refs = promptRefs(book, prompt);
  if (waiting.length > 0) {
    lines.push("Questions waiting on the user:");
    for (const q of waiting)
      lines.push(
        `- ${q.id} in [[${q.thread}]]: ${q.text}${
          // The prompt that carries the reply delivers it: its context need not repeat it, and a queued
          // prompt's context reaches the model before the prompt does.
          deliveredReply(q) !== undefined && !refs.questions.includes(q.id)
            ? ` (the user replied: "${deliveredReply(q)!.text}"; settle it with that answer, which may be one they proposed rather than one of its options; if they asked about it instead, or proposed something you need to work out with them first, answer them and revise it with mcp__threads__ask revise: ${q.id}, so that it says what you clarified, with their proposal among its options, and waits on them again)`
            : q.hold !== undefined
              ? ` (on hold: ${q.hold.reason}; it waits on nobody until you ask it again with mcp__threads__ask revise: ${q.id})`
              : ""
        }${
          isStale(book, q)
            ? ` (stale: its thread has been idle for ${idleTurns(book, threadOf(book, q.thread))} prompts since other work finished; retract it if it no longer matters, put it on hold if it waits on your work rather than the user, and otherwise leave it as it is)`
            : ""
        }`,
      );
  }
  // The message is named by its opening words: Claude Code can send several prompts as one user
  // message (one an interrupt cut off, then the next), with only the last one's context.
  const named = `The message that begins "${clipLine(prompt.trim().replace(/\s+/g, " "), 40).replace(/ …$/, "…")}"`;
  if (isPersons)
    lines.push(
      refs.threads.length > 0
        ? `The user filed ${named.replace(/^The/, "the")} under ${tagList(refs.threads)}. If it is about other threads too, file it there as well (mcp__threads__file with prompts: true; with quote and words from it, ${SEVERAL}, or for an earlier one).`
        : `${named} has no tag, so it is in no thread yet. File it under each thread it is about with mcp__threads__file and prompts: true (with quote and words from it, ${SEVERAL}), opening a thread for it first when none fits, before the turn ends.`,
    );
  if (refs.subs.length > 0)
    lines.push(
      `${named} is about ${refs.subs.join(", ")}, whose tag it opens with, so it does not answer ${refs.subs.length > 1 ? "them" : "it"}. Where it asks you for work before the user can answer (a change, a fix, more to show them), put ${refs.subs.length > 1 ? "each" : "it"} on hold (mcp__threads__settle hold: the work) until the work is done, then ask again with mcp__threads__ask revise; where it asks about the question, answer it and revise the question.`,
    );
  if (refs.questions.length > 0)
    lines.push(
      `${named} answers ${refs.questions.join(", ")}, each on its line: settle each with that answer, unless the answer asks for more. An answer may be one the user proposed rather than one of the options. Where it asks about the question instead, or proposes something you need to work out with them first, answer it, then revise the question with mcp__threads__ask revise: ${refs.questions.join(" or ")}, so that it says what you clarified, with their proposal among its options, and waits on the user again.`,
    );
  // A message about a question already settled may change the answer the user gave to it.
  const settled = [...refs.subs, ...refs.questions].filter(
    (id, i, all) =>
      all.indexOf(id) === i && questionOf(book, id)?.status !== "open",
  );
  if (settled.length > 0)
    lines.push(
      `${settled.map((id) => `${id} is already ${questionOf(book, id)!.status}`).join(", and ")}. Where ${named.replace(/^The/, "the")} changes the answer the user gave, or takes ${settled.length > 1 ? "one" : "it"} up again, ask it again in place with mcp__threads__ask revise: ${settled.join(" or ")} and reopen: true, with what they proposed among its options, then settle it once they answer.`,
    );
  lines.push(
    "Before you go on, settle (mcp__threads__settle) each question this message answers or makes moot, and close (mcp__threads__thread) each thread that is done; when there is none, go on.",
  );
  return lines.join("\n");
};

// Whether a status says its thread waits on the user ("Waiting on the user's look", "Awaiting your
// call", "Needs your review"): only open questions show as waiting on the user, marked beside the
// status, so such a thread needs one. The user must be what it waits on, not a word further on
// ("Waiting on the build, then reporting to you"); waiting on anything else is a status like any.
export const waitsOnUser = (state: string) =>
  /\b(?:(?:wait\w*|blocked)\s+(?:on|for)|await\w*|needs?)\s+(?:the user\b|you\b|your\b)/i.test(
    state,
  );

// The open threads whose status says they wait on the user and that ask nothing.
const unaskedWaits = (book: Book): Thread[] =>
  book.threads.filter(
    (t) =>
      t.status === "open" &&
      // An active thread's own words, not the blockers its status names after them.
      waitsOnUser(isActive(book, t) ? t.state! : stateOf(book, t)) &&
      openQuestions(book, t.id).length === 0,
  );

const UNASKED =
  "Only open questions show as waiting on the user, marked beside the status: ask what you wait on with mcp__threads__ask (a checklist of to-dos for a check or a look, a choice for a decision), or, if nothing waits on them, change the status to what does.";

// The open threads that neither are blocked nor have a question waiting on the user: a status of
// Claude's, or none, or unblocked and not taken up. The stop check refuses the turn's end while any is
// left: the user wants Claude woken up whenever it ends a turn with an open, unblocked thread. A thread a
// tag opened without a title is the untitled check's. An active thread (isActive) is blocked still: its
// status of Claude's lapses as the turn ends.
export const unblockedThreads = (book: Book): Thread[] =>
  book.threads.filter(
    (t) =>
      t.status === "open" &&
      !t.isUntitled &&
      derivedStatus(book, t) === undefined &&
      blockersOf(book, t).length === 0,
  );

// The user's messages of this turn that are in no thread: untagged, and not filed since.
const unfiledThisTurn = (book: Book): Piece[] => {
  const turn = new Set(book.turn.loose ?? []);
  return (book.unfiled ?? []).filter((m) => turn.has(m.id));
};

// The stop check's turn ends in a row: QUIET_STOPS turn ends with no tool call that ran between them end
// the turn whatever is left. A refused turn end counts one; a tool call of the main conversation that ran
// clears the count, and one that a hook refused leaves it, so that a turn whose calls are all refused
// ends too.
// Claude Code's own cap (a hook that blocks 9 turn ends in a row, checked against 2.1.352) is above it.
export const QUIET_STOPS = 3;

// The book with the count of refused turn ends since Claude's last tool call set to n.
export const withQuietStops = (book: Book, n: number): Book => {
  if ((book.turn.quietStops ?? 0) === n) return book;
  const { quietStops: _, ...turn } = book.turn;
  return { ...book, turn: n === 0 ? turn : { ...turn, quietStops: n } };
};

// The end of a turn: undefined when it may end, else the refusal. The count of refused ends goes up
// by one with each refusal; QUIET_STOPS ends in a row with no tool call that ran between them end it anyway.
export const stopTurn = (
  book: Book,
  opts: StopOptions = {},
): { book: Book; refusal: string | undefined } => {
  const problem = stopProblems(book, opts);
  const n = (book.turn.quietStops ?? 0) + 1;
  if (problem === undefined || n >= QUIET_STOPS)
    return { book: withQuietStops(book, 0), refusal: undefined };
  return {
    book: withQuietStops(book, n),
    refusal: `${problem}\nThe turn cannot end while any of this is left. ${QUIET_STOPS} turn ends in a row with no tool call that ran between them end it anyway, and a refused call does not count (this is ${n} of ${QUIET_STOPS}).`,
  };
};

// Whether a tool call has something to tell Claude: untagged text, reply text or narration, that no tool
// result has told Claude of yet.
export const hasUntold = (book: Book): boolean =>
  book.turn.untagged.some((p) => p.told !== true);

// A tool call of the main conversation that ran: the count of refused turn ends goes, and untagged text
// that no tool result has told Claude of yet is told now, in the note: reply text with no tag line, and
// narrations. The note is a hint: the stop check asks for the text to be filed at the turn's end. A call a hook refused changes
// nothing: the count stays, and its result cannot carry the note, which waits for the next call that runs.
// How long a thread may stay unblocked with no status of Claude's before the next tool result reminds
// Claude of it, once: the user's choice.
export const UNBLOCK_REMIND_MS = 60_000;

// The open threads unblocked at least UNBLOCK_REMIND_MS before `now` that Claude has not changed since,
// that wait on nothing again, and that no tool result has reminded Claude of.
export const lateUnblocked = (book: Book, now: number): Thread[] =>
  book.threads.filter(
    (t) =>
      t.status === "open" &&
      t.unblocked !== undefined &&
      t.unblockedAt !== undefined &&
      t.unblockReminded !== true &&
      t.state === undefined &&
      derivedStatus(book, t) === undefined &&
      now - t.unblockedAt >= UNBLOCK_REMIND_MS,
  );

export const toolCalled = (
  book: Book,
  didRun = true,
  now = 0,
): { book: Book; note?: string } => {
  if (!didRun) return { book };
  let b = withQuietStops(book, 0);
  const late = lateUnblocked(b, now);
  const reminder =
    late.length === 0
      ? []
      : [
          `[threads] Unblocked over a minute ago and not taken up since (its status is still the one the plugin drew from what freed it): ${late
            .map((t) => `[[${t.id}]] (${t.unblocked})`)
            .join(
              "; ",
            )}. Set each one's status to what you are doing on it now, or block it again, or close it.`,
        ];
  for (const t of late)
    b = withThread(b, t.id, (x) => ({ ...x, unblockReminded: true }));
  const untold = b.turn.untagged.filter((p) => p.told !== true);
  if (untold.length === 0)
    return reminder.length === 0
      ? { book: b }
      : { book: b, note: reminder.join("\n") };
  const narrated = untold.filter((p) => p.narration === true);
  const untagged = untold.filter((p) => p.narration !== true);
  const quote = (p: Piece) => `“${clipLine(p.text.replace(/\s+/g, " "), 200)}”`;
  // With one block of untagged text this turn, a call with no quote files it; with several, a quote picks one.
  const howToFile =
    b.turn.untagged.length === 1
      ? "no quote: it is this turn's only untagged text"
      : "quote: its opening words, as quoted here";
  const notes = [
    ...reminder,
    ...(narrated.length === 0
      ? []
      : [
          `[threads] Your update to the user came as narration: ${narrated
            .map(quote)
            .join(
              " ",
            )} The message before this call held no reply text, only this narration, which the terminal showed from your thinking. It has no tag line, since a narration carries none, so no thread holds it yet. Its words, quoted here as recorded, can differ from the words you wrote: quote from them, not from your memory of your text. File it under the threads it is about with mcp__threads__file (${howToFile}), rather than write it again.`,
        ]),
    ...(untagged.length === 0
      ? []
      : [
          `[threads] Your reply text before this call has no [[thread]] tag line, so no thread holds it: ${untagged
            .map(quote)
            .join(
              " ",
            )} File it under the threads it is about with mcp__threads__file (${howToFile}), and start each note between tool calls with a tag line.`,
        ]),
  ];
  return {
    book: {
      ...b,
      turn: {
        ...b.turn,
        untagged: b.turn.untagged.map((p) => ({ ...p, told: true })),
      },
    },
    note: notes.join("\n"),
  };
};

// A narration: a thinking block with text whose signature names its kind "narration". Under thinking
// display "updates", Claude Code shows one in the terminal as Claude's message to the user; ordinary
// thinking comes with no text there (checked against Claude Code 2.1.352).
export const narrationOf = (
  content: readonly unknown[],
): string | undefined => {
  const texts = content.flatMap((block) => {
    if (block === null || typeof block !== "object") return [];
    const x = block as {
      type?: unknown;
      thinking?: unknown;
      signature?: unknown;
    };
    if (x.type !== "thinking" || typeof x.thinking !== "string") return [];
    const text = x.thinking.trim();
    return text !== "" && isNarration(x.signature) ? [text] : [];
  });
  return texts.length > 0 ? texts.join("\n\n") : undefined;
};

// Whether a thinking block's signature names the kind "narration" in its header.
const isNarration = (signature: unknown): boolean => {
  if (typeof signature !== "string") return false;
  try {
    const head = signature.slice(0, 64).replace(/-/g, "+").replace(/_/g, "/");
    return atob(head.slice(0, head.length - (head.length % 4))).includes(
      "narration",
    );
  } catch {
    return false;
  }
};

// A narration of the main conversation: a piece of the turn's untagged text, which no tag line files,
// whatever threads the turn's reply text went on under. Claude files it with mcp__threads__file, as any
// untagged text.
export const recordNarration = (
  book: Book,
  text: string,
  uuid: string | undefined,
  now: number,
): Book => ({
  ...book,
  turn: {
    ...book.turn,
    untagged: [...book.turn.untagged, { text, uuid, at: now, narration: true }],
  },
});

// What the end of a turn still needs, by kind: see stopChecks.
export type StopKind =
  | "untagged"
  | "untitled"
  | "replied"
  | "unasked"
  | "unfiled"
  | "unblocked"
  | "unwatched";
export type StopCheck = { kind: StopKind; text: string };
// inFlightKnown: false when the turn's end did not list the background work in flight, so that the book's
// running tasks may have ended unseen, and the unwatched check is left out rather than name them.
export type StopOptions = { inFlightKnown?: boolean };

// The terms the instructions, the tool descriptions, the tool results and the refusals share, stated once.
// Reply text: what the terminal shows of Claude's writing, every bit of which a thread must hold.
export const REPLY_TEXT =
  "Your reply is all the text you write in the main conversation outside thinking and tool calls: the turn's last message and every note between tool calls, however short, since the terminal shows each.";
// An update that came as narration, which no tag line can file.
export const NARRATION_RULE =
  "An update that the terminal shows from your thinking (a narration) carries no tag line, even when you wrote one: it is untagged text, which a tool result quotes back to you in its recorded words, which can differ from the words you wrote. File it under its threads with `mcp__threads__file`, quoting the recorded words (or with no quote when it is the turn's only untagged text), rather than write it again.";
// Which of the user's messages a turn holds.
export const TURN_MESSAGES =
  'the message that started the turn and every one that arrived while it ran (shown as "The user sent a new message while you were working"), tagged or not';
// When prompts: true is enough and when a quote is needed.
export const SEVERAL = `when the turn holds several messages of the user's (${TURN_MESSAGES})`;

// What the end of a turn still needs: untagged text to file, threads a tag opened without a title,
// replies of the user's to questions that Claude neither settled nor revised, threads whose status says
// they wait on the user with no open question, the user's messages of the turn in no thread, open
// threads that are neither blocked nor waiting on the user, and background work running that no open
// thread is blocked on (unwatchedTasks). Empty when nothing is missing.
export const stopChecks = (
  book: Book,
  { inFlightKnown = true }: StopOptions = {},
): StopCheck[] => {
  const problems: StopCheck[] = [];
  if (book.turn.untagged.length > 0) {
    const quoted = book.turn.untagged.map((p) => {
      const line = p.text.split("\n")[0];
      return `- “${clipLine(line, 80)}”${p.narration === true ? " (came as narration)" : ""}`;
    });
    problems.push({
      kind: "untagged",
      text: `Your reply text this turn has ${quoted.length === 1 ? "this block" : "these blocks"} before any [[thread]] tag line, so no thread holds ${quoted.length === 1 ? "it" : "them"}:\n${quoted.join("\n")}\nOnly tag lines in reply text count: a tag in your thinking, or a section you planned but did not write, files nothing.${book.turn.untagged.some((p) => p.narration === true) ? " Text marked as narration came as a thinking block that the terminal showed as your message: it carries no tag line even when you wrote one, so file it rather than write it again." : ""} Call mcp__threads__file with the threads this text was about and no quote to file it all there${quoted.length === 1 ? "" : ", or, to file a block alone, with quote: its opening words"}. If a section you meant to write is not among the quoted text, write it now under its tag. From now on, start the first text of every turn with a tag line, and start a new one wherever the text moves to another thread: a short note between tool calls is reply text too.`,
    });
  }
  const untitled = book.threads.filter(
    (t) => t.isUntitled && t.status === "open",
  );
  if (untitled.length > 0)
    problems.push({
      kind: "untitled",
      text: `A tag opened ${untitled.map((t) => `[[${t.id}]]`).join(", ")} with no title. Give each a title, a summary and a status with mcp__threads__thread, or file its text under an existing thread.`,
    });
  // A reply still on its way from the browser reaches Claude after the turn, as a prompt of its own.
  const replied = book.questions.filter(
    (q) => q.status === "open" && deliveredReply(q) !== undefined,
  );
  if (replied.length > 0) {
    const listed = replied.map((q) => {
      const line = deliveredReply(q)!.text.split("\n")[0];
      return `- ${q.id} in [[${q.thread}]]: “${clipLine(line, 80)}”`;
    });
    problems.push({
      kind: "replied",
      text: `The user replied to ${replied.length === 1 ? "this question" : "these questions"}, and you neither settled nor revised ${replied.length === 1 ? "it" : "them"}:\n${listed.join("\n")}\nA question with a reply no longer shows as waiting on the user. Settle each the reply answers (mcp__threads__settle with its answer, or a retraction with their words if they tabled it). Where they deferred it, asked about it or asked for something instead of answering, answer them and revise it with mcp__threads__ask revise: its id, so it waits on them again.`,
    });
  }
  const unasked = unaskedWaits(book);
  if (unasked.length > 0)
    problems.push({
      kind: "unasked",
      text: `${unasked.length === 1 ? "This thread's status says it waits" : "These threads' statuses say they wait"} on the user, with no open question:\n${unasked.map((t) => `- [[${t.id}]]: “${stateOf(book, t)}”`).join("\n")}\n${UNASKED}`,
    });
  const quoted = (pieces: Piece[]) =>
    pieces.map((p) => `- “${clipLine(p.text.split("\n")[0], 80)}”`).join("\n");
  const unfiled = unfiledThisTurn(book);
  if (unfiled.length > 0)
    problems.push({
      kind: "unfiled",
      text: `${unfiled.length === 1 ? "This message of the user's from this turn is" : "These messages of the user's from this turn are"} in no thread yet:\n${quoted(unfiled)}\nFile each under the threads it is about with mcp__threads__file and prompts: true (with quote: words from it, ${SEVERAL}), opening a thread for it first when none fits.`,
    });
  const asked = new Set(unasked.map((t) => t.id));
  const loose = unblockedThreads(book).filter((t) => !asked.has(t.id));
  if (loose.length > 0)
    problems.push({
      kind: "unblocked",
      text: `${loose.length === 1 ? "This open thread is" : "These open threads are"} neither blocked nor waiting on a question to the user:\n${loose
        .map(
          (t) =>
            `- [[${t.id}]]: ${t.unblocked !== undefined ? `unblocked (${t.unblocked}), and not taken up` : t.state !== undefined ? `“${t.state}”` : "no status"}`,
        )
        .join(
          "\n",
        )}\nBefore the turn ends, settle each one. If you can do its work now, do it. If its work is done, close it with its outcome (mcp__threads__thread close). If it waits on something other than the user, block it on that with blocked_by: another thread, a question, background work or a scheduled job by its id, the pending wakeup, or another session. If it waits on the user (a decision, a check, a look, their verdict), ask them with mcp__threads__ask. A status alone does not settle it.`,
    });
  const unwatched = inFlightKnown ? unwatchedTasks(book) : [];
  if (unwatched.length > 0)
    problems.push({
      kind: "unwatched",
      text: `${unwatched.length === 1 ? "This background work runs" : "These background tasks run"} with no open thread blocked on ${unwatched.length === 1 ? "it" : "them"}:\n${unwatched
        .map(
          (x) =>
            `- ${x.id}${x.description !== "" ? `: “${clipLine(x.description.split("\n")[0], 80)}”` : ""}`,
        )
        .join(
          "\n",
        )}\nBlock the thread whose work ${unwatched.length === 1 ? "it does" : "each does"} on it (mcp__threads__thread with blocked_by: its id), so that the thread is taken up when it ends. If it does the work of no open thread, open a thread for that work and block it there. If nothing needs it any more, stop it (TaskStop).`,
    });
  return problems;
};

// The main conversation's background work still running that no open thread is blocked on: background
// commands, monitors, workflows and subagents. Scheduled jobs are left out: a cron job or a wakeup is
// often a loop's own pacing, which no thread waits on. Work that a subagent started is watched through
// it: a thread blocked on that subagent, or on one above it, is enough, while that one still runs.
export const unwatchedTasks = (book: Book): BackgroundTask[] => {
  const watched = new Set(
    book.threads
      .filter((t) => t.status === "open")
      .flatMap((t) => t.blockedBy ?? []),
  );
  const tasks = book.tasks ?? [];
  const isWatched = (x: BackgroundTask): boolean => {
    const seen = new Set<string>();
    for (
      let at: BackgroundTask | undefined = x;
      at !== undefined && !seen.has(at.id);
      at =
        at.parent === undefined
          ? undefined
          : tasks.find((y) => y.id === at?.parent)
    ) {
      if (watched.has(at.id) && (at === x || at.ended === undefined))
        return true;
      seen.add(at.id);
    }
    return false;
  };
  return tasks.filter(
    (x) => x.ended === undefined && !x.scheduled && !isWatched(x),
  );
};

export const stopProblems = (
  book: Book,
  opts: StopOptions = {},
): string | undefined => {
  const problems = stopChecks(book, opts);
  return problems.length > 0
    ? `[threads] ${problems.map((p) => p.text).join("\n")}`
    : undefined;
};

// The links' address, which goes nowhere: a press on one is the plugin's to handle.
const TAG_HREF = "https://threads.invalid/";

// A line that opens or closes a fenced code block, and its fence.
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;
// What a line's inline references leave alone: code spans, links and autolinks, and bare addresses.
const NOT_PROSE =
  /(`+)[^`][\s\S]*?\1|!?\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)|<[^>\s]+>|https?:\/\/\S+/g;
// A Markdown link to an address in the session's shared folder, `[text](shared:report/summary.md)`, or an
// image there, `![a chart](shared:charts/spending.png)`, which the web page draws in the message.
// Its address may hold one level of balanced parentheses, as in CommonMark, as the page reads it.
const SHARED_LINK = /(!?)\[([^\]\n]*)\]\(shared:((?:[^()\s]|\([^()\s]*\))*)\)/g;
const CODE_SPAN = /(`+)[^`][\s\S]*?\1/g;

// A `shared:` address as a `file://` URL of the real path in the shared folder at root, or undefined for
// one that would leave it.
export const sharedHref = (root: string, path: string): string | undefined => {
  const segments = path.replace(/^\/+/, "").split("/");
  const decoded = segments.map((x) => {
    try {
      return decodeURIComponent(x);
    } catch {
      return x;
    }
  });
  if (decoded.some((x) => x === "." || x === ".." || x.includes("\\")))
    return undefined;
  const base = root.replace(/\/+$/, "").split("/").map(encodeURIComponent);
  // Parentheses escaped too, so that the Markdown link around it ends where it should.
  const encode = (x: string) =>
    encodeURIComponent(x).replace(
      /[()]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  return `file://${[...base, ...decoded.map(encode)].join("/")}`;
};

// A reply's text with each link to a `shared:` address, outside code, going to the file or folder itself
// at root, for the terminal, where a press on a `file://` link opens it.
export const sharedLinks = (text: string, root: string): string => {
  const swap = (prose: string) =>
    prose.replace(
      SHARED_LINK,
      (all: string, bang: string, label: string, path: string) => {
        const href = sharedHref(root, path);
        // In the terminal an image is a link to its file, named by its words or else its path.
        const words = bang && !label ? path.split("/").pop() || path : label;
        return href === undefined ? all : `[${words}](${href})`;
      },
    );
  let fence: string | undefined;
  return text
    .split("\n")
    .map((line) => {
      const f = FENCE.exec(line)?.[1];
      if (fence !== undefined) {
        if (f !== undefined && f[0] === fence[0] && f.length >= fence.length)
          fence = undefined;
        return line;
      }
      if (f !== undefined) {
        fence = f;
        return line;
      }
      let out = "";
      let at = 0;
      for (const m of line.matchAll(CODE_SPAN)) {
        out += swap(line.slice(at, m.index)) + m[0];
        at = (m.index ?? 0) + m[0].length;
      }
      return out + swap(line.slice(at));
    })
    .join("\n");
};

// A reference in prose: a thread's or question's `[[id]]`, or a question's bare id, as `q3`.
const INLINE_REF = new RegExp(
  `\\[\\[(${TAG_ID})\\]\\]|(?<![\\w-])(q\\d+)(?![\\w-])`,
  "g",
);

// Where a reference in prose goes: a thread, or a question's subthread within its thread.
export type Ref = { thread: string; question?: string };

// A line of prose with each reference that names a known thread or question written as a link, its
// text as written; the links, by href, are added to `refs`. Code spans and links are left alone.
const linkRefsIn = (
  line: string,
  book: Book,
  refs: Record<string, Ref>,
): string => {
  const link = (prose: string) =>
    prose.replace(INLINE_REF, (all: string, tag?: string, bare?: string) => {
      const id = (tag ?? bare) as string;
      const q = questionNamed(book, id);
      const thread =
        q?.thread ??
        (tag !== undefined && threadOf(book, tag) !== undefined
          ? tag
          : undefined);
      if (thread === undefined) return all;
      const href = `${TAG_HREF}ref/${id}`;
      refs[href] = q === undefined ? { thread } : { thread, question: q.id };
      return `[${all.replace(/[[\]\\]/g, "\\$&")}](${href})`;
    });
  let out = "";
  let at = 0;
  for (const m of line.matchAll(NOT_PROSE)) {
    out += link(line.slice(at, m.index)) + m[0];
    at = (m.index ?? 0) + m[0].length;
  }
  return out + link(line.slice(at));
};

// A reply's text for the main view with each tag line drawn as links, one per thread or question it
// names, that go to the section below it there; and the links, by href, with what each names. A tag
// whose thread holds the row unread reads `● plan`: the dot marks that thread's sections of the row read,
// and the name goes to the section, as `▸ plan` does once it is read. A question's tag is its thread's.
// In the prose, given the book, each `[[id]]` or question id (`q3`) that names a thread or question it
// holds is a link too, in `refs`, that opens that thread or the question's subthread; code is left alone.
export const linkTags = (
  text: string,
  book?: Book,
  unread: ReadonlySet<string> = new Set(),
): {
  text: string;
  links: Record<string, { section: number; id: string }>;
  marks: Record<string, string>;
  refs: Record<string, Ref>;
  tagged: string[];
} => {
  const links: Record<string, { section: number; id: string }> = {};
  const marks: Record<string, string> = {};
  const refs: Record<string, Ref> = {};
  const tagged = new Set<string>();
  let section = -1;
  // The fence of the code block the line is in, if it is in one.
  let fence: string | undefined;
  const lines = text.split("\n").map((line) => {
    // A tag line is one wherever it stands, as `sections` splits the reply.
    if (!TAG_LINE.test(line)) {
      const f = FENCE.exec(line)?.[1];
      if (fence !== undefined) {
        if (f !== undefined && f[0] === fence[0] && f.length >= fence.length)
          fence = undefined;
        return line;
      }
      if (f !== undefined) {
        fence = f;
        return line;
      }
      return book === undefined ? line : linkRefsIn(line, book, refs);
    }
    section += 1;
    return tagsIn(line)
      .map((id) => {
        const href = `${TAG_HREF}${section}/${id}`;
        links[href] = { section, id };
        const thread =
          (book === undefined ? undefined : questionNamed(book, id)?.thread) ??
          id;
        tagged.add(thread);
        if (!unread.has(thread)) return `[▸ ${id}](${href})`;
        const mark = `${TAG_HREF}read/${thread}`;
        marks[mark] = thread;
        return `[●](${mark}) [${id}](${href})`;
      })
      .join(" ");
  });
  return { text: lines.join("\n"), links, marks, refs, tagged: [...tagged] };
};

// The entry a section of a reply row was filed as in a thread, or in a question's subthread within its
// thread, for going to it from the section's tag.
export const sectionTarget = (
  book: Book,
  uuid: string,
  text: string,
  section: number,
  id: string,
): { thread: string; question?: string; anchor?: number } | undefined => {
  const q = questionNamed(book, id);
  const thread = q?.thread ?? id;
  const t = threadOf(book, thread);
  if (t === undefined) return undefined;
  const part = sections(text).sections[section];
  const own = historyOf(book, thread).filter(
    (x): x is Message => x.kind === "reply" && x.uuid === uuid,
  );
  const x =
    own.find((x) => part !== undefined && x.text === clipMessage(part.text)) ??
    own[0];
  return {
    thread,
    question: q?.id,
    anchor: x?.id,
  };
};

// A reply's text as the transcript draws it in a summary: each tag line becomes a marker naming its
// threads.
export const displayText = (text: string): string =>
  text
    .split("\n")
    .map((line) =>
      TAG_LINE.test(line)
        ? tagsIn(line)
            .map((id) => `\`▸ ${id}\``)
            .join(" ")
        : line,
    )
    .join("\n");

// The row index of a book, as this process's main view draws it (see RowIndex).
export const rowIndexOf = (book: Book, o: Offscreen): RowIndex => {
  const top = o.before > 0 ? firstOnscreen(book, o)?.id : undefined;
  return {
    threads: book.threads.map((t) => t.id),
    questions: book.questions.map((q) => ({ id: q.id, thread: q.thread })),
    ...(top === undefined ? {} : { top }),
  };
};

// The book's messages by the transcript row they came from: what each row's drawing holds of the book.
export const messagesByRow = (book: Book): Map<string, Message[]> => {
  const out = new Map<string, Message[]>();
  for (const m of book.messages) {
    if (m.uuid === undefined) continue;
    const ms = out.get(m.uuid);
    if (ms === undefined) out.set(m.uuid, [m]);
    else ms.push(m);
  }
  return out;
};

// A book holding only what one row's drawing reads: the index's threads and questions, by id alone, and
// the row's own messages. What the model says of that row (blockShown, promptsAt, rowThreads, linkTags,
// sectionTarget) reads nothing else, so it says the same of it as of the whole book.
const rowBooks = new WeakMap<RowIndex, WeakMap<readonly Message[], Book>>();
export const rowBook = (index: RowIndex, own: readonly Message[]): Book => {
  let byOwn = rowBooks.get(index);
  if (byOwn === undefined) {
    byOwn = new WeakMap();
    rowBooks.set(index, byOwn);
  }
  const found = byOwn.get(own);
  if (found !== undefined) return found;
  const b: Book = {
    ...emptyBook(),
    threads: index.threads.map((id) => ({
      id,
      title: id,
      summary: "",
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      touchedTurn: 0,
      events: [],
    })),
    questions: index.questions as unknown as Question[],
    messages: [...own],
  };
  byOwn.set(own, b);
  return b;
};

// The entries of `ids` the user has not marked read: those a markRead of them would change.
const readEntries = new WeakMap<Book, ReadonlySet<number>>();
export const unreadIds = (book: Book, ids: readonly number[]): number[] => {
  let read = readEntries.get(book);
  if (read === undefined) {
    const s = new Set<number>();
    for (const m of book.messages) if (m.read === true) s.add(m.id);
    for (const t of book.threads)
      for (const x of t.events) if (x.read === true) s.add(x.id);
    readEntries.set(book, s);
    read = s;
  }
  return ids.filter((id) => !read.has(id));
};
