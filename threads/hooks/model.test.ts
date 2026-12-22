import { expect, test } from "claude-code/testing";

import {
  cronsScheduled,
  endedScheduled,
  peerNameOf,
  scheduledFired,
  sessionMessaged,
  notifiedEnds,
  startedTask,
  startedAnalysis,
  analysisStarted,
  taskEnded,
  tasksInFlight,
  tasksStarted,
  CHANGED_MAX,
  CHANGED_LIMIT,
  STATUS_MAX,
  heldQuestions,
  waitingOn,
  ask,
  stateOf,
  isActive,
  lapseActive,
  verbsOf,
  isStaleDraft,
  versionOf,
  changeThread,
  heldNote,
  displayText,
  emptyBook,
  linkTags,
  sharedLinks,
  fileUntagged,
  idleFor,
  isRead,
  isStale,
  markRow,
  rowThreads,
  joinPicks,
  notesOnly,
  openQuestions,
  promptContext,
  promptRefs,
  joinTurn,
  noteTyped,
  noteQueued,
  clearOnItsWay,
  answerMessage,
  answerShape,
  labelsIn,
  answerOf,
  draftHas,
  withNoteLines,
  holdsNoteLine,
  answersIn,
  markSent,
  recordReply,
  attachFiles,
  diffFilesPaths,
  embeddedFiles,
  localPaths,
  sharedMediaLinks,
  settle,
  startTurn,
  stopChecks,
  ENDED_TASKS_KEPT,
  kindOfType,
  unwatchedTasks,
  narrationOf,
  recordNarration,
  stopTurn,
  toolCalled,
  unblockedThreads,
  lateUnblocked,
  UNBLOCK_REMIND_MS,
  QUIET_STOPS,
  stopProblems,
  waitsOnUser,
  subEntries,
  subUnread,
  markSeen,
  threadOf,
  historyOf,
  fromOf,
  unread,
  unfile,
  readBook,
  ordered,
  statusless,
  sortedBy,
  entryText,
  blockShown,
  filtered,
  firstOnscreen,
  firstUnreadOf,
  isOffscreen,
  markRead,
  noteCompaction,
  recallVerbatim,
  recallSource,
  noteRecalled,
  noteRelayed,
  forgotten,
  offscreenAt,
  promptsAt,
  type Book,
  type Message,
} from "./model";
import answerCases from "../tests/answer-cases.mjs";

const opened = (b: Book, id: string, title = id) =>
  changeThread(b, { id, title, state: "Working on it." }, 1).book;

// A book with a copy of each message in each thread holding it, each copy marked with the threads it
// came from where Claude filed it, and no ids.
const withCopies = (b: Book) => {
  const { messages: _, nextEntry: __, ...rest } = b;
  return {
    ...rest,
    threads: b.threads.map(({ events: _, ...t }) => ({
      ...t,
      entries: historyOf(b, t.id).map((x) => {
        if (x.kind === "event") {
          const { id: _, ...e } = x;
          return e;
        }
        const { id: _, threads: __, home: ___, sub, ...m } = x;
        const from = fromOf(x, t.id);
        const own = (sub ?? []).filter(
          (q) => b.questions.find((y) => y.id === q)?.thread === t.id,
        );
        return {
          ...m,
          ...(from === undefined ? {} : { from }),
          ...(own.length > 0 ? { sub: own } : {}),
        };
      }),
    })),
    turn: {
      ...b.turn,
      loose: (b.turn.loose ?? []).map((id) => {
        const m =
          b.messages.find((m) => m.id === id) ??
          b.unfiled!.find((m) => m.id === id)!;
        return { text: m.text, uuid: m.uuid, at: m.at };
      }),
    },
  };
};

// The stop check's holds other than the user's messages of the turn in no thread and the open threads
// that are neither blocked nor waiting on the user, which tests of the other holds leave about.
const heldFor = (b: Book): string | undefined => {
  const held = stopChecks(b).filter(
    (c) => c.kind !== "unblocked" && c.kind !== "unfiled",
  );
  return held.length > 0
    ? `[threads] ${held.map((c) => c.text).join("\n")}`
    : undefined;
};

test("a reply's tag lines file each section under its threads; an untagged prompt is in no thread until Claude files it", async () => {
  let b = opened(opened(emptyBook(), "parser"), "plan");
  b = startTurn(b, "How should errors look?", "u1", 2);
  b = recordReply(
    b,
    "[[parser]]\nHere is the plan:\n1. Spans\n\n[[plan]]\nOverall: on track.",
    "r1",
    3,
  );
  expect(
    historyOf(b, "parser").map((x) => [
      x.kind,
      entryText(x),
      (x as Message).uuid,
    ]),
  ).toEqual([
    ["event", "Opened.", undefined],
    ["reply", "Here is the plan:\n1. Spans", "r1"],
  ]);
  expect(historyOf(b, "plan").map(entryText)).toEqual([
    "Opened.",
    "Overall: on track.",
  ]);
  expect(b.messages.some((m) => m.kind === "prompt")).toBe(false);
  expect(b.unfiled).toEqual([
    {
      id: expect.any(Number),
      text: "How should errors look?",
      at: 2,
      uuid: "u1",
    },
  ]);
  // The note names its message by its opening words, since one user message can hold several.
  expect(promptContext(b, "How should errors look?")).toContain(
    'The message that begins "How should errors look?" has no tag, so it is in no thread yet.',
  );
  expect(
    promptContext(
      b,
      "How should errors look when the parser\n  meets a stray brace?",
    ),
  ).toContain(
    'The message that begins "How should errors look when the parser…" has no tag',
  );
  // Claude files it under the thread it was about, as the user's own, at its place by time: before the
  // reply that answered it.
  const out = fileUntagged(b, ["parser"], 4, true);
  expect(out.isError).toBeUndefined();
  expect(out.book.unfiled).toEqual([]);
  const filed = historyOf(out.book, "parser").filter((x) => x.kind !== "event");
  expect(filed.map(entryText)).toEqual([
    "How should errors look?",
    "Here is the plan:\n1. Spans",
  ]);
  expect(filed[0]).toEqual(
    expect.objectContaining({
      kind: "prompt",
      uuid: "u1",
      threads: ["parser"],
      home: [],
      filedAt: { parser: 4 },
    }),
  );
  expect(fromOf(filed[0] as Message, "parser")).toEqual([]);
  expect(fileUntagged(out.book, ["parser"], 5, true).message).toContain(
    "hold this turn's messages already",
  );
  // Filed under another thread too, it is in both.
  const both = fileUntagged(out.book, ["plan"], 6, true).book;
  expect(both.messages.find((m) => m.uuid === "u1")?.threads).toEqual([
    "parser",
    "plan",
  ]);
  // Taken out of every thread, it is unfiled again.
  const back = unfile(
    unfile(both, ["parser"], "errors look", 7, true).book,
    ["plan"],
    "errors look",
    7,
    true,
  ).book;
  expect(back.messages.some((m) => m.uuid === "u1")).toBe(false);
  expect(back.unfiled?.map((m) => m.text)).toEqual(["How should errors look?"]);
  // A quote finds it there.
  expect(
    fileUntagged(back, ["plan"], 8, true, "errors look").book.messages.find(
      (m) => m.uuid === "u1",
    )?.threads,
  ).toEqual(["plan"]);
});

test("a quote that the user's new message shares with an earlier one files the new one", async () => {
  let b = opened(opened(emptyBook(), "parser"), "plan");
  b = startTurn(b, "Is this on?", "u1", 2);
  b = fileUntagged(b, ["parser"], 3, true).book;
  b = startTurn(b, "Is this on?", "u2", 4);
  // This turn's message, not the filed one.
  const now = fileUntagged(b, ["plan"], 5, true, "this on");
  expect(now.isError).toBeUndefined();
  expect(now.book.messages.map((m) => [m.uuid, m.threads])).toEqual([
    ["u1", ["parser"]],
    ["u2", ["plan"]],
  ]);
  // In a later turn, the one no thread holds yet.
  const later = startTurn(b, "Anything else?", "u3", 6);
  expect(
    fileUntagged(later, ["plan"], 7, true, "this on").book.messages.find(
      (m) => m.uuid === "u2",
    )?.threads,
  ).toEqual(["plan"]);
  // Taking one out of a thread looks only at those that threads hold.
  const out = unfile(later, ["parser"], "this on", 7, true);
  expect(out.message).toBe("Took the user's message out of [[parser]].");
  expect(out.book.unfiled?.map((m) => m.uuid)).toEqual(["u1", "u2", "u3"]);
  // Two filed ones with the same words, neither of this turn, still need more of them.
  const two = fileUntagged(
    startTurn(now.book, "Anything else?", "u3", 8),
    ["parser"],
    9,
    true,
    "this on",
  );
  expect(two.isError).toBe(true);
  expect(two.message).toContain("2 messages hold");
});

test("a tagged message is filed under other threads too, marked with the threads it was sent under", async () => {
  let b = opened(opened(emptyBook(), "parser"), "lexer");
  b = startTurn(b, "[[parser]] Spans need the lexer's offsets", "u1", 2);
  expect(promptContext(b, "[[parser]] Spans")).toContain(
    "If it is about other threads too",
  );
  b = fileUntagged(b, ["lexer", "parser"], 3, true).book;
  expect(historyOf(b, "lexer").at(-1)).toEqual(
    expect.objectContaining({
      text: "[[parser]] Spans need the lexer's offsets",
      threads: ["parser", "lexer"],
      home: ["parser"],
    }),
  );
  expect(historyOf(b, "parser").filter((x) => x.kind === "prompt").length).toBe(
    1,
  );
});

test("a later block of the same turn continues the threads its last tag named", async () => {
  let b = opened(emptyBook(), "parser");
  b = startTurn(b, "go", "u1", 2);
  b = recordReply(b, "[[parser]]\nChecking the lexer.", "r1", 3);
  b = recordReply(b, "The lexer is fine.", "r2", 4);
  expect(historyOf(b, "parser").map(entryText).slice(-2)).toEqual([
    "Checking the lexer.",
    "The lexer is fine.",
  ]);
  expect(b.turn.untagged).toEqual([]);
});

test("one tag line files a section under several threads", async () => {
  let b = opened(opened(emptyBook(), "a"), "b");
  b = startTurn(b, "go", "u1", 2);
  b = recordReply(b, "[[a]] [[b]]\nShared plan.", "r1", 3);
  expect(entryText(historyOf(b, "a").at(-1)!)).toBe("Shared plan.");
  expect(entryText(historyOf(b, "b").at(-1)!)).toBe("Shared plan.");
});

test("text before any tag line is untagged, the stop asks to file it, and filing clears it", async () => {
  let b = opened(emptyBook(), "parser");
  b = startTurn(b, "go", "u1", 2);
  b = recordReply(b, "Some words.", "r1", 3);
  expect(b.turn.untagged).toEqual([{ text: "Some words.", uuid: "r1", at: 3 }]);
  expect(heldFor(b)).toContain("mcp__threads__file");
  expect(heldFor(b)).toContain("- “Some words.”");
  expect(heldFor(b)).toContain("a tag in your thinking");
  const out = fileUntagged(b, ["parser"], 4);
  expect(out.isError).toBeUndefined();
  expect(historyOf(out.book, "parser").map(entryText).slice(-2)).toEqual([
    "Opened.",
    "Some words.",
  ]);
  expect((historyOf(out.book, "parser").at(-1)! as Message).uuid).toBe("r1");
  expect(heldFor(out.book)).toBeUndefined();
});

// Two untagged blocks of a turn, about different threads.
const twoBlocks = () => {
  let b = opened(opened(emptyBook(), "parser"), "lexer");
  b = startTurn(b, "go", "u1", 2);
  b = recordReply(b, "The parser drops a token.", "r1", 3);
  b = recordReply(b, "The lexer splits on tabs.\nSecond line.", "r2", 4);
  return b;
};

test("each untagged block files alone by a quote, and then the stop asks nothing", async () => {
  const b = twoBlocks();
  expect(heldFor(b)).toContain("with quote: its opening words");
  let out = fileUntagged(b, ["lexer"], 5, false, "the lexer  SPLITS");
  expect(out.isError).toBeUndefined();
  expect(out.message).toBe(
    "Filed under [[lexer]]. 1 more block is still untagged.",
  );
  const filed = historyOf(out.book, "lexer").at(-1)! as Message;
  expect([filed.text, filed.uuid, filed.at]).toEqual([
    "The lexer splits on tabs.\nSecond line.",
    "r2",
    4,
  ]);
  expect(out.book.turn.untagged.map((p) => p.text)).toEqual([
    "The parser drops a token.",
  ]);
  expect(heldFor(out.book)).toContain("- “The parser drops a token.”");
  out = fileUntagged(out.book, ["parser"], 6, false, "The parser drops");
  expect(out.message).toBe("Filed under [[parser]].");
  expect(entryText(historyOf(out.book, "parser").at(-1)!)).toBe(
    "The parser drops a token.",
  );
  expect(heldFor(out.book)).toBeUndefined();
});

test("a quote that several untagged blocks hold is refused with the blocks", async () => {
  const out = fileUntagged(twoBlocks(), ["parser"], 5, false, "the");
  expect(out.isError).toBe(true);
  expect(out.message).toContain("2 blocks of this turn's untagged text");
  expect(out.message).toContain("- The parser drops a token.");
});

test("each route the stop names for untagged text files it", async () => {
  // No quote: every block, under the same threads.
  let out = fileUntagged(twoBlocks(), ["parser"], 5);
  expect(entryText(historyOf(out.book, "parser").at(-1)!)).toBe(
    "The parser drops a token.\n\nThe lexer splits on tabs.\nSecond line.",
  );
  expect(heldFor(out.book)).toBeUndefined();
  // A quote of each listed block's opening words, as the stop quotes them.
  let b = twoBlocks();
  for (const line of heldFor(b)!.matchAll(/^- “(.+)”$/gm)) {
    out = fileUntagged(b, ["parser"], 5, false, line[1]);
    expect(out.isError).toBeUndefined();
    b = out.book;
  }
  expect(heldFor(b)).toBeUndefined();
  // One block: the stop offers the call with no quote alone.
  let one = opened(emptyBook(), "parser");
  one = recordReply(startTurn(one, "go", "u1", 2), "Some words.", "r1", 3);
  expect(heldFor(one)).not.toContain("with quote");
});

test("a quote that no untagged block holds still finds a filed message", async () => {
  let b = opened(emptyBook(), "parser");
  b = recordReply(
    startTurn(b, "go", "u1", 2),
    "[[parser]]\nFiled words.",
    "r1",
    3,
  );
  b = recordReply(startTurn(b, "next", "u2", 4), "Loose words.", "r2", 5);
  const out = fileUntagged(b, ["notes"], 6, false, "Filed words");
  expect(out.message).toContain(
    "Filed that section of your reply under [[notes]]",
  );
  expect(out.book.turn.untagged.map((p) => p.text)).toEqual(["Loose words."]);
});

test("untagged text stored as strings reads as pieces, and still files and quotes", async () => {
  let b = opened(emptyBook(), "parser");
  const kept = withCopies(b);
  b = readBook({
    ...kept,
    turn: { ...kept.turn, untagged: ["Old words.\nSecond line."] },
  });
  expect(b.turn.untagged).toEqual([
    { text: "Old words.\nSecond line.", at: 0 },
  ]);
  expect(stopProblems(b)).toContain("- “Old words.”");
  const out = fileUntagged(b, ["parser"], 4);
  expect(entryText(historyOf(out.book, "parser").at(-1)!)).toBe(
    "Old words.\nSecond line.",
  );
});

test("a book in other stored shapes reads in Book's shapes, and one in them comes back the same", () => {
  let b = opened(opened(emptyBook(), "parser"), "lexer");
  b = ask(b, { thread: "parser", question: "Which?", options: ["A"] }, 2).book;
  b = ask(b, { thread: "parser", question: "Why?" }, 3).book;
  b = ask(b, { thread: "parser", question: "None?", options: ["A"] }, 3).book;
  b = recordReply(
    startTurn(b, "[[parser]] go", "u1", 4),
    "[[parser]]\nOn it.",
    "r1",
    5,
  );
  expect(readBook(b)).toEqual(b);
  const kept = withCopies(b);
  // The thread such a book starts with, for the session as a whole.
  const main = {
    id: "main",
    title: "The session as a whole",
    summary: "",
    status: "open" as const,
    createdAt: 0,
    updatedAt: 0,
    touchedTurn: 0,
    entries: [],
  };
  const old = {
    ...kept,
    threads: [main, ...kept.threads].map((t) =>
      t.id === "parser"
        ? {
            ...t,
            // Read status as one time, and an event's question in its text alone.
            seenAt: 5,
            entries: [
              ...historyOf(b, "parser").map((x) =>
                x.kind === "event"
                  ? { kind: "event" as const, text: entryText(x), at: x.at }
                  : x,
              ),
              { kind: "prompt" as const, text: "go", at: 6, from: "main" },
              { kind: "reply" as const, text: "Later.", uuid: "r2", at: 7 },
            ],
          }
        : t,
    ),
    // An option as its label, and answers typed at the prompt kept with no picks.
    questions: kept.questions.map((q, i) => ({
      ...q,
      ...(i === 0 ? { options: ["A"] } : {}),
      ...(i === 1 ? { sent: { text: "q2: because", at: 6, picks: [] } } : {}),
      ...(i === 2 ? { sent: { text: "none checked", at: 6, picks: [] } } : {}),
    })),
    turn: {
      ...kept.turn,
      loose: [{ text: "[[parser]] go", uuid: "u1", at: 4 }],
      waiting: [{ text: "Old message", uuid: "w1", at: 1 }],
    },
  };
  const up = readBook(old);
  const entries = historyOf(up, "parser");
  expect(
    entries.filter((x) => x.kind === "event").map((x) => x.question),
  ).toEqual([undefined, "q1", "q2", "q3"]);
  expect(fromOf(entries.at(-2) as Message, "parser")).toEqual(["main"]);
  expect(entries.find((x) => entryText(x) === "On it.")!.read).toBe(true);
  expect(entries.at(-1)!.read).toBeUndefined();
  expect(unread(up, threadOf(up, "parser")!)).toBe(1);
  expect(up.questions[0].options).toEqual([{ label: "A" }]);
  expect(up.questions[1].sent).toEqual({ text: "q2: because", at: 6 });
  expect(up.questions[2].sent?.picks).toEqual([]);
  expect(up.turn.loose).toEqual([
    up.messages.find((m) => m.text === "[[parser]] go" && m.uuid === "u1")!.id,
  ]);
  expect("waiting" in up.turn).toBe(false);
  // In its place by time, before the turn's.
  expect(historyOf(up, "main")[0]).toMatchObject({
    kind: "prompt",
    text: "Old message",
    uuid: "w1",
    at: 1,
    threads: ["main"],
    home: ["main"],
  });
});

const rendering = (text: string) =>
  `<system-reminder>\nThe user sent a new message while you were working:\n${text}\n\nThis is how Claude Code surfaces messages the user sends mid-turn.\n</system-reminder>`;

test("an untagged message typed mid-turn is kept unfiled when its row comes", async () => {
  let b = opened(emptyBook(), "parser");
  b = recordReply(startTurn(b, "go", "u1", 2), "[[parser]]\nWorking.", "r1", 3);
  b = noteTyped(b, "Also check the lexer.");
  expect(joinTurn(b, rendering("something else"), "a0", 4)).toBe(b);
  b = joinTurn(b, rendering("Also check the lexer."), "a1", 4);
  expect(entryText(historyOf(b, "parser").at(-1)!)).toBe("Working.");
  expect(
    b.turn.loose?.map((id) => b.unfiled?.find((m) => m.id === id)?.text),
  ).toEqual(["go", "Also check the lexer."]);
  expect(b.unfiled?.at(-1)).toEqual({
    id: expect.any(Number),
    text: "Also check the lexer.",
    uuid: "a1",
    at: 4,
  });
  expect(b.turn.typed).toBeUndefined();
});

test("a mid-turn message with tags is filed under them, not Claude's text", async () => {
  let b = opened(opened(emptyBook(), "parser"), "lexer");
  b = startTurn(b, "[[parser]] go", "u1", 2);
  expect(entryText(historyOf(b, "parser").at(-1)!)).toBe("[[parser]] go");
  b = joinTurn(
    noteTyped(b, "[[lexer]] and this"),
    rendering("[[lexer]] and this"),
    "a2",
    5,
  );
  expect(entryText(historyOf(b, "lexer").at(-1)!)).toBe("[[lexer]] and this");
  // Claude's text before its own first tag line belongs to no thread: the stop asks to have it filed.
  b = recordReply(b, "On it.", "r2", 6);
  expect(entryText(historyOf(b, "lexer").at(-1)!)).toBe("[[lexer]] and this");
  expect(b.turn.untagged.map((p) => p.text)).toEqual(["On it."]);
});

test("an answer queued from the browser is sent and on its way until its row starts a turn", async () => {
  let b = ask(
    opened(emptyBook(), "db"),
    { thread: "db", question: "Which?" },
    1,
  ).book;
  b = noteQueued(b, "[[db]] q1: SQLite", 2);
  expect(b.questions[0].sent?.text).toBe("[[db]] q1: SQLite");
  expect(b.questions[0].onItsWay).toBe(true);
  b = startTurn(b, "[[db]] q1: SQLite", "u1", 3);
  expect(b.questions[0].onItsWay).toBeUndefined();
  expect(b.questions[0].sent?.at).toBe(2);
  // A message that answers no open question changes nothing; a given-up one is cleared.
  expect(noteQueued(b, "hello", 4)).toBe(b);
  const held = noteQueued(b, "q1: JSON", 5);
  expect(clearOnItsWay(held, ["q1"]).questions[0].onItsWay).toBeUndefined();
});

test("a message tagged with a question names it, and says work it asks for puts the question on hold", async () => {
  const b = ask(
    opened(emptyBook(), "demo"),
    { thread: "demo", question: "How do the drafts look?" },
    1,
  ).book;
  const context = promptContext(b, "[[q1]] Make the taps show longer");
  expect(context).toContain(
    'The message that begins "[[q1]] Make the taps show longer" is about q1, whose tag it opens with, so it does not answer it.',
  );
  expect(context).toContain(
    "put it on hold (mcp__threads__settle hold: the work)",
  );
  expect(context).not.toContain("answers q1");
  expect(promptContext(b, "q1: Looks good")).not.toContain("is about q1");
});

test("a reply that puts a question on hold is handled by the hold, which waits for a reply on its way", async () => {
  let b = ask(
    opened(emptyBook(), "ci"),
    { thread: "ci", question: "Seen it yet?" },
    1,
  ).book;
  const q1 = () => b.questions[0];
  // On its way, the reply is not yet Claude's: the turn's end does not ask for it, and a hold waits.
  b = noteQueued(b, "[[ci]] q1: Not yet", 2);
  expect(stopProblems(b)).toBeUndefined();
  // Nor does another prompt's context quote it: the prompt that carries it delivers it.
  expect(promptContext(b, "hello")).not.toContain("the user replied");
  const early = settle(b, { question: "q1", hold: "Until it comes up" }, 3);
  expect(early.isError).toBe(true);
  expect(early.message).toContain("q1 has the user's answer on its way");
  // Arrived, it asks to be handled; the hold handles it, and the question reads as held.
  b = startTurn(b, "[[ci]] q1: Not yet", "u1", 4);
  expect(stopProblems(b)).toContain("neither settled nor revised");
  expect(promptContext(b, "hello")).toContain(
    '(the user replied: "[[ci]] q1: Not yet";',
  );
  b = settle(b, { question: "q1", hold: "Until it comes up" }, 5).book;
  expect(stopProblems(b)).not.toContain("neither settled nor revised");
  expect(q1().sent).toBeUndefined();
  expect(heldQuestions(b, "ci").map((q) => q.id)).toEqual(["q1"]);
  expect(promptContext(b, "hello")).toContain("(on hold: Until it comes up;");
  // A reply to the held question asks to be handled again.
  b = startTurn(b, "[[ci]] q1: Seen it now", "u2", 6);
  expect(stopProblems(b)).toContain("neither settled nor revised");
});

test("a message typed mid-turn that came too late to join starts the next turn and is not kept", async () => {
  let b = noteTyped(startTurn(emptyBook(), "go", "u1", 2), "next thing");
  b = startTurn(b, "next thing", "u2", 3);
  expect(b.turn.typed).toBeUndefined();
  expect(b.turn.prompt?.text).toBe("next thing");
});

test("a prompt that opens with a tag is filed under it; Claude's text goes under its own tag lines alone", async () => {
  let b = opened(emptyBook(), "parser");
  b = startTurn(b, "[[parser]] q1: yes, go ahead", "u1", 2);
  expect(historyOf(b, "parser").at(-1)).toEqual(
    expect.objectContaining({
      kind: "prompt",
      text: "[[parser]] q1: yes, go ahead",
    }),
  );
  b = recordReply(b, "Going ahead.", "r1", 3);
  expect(historyOf(b, "parser").at(-1)!.kind).toBe("prompt");
  expect(stopProblems(b)).toBeDefined();
  // After Claude's own tag line, its later text in the turn continues under that thread.
  b = recordReply(b, "[[parser]]\nStarted.", "r2", 4);
  b = recordReply(b, "Still going.", "r3", 5);
  expect(entryText(historyOf(b, "parser").at(-1)!)).toBe("Still going.");
  expect(promptContext(b, "[[parser]] yes")).toContain(
    'The user filed the message that begins "[[parser]] yes" under [[parser]].',
  );
});

test("a tag naming an unknown thread opens it untitled, and the stop asks for a title", async () => {
  let b = startTurn(emptyBook(), "go", "u1", 2);
  b = recordReply(b, "[[lexer-bug]]\nFound it.", "r1", 3);
  expect(threadOf(b, "lexer-bug")).toEqual(
    expect.objectContaining({ isUntitled: true, status: "open" }),
  );
  expect(heldFor(b)).toContain("[[lexer-bug]] with no title");
  b = changeThread(
    b,
    { id: "lexer-bug", title: "Lexer drops a token", summary: "Found." },
    4,
  ).book;
  expect(threadOf(b, "lexer-bug")!.isUntitled).toBeUndefined();
  // Titled, it is an open thread like any, with no status.
  expect(stopProblems(b)).toContain("- [[lexer-bug]]: no status");
  expect(heldFor(b)).toBeUndefined();
});

test("a tag naming a closed thread files under it and leaves it closed; a question there reopens it", async () => {
  let b = opened(emptyBook(), "parser");
  b = changeThread(b, { id: "parser", close: "Shipped." }, 2).book;
  b = recordReply(
    startTurn(b, "thanks", "u2", 3),
    "[[parser]]\nClosed: shipped.",
    "r2",
    4,
  );
  expect(threadOf(b, "parser")).toEqual(
    expect.objectContaining({ status: "closed", outcome: "Shipped." }),
  );
  expect(entryText(historyOf(b, "parser").at(-1)!)).toBe("Closed: shipped.");
  b = ask(b, { thread: "parser", question: "One more?" }, 5).book;
  expect(threadOf(b, "parser")).toEqual(
    expect.objectContaining({ status: "open", outcome: undefined }),
  );
});

test("a closed thread's status as drawn is its outcome, whose first word claims no verb's slot", async () => {
  let b = opened(emptyBook(), "parser");
  b = changeThread(b, { id: "parser", state: "Testing the fix." }, 1).book;
  expect(stateOf(b, threadOf(b, "parser")!)).toBe("Testing the fix.");
  b = changeThread(b, { id: "parser", close: "Merged in #212." }, 2).book;
  expect(stateOf(b, threadOf(b, "parser")!)).toBe("Merged in #212.");
  expect(verbsOf(b)).not.toContain("Merged");
  expect(b.verbSlots?.["testing"]).toBeUndefined();
  b = changeThread(b, { id: "parser", reopen: true }, 3).book;
  expect(stateOf(b, threadOf(b, "parser")!)).toBe("Testing the fix.");
});

test("a status or an outcome is one line of at most 60 characters", () => {
  const b = changeThread(emptyBook(), { id: "ui", title: "UI" }, 1).book;
  const long = `Testing ${"the fix ".repeat(8)}`;
  expect(changeThread(b, { id: "ui", state: long }, 2).isError).toBe(true);
  expect(
    changeThread(b, { id: "ui", state: "Testing.\nMore." }, 2).isError,
  ).toBe(true);
  expect(
    changeThread(b, { id: "ui", state: "Testing the fix." }, 2).isError,
  ).toBeFalsy();
  expect(
    changeThread(b, { id: "ui", close: `Merged ${"x".repeat(60)}` }, 2).isError,
  ).toBe(true);
  expect(
    changeThread(b, { id: "ui", close: "Merged in #212." }, 2).isError,
  ).toBeFalsy();
});

test("opening a thread needs a title and an id of its form", async () => {
  const b = emptyBook();
  expect(changeThread(b, { id: "x" }, 1).isError).toBe(true);
  expect(changeThread(b, { id: "Bad Id", title: "t" }, 1).isError).toBe(true);
  expect(changeThread(b, { id: "x", close: "done" }, 1).isError).toBe(true);
});

test("closing a thread with open questions says to settle them", async () => {
  let b = opened(emptyBook(), "parser");
  b = ask(b, { thread: "parser", question: "Approve?" }, 2).book;
  expect(
    changeThread(b, { id: "parser", close: "Done." }, 3).message,
  ).toContain("q1");
});

test("a question is asked under an existing thread, settled once, and leaves the waiting list", async () => {
  let b = opened(emptyBook(), "parser");
  expect(ask(b, { thread: "nope", question: "?" }, 2).isError).toBe(true);
  const asked = ask(
    b,
    {
      thread: "parser",
      question: "Approve the plan?",
      options: ["Approve", " ", "Revise"],
    },
    2,
  );
  expect(asked.message).toContain("q1");
  b = asked.book;
  expect(openQuestions(b)).toEqual([
    expect.objectContaining({
      id: "q1",
      options: [{ label: "Approve" }, { label: "Revise" }],
      status: "open",
    }),
  ]);
  expect(settle(b, { question: "q1" }, 3).isError).toBe(true);
  expect(
    settle(b, { question: "q1", answer: "a", retract: "r" }, 3).isError,
  ).toBe(true);
  b = settle(b, { question: "q1", answer: "Approve" }, 3).book;
  expect(openQuestions(b)).toEqual([]);
  expect(entryText(historyOf(b, "parser").at(-1)!)).toBe(
    "Answered q1: Approve",
  );
  expect(settle(b, { question: "q1", answer: "Again" }, 4).message).toContain(
    "already answered",
  );
  // Settled the wrong way: settling it the other way corrects it, its event and all.
  const fixed = settle(b, { question: "q1", retract: "Tabled" }, 4);
  expect(fixed.message).toContain("now retracted");
  expect(fixed.book.questions[0]).toMatchObject({
    status: "retracted",
    resolution: "Tabled",
  });
  const events = historyOf(fixed.book, "parser").filter(
    (e) => e.kind === "event" && /^(Answered|Retracted) q1/.test(entryText(e)),
  );
  expect(events.map(entryText)).toEqual(["Retracted q1: Tabled"]);
});

test("a question that only waits is never stale, however long its thread sits", async () => {
  let b = opened(opened(emptyBook(), "parser"), "other");
  b = ask(b, { thread: "parser", question: "Approve?" }, 2).book;
  for (let i = 0; i < 6; i++)
    b = recordReply(
      startTurn(b, `p${i}`, `u${i}`, 3 + i),
      "[[other]]\nwork",
      `r${i}`,
      3 + i,
    );
  expect(isStale(b, b.questions[0])).toBe(false);
  expect(promptContext(b, "hi")).not.toContain("(stale");
});

test("a question whose thread sat idle for three prompts after other work finished is called stale in the prompt's context", async () => {
  let b = opened(opened(opened(emptyBook(), "parser"), "other"), "done");
  b = ask(b, { thread: "parser", question: "Approve?" }, 2).book;
  b = changeThread(b, { id: "done", close: "Released." }, 2).book;
  for (let i = 0; i < 3; i++) {
    expect(isStale(b, b.questions[0])).toBe(false);
    b = recordReply(
      startTurn(b, `p${i}`, `u${i}`, 3 + i),
      "[[other]]\nwork",
      `r${i}`,
      3 + i,
    );
  }
  expect(isStale(b, b.questions[0])).toBe(true);
  const context = promptContext(b, "hi");
  expect(context).toContain("- q1 in [[parser]]: Approve? (stale");
  expect(context).toContain("mcp__threads__settle");
});

test("an open thread that sat idle for three prompts is named in the prompt's context", async () => {
  let b = opened(opened(emptyBook(), "rules"), "other");
  for (let i = 0; i < 3; i++) {
    expect(promptContext(b, "hi")).not.toContain("Idle threads");
    b = recordReply(
      startTurn(b, `p${i}`, `u${i}`, 3 + i),
      "[[other]]\nwork",
      `r${i}`,
      3 + i,
    );
  }
  expect(idleFor(b, threadOf(b, "rules")!)).toBe(3);
  const context = promptContext(b, "hi");
  expect(context).toContain(
    "- [[rules]] rules (3 prompts). Status: Working on it.",
  );
  expect(context).not.toContain("[[other]] (");
  // Updating its summary touches it, and a closed thread is never idle.
  b = changeThread(
    b,
    { id: "rules", summary: "Waits on the release." },
    7,
  ).book;
  expect(idleFor(b, threadOf(b, "rules")!)).toBeUndefined();
});

// Prompts that each tag [[other]] alone, from turn `from`.
const quietPrompts = (book: Book, count: number, from: number) => {
  let b = book;
  for (let i = from; i < from + count; i++)
    b = recordReply(
      startTurn(b, `p${i}`, `u${i}`, 3 + i),
      "[[other]]\nwork",
      `r${i}`,
      3 + i,
    );
  return b;
};

test("a thread blocked on a thread and a question shows them as its status, is never idle, and is taken up once both are done", async () => {
  let b = opened(opened(opened(emptyBook(), "base"), "gate"), "later");
  b = ask(b, { thread: "gate", question: "Ship it?" }, 2).book;
  const blocked = changeThread(
    b,
    { id: "later", blockedBy: ["base", "q1"] },
    3,
  );
  expect(blocked.isError).toBeUndefined();
  b = blocked.book;
  const later = () => threadOf(b, "later")!;
  expect(later().state).toBeUndefined();
  expect(stateOf(b, later())).toBe("Blocked on [[base]], q1");
  expect(ordered(b).map((t) => t.id)).toEqual(["base", "gate", "later"]);
  b = quietPrompts(b, 10, 0);
  expect(idleFor(b, later())).toBeUndefined();
  expect(promptContext(b, "hi")).not.toContain("[[later]] later (");
  // One blocker done: still blocked on the other.
  const closed = changeThread(b, { id: "base", close: "Released." }, 20);
  expect(closed.message).not.toContain("unblocked");
  b = closed.book;
  expect(stateOf(b, later())).toBe("Blocked on q1");
  // The last: the call that settles it says to take the thread up, whose status names what freed it until
  // Claude changes the thread, and its history says so.
  const settled = settle(b, { question: "q1", answer: "Yes." }, 21);
  expect(settled.message).toContain(
    '[[later]] is unblocked (q1 was answered: "Yes."). Take it up now',
  );
  b = settled.book;
  expect(stateOf(b, later())).toBe("Taking up after q1 was answered");
  expect(later().unblockedAt).toBe(21);
  expect(later().events?.at(-1)).toMatchObject({
    event: "status",
    detail: "Taking up after q1 was answered",
    at: 21,
  });
  expect(statusless(b).map((t) => t.id)).not.toContain("later");
  expect(unblockedThreads(b).map((t) => t.id)).toContain("later");
  expect(promptContext(b, "hi")).toContain("Unblocked threads: [[later]]");
  // Reopening a blocker does not block it again; a change takes it up.
  b = changeThread(b, { id: "base", reopen: true }, 22).book;
  expect(stateOf(b, later())).toBe("Taking up after q1 was answered");
  b = changeThread(b, { id: "later", state: "Working on it." }, 23).book;
  expect(promptContext(b, "hi")).not.toContain("Unblocked threads");
});

test("a status on a blocked thread makes it active until the turn ends, and it keeps waiting on its blockers", async () => {
  let b = opened(opened(emptyBook(), "base"), "fix");
  b = changeThread(b, { id: "fix", blockedBy: ["base"] }, 2).book;
  const fix = () => threadOf(b, "fix")!;
  expect(isActive(b, fix())).toBe(false);
  // Claude takes up work on it while it waits.
  const taken = changeThread(b, { id: "fix", state: "Building the fix." }, 3);
  expect(taken.isError).toBeUndefined();
  expect(taken.message).toContain("active while this turn runs");
  expect(taken.message).toContain('goes back to "Blocked on [[base]]"');
  b = taken.book;
  expect(isActive(b, fix())).toBe(true);
  expect(fix().blockedBy).toEqual(["base"]);
  expect(stateOf(b, fix())).toBe("Building the fix; waits on [[base]]");
  expect(fix().events?.at(-1)).toMatchObject({
    event: "status",
    detail: "Building the fix.",
  });
  b = quietPrompts(b, 10, 0);
  expect(idleFor(b, fix())).toBeUndefined();
  // Still blocked, it lets the turn end, which is what ends its status.
  expect(unblockedThreads(b).map((t) => t.id)).not.toContain("fix");
  // The turn ends: Claude's status lapses, and the history shows the thread waiting again.
  b = lapseActive(b, 4);
  expect(fix().state).toBeUndefined();
  expect(isActive(b, fix())).toBe(false);
  expect(stateOf(b, fix())).toBe("Blocked on [[base]]");
  expect(fix().events?.at(-1)).toMatchObject({
    event: "status",
    blocked: true,
    detail: "Blocked on [[base]]",
    at: 4,
  });
  // Blocked and given a status in one call: the history shows the block, then the status.
  b = changeThread(
    b,
    { id: "fix", blockedBy: ["base"], state: "Running the checks." },
    5,
  ).book;
  expect(stateOf(b, fix())).toBe("Running the checks; waits on [[base]]");
  expect(fix().events?.slice(-2)).toMatchObject([
    { event: "status", blocked: true, detail: "Blocked on [[base]]" },
    { event: "status", detail: "Running the checks." },
  ]);
  // Blocked again with blocked_by alone: inactive.
  b = changeThread(b, { id: "fix", blockedBy: ["base"] }, 6).book;
  expect(fix().state).toBeUndefined();
  expect(stateOf(b, fix())).toBe("Blocked on [[base]]");
  // Its last blocker done while it is active: taken up as any freed thread, Claude's status gone.
  b = changeThread(b, { id: "fix", state: "Building the fix." }, 7).book;
  const closed = changeThread(b, { id: "base", close: "Released." }, 8);
  expect(closed.message).toContain("[[fix]] is unblocked");
  b = closed.book;
  expect(fix().state).toBeUndefined();
  expect(stateOf(b, fix())).toBe("Taking up after [[base]] closed");
  // A turn's end leaves a thread that is not blocked alone.
  b = changeThread(b, { id: "fix", state: "Testing the fix." }, 9).book;
  expect(lapseActive(b, 10)).toBe(b);
});

test("a blocked thread with a question waiting on the user takes no status", async () => {
  let b = opened(opened(emptyBook(), "base"), "fix");
  b = changeThread(b, { id: "fix", blockedBy: ["base"] }, 2).book;
  b = ask(b, { thread: "fix", question: "Which branch?" }, 3).book;
  const refused = changeThread(b, { id: "fix", state: "Building the fix." }, 4);
  expect(refused.isError).toBe(true);
  expect(refused.message).toContain("questions waiting on the user");
});

test("blocked_by refuses what cannot block the thread, and an empty list unblocks it", async () => {
  let b = opened(opened(opened(emptyBook(), "a"), "b"), "done");
  b = changeThread(b, { id: "done", close: "Released." }, 2).book;
  b = ask(b, { thread: "a", question: "Ship it?" }, 2).book;
  const refusal = (id: string, blockedBy: string[], more = {}) =>
    changeThread(b, { id, blockedBy, ...more }, 3);
  expect(refusal("a", ["a"]).message).toContain("cannot be blocked on itself");
  expect(refusal("a", ["q1"]).message).toContain("a question of [[a]] itself");
  expect(refusal("a", ["done"]).message).toContain("closed already");
  expect(refusal("a", ["nope"]).message).toContain("No thread [[nope]]");
  expect(refusal("a", ["q9"]).message).toContain("No question q9");
  expect(refusal("a", ["b"], { close: "Done." }).isError).toBe(true);
  b = changeThread(b, { id: "b", blockedBy: ["a"] }, 4).book;
  expect(refusal("a", ["b"]).message).toContain("blocked on itself through");
  const freed = changeThread(
    b,
    { id: "b", blockedBy: [], state: "Working on it." },
    5,
  );
  expect(freed.isError).toBeUndefined();
  expect(stateOf(freed.book, threadOf(freed.book, "b")!)).toBe(
    "Working on it.",
  );
});

test("a closed thread is blocked only as it is reopened, and reopened it cannot close a cycle", async () => {
  // a waits on b and c; b closes, so a still waits on c.
  let b = opened(opened(opened(emptyBook(), "a"), "b"), "c");
  b = changeThread(b, { id: "a", blockedBy: ["b", "c"] }, 2).book;
  b = changeThread(b, { id: "b", close: "Done." }, 3).book;
  expect(stateOf(b, threadOf(b, "a")!)).toBe("Blocked on [[c]]");
  // Blocking closed b on a would wait for reopening b to make a and b wait on each other.
  const closed = changeThread(b, { id: "b", blockedBy: ["a"] }, 4);
  expect(closed.message).toContain("[[b]] is closed");
  // Reopened in the same call, the walk counts b as open again and finds the cycle.
  const cycle = changeThread(b, { id: "b", blockedBy: ["a"], reopen: true }, 4);
  expect(cycle.message).toContain("blocked on itself through");
  // Reopened and blocked on c, which waits on nothing, it is allowed.
  const fine = changeThread(b, { id: "b", blockedBy: ["c"], reopen: true }, 4);
  expect(fine.isError).toBeUndefined();
  expect(stateOf(fine.book, threadOf(fine.book, "b")!)).toBe(
    "Blocked on [[c]]",
  );
});

test("a thread that waits on the user is never idle: an open question of its own, or one its status names", async () => {
  let b = opened(opened(opened(emptyBook(), "rules"), "other"), "gate");
  b = ask(b, { thread: "rules", question: "Approve?" }, 2).book;
  b = changeThread(b, { id: "gate", state: "Waiting on q1." }, 2).book;
  b = quietPrompts(b, 6, 0);
  expect(idleFor(b, threadOf(b, "rules")!)).toBeUndefined();
  expect(idleFor(b, threadOf(b, "gate")!)).toBeUndefined();
  expect(promptContext(b, "hi")).not.toContain("Idle threads");
  // Once the question is settled, both may go idle again.
  b = settle(b, { question: "q1", answer: "Yes" }, 20).book;
  b = quietPrompts(b, 3, 6);
  expect(idleFor(b, threadOf(b, "rules")!)).toBe(3);
  expect(idleFor(b, threadOf(b, "gate")!)).toBe(9);
});

test("each review of an idle thread doubles how long it stays quiet, up to a bound, and a tag starts it over", async () => {
  let b = opened(opened(emptyBook(), "rules"), "other");
  let turn = 0;
  // Prompts until rules is idle again, confirming its status each time it is.
  const gaps: number[] = [];
  for (let review = 0; review < 7; review++) {
    let gap = 0;
    while (idleFor(b, threadOf(b, "rules")!) === undefined) {
      b = quietPrompts(b, 1, turn++);
      gap++;
    }
    gaps.push(gap);
    b = changeThread(
      b,
      { id: "rules", state: "Waiting for the release." },
      3 + turn,
    ).book;
  }
  expect(gaps).toEqual([3, 6, 12, 24, 48, 48, 48]);
  // Closing another thread does not wake it early.
  b = opened(b, "done");
  b = changeThread(b, { id: "done", close: "Released." }, 3 + turn).book;
  b = quietPrompts(b, 3, turn);
  turn += 3;
  expect(idleFor(b, threadOf(b, "rules")!)).toBeUndefined();
  // A tag means work on it goes on: the plain threshold counts again.
  b = recordReply(
    startTurn(b, "pt", "ut", 3 + turn),
    "[[rules]]\nmore",
    "rt",
    3 + turn,
  );
  b = quietPrompts(b, 3, ++turn);
  expect(idleFor(b, threadOf(b, "rules")!)).toBe(3);
});

test("over a long session with many parked threads, each idle line names a few and each thread comes up a bounded number of times", async () => {
  let b = opened(emptyBook(), "other");
  const parked = Array.from({ length: 40 }, (_, i) => `parked-${i}`);
  for (const id of parked) b = opened(b, id);
  const named = new Map<string, number>();
  let longest = 0;
  for (let turn = 0; turn < 600; turn++) {
    b = quietPrompts(b, 1, turn);
    const ids = promptContext(b, "hi")
      .split("\n")
      .flatMap((l) => /^- \[\[([^\]]+)\]\] /.exec(l)?.[1] ?? []);
    longest = Math.max(longest, ids.length);
    // Claude confirms each thread the line names; now and then a thread's work finishes elsewhere.
    for (const id of ids) {
      named.set(id, (named.get(id) ?? 0) + 1);
      b = changeThread(
        b,
        { id, state: "Waiting for the release." },
        3 + turn,
      ).book;
    }
    if (turn % 50 === 49)
      b = changeThread(
        b,
        { id: parked[(turn / 50) | 0], close: "Done." },
        3 + turn,
      ).book;
  }
  expect(longest).toBe(5);
  // Six hundred prompts at one review per 48 at most, plus the doubling before it.
  for (const count of named.values()) expect(count).toBeLessThanOrEqual(20);
  expect(named.size).toBe(40);
});

test("each idle thread the line names shows its title, status and the first line of its summary, cut short; a confirmation leaves its age", async () => {
  let b = opened(opened(emptyBook(), "rules", "Rule set"), "other");
  b = changeThread(
    b,
    { id: "rules", summary: `${"Long words. ".repeat(40)}\nSecond line.` },
    2,
  ).book;
  b = quietPrompts(b, 3, 0);
  const line = promptContext(b, "hi")
    .split("\n")
    .find((l) => l.startsWith("- [[rules]]"))!;
  expect(line).toStartWith(
    "- [[rules]] Rule set (3 prompts). Status: Working on it. Summary: Long words.",
  );
  expect(line).toEndWith("…");
  expect(line).not.toContain("Second line");
  const age = threadOf(b, "rules")!.updatedAt;
  b = changeThread(b, { id: "rules", state: "Working on it." }, 50).book;
  expect(threadOf(b, "rules")!.updatedAt).toBe(age);
  expect(idleFor(b, threadOf(b, "rules")!)).toBeUndefined();
  b = changeThread(
    b,
    { id: "rules", state: "Waiting for the release." },
    60,
  ).book;
  expect(threadOf(b, "rules")!.updatedAt).toBe(60);
});

test("the idle line says how to confirm a status, and that a thread takes no message saying nothing changed", async () => {
  let b = opened(opened(emptyBook(), "rules"), "other");
  b = quietPrompts(b, 3, 0);
  const line = promptContext(b, "hi")
    .split("\n")
    .find((l) => l.startsWith("Idle threads"))!;
  expect(line).toContain("set it again unchanged, which confirms it");
  expect(line).toContain(
    "Never write a message in a thread only to say that nothing changed",
  );
});

test("the transcript draws tag lines as markers and leaves inline references alone", async () => {
  expect(displayText("[[a]] [[b]]\nSee [[c]] for more.")).toBe(
    "`▸ a` `▸ b`\nSee [[c]] for more.",
  );
});

test("a reply's references to known threads and questions in its prose are links, its tag lines and code left alone", async () => {
  let b = opened(emptyBook(), "plan");
  b = ask(b, { thread: "plan", question: "Approve?" }, 2).book;
  const H = "https://threads.invalid/";
  const linked = linkTags(
    [
      "[[plan]]",
      "See [[plan]] and q1, or [[q1]]; not [[nope]], q9, faq1 or q1-x.",
      "In code `[[plan]] q1`, a [link to q1](https://x.invalid/q1) and https://x.invalid/[[plan]].",
      "```",
      "[[plan]] q1",
      "```",
      "After the fence, q1.",
    ].join("\n"),
    b,
  );
  expect(linked.text.split("\n")).toEqual([
    `[▸ plan](${H}0/plan)`,
    `See [\\[\\[plan\\]\\]](${H}ref/plan) and [q1](${H}ref/q1), or [\\[\\[q1\\]\\]](${H}ref/q1); not [[nope]], q9, faq1 or q1-x.`,
    "In code `[[plan]] q1`, a [link to q1](https://x.invalid/q1) and https://x.invalid/[[plan]].",
    "```",
    "[[plan]] q1",
    "```",
    `After the fence, [q1](${H}ref/q1).`,
  ]);
  expect(linked.refs).toEqual({
    [`${H}ref/plan`]: { thread: "plan" },
    [`${H}ref/q1`]: { thread: "plan", question: "q1" },
  });
  // Without the book, nothing names a known thread.
  expect(linkTags("See [[plan]].").refs).toEqual({});
});

test("a prompt that opens with a question's id is filed under its thread and said to answer it", async () => {
  let b = opened(emptyBook(), "plan");
  b = ask(b, { thread: "plan", question: "Approve?" }, 2).book;
  expect(promptRefs(b, "q1: yes")).toEqual({
    threads: ["plan"],
    questions: ["q1"],
    subs: [],
  });
  expect(promptRefs(b, "[[main]] q1, q9 yes")).toEqual({
    threads: ["main", "plan"],
    questions: ["q1"],
    subs: [],
  });
  expect(promptRefs(b, "q12 is odd")).toEqual({
    threads: [],
    questions: [],
    subs: [],
  });
  const context = promptContext(b, "q1: yes");
  expect(context).toContain(
    'The user filed the message that begins "q1: yes" under [[plan]].',
  );
  expect(context).toContain(
    'The message that begins "q1: yes" answers q1, each on its line',
  );
  b = startTurn(b, "q1: yes", "u1", 3);
  expect(entryText(historyOf(b, "plan").at(-1)!)).toBe("q1: yes");
});

test("options take a label alone or with a description and a preview, and only real choices are kept", async () => {
  const b = opened(emptyBook(), "db");
  const q = ask(
    b,
    {
      thread: "db",
      question: "Which store?",
      options: [
        "JSON",
        {
          label: "SQLite",
          description: "Safe under concurrency.",
          preview: "```sql\ncreate table c;\n```",
        },
        { label: "" },
        42,
        "JSON",
      ],
      kind: "checklist",
    },
    1,
  ).book.questions[0];
  expect(q.options).toEqual([
    { label: "JSON" },
    {
      label: "SQLite",
      description: "Safe under concurrency.",
      preview: "```sql\ncreate table c;\n```",
    },
  ]);
  expect(q.multiSelect).toBe(true);
});

test("a thread's drafts become one message, each answered question on a line of its own with its note's later lines indented under it, picks before the note", async () => {
  let b = opened(emptyBook(), "db");
  b = ask(
    b,
    { thread: "db", question: "Which?", options: ["JSON", "SQLite"] },
    1,
  ).book;
  b = ask(b, { thread: "db", question: "Why?" }, 1).book;
  b = ask(b, { thread: "db", question: "Untouched?" }, 1).book;
  expect(answerMessage(b, "db", {})).toBeUndefined();
  const one = answerMessage(b, "db", {
    q1: { picks: ["SQLite", "Bogus"], note: "" },
  });
  expect(one?.text).toBe("[[db]] q1: SQLite");
  const both = answerMessage(b, "db", {
    q1: { picks: ["SQLite"], note: "keep a JSON\nexport" },
    q2: { picks: [], note: "Concurrency." },
    q3: { picks: [], note: "  " },
  });
  expect(both?.text).toBe(
    "[[db]]\nq1: SQLite (keep a JSON\n  export)\nq2: Concurrency.",
  );
  expect(answersIn(b, both!.text)).toEqual(["q1", "q2"]);
  expect(promptRefs(b, both!.text)).toEqual({
    threads: ["db"],
    questions: ["q1", "q2"],
    subs: [],
  });
  b = markSent(b, both!.answered, 5);
  expect(b.questions.map((q) => q.sent?.text)).toEqual([
    "SQLite (keep a JSON\n  export)",
    "Concurrency.",
    undefined,
  ]);
});

test("a note on an option goes beside it, picked or not, and the card's note after the picks", async () => {
  let b = opened(emptyBook(), "shop");
  b = ask(
    b,
    {
      thread: "shop",
      question: "Where?",
      options: ["Market", "Depot", "Corner"],
    },
    1,
  ).book;
  b = ask(
    b,
    {
      thread: "shop",
      question: "Done?",
      options: ["Milk", "Eggs"],
      kind: "checklist",
    },
    1,
  ).book;
  const q = (id: string) => b.questions.find((x) => x.id === id)!;
  expect(
    answerOf(q("q1"), {
      picks: ["Market"],
      note: "by noon",
      notes: {
        Market: "no frozen  \r\nfood",
        Corner: "closed Fridays",
        Depot: " ",
        Gone: "an option no longer offered",
      },
    }),
  ).toBe(
    "Market [note: no frozen\n  food] (by noon); not picked: Corner [note: closed Fridays]",
  );
  expect(
    answerOf(q("q1"), {
      picks: [],
      note: " plan:\n\n- one\n- two \n",
      notes: {},
    }),
  ).toBe("plan:\n  \n  - one\n  - two");
  expect(
    answerOf(q("q1"), { picks: [], note: "", notes: { Depot: "why not?" } }),
  ).toBe("not picked: Depot [note: why not?]");
  expect(
    draftHas(q("q1"), { picks: [], note: "", notes: { Depot: "why not?" } }),
  ).toEqual({ picks: false, note: true });
  expect(
    draftHas(q("q1"), { picks: [], note: "", notes: { Gone: "x" } }).note,
  ).toBe(false);
  const sent = answerMessage(b, "shop", {
    q2: { picks: ["Milk"], note: "", notes: { Eggs: "sold out" } },
  })!;
  expect(sent.text).toBe(
    "[[shop]] q2: Milk; not checked: Eggs [note: sold out]",
  );
  expect(
    joinPicks(b, "q2: rest tomorrow", {
      q2: { picks: [], note: "", notes: { Eggs: "sold out" } },
    }).text,
  ).toBe("q2: rest tomorrow; not checked: Eggs [note: sold out]");
  b = markSent(b, sent.answered, 2);
  expect(answerShape(q("q2"))).toEqual({
    picks: ["Milk"],
    notes: { Eggs: "sold out" },
  });
  const lines = answerMessage(b, "shop", {
    q1: {
      picks: ["Corner"],
      note: "",
      notes: { Corner: "open late\nbut far" },
    },
  })!;
  expect(lines.text).toBe("[[shop]] q1: Corner [note: open late\n  but far]");
  expect(lines.answered[0].notes).toEqual({ Corner: "open late\nbut far" });
  expect(answersIn(b, lines.text)).toEqual(["q1"]);
});

test("a question is a choice by default, a checklist when asked, and no other kind", async () => {
  const b = opened(emptyBook(), "db");
  const options = ["JSON", "SQLite"];
  expect(
    ask(b, { thread: "db", question: "?", options }, 1).book.questions[0]
      .multiSelect,
  ).toBeUndefined();
  expect(
    ask(b, { thread: "db", question: "?", options, kind: "choice" }, 1).book
      .questions[0].multiSelect,
  ).toBeUndefined();
  expect(
    ask(b, { thread: "db", question: "?", options, kind: "checklist" }, 1).book
      .questions[0].multiSelect,
  ).toBe(true);
  expect(
    ask(b, { thread: "db", question: "?", kind: "checklist" }, 1).book
      .questions[0].multiSelect,
  ).toBeUndefined();
  expect(
    ask(b, { thread: "db", question: "?", options, kind: "ranking" }, 1)
      .isError,
  ).toBe(true);
});

test("an answer typed at the prompt takes the picks drafted on its card, and only an open question's", async () => {
  let b = opened(emptyBook(), "db");
  b = ask(
    b,
    {
      thread: "db",
      question: "Which?",
      options: ["JSON", "SQLite"],
      kind: "checklist",
    },
    2,
  ).book;
  b = ask(b, { thread: "db", question: "Why?" }, 3).book;
  const drafts = { q1: { picks: ["JSON", "SQLite"], note: "" } };
  expect(joinPicks(b, "q1: both, for now", drafts)).toEqual({
    text: "q1: JSON, SQLite (both, for now)",
    used: ["q1"],
  });
  expect(joinPicks(b, "[[db]] q1:", drafts).text).toBe(
    "[[db]] q1: JSON, SQLite",
  );
  expect(joinPicks(b, "q2: speed\nq1: ok", drafts).text).toBe(
    "q2: speed\nq1: JSON, SQLite (ok)",
  );
  expect(joinPicks(b, "about q1: nothing", drafts).used).toEqual([]);
  b = settle(b, { question: "q1", answer: "JSON" }, 4).book;
  expect(joinPicks(b, "q1: again", drafts).used).toEqual([]);
});

test("a message of nothing but lines started with a card's ✎ button gives their notes, and any other gives none", async () => {
  let b = opened(emptyBook(), "db");
  b = ask(b, { thread: "db", question: "Which?" }, 2).book;
  b = ask(b, { thread: "db", question: "Why?" }, 3).book;
  b = ask(b, { thread: "db", question: "When?" }, 4).book;
  const drafts = {
    q1: { picks: [], note: "", inPrompt: true as const },
    q2: { picks: [], note: "old", inPrompt: true as const },
    q3: { picks: [], note: "" },
  };
  expect(notesOnly(b, "q1: SQLite\n\n[[db]] q2:  speed ", drafts)).toEqual({
    q1: { note: "SQLite" },
    q2: { note: "speed" },
  });
  expect(notesOnly(b, "q1: SQLite\nand more", drafts)).toBeUndefined();
  expect(notesOnly(b, "q3: soon", drafts)).toBeUndefined();
  expect(notesOnly(b, "q1: a\nq1: b", drafts)).toBeUndefined();
  expect(notesOnly(b, "  ", drafts)).toBeUndefined();
  b = settle(b, { question: "q1", answer: "JSON" }, 5).book;
  expect(notesOnly(b, "q1: again", drafts)).toBeUndefined();
});

test("a ✎ line on an option gives that option's note, and the draft takes it in place of the old", async () => {
  let b = opened(emptyBook(), "db");
  b = ask(
    b,
    { thread: "db", question: "Which?", options: ["JSON", "SQLite"] },
    2,
  ).book;
  const drafts = {
    q1: {
      picks: ["JSON"],
      note: "soon",
      notes: { JSON: "old", SQLite: "keep" },
      inPrompt: true as const,
    },
  };
  expect(notesOnly(b, "q1.1: small files\nq1: later", drafts)).toEqual({
    q1: { note: "later", notes: { JSON: "small files" } },
  });
  expect(notesOnly(b, "q1.3: no such option", drafts)).toBeUndefined();
  expect(notesOnly(b, "q1.1: a\nq1.1: b", drafts)).toBeUndefined();
  expect(
    withNoteLines(drafts.q1, { notes: { JSON: "small files", SQLite: " " } }),
  ).toEqual({
    picks: ["JSON"],
    note: "soon",
    notes: { JSON: "small files" },
    inPrompt: true,
  });
  expect(holdsNoteLine("x\n[[db]] q1.2: y", "q1", 1)).toBe(true);
  expect(holdsNoteLine("q1.2: y", "q1", 0)).toBe(false);
  expect(holdsNoteLine("q1.2: y", "q1")).toBe(false);
  expect(holdsNoteLine("q1: y", "q1")).toBe(true);
});

test("a choice names one recommended option at most, and is nudged when it names none", async () => {
  const b = opened(emptyBook(), "db");
  const one = ask(
    b,
    {
      thread: "db",
      question: "Which?",
      options: [{ label: "JSON" }, { label: "SQLite", recommended: true }],
    },
    2,
  );
  expect(one.isError).toBeUndefined();
  expect(one.book.questions[0].options).toEqual([
    { label: "JSON", description: undefined, preview: undefined },
    {
      label: "SQLite",
      description: undefined,
      preview: undefined,
      recommended: true,
    },
  ]);
  expect(one.message).not.toContain("recommended");
  const two = ask(
    b,
    {
      thread: "db",
      question: "Which?",
      options: [
        { label: "JSON", recommended: true },
        { label: "SQLite", recommended: true },
      ],
    },
    2,
  );
  expect(two.isError).toBe(true);
  const both = ask(
    b,
    {
      thread: "db",
      question: "Which?",
      kind: "checklist",
      options: [
        { label: "JSON", recommended: true },
        { label: "SQLite", recommended: true },
      ],
    },
    2,
  );
  expect(both.isError).toBeUndefined();
  const none = ask(
    b,
    { thread: "db", question: "Which?", options: ["JSON", "SQLite"] },
    2,
  );
  expect(none.message).toContain("No option is marked recommended");
  const free = ask(b, { thread: "db", question: "Why?" }, 2);
  expect(free.message).not.toContain("recommended");
});

test("a row's mark per thread covers that thread's sections, and the same section where another thread holds it", async () => {
  let b = opened(opened(emptyBook(), "a"), "b");
  b = recordReply(
    startTurn(b, "go", "p1", 2),
    "[[a]] [[b]]\nShared.\n\n[[b]]\nOnly b.",
    "r1",
    3,
  );
  expect(rowThreads(b, "r1")).toEqual([
    { id: "a", isRead: false },
    { id: "b", isRead: false },
  ]);
  b = markRow(b, "r1", "a", true);
  expect(rowThreads(b, "r1")).toEqual([
    { id: "a", isRead: true },
    { id: "b", isRead: false },
  ]);
  b = markRow(b, "r1", "b", true);
  expect(rowThreads(b, "r1").every((x) => x.isRead)).toBe(true);
  expect(rowThreads(b, "nope")).toEqual([]);
});

test("an earlier message or reply section is filed under another thread by quoting it, in its place in time", async () => {
  let b = opened(opened(emptyBook(), "parser", "Parser"), "lexer", "Lexer");
  b = startTurn(b, "[[parser]] Split the tokens by kind", "u1", 2);
  b = recordReply(
    b,
    "[[parser]]\nSplitting by kind.\n\n[[lexer]]\nTokens take one pass.",
    "r1",
    3,
  );
  b = startTurn(b, "[[lexer]] File my last message here too", "u2", 4);
  // This turn's messages hold nothing new; the earlier one is reached by its words.
  expect(fileUntagged(b, ["lexer"], 5, true).message).toContain("already");
  let out = fileUntagged(b, ["lexer"], 5, true, "split  the TOKENS by kind");
  expect(out.isError).toBeUndefined();
  expect(out.message).toBe("Filed the user's message under [[lexer]] too.");
  b = out.book;
  expect(
    historyOf(b, "lexer").map((x) => [
      x.kind,
      entryText(x),
      x.kind === "event" ? undefined : fromOf(x, "lexer"),
    ]),
  ).toEqual([
    ["event", "Opened.", undefined],
    ["prompt", "[[parser]] Split the tokens by kind", ["parser"]],
    ["reply", "Tokens take one pass.", undefined],
    ["prompt", "[[lexer]] File my last message here too", undefined],
  ]);
  expect(fileUntagged(b, ["lexer"], 6, true, "Split the").message).toContain(
    "already",
  );
  // A section of an earlier reply, with its read state.
  b = markRow(b, "r1", "parser", true);
  out = fileUntagged(b, ["lexer"], 6, false, "Splitting by kind");
  expect(out.message).toBe(
    "Filed that section of your reply under [[lexer]] too.",
  );
  // In its place among the sections of its reply, which it came before.
  expect(historyOf(out.book, "lexer").map(entryText)).toEqual([
    "Opened.",
    "[[parser]] Split the tokens by kind",
    "Splitting by kind.",
    "Tokens take one pass.",
    "[[lexer]] File my last message here too",
  ]);
  expect(historyOf(out.book, "lexer")[2]).toEqual(
    expect.objectContaining({
      kind: "reply",
      text: "Splitting by kind.",
      home: ["parser"],
      read: true,
    }),
  );
  // Words in more than one message, or in none, file nothing.
  out = fileUntagged(b, ["lexer"], 6, false, "kind");
  expect(out.isError).toBe(true);
  expect(out.message).toContain("2 messages hold");
  expect(fileUntagged(b, ["lexer"], 6, true, "kind").isError).toBeUndefined();
  expect(fileUntagged(b, ["lexer"], 6, false, "nowhere").isError).toBe(true);
});

test("a reply that proposes something else is told apart from an answer", async () => {
  let b = opened(emptyBook(), "plan");
  b = ask(
    b,
    {
      thread: "plan",
      question: "Which?",
      options: [{ label: "A" }, { label: "B" }],
    },
    1,
  ).book;
  b = startTurn(b, "q1: what about C instead?", "u1", 2);
  const context = promptContext(b, "q1: what about C instead?");
  // The prompt carrying the reply says so itself, once.
  expect(context).toContain(
    "one the user proposed rather than one of the options",
  );
  expect(context).toContain("with their proposal among its options");
  expect(context).not.toContain("the user replied");
});

test("a question's id names its subthread: tagged sections, its answers and its events, all within its thread", async () => {
  let b = opened(emptyBook(), "db", "Cache store");
  b = ask(b, { thread: "db", question: "Which store?" }, 1).book;
  const q = () => b.questions.find((q) => q.id === "q1")!;
  b = startTurn(b, "go on", "u1", 2);
  b = recordReply(
    b,
    "[[db]]\nThe plan.\n\n[[db]] [[q1]]\nq1: which store?",
    "r1",
    3,
  );
  b = startTurn(b, "q1: what about backups?", "u2", 4);
  b = recordReply(b, "[[q1]]\nSQLite backs up as a file.", "r2", 5);
  b = startTurn(b, "[[q1]] side note", "u3", 6);
  // No thread is opened by the tag: everything is in db, and the subthread is what it holds.
  expect(threadOf(b, "q1")).toBeUndefined();
  expect(subEntries(b, q()).map(entryText)).toEqual([
    "Asked q1: Which store?",
    "q1: which store?",
    "q1: what about backups?",
    "SQLite backs up as a file.",
    "[[q1]] side note",
  ]);
  expect(historyOf(b, "db").some((x) => entryText(x) === "The plan.")).toBe(
    true,
  );
  // A tag is not an answer: only the q1: message was sent.
  expect(q().sent?.text).toBe("q1: what about backups?");
  // Its read state is its thread's: opening the subthread reads only what it holds.
  expect(subUnread(b, q())).toBe(3);
  b = markSeen(b, ["q1"]);
  expect(subUnread(b, q())).toBe(0);
  expect(
    historyOf(b, "db").find((x) => entryText(x) === "The plan.")!.read,
  ).toBeUndefined();
  // Claude files an earlier message into it by its id: the thread's own entry joins the subthread.
  const out = fileUntagged(b, ["q1"], 7, false, "The plan");
  expect(out.message).toBe(
    "Filed that section of your reply under [[q1]] too.",
  );
  expect(
    historyOf(out.book, "db").filter((x) => entryText(x) === "The plan."),
  ).toHaveLength(1);
  expect(subEntries(out.book, q()).map(entryText)).toContain("The plan.");
  expect(
    fileUntagged(out.book, ["q1"], 8, false, "The plan").message,
  ).toContain("already");
  // A question's id is not a thread's.
  expect(changeThread(b, { id: "q7", title: "Q" }, 9).isError).toBe(true);
});

test("a thread opened on the user's own messages is not unread until Claude says something there", () => {
  let b = startTurn(emptyBook(), "Make the cards stand out", "p1", 1);
  b = changeThread(b, { id: "cards", title: "Cards" }, 2).book;
  expect(unread(b, threadOf(b, "cards")!)).toBe(0);
  b = changeThread(b, { id: "cards", title: "Question cards" }, 3).book;
  expect(unread(b, threadOf(b, "cards")!)).toBe(0);
  // Its close carries the outcome, which is news.
  b = changeThread(b, { id: "cards", close: "Shipped." }, 4).book;
  expect(unread(b, threadOf(b, "cards")!)).toBe(1);
  b = changeThread(b, { id: "cards", reopen: true }, 5).book;
  expect(unread(b, threadOf(b, "cards")!)).toBe(1);
});

test("summary and status edits show in the history but are no news; the same again adds nothing", () => {
  let b = changeThread(
    emptyBook(),
    { id: "cards", title: "Cards", summary: "Start." },
    1,
  ).book;
  expect(historyOf(b, "cards").map(entryText)).toEqual(["Opened."]);
  b = changeThread(b, { id: "cards", summary: "Halfway." }, 2).book;
  const t = threadOf(b, "cards")!;
  expect(historyOf(b, "cards").at(-1)).toEqual({
    kind: "event",
    event: "summary",
    detail: "Halfway.",
    at: 2,
    id: 2,
  });
  // In the history, but no news: the summary says what the thread is.
  expect(unread(b, t)).toBe(0);
  b = changeThread(b, { id: "cards", summary: "Halfway." }, 3).book;
  expect(historyOf(b, "cards")).toHaveLength(2);
  // A status change is no news either: the list's status column shows it.
  b = changeThread(b, { id: "cards", state: "Waiting on q1." }, 4).book;
  expect(threadOf(b, "cards")!.state).toBe("Waiting on q1.");
  expect(entryText(historyOf(b, "cards").at(-1)!)).toBe(
    "Status: Waiting on q1.",
  );
  expect(unread(b, threadOf(b, "cards")!)).toBe(0);
  b = changeThread(b, { id: "cards", state: "Waiting on q1." }, 5).book;
  expect(historyOf(b, "cards")).toHaveLength(3);
});

test("the end of a turn is held for a reply to a question that was neither settled nor revised", () => {
  let b = changeThread(emptyBook(), { id: "ui", title: "UI" }, 1).book;
  b = ask(
    b,
    { thread: "ui", question: "Colors?", options: ["Fine", "Change"] },
    2,
  ).book;
  b = markSent(
    b,
    [{ id: "q1", text: "q1: I need more threads first", picks: [] }],
    3,
  );
  expect(heldFor(b)).toContain(
    "- q1 in [[ui]]: “q1: I need more threads first”",
  );
  expect(heldFor(b)).toContain("revise: its id");
  // Revised, it waits on the user again; settled, it is done: either ends the hold.
  const revised = ask(
    b,
    {
      thread: "ui",
      question: "Colors, now with more threads?",
      options: ["Fine", "Change"],
      revise: "q1",
      changed: "Asks again with more threads.",
    },
    4,
  ).book;
  expect(heldFor(revised)).toBeUndefined();
  // Settled, nothing waits on the user, so the thread needs a status of Claude's.
  const settled = settle(b, { question: "q1", answer: "Fine" }, 4).book;
  expect(stopProblems(settled)).toContain("- [[ui]]: no status");
  expect(
    stopProblems(
      changeThread(settled, { id: "ui", state: "Building it." }, 5).book,
    ),
  ).toContain("- [[ui]]: “Building it.”");
});

test("a question on hold stays open but waits on nobody, so the thread's status is Claude's until it is asked again", () => {
  let b = changeThread(
    emptyBook(),
    { id: "ci", title: "CI", state: "Bisecting the failures." },
    1,
  ).book;
  b = ask(b, { thread: "ci", question: "Quarantine the test?" }, 2).book;
  b = ask(b, { thread: "ci", question: "Which runner?" }, 3).book;
  const ci = () => threadOf(b, "ci")!;
  expect(stateOf(b, ci())).toBe("Waiting on q1, q2");
  // One of answer, retract or hold, and only for an open question.
  expect(
    settle(b, { question: "q1", answer: "Yes", hold: "Later" }, 4).isError,
  ).toBe(true);
  let r = settle(b, { question: "q1", hold: "Until the bisect ends" }, 4);
  b = r.book;
  expect(r.message).toContain("q1 put on hold");
  expect(waitingOn(b, "ci").map((q) => q.id)).toEqual(["q2"]);
  expect(heldQuestions(b, "ci").map((q) => q.id)).toEqual(["q1"]);
  expect(openQuestions(b, "ci")).toHaveLength(2);
  expect(stateOf(b, ci())).toBe("Waiting on q2");
  expect(entryText(ci().events.at(-1)!)).toBe(
    "Put q1 on hold: Until the bisect ends",
  );
  // With every open question on hold, the thread has no status until Claude sets one, which it may.
  r = settle(b, { question: "q2", hold: "Until the runners are back" }, 5);
  b = r.book;
  expect(r.message).toContain(
    "has no status now that nothing waits on the user",
  );
  expect(stateOf(b, ci())).toBe("");
  r = changeThread(b, { id: "ci", state: "Reading the bisect log." }, 6);
  expect(r.isError).toBe(undefined);
  b = r.book;
  expect(stateOf(b, ci())).toBe("Reading the bisect log.");
  // Held again, its reason changes. The prompt's context says it is on hold, never stale.
  b = settle(b, { question: "q2", hold: "Until Monday" }, 7).book;
  expect(b.questions.find((q) => q.id === "q2")?.hold?.reason).toBe(
    "Until Monday",
  );
  const context = promptContext(b, "hello");
  expect(context).toContain(
    "q2 in [[ci]]: Which runner? (on hold: Until Monday;",
  );
  b = {
    ...b,
    turn: { ...b.turn, n: b.turn.n + 10 },
    finishedTurn: b.turn.n + 5,
  };
  expect(
    isStale(
      b,
      b.questions.find((q) => q.id === "q2")!,
    ),
  ).toBe(false);
  // Asked again, it waits on the user once more.
  b = ask(
    b,
    {
      thread: "ci",
      question: "Quarantine it?",
      revise: "q1",
      changed: "Shorter.",
    },
    8,
  ).book;
  expect(b.questions.find((q) => q.id === "q1")?.hold).toBeUndefined();
  expect(stateOf(b, ci())).toBe("Waiting on q1");
  // A settled question cannot be put on hold.
  b = settle(b, { question: "q1", answer: "Yes" }, 9).book;
  expect(settle(b, { question: "q1", hold: "Later" }, 10).isError).toBe(true);
});

test("a thread's status is derived from its questions while they wait on the user, and Claude's otherwise", () => {
  let b = changeThread(
    emptyBook(),
    { id: "ui", title: "UI", state: "Sketching the list." },
    1,
  ).book;
  const ui = () => threadOf(b, "ui")!;
  expect(stateOf(b, ui())).toBe("Sketching the list.");
  // Asking drops Claude's status: the thread's is the user's while they have questions to answer.
  b = ask(
    b,
    { thread: "ui", question: "Ring?", options: ["Yes", "No"] },
    2,
  ).book;
  b = ask(b, { thread: "ui", question: "Icons?" }, 3).book;
  expect(ui().state).toBeUndefined();
  expect(stateOf(b, ui())).toBe("Waiting on q1, q2");
  expect(verbsOf(b)).toContain("Waiting");
  // Claude cannot set it meanwhile, but can change the rest, and close the thread.
  const refused = changeThread(b, { id: "ui", state: "Building it." }, 4);
  expect(refused.isError).toBe(true);
  expect(refused.message).toContain(
    'its status is theirs: "Waiting on q1, q2"',
  );
  expect(changeThread(b, { id: "ui", summary: "Rings." }, 4).isError).toBe(
    undefined,
  );
  expect(
    changeThread(b, { id: "ui", close: "Dropped." }, 4).book.threads.find(
      (t) => t.id === "ui",
    )?.status,
  ).toBe("closed");
  // An answer sent stops the wait; one on its way from the browser has not reached Claude yet.
  b = markSent(b, [{ id: "q2", text: "q2: no icons", picks: [] }], 5);
  expect(stateOf(b, ui())).toBe("Waiting on q1");
  b = {
    ...b,
    questions: b.questions.map((q) =>
      q.id === "q1"
        ? { ...q, sent: { text: "q1: Yes", at: 6 }, onItsWay: true as const }
        : q,
    ),
  };
  expect(stateOf(b, ui())).toBe("Waiting on q1");
  b = {
    ...b,
    questions: b.questions.map((q) => {
      const { onItsWay: _, ...rest } = q;
      return rest;
    }),
  };
  // Nothing waits: the thread has no status until Claude sets one, and settling says so.
  expect(stateOf(b, ui())).toBe("");
  expect(settle(b, { question: "q1", answer: "Yes" }, 7).message).toContain(
    "[[ui]] has no status now that nothing waits on the user",
  );
  b = changeThread(b, { id: "ui", state: "Building the rings." }, 8).book;
  expect(stateOf(b, ui())).toBe("Building the rings.");
  // Many questions name as many as fit in a status.
  let many = changeThread(emptyBook(), { id: "db", title: "DB" }, 1).book;
  for (let i = 0; i < 20; i++)
    many = ask(many, { thread: "db", question: `Table ${i}?` }, 2 + i).book;
  const shown = stateOf(many, threadOf(many, "db")!);
  expect(shown.length).toBeLessThanOrEqual(STATUS_MAX);
  expect(shown).toMatch(/^Waiting on q1, q2, .* and \d+ more$/);
});

test("settling a question the thread's status names asks for a new status, or a close with its outcome alone", () => {
  let b = changeThread(emptyBook(), { id: "ui", title: "UI" }, 1).book;
  b = ask(
    b,
    { thread: "ui", question: "Ring?", options: ["Yes", "No"] },
    2,
  ).book;
  // A status Claude set while the question waited, kept in a book from before statuses were derived.
  b = {
    ...b,
    threads: b.threads.map((t) =>
      t.id === "ui" ? { ...t, state: "Waiting on q1, the user's pick." } : t,
    ),
  };
  expect(settle(b, { question: "q1", answer: "Yes" }, 4).message).toContain(
    `[[ui]]'s status still reads "Waiting on q1, the user's pick."`,
  );
  expect(settle(b, { question: "q1", answer: "Yes" }, 4).message).toContain(
    "close with its outcome alone",
  );
  b = {
    ...b,
    threads: b.threads.map((t) =>
      t.id === "ui" ? { ...t, state: "Building it; q10 later." } : t,
    ),
  };
  expect(settle(b, { question: "q1", answer: "Yes" }, 6).message).toBe(
    "q1 answered.",
  );
});

test("a stored book's thread for the session as a whole is an ordinary thread: it takes a status, and closes", () => {
  const b = readBook({
    ...emptyBook(),
    threads: [
      {
        id: "main",
        title: "The session as a whole",
        summary: "",
        status: "open",
        createdAt: 1,
        updatedAt: 1,
        touchedTurn: 0,
        events: [],
      },
    ],
  });
  expect(statusless(b).map((t) => t.id)).toEqual(["main"]);
  const set = changeThread(b, { id: "main", state: "Working." }, 2);
  expect(set.isError).toBeUndefined();
  expect(stateOf(set.book, threadOf(set.book, "main")!)).toBe("Working.");
  const closed = changeThread(set.book, { id: "main", close: "Done." }, 3);
  expect(closed.isError).toBeUndefined();
  expect(threadOf(closed.book, "main")!.status).toBe("closed");
});

test("sortedBy sorts by a column, ascending or descending, closed last", () => {
  let b = emptyBook();
  b = changeThread(
    b,
    { id: "zeta", title: "Alpha", state: "Testing." },
    1,
  ).book;
  b = changeThread(
    b,
    { id: "alpha", title: "Zulu", state: "Building." },
    2,
  ).book;
  b = changeThread(b, { id: "mid", title: "Mike" }, 3).book;
  b = changeThread(b, { id: "old", title: "Old", close: "Done." }, 4).book;
  const ids = (sort?: Parameters<typeof sortedBy>[1]) =>
    sortedBy(b, sort).map((t) => t.id);
  expect(ids()).toEqual(ordered(b).map((t) => t.id));
  expect(ids({ by: "id", desc: false })).toEqual([
    "alpha",
    "mid",
    "zeta",
    "old",
  ]);
  expect(ids({ by: "id", desc: true })).toEqual([
    "zeta",
    "mid",
    "alpha",
    "old",
  ]);
  expect(ids({ by: "title", desc: false })).toEqual([
    "zeta",
    "mid",
    "alpha",
    "old",
  ]);
  expect(ids({ by: "status", desc: false })).toEqual([
    "mid",
    "alpha",
    "zeta",
    "old",
  ]);
  // Age ascends from the newest.
  expect(ids({ by: "age", desc: false })).toEqual([
    "mid",
    "alpha",
    "zeta",
    "old",
  ]);
  b = ask(b, { thread: "zeta", question: "Which?" }, 5).book;
  expect(ids({ by: "waiting", desc: true })[0]).toBe("zeta");
});

test("a prompt carrying an answer gets no hint repeating it; a later prompt does, until it is settled", () => {
  let b = changeThread(emptyBook(), { id: "ages", title: "Ages" }, 1).book;
  b = ask(
    b,
    { thread: "ages", question: "Which?", options: ["A", "B"] },
    2,
  ).book;
  b = markSent(b, [{ id: "q1", text: "q1: A (and log it)", picks: ["A"] }], 3);
  expect(promptContext(b, "[[ages]] q1: A (and log it)")).not.toContain(
    "the user replied",
  );
  expect(promptContext(b, "Something else")).toContain(
    'the user replied: "q1: A (and log it)"',
  );
});

test("prompts: true files the turn's one message, and, when the user sent more while it ran, asks the model alone which", () => {
  let b = changeThread(emptyBook(), { id: "cards", title: "Cards" }, 1).book;
  b = startTurn(b, "Show it all", "p1", 2);
  b = joinTurn(
    noteTyped(b, "Make the cards stand out"),
    "Make the cards stand out",
    "p2",
    3,
  );
  // A routine refusal: the user sees a plain result, and the model reads why in the note.
  const out = fileUntagged(b, ["cards"], 4, true);
  expect(out.isError).toBeUndefined();
  expect(out.book).toBe(b);
  expect(out.message).toBe("Filed nothing yet.");
  expect(out.note).toContain('"Show it all"');
  expect(out.note).toContain("quote");
  const quoted = fileUntagged(b, ["cards"], 4, true, "cards stand out");
  expect(quoted.isError).toBeFalsy();
  expect(
    historyOf(quoted.book, "cards")
      .filter((e) => e.kind === "prompt")
      .map(entryText),
  ).toEqual(["Make the cards stand out"]);
});

test("unfile takes a message filed by mistake out of a thread or subthread, never out of where it was sent", () => {
  let b = changeThread(emptyBook(), { id: "cards", title: "Cards" }, 1).book;
  b = changeThread(b, { id: "plan", title: "Plan" }, 1).book;
  b = ask(b, { thread: "plan", question: "Go?" }, 1).book;
  b = startTurn(b, "[[plan]] Show it all", "p1", 2);
  b = fileUntagged(b, ["cards", "q1"], 3, true, "Show it all").book;
  const has = (id: string) =>
    historyOf(b, id).some((e) => entryText(e) === "[[plan]] Show it all");
  expect(has("cards")).toBe(true);
  const out = unfile(b, ["cards", "q1", "plan"], "show it all", 4, true);
  expect(out.isError).toBeFalsy();
  b = out.book;
  expect(has("cards")).toBe(false);
  expect(has("plan")).toBe(true);
  expect(
    (
      historyOf(b, "plan").find(
        (e) => entryText(e) === "[[plan]] Show it all",
      ) as Message
    ).sub,
  ).toBeUndefined();
  expect(out.message).toContain(
    "Took the user's message out of [[cards]] [[q1]]",
  );
  expect(out.message).toContain("It stays in [[plan]], where it was sent.");
  expect(unfile(b, ["cards"], "nothing like it", 5).isError).toBe(true);
});

test("threads list in the order they were opened, however busy each one is", () => {
  let b = changeThread(emptyBook(), { id: "first", title: "First" }, 1).book;
  b = changeThread(b, { id: "second", title: "Second" }, 2).book;
  b = changeThread(b, { id: "first", summary: "Busy now." }, 3).book;
  b = recordReply(startTurn(b, "go", "p1", 4), "[[first]]\nMore.", "r1", 5);
  expect(ordered(b).map((t) => t.id)).toEqual(["first", "second"]);
});

test("a status that waits on the user with no open question is flagged at the stop, until a question asks it", () => {
  expect(waitsOnUser("Waiting on the user's look at the diagrams.")).toBe(true);
  expect(waitsOnUser("Awaiting your call on the cut.")).toBe(true);
  expect(waitsOnUser("Waiting on CI.")).toBe(false);
  expect(waitsOnUser("Building what the user asked.")).toBe(false);
  expect(waitsOnUser("Waiting on the build, then reporting to you.")).toBe(
    false,
  );
  expect(waitsOnUser("Waiting for the agent your request started.")).toBe(
    false,
  );
  expect(waitsOnUser("Needs your review.")).toBe(true);
  expect(waitsOnUser("Awaiting your call.")).toBe(true);
  expect(waitsOnUser("Blocked on you: the login.")).toBe(true);
  expect(waitsOnUser("Waiting for the user to log in.")).toBe(true);
  let b = opened(emptyBook(), "flow");
  const set = changeThread(
    b,
    { id: "flow", state: "Waiting on the user's look at the diagrams." },
    2,
  );
  // The tool's own answer says nothing of it: an ask in the same parallel step lands after it.
  expect(set.message).not.toContain("no open question");
  b = set.book;
  expect(heldFor(b)).toContain(
    "- [[flow]]: “Waiting on the user's look at the diagrams.”",
  );
  b = ask(
    b,
    { thread: "flow", question: "Do the diagrams read well?" },
    3,
  ).book;
  expect(heldFor(b)).toBeUndefined();
  b = settle(b, { question: "q1", answer: "Yes." }, 5).book;
  b = changeThread(b, { id: "flow", state: "Waiting on CI." }, 6).book;
  expect(heldFor(b)).toBeUndefined();
});

test("an answer reads back with its picks and note when sent from the pane, and as settled when typed", () => {
  let b = opened(emptyBook(), "db");
  b = ask(
    b,
    {
      thread: "db",
      question: "Which stores?",
      kind: "checklist",
      options: ["JSON", "SQLite"],
    },
    2,
  ).book;
  b = ask(
    b,
    {
      thread: "db",
      question: "Which stores now?",
      kind: "checklist",
      options: ["JSON", "SQLite"],
    },
    3,
  ).book;
  const q = (id: string) => b.questions.find((x) => x.id === id)!;
  // From the pane: the picks and the note it was made of.
  const sent = answerMessage(b, "db", {
    q1: { picks: ["SQLite"], note: "for now" },
  })!;
  b = markSent(b, sent.answered, 4);
  b = startTurn(b, sent.text, "u1", 5);
  b = settle(b, { question: "q1", answer: "SQLite" }, 6).book;
  expect(answerShape(q("q1"))).toEqual({ picks: ["SQLite"], note: "for now" });
  // Typed at the prompt: no picks of its own, so the options its answer names, and the answer.
  b = startTurn(b, "q2: json and sqlite both", "u2", 7);
  expect(q("q2").sent?.text).toBe("q2: json and sqlite both");
  expect(q("q2").sent?.picks).toBeUndefined();
  b = settle(b, { question: "q2", answer: "JSON, SQLite" }, 8).book;
  expect(answerShape(q("q2"))).toEqual({
    picks: ["JSON", "SQLite"],
    answer: "JSON, SQLite",
  });
  // Words that name no option as a whole item tick none, unless Claude names the picks.
  b = settle(b, { question: "q2", retract: "asked again" }, 9).book;
  b = settle(b, { question: "q2", answer: "JSON and SQLite" }, 10).book;
  expect(answerShape(q("q2")).picks).toEqual([]);
  b = settle(
    b,
    { question: "q2", answer: "JSON and SQLite", picks: ["sqlite", 1] },
    11,
  ).book;
  expect(answerShape(q("q2"))).toEqual({
    picks: ["JSON", "SQLite"],
    answer: "JSON and SQLite",
  });
});

test("settle takes the picks of an answer by label or number, and refuses ones the question lacks", () => {
  let b = opened(emptyBook(), "db");
  b = ask(
    b,
    {
      thread: "db",
      question: "Which?",
      options: ["Postgres", "Redis (cache)"],
    },
    1,
  ).book;
  b = ask(b, { thread: "db", question: "Why?" }, 2).book;
  const q = (id: string) => b.questions.find((x) => x.id === id)!;
  expect(
    settle(b, { question: "q1", answer: "x", picks: ["Mongo"] }, 3).isError,
  ).toBe(true);
  expect(
    settle(b, { question: "q1", answer: "x", picks: [1, 2] }, 3).message,
  ).toContain("at most one");
  expect(
    settle(b, { question: "q1", retract: "moot", picks: [1] }, 3).isError,
  ).toBe(true);
  expect(
    settle(b, { question: "q2", answer: "speed", picks: [1] }, 3).isError,
  ).toBe(true);
  b = settle(b, { question: "q1", answer: "the cache", picks: [2] }, 3).book;
  expect(q("q1").picks).toEqual(["Redis (cache)"]);
  expect(answerShape(q("q1")).picks).toEqual(["Redis (cache)"]);
  // Settled again with picks, the same answer records them; without, a new answer drops them.
  b = settle(
    b,
    { question: "q1", answer: "the cache", picks: ["postgres"] },
    4,
  ).book;
  expect(q("q1").picks).toEqual(["Postgres"]);
  b = settle(b, { question: "q1", retract: "moot" }, 5).book;
  expect(q("q1").picks).toBeUndefined();
});

test("a message the page built from cards keeps their picks and notes as sent", () => {
  let b = opened(emptyBook(), "db");
  b = ask(
    b,
    {
      thread: "db",
      question: "Which steps?",
      kind: "checklist",
      options: ["Resize, then crop", "Dark mode (beta)", "Sharpen"],
    },
    1,
  ).book;
  b = noteQueued(
    b,
    "[[db]] q1: Resize, then crop, Dark mode (beta) [note: try it]",
    2,
    [
      {
        id: "q1",
        picks: ["Resize, then crop", "Dark mode (beta)"],
        notes: { "Dark mode (beta)": "try it" },
      },
    ],
  );
  const q1 = b.questions.find((x) => x.id === "q1")!;
  expect(q1.sent?.picks).toEqual(["Resize, then crop", "Dark mode (beta)"]);
  expect(answerShape(q1)).toEqual({
    picks: ["Resize, then crop", "Dark mode (beta)"],
    notes: { "Dark mode (beta)": "try it" },
  });
});

test("each event is kept as its type and detail, its text drawn from them, and settling again edits them", () => {
  let b = changeThread(
    emptyBook(),
    { id: "db", title: "Store", summary: "Pick one." },
    1,
  ).book;
  b = changeThread(
    b,
    {
      id: "db",
      title: "Cache store",
      summary: "Pick a store.",
      state: "Asking.",
    },
    2,
  ).book;
  b = ask(b, { thread: "db", question: "Which store?" }, 3).book;
  b = settle(b, { question: "q1", answer: "SQLite" }, 4).book;
  b = changeThread(b, { id: "db", close: "Picked SQLite." }, 5).book;
  b = changeThread(b, { id: "db", reopen: true }, 6).book;
  b = changeThread(b, { id: "db", close: "Done." }, 7).book;
  b = ask(b, { thread: "db", question: "Backups?" }, 8).book;
  const events = () => historyOf(b, "db").filter((x) => x.kind === "event");
  expect(events().map(({ at: _, id: __, ...e }) => e)).toEqual([
    { kind: "event", event: "opened" },
    { kind: "event", event: "renamed", detail: "Cache store" },
    { kind: "event", event: "summary", detail: "Pick a store." },
    { kind: "event", event: "status", detail: "Asking." },
    { kind: "event", event: "asked", detail: "Which store?", question: "q1" },
    { kind: "event", event: "answered", detail: "SQLite", question: "q1" },
    { kind: "event", event: "closed", detail: "Picked SQLite." },
    { kind: "event", event: "reopened" },
    { kind: "event", event: "closed", detail: "Done." },
    { kind: "event", event: "reopened-by-ask" },
    { kind: "event", event: "asked", detail: "Backups?", question: "q2" },
  ]);
  expect(events().map(entryText)).toEqual([
    "Opened.",
    "Renamed to “Cache store”.",
    "Summary updated:\nPick a store.",
    "Status: Asking.",
    "Asked q1: Which store?",
    "Answered q1: SQLite",
    "Closed: Picked SQLite.",
    "Reopened.",
    "Closed: Done.",
    "Reopened by a question asked in it.",
    "Asked q2: Backups?",
  ]);
  // Bookkeeping is a set of types: what the thread is, and where it stands, are no news.
  const t = threadOf(b, "db")!;
  expect(events().map((e) => isRead(b, t, e))).toEqual([
    true,
    true,
    true,
    true,
    false,
    false,
    false,
    true,
    false,
    false,
    false,
  ]);
  // Settled again the other way, the event takes the new type and words in place.
  b = settle(b, { question: "q1", retract: "Tabled." }, 9).book;
  expect(events()[5]).toMatchObject({
    kind: "event",
    event: "retracted",
    detail: "Tabled.",
    question: "q1",
    at: 4,
  });
});

test("a status starts with what is happening now, never with what is done", () => {
  let b = changeThread(emptyBook(), { id: "plan", title: "Plan" }, 1).book;
  for (const state of [
    "Merged the branch; cleaning up the tests next.",
    "3 tests left to fix.",
    "A root-cause agent is looking at it.",
    "Waits on the build.",
    "Nothing left to do.",
  ]) {
    const out = changeThread(b, { id: "plan", state }, 2);
    expect(out.isError).toBe(true);
    expect(out.message).toContain(state);
    expect(threadOf(out.book, "plan")!.state).toBeUndefined();
  }
  for (const state of [
    "Testing the fix.",
    "Waiting on q3, the user's check.",
    "Awaiting the build.",
    "Holding the turn open for the test.",
    "Root-causing the field bug in a background agent.",
    "",
  ]) {
    const out = changeThread(b, { id: "plan", state }, 2);
    expect(out.isError).toBeFalsy();
    b = out.book;
  }
});

test("a book whose events are words reads with each event typed, drawn in the same words and read as it was", () => {
  // Events as text, a question's named on the entry too.
  const kept = {
    threads: [
      {
        id: "main",
        title: "The session as a whole",
        summary: "",
        status: "open",
        createdAt: 1,
        updatedAt: 1,
        touchedTurn: 0,
        entries: [],
      },
      {
        id: "db",
        title: "Cache store",
        summary: "Pick a store.",
        state: "Asking.",
        status: "open",
        createdAt: 1,
        updatedAt: 9,
        touchedTurn: 1,
        entries: [
          { kind: "event", text: "Opened.", at: 1 },
          { kind: "event", text: "Renamed to “Cache store”.", at: 2 },
          { kind: "event", text: "Summary updated:\nPick a store.", at: 2 },
          { kind: "event", text: "Summary updated.", at: 2 },
          { kind: "event", text: "Status: Asking.", at: 2 },
          {
            kind: "event",
            text: "Asked q1: Which store?",
            at: 3,
            question: "q1",
          },
          {
            kind: "prompt",
            text: "q1: SQLite",
            uuid: "u1",
            at: 4,
            sub: ["q1"],
          },
          {
            kind: "event",
            text: "Answered q1: SQLite",
            at: 5,
            question: "q1",
            read: true,
          },
          { kind: "event", text: "Closed: Chosen.", at: 6 },
          { kind: "event", text: "Reopened.", at: 7 },
          { kind: "event", text: "Reopened by a reply tagged with it.", at: 8 },
          { kind: "event", text: "Reopened by a question asked in it.", at: 9 },
          { kind: "event", text: "Retracted q2: Moot.", at: 9 },
        ],
      },
    ],
    questions: [
      {
        id: "q1",
        thread: "db",
        text: "Which store?",
        status: "answered",
        askedAt: 3,
        sent: { text: "q1: SQLite", at: 4 },
        resolution: "SQLite",
        settledAt: 5,
      },
    ],
    nextQuestion: 3,
    turn: { n: 1, active: [], touched: [], untagged: [] },
  };
  const up = readBook(kept as Parameters<typeof readBook>[0]);
  const old = kept.threads[1].entries;
  const entries = historyOf(up, "db");
  // Each draws as it was written, and reads as read or unread as it did.
  expect(entries.map(entryText)).toEqual(
    old.map((x) => ("text" in x ? x.text : "")),
  );
  expect(entries.map((x) => (x.kind === "event" ? x.event : x.kind))).toEqual([
    "opened",
    "renamed",
    "summary",
    "summary",
    "status",
    "asked",
    "prompt",
    "answered",
    "closed",
    "reopened",
    "note",
    "reopened-by-ask",
    "retracted",
  ]);
  expect(entries[3]).toEqual({ kind: "event", event: "summary", at: 2, id: 4 });
  expect(entries[12]).toMatchObject({
    kind: "event",
    event: "retracted",
    question: "q2",
    detail: "Moot.",
    at: 9,
  });
  expect(entries.some((x) => x.kind === "event" && "text" in x)).toBe(false);
  const t = threadOf(up, "db")!;
  expect(entries.filter((x) => !isRead(up, t, x)).map(entryText)).toEqual([
    "Asked q1: Which store?",
    "Closed: Chosen.",
    "Reopened by a reply tagged with it.",
    "Reopened by a question asked in it.",
    "Retracted q2: Moot.",
  ]);
  expect(subEntries(up, up.questions[0]).map(entryText)).toEqual([
    "Asked q1: Which store?",
    "q1: SQLite",
    "Answered q1: SQLite",
  ]);
  // Read once, a book reads back the same.
  expect(readBook(up)).toEqual(up);
});

test("a message filed under several threads is kept once: read anywhere it is read everywhere, and filing and unfiling edit where it is held", () => {
  let b = opened(opened(opened(emptyBook(), "plan"), "lexer"), "notes");
  b = ask(b, { thread: "plan", question: "Go?" }, 1).book;
  b = startTurn(b, "[[notes]] go", "u1", 2);
  b = recordReply(
    b,
    "[[plan]] [[lexer]]\nShared plan.\n\n[[plan]]\nOwn.",
    "r1",
    3,
  );
  const shared = () => b.messages.find((m) => m.text === "Shared plan.")!;
  expect(b.messages.map((m) => m.text)).toEqual([
    "[[notes]] go",
    "Shared plan.",
    "Own.",
  ]);
  expect(shared()).toMatchObject({
    threads: ["plan", "lexer"],
    home: ["plan", "lexer"],
  });
  // Filed under notes and q1's subthread, it is still one message.
  b = fileUntagged(b, ["notes", "q1"], 4, false, "Shared plan").book;
  expect(b.messages).toHaveLength(3);
  expect(shared()).toMatchObject({
    threads: ["plan", "lexer", "notes"],
    home: ["plan", "lexer"],
    sub: ["q1"],
  });
  expect(fromOf(shared(), "notes")).toEqual(["plan", "lexer"]);
  expect(fromOf(shared(), "plan")).toBeUndefined();
  // One read flag: opening lexer reads it in plan and notes too, and nothing else of the row.
  b = markSeen(b, ["lexer"]);
  expect(shared().read).toBe(true);
  expect(b.messages.find((m) => m.text === "Own.")!.read).toBeUndefined();
  expect(unread(b, threadOf(b, "notes")!)).toBe(0);
  // Unfiled from notes, it leaves notes and the subthread; where it was written it stays.
  const out = unfile(b, ["notes", "q1", "plan"], "Shared plan", 5);
  expect(out.message).toContain("It stays in [[plan]], where it was written.");
  b = out.book;
  expect(shared()).toMatchObject({ threads: ["plan", "lexer"] });
  expect(shared().sub).toBeUndefined();
  expect(historyOf(b, "notes").map(entryText)).toEqual([
    "Opened.",
    "[[notes]] go",
  ]);
});

test("a thread keeps its latest 1000 entries, and a message no thread holds any more goes", () => {
  let b = opened(opened(emptyBook(), "a"), "b");
  b = startTurn(b, "go", "u1", 2);
  b = recordReply(b, "[[a]]\nOnly a.\n\n[[a]] [[b]]\nShared.", "r0", 3);
  for (let i = 1; i <= 1000; i++)
    b = recordReply(b, `[[a]]\nA ${i}.`, `r${i}`, 3 + i);
  expect(historyOf(b, "a")).toHaveLength(1000);
  expect(historyOf(b, "a")[0]).toMatchObject({ text: "A 1." });
  // Out of a, the shared section stays in b; a's own oldest went.
  expect(b.messages.find((m) => m.text === "Shared.")!.threads).toEqual(["b"]);
  expect(b.messages.some((m) => m.text === "Only a.")).toBe(false);
  expect(b.messages).toHaveLength(1001);
});

test("a book with a copy of each message in each thread holding it reads with each message kept once", () => {
  const kept = {
    threads: [
      {
        id: "main",
        title: "The session as a whole",
        summary: "",
        status: "open",
        createdAt: 1,
        updatedAt: 6,
        touchedTurn: 1,
        entries: [
          { kind: "prompt", text: "Plan it", uuid: "u1", at: 2 },
          { kind: "reply", text: "Shared.", uuid: "r1", at: 4, from: ["plan"] },
        ],
      },
      {
        id: "plan",
        title: "Plan",
        summary: "",
        status: "open",
        createdAt: 1,
        updatedAt: 6,
        touchedTurn: 1,
        entries: [
          { kind: "event", event: "opened", at: 1 },
          {
            kind: "event",
            event: "asked",
            detail: "Go?",
            question: "q1",
            at: 1,
          },
          {
            kind: "prompt",
            text: "Plan it",
            uuid: "u1",
            at: 2,
            from: ["main"],
          },
          {
            kind: "reply",
            text: "Shared.",
            uuid: "r1",
            at: 4,
            sub: ["q1"],
            read: true,
          },
          { kind: "reply", text: "Own.", uuid: "r1", at: 4 },
          { kind: "event", event: "status", detail: "Planning.", at: 5 },
        ],
      },
      {
        id: "lexer",
        title: "Lexer",
        summary: "",
        status: "open",
        createdAt: 1,
        updatedAt: 6,
        touchedTurn: 1,
        entries: [
          { kind: "event", event: "opened", at: 1 },
          { kind: "reply", text: "Shared.", uuid: "r1", at: 4, read: true },
        ],
      },
    ],
    questions: [
      { id: "q1", thread: "plan", text: "Go?", status: "open", askedAt: 1 },
    ],
    nextQuestion: 2,
    turn: {
      n: 1,
      active: ["plan"],
      touched: ["main", "plan"],
      untagged: [],
      loose: [{ text: "Plan it", uuid: "u1", at: 2, in: ["main"] }],
    },
  };
  const up = readBook(kept as Parameters<typeof readBook>[0]);
  expect(up.messages.map(({ id: _, ...m }) => m)).toEqual([
    {
      kind: "prompt",
      text: "Plan it",
      uuid: "u1",
      at: 2,
      threads: ["main", "plan"],
      home: ["main"],
    },
    {
      kind: "reply",
      text: "Shared.",
      uuid: "r1",
      at: 4,
      threads: ["main", "plan", "lexer"],
      home: ["plan", "lexer"],
      sub: ["q1"],
      read: true,
    },
    {
      kind: "reply",
      text: "Own.",
      uuid: "r1",
      at: 4,
      threads: ["plan"],
      home: ["plan"],
    },
  ]);
  // Each history reads as it did, in its order, from the threads it came from where filed.
  for (const t of kept.threads)
    expect(historyOf(up, t.id).map(entryText)).toEqual(
      t.entries.map((x) =>
        "text" in x ? x.text : entryText({ ...x, id: 0 } as never),
      ),
    );
  expect(
    historyOf(up, "main").map((x) =>
      x.kind === "event" ? undefined : fromOf(x, "main"),
    ),
  ).toEqual([undefined, ["plan", "lexer"]]);
  // Ids follow the order things came, and the next one comes after them all.
  const ids = [...up.messages, ...up.threads.flatMap((t) => t.events)].map(
    (x) => x.id,
  );
  expect(new Set(ids).size).toBe(ids.length);
  expect(up.nextEntry).toBe(Math.max(...ids) + 1);
  expect(up.turn.loose).toEqual([up.messages[0].id]);
  expect(threadOf(up, "plan")!.events.map((e) => e.event)).toEqual([
    "opened",
    "asked",
    "status",
  ]);
  expect("entries" in threadOf(up, "plan")!).toBe(false);
  expect(subEntries(up, up.questions[0]).map(entryText)).toEqual([
    "Asked q1: Go?",
    "Shared.",
  ]);
  expect(readBook(up)).toEqual(up);
});

test("whether an answer reached Claude goes by the questions a message answers, not by its words", () => {
  let b = opened(emptyBook(), "ui");
  b = ask(b, { thread: "ui", question: "Ship it?" }, 1).book;
  b = ask(b, { thread: "ui", question: "Tag it?" }, 2).book;
  // Both answered "yes".
  b = markSent(b, [{ id: "q1", text: "yes" }], 3);
  b = markSent(b, [{ id: "q2", text: "yes" }], 4);
  const held = stopProblems(b);
  expect(held).toContain("- q1 in [[ui]]: “yes”");
  expect(held).toContain("- q2 in [[ui]]: “yes”");
  // The prompt carrying q2's answer delivers q2's, and says nothing of q1's, which a hint still repeats.
  const context = promptContext(b, "[[ui]] q2: yes", true);
  expect(context).toContain(
    '- q1 in [[ui]]: Ship it? (the user replied: "yes"',
  );
  expect(context).not.toContain("Tag it? (the user replied");
});

test("a message typed while a turn ran that never joined is let go a turn later, and typed text stored alone is dated to its turn", () => {
  let b = startTurn(emptyBook(), "go", "u1", 1);
  b = noteTyped(noteTyped(b, "first"), "second");
  // The turn ends before either joins: the first starts the next turn, the second may still join it.
  b = startTurn(b, "first", "u2", 2);
  expect(b.turn.typed).toEqual([{ text: "second", turn: 1 }]);
  // It never did: the turn after lets it go, and keeps what was typed in the turn that just ended.
  b = noteTyped(b, "third");
  b = startTurn(b, "next", "u3", 3);
  expect(b.turn.typed).toEqual([{ text: "third", turn: 2 }]);
  b = startTurn(b, "later", "u4", 4);
  expect(b.turn.typed).toBeUndefined();
  // A typed message stored as its text alone.
  const kept = { ...b, turn: { ...b.turn, n: 7, typed: ["old"] } };
  expect(readBook(kept).turn.typed).toEqual([{ text: "old", turn: 7 }]);
  const up = readBook(kept);
  expect(readBook(up)).toEqual(up);
});

test("a closed thread keeps its latest 200 entries, and a settled question its history no longer shows goes", () => {
  let b = opened(opened(emptyBook(), "old"), "other");
  b = ask(b, { thread: "old", question: "Early?" }, 1).book;
  b = settle(b, { question: "q1", answer: "Yes." }, 1).book;
  b = ask(b, { thread: "old", question: "Still open?" }, 1).book;
  b = startTurn(b, "go", "u1", 2);
  b = recordReply(b, "[[old]] [[other]] [[q1]]\nShared.", "r0", 2);
  for (let i = 1; i <= 210; i++)
    b = recordReply(b, `[[old]]\nStep ${i}.`, `r${i}`, 2 + i);
  // Open, it keeps all of it.
  expect(historyOf(b, "old")).toHaveLength(215);
  b = changeThread(b, { id: "old", close: "Done." }, 220).book;
  const h = historyOf(b, "old");
  expect(h).toHaveLength(200);
  expect(entryText(h.at(-1)!)).toBe("Closed: Done.");
  // The settled question went with its events; the open one stays, and ids go on from where they were.
  expect(b.questions.map((q) => q.id)).toEqual(["q2"]);
  expect(b.messages.find((m) => m.text === "Shared.")).toMatchObject({
    threads: ["other"],
  });
  expect(b.messages.find((m) => m.text === "Shared.")!.sub).toBeUndefined();
  b = ask(b, { thread: "other", question: "Next?" }, 221).book;
  expect(b.questions.at(-1)!.id).toBe("q3");
});

test("a stored book past its bounds is bounded once when read: a closed thread to its latest 200 entries", () => {
  let b = opened(emptyBook(), "old");
  b = startTurn(b, "go", "u1", 2);
  for (let i = 1; i <= 210; i++)
    b = recordReply(b, `[[old]]\nStep ${i}.`, `r${i}`, 2 + i);
  // Stored closed, with its whole history.
  const kept = {
    ...b,
    threads: b.threads.map((t) =>
      t.id === "old"
        ? { ...t, status: "closed" as const, outcome: "Done." }
        : t,
    ),
  };
  expect(historyOf(kept, "old")).toHaveLength(211);
  const up = readBook(kept);
  expect(historyOf(up, "old")).toHaveLength(200);
  expect(readBook(up)).toEqual(up);
});

test("a book without closedRead marks its closed threads read once on loading, and a new book never does", () => {
  let b = opened(opened(emptyBook(), "parser"), "lexer");
  b = recordReply(startTurn(b, "go", "u1", 2), "[[parser]]\nShipped.", "r1", 3);
  b = recordReply(b, "[[lexer]]\nStill open.", "r2", 4);
  b = changeThread(b, { id: "parser", close: "Shipped." }, 5).book;
  const { closedRead: _, ...old } = b;
  const up = readBook(old);
  expect(up.closedRead).toBe(true);
  expect(unread(up, threadOf(up, "parser")!)).toBe(0);
  expect(unread(up, threadOf(up, "lexer")!)).toBeGreaterThan(0);
  // A thread closed after that keeps its unread entries.
  const later = changeThread(up, { id: "lexer", close: "Done." }, 6).book;
  expect(unread(readBook(later), threadOf(later, "lexer")!)).toBeGreaterThan(0);
});

test("a reply block shows a filter the parts filed under its thread or subthread, a later section continuing the one before it", () => {
  let b = opened(opened(emptyBook(), "plan"), "other");
  b = ask(b, { thread: "plan", question: "Go?" }, 1).book;
  b = startTurn(b, "[[plan]] go", "p1", 2);
  const first = "Lead.\n\n[[plan]]\nStep one.";
  const second =
    "More of step one.\n\n[[other]]\nAside.\n\n[[plan]] [[q1]]\nAbout q1.";
  // Two blocks of one row, recorded as the engine joins them.
  b = recordReply(b, `${first}\n\n${second}`, "r1", 3);
  b = fileUntagged(b, ["plan"], 4).book;
  const plan = { thread: "plan" };
  expect(blockShown(b, "r1", first, plan).text).toBe(first);
  const rest = blockShown(b, "r1", second, plan);
  expect(rest.text).toBe("More of step one.\n\n[[plan]] [[q1]]\nAbout q1.");
  expect(rest.messages.map((m) => m.text)).toEqual([
    "Step one.\n\nMore of step one.",
    "About q1.",
  ]);
  expect(rest.all).toHaveLength(3);
  // The subthread holds only what is filed in it; another thread none of plan's.
  expect(
    blockShown(b, "r1", second, { thread: "plan", question: "q1" }).text,
  ).toBe("[[plan]] [[q1]]\nAbout q1.");
  expect(blockShown(b, "r1", first, { thread: "other" }).text).toBe("");
  expect(promptsAt(b, "p1").map((m) => m.text)).toEqual(["[[plan]] go"]);
  expect(
    filtered(b, { thread: "plan", question: "q1" }).map(entryText),
  ).toEqual(["Asked q1: Go?", "About q1."]);
});

test("a filter's first unread message is a row of the main view, and marking entries read reads them in every thread", () => {
  let b = opened(opened(emptyBook(), "plan"), "other");
  b = startTurn(b, "go", "p1", 2);
  b = recordReply(b, "[[plan]] [[other]]\nShared.\n\n[[plan]]\nOwn.", "r1", 3);
  const shared = b.messages.find((m) => m.text === "Shared.")!;
  expect(firstUnreadOf(b, { thread: "plan" })).toBe(shared);
  b = markRead(b, [shared.id]);
  expect(firstUnreadOf(b, { thread: "plan" })?.text).toBe("Own.");
  expect(firstUnreadOf(b, { thread: "other" })).toBeUndefined();
  expect(unread(b, threadOf(b, "other")!)).toBe(0);
});

test("a compaction notes which of the messages before it the compacted conversation kept, and the latest counts", () => {
  let b = opened(emptyBook(), "plan");
  b = startTurn(b, "[[plan]] start", "p1", 2);
  b = recordReply(b, "[[plan]]\nOld step.", "r1", 3);
  b = startTurn(b, "[[plan]] go on", "p2", 4);
  b = recordReply(b, "[[plan]]\nKept   step.", "r2", 5);
  b = noteCompaction(b, ["[[plan]]\nKept step.", ""]);
  const o = offscreenAt(b);
  const at = (text: string) => b.messages.find((m) => m.text === text)!;
  expect(isOffscreen(o, at("Old step."))).toBe(true);
  expect(isOffscreen(o, at("[[plan]] go on"))).toBe(true);
  expect(isOffscreen(o, at("Kept   step."))).toBe(false);
  expect(firstOnscreen(b, o)).toBe(at("Kept   step."));
  b = startTurn(b, "[[plan]] after", "p3", 6);
  expect(isOffscreen(o, at("[[plan]] after"))).toBe(false);
  // A book never compacted hides nothing.
  expect(offscreenAt(emptyBook())).toEqual({ before: 0, kept: [] });
});

test("a question keeps the row of the call that asked it, and of its latest revision", () => {
  const b = opened(emptyBook(), "plan");
  const asked = ask(b, { thread: "plan", question: "Go on?", row: "t1" }, 1);
  expect(asked.book.questions[0]?.askedIn).toBe("t1");
  const revised = ask(
    asked.book,
    {
      thread: "plan",
      question: "Go on now?",
      revise: "q1",
      changed: "Asks about now.",
      row: "t2",
    },
    2,
  );
  expect(revised.book.questions[0]?.askedIn).toBe("t2");
  const bare = ask(b, { thread: "plan", question: "Go on?" }, 1);
  expect(bare.book.questions[0]?.askedIn).toBeUndefined();
});

test("a revised question names its version, a draft made on an earlier one says so, and an answer on its way holds off a revision", () => {
  let b = changeThread(emptyBook(), { id: "ui", title: "UI" }, 1).book;
  b = ask(
    b,
    { thread: "ui", question: "Colors?", options: ["Red", "Blue"] },
    2,
  ).book;
  const q1 = () => b.questions[0];
  // Never revised: the answer line names no version.
  expect(versionOf(q1().revision)).toBe("v1");
  expect(
    answerMessage(b, "ui", { q1: { picks: ["Red"], note: "" } })?.text,
  ).toBe("[[ui]] q1: Red");
  // An answer on its way: revising now would leave it answering a question it was not given to.
  const held = ask(
    b,
    {
      thread: "ui",
      question: "Colors, light or dark?",
      options: ["Red", "Blue"],
      revise: "q1",
      changed: "Asks about light or dark.",
      pending: ["q1"],
    },
    3,
  );
  expect(held.isError).toBe(true);
  expect(held.message).toContain("q1 has the user's answer on its way");
  expect(held.book.questions[0].revision).toBeUndefined();
  const revised = ask(
    b,
    {
      thread: "ui",
      question: "Colors, light or dark?",
      options: ["Red", "Blue"],
      revise: "q1",
      changed: "Asks about light or dark.",
    },
    3,
  );
  expect(revised.message).toContain("Revised q1 in [[ui]] (v2)");
  b = revised.book;
  expect(versionOf(q1().revision)).toBe("v2");
  // A draft made on v1 is stale, and says so when sent; one made on v2 names v2.
  const old = { picks: ["Red"], note: "" };
  const fresh = { picks: ["Blue"], note: "", revision: 1 };
  expect(isStaleDraft(q1(), old)).toBe(true);
  expect(isStaleDraft(q1(), fresh)).toBe(false);
  expect(answerMessage(b, "ui", { q1: old })?.text).toBe("[[ui]] q1 (v1): Red");
  expect(answerMessage(b, "ui", { q1: fresh })?.text).toBe(
    "[[ui]] q1 (v2): Blue",
  );
  // A line naming its version answers the question all the same.
  expect(answersIn(b, "[[ui]] q1 (v2): Blue")).toEqual(["q1"]);
  expect(promptRefs(b, "q1 (v2): Blue").questions).toEqual(["q1"]);
  expect(
    joinPicks(b, "q1 (v2): dark", { q1: { picks: ["Blue"], note: "" } }).text,
  ).toBe("q1 (v2): Blue (dark)");
});

test("a revision keeps the version it replaces, and says in one line what it changed", () => {
  let b = changeThread(emptyBook(), { id: "ui", title: "UI" }, 1).book;
  b = ask(
    b,
    {
      thread: "ui",
      question: "Colors?",
      context: "For the list.",
      options: [{ label: "Red", recommended: true }, "Blue"],
    },
    2,
  ).book;
  const v2 = {
    thread: "ui",
    question: "Colors, light or dark?",
    options: ["Red", { label: "Blue", recommended: true }],
    revise: "q1",
  };
  // A revision says what it changed, in one line.
  const bare = ask(b, v2, 3);
  expect(bare.isError).toBe(true);
  expect(bare.message).toContain("Give changed");
  expect(bare.book.questions[0].revision).toBeUndefined();
  expect(ask(b, { ...v2, changed: "Light\nor dark." }, 3).message).toContain(
    "one line",
  );
  // The check takes a note somewhat longer than the length the tool gives, and its refusal gives that
  // length.
  expect(
    ask(b, { ...v2, changed: "x".repeat(CHANGED_LIMIT) }, 3).isError,
  ).not.toBe(true);
  expect(
    ask(b, { ...v2, changed: "x".repeat(CHANGED_LIMIT + 1) }, 3).message,
  ).toContain(`at most ${CHANGED_MAX} characters`);
  b = ask(b, { ...v2, changed: "Asks about light or dark." }, 3).book;
  b = ask(
    b,
    {
      thread: "ui",
      question: "Colors for dark mode?",
      options: ["Blue"],
      revise: "q1",
      changed: "Dropped Red.",
    },
    4,
  ).book;
  const q = b.questions[0];
  expect(q.revision).toBe(2);
  expect(q.askedAt).toBe(2);
  expect(q.revisedAt).toBe(4);
  expect(q.changed).toBe("Dropped Red.");
  // v1 and v2, oldest first, each with what it asked, when, and what it changed.
  expect(q.versions).toEqual([
    {
      text: "Colors?",
      context: "For the list.",
      options: [{ label: "Red", recommended: true }, { label: "Blue" }],
      at: 2,
    },
    {
      text: "Colors, light or dark?",
      options: [{ label: "Red" }, { label: "Blue", recommended: true }],
      at: 3,
      changed: "Asks about light or dark.",
    },
  ]);
  // The thread's history says what each revision changed.
  const revised = threadOf(b, "ui")!.events.filter(
    (e) => e.event === "revised",
  );
  expect(revised.map((e) => e.detail)).toEqual([
    "Asks about light or dark.",
    "Dropped Red.",
  ]);
});

test("a message filed under a thread after the fact keeps when, until it is taken out", () => {
  let b = opened(opened(emptyBook(), "parser"), "lexer");
  b = startTurn(b, "[[parser]] Spans need the lexer's offsets", "u1", 2);
  b = fileUntagged(b, ["lexer"], 3, true).book;
  const sent = () =>
    b.messages.find((m) => m.text.startsWith("[[parser]] Spans"))!;
  // The thread it was sent under took it as it came; the one Claude filed it under, at 3.
  expect(sent().filedAt).toEqual({ lexer: 3 });
  b = unfile(b, ["lexer"], "Spans need", 4, true).book;
  expect(sent().filedAt).toBeUndefined();
  expect(sent().threads).toEqual(["parser"]);
});

test("a diff-files block names an old and a new path; others are not read", () => {
  const text = [
    "Here:",
    "```diff-files",
    "old: ../main/a.py",
    "new:   a.py  ",
    "```",
    "```diff",
    "old: not-a-block.py",
    "```",
    "~~~~diff-files",
    "new: a.py",
    "old: b.py",
    "~~~~",
  ].join("\n");
  expect(diffFilesPaths(text)).toEqual(["../main/a.py", "a.py", "b.py"]);
  expect(diffFilesPaths("no blocks")).toEqual([]);
});

test("a reply's messages keep the snapshots of the files their own blocks name", () => {
  let b = opened(opened(emptyBook(), "parser"), "docs");
  b = recordReply(
    startTurn(b, "go", "u1", 1),
    "[[parser]]\n```diff-files\nold: a.py\nnew: b.py\n```\n[[docs]]\nNo files here.",
    "r1",
    2,
  );
  const snaps = {
    "a.py": { sha: "1".repeat(64), size: 3 },
    "b.py": { missing: true as const },
    "c.py": { binary: true as const },
  };
  b = attachFiles(b, "r1", snaps);
  const [withBlock, without] = b.messages.filter((m) => m.uuid === "r1");
  expect(withBlock.files).toEqual({
    "a.py": snaps["a.py"],
    "b.py": snaps["b.py"],
  });
  expect(without.files).toBeUndefined();
  expect(attachFiles(b, "r9", snaps)).toBe(b);
});

test("a text's image, video and audio links of the shared folder are the media it embeds; code and plain links are not", () => {
  const text = [
    "A chart: ![runs](shared:charts/runs.png) and ![](shared:clips/run%20one.webm).",
    "Again ![runs](shared:charts/runs.png), and [the report](shared:report/) as a link.",
    "`![in code](shared:code.png)` and ![elsewhere](https://example.com/x.png)",
    "```md",
    "![fenced](shared:fenced.png)",
    "```",
    "![after the fence](shared:after.mp3)",
    "![dark](shared:clips/take%201%20(dark).mp4)",
  ].join("\n");
  expect(sharedMediaLinks(text)).toEqual([
    "shared:charts/runs.png",
    "shared:clips/run%20one.webm",
    "shared:after.mp3",
    "shared:clips/take%201%20(dark).mp4",
  ]);
  expect(
    embeddedFiles(
      "![a](shared:a.png)\n```diff-files\nold: x.py\nnew: y.py\n```",
    ),
  ).toEqual(["x.py", "y.py", "shared:a.png"]);
});

test("the paths on disk a text names are its code spans and link addresses that read as paths, outside fences", () => {
  const text = [
    "See `/tmp/report/` and `~/notes/plan.md`, then `src/parse.ts:42` and `README.md`.",
    "Not `npm test`, `foo()`, `0.12.3`, `*.md`, `<path>`, `https://example.com/a.txt` or `shared:x.png`.",
    "Again `/tmp/report/`, and [the log](/var/log/build.log) and [docs](docs/guide.md:7).",
    "![a picture](charts/a.png) and [a site](https://example.com/b.md)",
    "```",
    "`/fenced/path.txt`",
    "```",
    "``../up/one.txt:3:9``",
  ].join("\n");
  expect(localPaths(text)).toEqual([
    "local:/tmp/report/",
    "local:~/notes/plan.md",
    "local:src/parse.ts:42",
    "local:README.md",
    "local:/var/log/build.log",
    "local:docs/guide.md:7",
    "local:../up/one.txt:3:9",
  ]);
  expect(embeddedFiles("`/tmp/a.txt` ![a](shared:a.png)")).toEqual([
    "shared:a.png",
    "local:/tmp/a.txt",
  ]);
});

test("a reply that shows a shared file keeps the copy made when it was recorded, and a later reply showing the changed file keeps its own", () => {
  let b = opened(emptyBook(), "plot");
  const first = { sha: "1".repeat(64), size: 3 };
  const second = { sha: "2".repeat(64), size: 4 };
  b = recordReply(
    startTurn(b, "plot it", "u1", 1),
    "[[plot]]\n![runs](shared:charts/runs.png)",
    "r1",
    2,
  );
  b = attachFiles(b, "r1", { "shared:charts/runs.png": first });
  b = recordReply(
    startTurn(b, "make it blue", "u2", 3),
    "[[plot]]\nBlue now: ![runs](shared:charts/runs.png)",
    "r2",
    4,
  );
  b = attachFiles(b, "r2", { "shared:charts/runs.png": second });
  const files = (uuid: string) =>
    b.messages.find((m) => m.uuid === uuid)?.files;
  expect(files("r1")).toEqual({ "shared:charts/runs.png": first });
  expect(files("r2")).toEqual({ "shared:charts/runs.png": second });
});

test("a question keeps the snapshots its context and previews name, and each version its own", () => {
  let b = opened(emptyBook(), "parser");
  const one = { sha: "1".repeat(64), size: 3 };
  const two = { sha: "2".repeat(64), size: 4 };
  const block = (p: string) => `\`\`\`diff-files\nold: ${p}\nnew: ${p}\n\`\`\``;
  b = ask(
    b,
    {
      thread: "parser",
      question: "Keep this change?",
      context: block("a.py"),
      options: [{ label: "Yes", preview: block("b.py") }, "No"],
      files: { "a.py": one, "b.py": one, "z.py": one },
    },
    2,
  ).book;
  expect(b.questions[0].files).toEqual({ "a.py": one, "b.py": one });
  b = ask(
    b,
    {
      thread: "parser",
      question: "Keep this change?",
      context: block("a.py"),
      revise: "q1",
      changed: "Newer copy.",
      files: { "a.py": two },
    },
    3,
  ).book;
  expect(b.questions[0].files).toEqual({ "a.py": two });
  expect(b.questions[0].versions?.[0].files).toEqual({
    "a.py": one,
    "b.py": one,
  });
  b = ask(b, { thread: "parser", question: "Plain?" }, 4).book;
  expect(b.questions[1].files).toBeUndefined();
});

test("a link to a shared: address goes to the real path in the shared folder, outside code, and never out of it", async () => {
  const root = "/home/u/.claude/threads/shared/s1";
  expect(
    sharedLinks(
      "See [the report](shared:report/) and [a b](shared:My%20Notes/a b.md).",
      root,
    ),
  ).toBe(
    "See [the report](file:///home/u/.claude/threads/shared/s1/report/) and [a b](shared:My%20Notes/a b.md).",
  );
  expect(sharedLinks("[notes](shared:My%20Notes/plan.md)", root)).toBe(
    "[notes](file:///home/u/.claude/threads/shared/s1/My%20Notes/plan.md)",
  );
  // An image the page draws inline is a link to its file in the terminal.
  expect(sharedLinks("![a chart](shared:charts/runs.png)", root)).toBe(
    "[a chart](file:///home/u/.claude/threads/shared/s1/charts/runs.png)",
  );
  expect(sharedLinks("![](shared:charts/runs.png)", root)).toBe(
    "[runs.png](file:///home/u/.claude/threads/shared/s1/charts/runs.png)",
  );
  // So is a video the page plays inline.
  expect(sharedLinks("![the run](shared:clips/run.webm)", root)).toBe(
    "[the run](file:///home/u/.claude/threads/shared/s1/clips/run.webm)",
  );
  // An address may hold balanced parentheses, which the file:// link escapes.
  expect(sharedLinks("[dark](shared:clips/take%201%20(dark).mp4).", root)).toBe(
    "[dark](file:///home/u/.claude/threads/shared/s1/clips/take%201%20%28dark%29.mp4).",
  );
  // Code is left as written, and so is an address that would leave the folder.
  expect(
    sharedLinks("`[x](shared:a.md)`\n```\n[y](shared:b.md)\n```", root),
  ).toBe("`[x](shared:a.md)`\n```\n[y](shared:b.md)\n```");
  expect(
    sharedLinks("[up](shared:../secret) [up2](shared:a/%2E%2E/b)", root),
  ).toBe("[up](shared:../secret) [up2](shared:a/%2E%2E/b)");
});

// A thread with a few turns of talk, compacted after them with nothing of it kept.
const compactedPlan = () => {
  let b = opened(opened(emptyBook(), "plan"), "other");
  b = startTurn(b, "[[plan]] Keep it under 100 lines.", "p1", 60_000);
  b = recordReply(b, "[[plan]]\nFirst step done.", "r1", 120_000);
  b = startTurn(b, "[[plan]] go on", "p2", 180_000);
  b = recordReply(b, "[[plan]]\nSecond step done.", "r2", 240_000);
  b = startTurn(b, "[[other]] something else", "p3", 300_000);
  b = recordReply(b, "[[other]]\nOther work.", "r3", 360_000);
  return noteCompaction(b, ["[[other]]\nOther work."]);
};

test("a verbatim recall gives a thread's own entries as written, the newest up to the size, and says how to page back", () => {
  const b = compactedPlan();
  const whole = recallVerbatim(b, "plan", 100_000)!;
  expect(whole).toStartWith("[[plan]] plan (open: Working on it.)");
  expect(whole).toContain(
    "1970-01-01 00:01 User:\n[[plan]] Keep it under 100 lines.",
  );
  expect(whole).toContain("Claude:\nSecond step done.");
  expect(whole).not.toContain("Other work");
  expect(whole).toEndWith("That is its whole history.");
  // A small size keeps the newest; the rest is paged back to with before.
  const newest = recallVerbatim(b, "plan", 60)!;
  expect(newest).toContain("Second step done.");
  expect(newest).not.toContain("Keep it under");
  const before = Number(/before: (\d+)/.exec(newest)![1]);
  const older = recallVerbatim(b, "plan", 100_000, before)!;
  expect(older).toContain("Keep it under 100 lines.");
  expect(older).not.toContain("Second step done.");
  expect(recallVerbatim(b, "nope", 100)).toBeUndefined();
});

test("a digest's source is the thread's history oldest first, its oldest entries dropped to fit", () => {
  const b = compactedPlan();
  const all = recallSource(b, "plan", 100_000)!;
  expect(all.indexOf("Keep it under")).toBeLessThan(all.indexOf("Second step"));
  const cut = recallSource(b, "plan", 60)!;
  expect(cut).toContain("older entries left out");
  expect(cut).toContain("Second step done.");
  expect(cut).not.toContain("Keep it under");
});

test("a thread the last compaction took out of context is named once the prompt names it, until Claude recalls it or replies under it", () => {
  let b = compactedPlan();
  expect(forgotten(b, threadOf(b, "plan")!)).toBe(4);
  // The compaction kept the latest message of [[other]].
  expect(forgotten(b, threadOf(b, "other")!)).toBe(0);
  expect(promptContext(b, "[[other]] more")).not.toContain(
    "Lost to the last compaction",
  );
  expect(promptContext(b, "[[plan]] where were we?")).toContain(
    "Lost to the last compaction: [[plan]] (4 messages). Before acting on such a thread, catch up with mcp__threads__recall",
  );
  // A prompt that does not name it says nothing of it.
  expect(promptContext(b, "hi")).not.toContain("Lost to");
  const recalled = noteRecalled(b, "plan");
  expect(forgotten(recalled, threadOf(recalled, "plan")!)).toBe(0);
  // A reply under it after the compaction catches it up too, and the next compaction starts over.
  b = startTurn(b, "[[plan]] where were we?", "p4", 400_000);
  b = recordReply(b, "[[plan]]\nAt step three.", "r4", 420_000);
  expect(forgotten(b, threadOf(b, "plan")!)).toBe(0);
  b = noteCompaction(startTurn(recalled, "[[other]] next", "p5", 500_000), []);
  expect(forgotten(b, threadOf(b, "plan")!)).toBe(4);
});

test("a message from elsewhere, filed by quote, goes into the thread's history where it came, marked as from there", () => {
  let b = opened(opened(emptyBook(), "plan"), "other");
  b = startTurn(b, "[[plan]] first", "p1", 60_000);
  b = noteRelayed(
    b,
    "The user approved the plan.",
    "x1",
    90_000,
    "another Claude session",
  );
  b = recordReply(b, "[[plan]]\nLater work.", "r1", 120_000);
  const filed = fileUntagged(b, ["plan"], 130_000, false, "approved the plan");
  expect(filed.message).toBe(
    "Filed the message from another Claude session under [[plan]] too.",
  );
  b = filed.book;
  expect(b.relayed).toEqual([]);
  const texts = historyOf(b, "plan")
    .filter((x) => x.kind !== "event")
    .map((x) => (x as { text: string }).text);
  expect(texts).toEqual([
    "[[plan]] first",
    "The user approved the plan.",
    "Later work.",
  ]);
  expect(recallVerbatim(b, "plan", 100_000)).toContain(
    "From another Claude session (not the user's own words):\nThe user approved the plan.",
  );
});

test("a long report from a subagent is kept whole, so a quote from its tail files it and recall reads it all", () => {
  let b = opened(emptyBook(), "plan");
  b = startTurn(b, "[[plan]] first", "p1", 60_000);
  const report = `${"Findings, step by step. ".repeat(1500)}\n- Rename the column before the import (it is spelled two ways; see above).`;
  expect(report.length).toBeGreaterThan(30_000);
  b = noteRelayed(b, report, "x1", 90_000, 'the subagent "Review"');
  const filed = fileUntagged(
    b,
    ["plan"],
    100_000,
    false,
    "Rename the column before the import (it is spelled two ways",
  );
  expect(filed.isError).toBeUndefined();
  expect(recallVerbatim(filed.book, "plan", 100_000)).toContain(
    "Rename the column before the import",
  );
  // A pasted log longer than the cap is cut, and a quote from past the cut says so.
  const log = `${"x".repeat(210_000)} the tail`;
  b = noteRelayed(b, log, "x2", 110_000, "another Claude session");
  const missed = fileUntagged(b, ["plan"], 120_000, false, "x the tail");
  expect(missed.isError).toBe(true);
  expect(missed.message).toContain(
    "A message longer than 200000 characters is kept to its first 200000",
  );
});

test("recall reads the messages of other threads that name the thread inline, marked with where they are", () => {
  let b = opened(opened(emptyBook(), "plan"), "other");
  b = startTurn(
    b,
    "[[other]] while here: [[plan]] must stay under 100 lines",
    "p1",
    60_000,
  );
  b = recordReply(b, "[[other]]\nNoted.", "r1", 70_000);
  const text = recallVerbatim(b, "plan", 100_000)!;
  expect(text).toContain(
    "User (in [[other]], naming this thread):\n[[other]] while here: [[plan]] must stay under 100 lines",
  );
  expect(text).not.toContain("Noted.");
});

test("a held message's note says to the second when it was sent and came, the last reply before it, what Claude did between that reply and the send, and what Claude did after, the latest 10", () => {
  const T = Date.UTC(2030, 0, 1, 9, 0);
  let b = changeThread(
    emptyBook(),
    {
      id: "db",
      title: "Cache store",
      summary: "Where the cache lives.",
      state: "Asking.",
    },
    T,
  ).book;
  b = recordReply(
    b,
    "[[db]]\nWhich store do you want?\nSay so.",
    "r1",
    T + 1_000,
  );
  b = ask(b, { thread: "db", question: "Which store?" }, T + 1_500).book;
  const sent = T + 2_000;
  // Nothing happened after it was sent: the message is not stale.
  expect(heldNote(b, sent, T + 3_000)).toBeUndefined();
  for (let i = 0; i < 12; i++)
    b = ask(
      b,
      { thread: "db", question: `Question ${i}?` },
      T + 3_000 + i,
    ).book;
  b = changeThread(b, { id: "db", close: "Picked SQLite." }, T + 4_000).book;
  b = recordReply(b, "[[db]]\nDone.", "r2", T + 5_000);
  const note = heldNote(b, sent, T + 60_000)!;
  expect(note).toContain(
    "sent this message from the page at 2030-01-01 09:00:02 UTC, and it reached you at 2030-01-01 09:01:00 UTC, 58 s later",
  );
  expect(note).toContain(
    'The last reply of yours they could have read begins "Which store do you want?" (2030-01-01 09:00:01 UTC). After that reply and before they sent it, you: asked q1 in [[db]].',
  );
  expect(note).toContain(
    "After they sent it, you: 3 earlier things; asked q5 in [[db]]; ",
  );
  expect(note).toContain(
    "asked q13 in [[db]]; closed [[db]]; wrote replies in [[db]].",
  );
});

// One list of cases for this reader and the page's copy of it (tests/test_answers.py).
test("an answer in words names the options that stand in it as whole items", () => {
  for (const c of answerCases)
    expect([c.why, labelsIn(c.text, c.labels)]).toEqual([c.why, c.picks]);
});

test("revise with reopen asks a settled question again, and its version keeps how it was settled", () => {
  let b = ask(
    opened(emptyBook(), "cache"),
    {
      thread: "cache",
      question: "Which store for the cache?",
      options: ["Memory", "Disk"],
    },
    1,
  ).book;
  b = noteQueued(b, "q1: Memory", 2);
  b = startTurn(b, "q1: Memory", "u1", 3);
  b = settle(
    b,
    { question: "q1", answer: "Memory", picks: ["Memory"] },
    4,
  ).book;
  const v2 = {
    thread: "cache",
    question: "Which store for the cache?",
    options: ["Memory", "Disk", "Memory, then disk"],
    revise: "q1",
    changed: "Added Memory, then disk.",
  };
  // A settled question is revised only with reopen, and reopen only revises a settled one.
  const refused = ask(b, v2, 5);
  expect(refused.isError).toBe(true);
  expect(refused.message).toBe(
    "q1 is already answered. When the user reconsiders their answer to it, or takes it up again, revise it with reopen: true; when it is a different decision, ask a new question instead.",
  );
  expect(
    ask(b, { thread: "cache", question: "Again?", reopen: true }, 5).message,
  ).toContain("Give reopen only with revise");
  const open = ask(
    opened(emptyBook(), "cache"),
    { thread: "cache", question: "Which?" },
    1,
  ).book;
  const early = ask(open, { ...v2, question: "Which, now?", reopen: true }, 2);
  expect(early.isError).toBe(true);
  expect(early.message).toContain("q1 is open: revise it without reopen");
  // Reopened, it waits on the user again as v2, and v1 keeps its answer, picks and what was sent.
  const reopened = ask(b, { ...v2, reopen: true }, 5);
  expect(reopened.isError).toBeUndefined();
  expect(reopened.message).toContain("Reopened q1 in [[cache]] as v2");
  expect(reopened.message).toContain("keeps the earlier answer under v1");
  b = reopened.book;
  const q = b.questions[0];
  expect(q).toMatchObject({ status: "open", revision: 1, revisedAt: 5 });
  expect(q.resolution).toBeUndefined();
  expect(q.picks).toBeUndefined();
  expect(q.sent).toBeUndefined();
  expect(q.settledAt).toBeUndefined();
  expect(q.versions?.[0].settled).toEqual({
    status: "answered",
    resolution: "Memory",
    picks: ["Memory"],
    sent: { text: "q1: Memory", at: 2 },
    at: 4,
  });
  expect(openQuestions(b).map((x) => x.id)).toEqual(["q1"]);
  expect(threadOf(b, "cache")?.state).toBeUndefined();
  // Answered again, then corrected to retracted: only the latest settle's event changes.
  b = settle(
    b,
    { question: "q1", answer: "Memory, then disk", picks: [3] },
    6,
  ).book;
  expect(b.questions[0]).toMatchObject({
    status: "answered",
    resolution: "Memory, then disk",
    picks: ["Memory, then disk"],
  });
  b = settle(b, { question: "q1", retract: "Tabled for now" }, 7).book;
  const settles = historyOf(b, "cache").filter(
    (e) => e.kind === "event" && /^(Answered|Retracted) q1/.test(entryText(e)),
  );
  expect(settles.map(entryText)).toEqual([
    "Answered q1: Memory",
    "Retracted q1: Tabled for now",
  ]);
  expect(b.questions[0].versions?.[0].settled?.resolution).toBe("Memory");
  // A retracted question reopens too, and its version keeps the reason.
  b = ask(
    b,
    {
      ...v2,
      question: "Which store, now that disk is cheap?",
      changed: "Asks again.",
      reopen: true,
    },
    8,
  ).book;
  expect(b.questions[0].revision).toBe(2);
  expect(b.questions[0].versions?.[1].settled).toMatchObject({
    status: "retracted",
    resolution: "Tabled for now",
  });
});

test("a message about a settled question says to reopen it when it changes the answer", () => {
  let b = ask(
    opened(emptyBook(), "cache"),
    { thread: "cache", question: "Which store?", options: ["Memory", "Disk"] },
    1,
  ).book;
  b = settle(b, { question: "q1", answer: "Memory" }, 2).book;
  const about = promptContext(b, "[[q1]] Maybe disk after all");
  expect(about).toContain(
    'q1 is already answered. Where the message that begins "[[q1]] Maybe disk after all" changes the answer the user gave, or takes it up again, ask it again in place with mcp__threads__ask revise: q1 and reopen: true',
  );
  expect(promptContext(b, "q1: Disk")).toContain("reopen: true");
  // An open question needs no such line.
  const open = ask(
    opened(emptyBook(), "cache"),
    { thread: "cache", question: "Which store?" },
    1,
  ).book;
  expect(promptContext(open, "[[q1]] Maybe disk")).not.toContain("reopen");
});

test("a thread blocks on background work by its task id until the task ends", async () => {
  let b = opened(opened(emptyBook(), "build"), "gate");
  b = tasksStarted(b, [
    { id: "b7k2q9x", description: "Run the test suite" },
    { id: "a3f9e1c0d2", description: "Review the parser change" },
  ]);
  const blocked = changeThread(
    b,
    { id: "build", blockedBy: ["b7k2q9x", "gate", "a3f9e1c0d2"] },
    3,
  );
  expect(blocked.isError).toBeUndefined();
  expect(blocked.message).toContain('"Run the test suite"');
  b = blocked.book;
  const build = () => threadOf(b, "build")!;
  expect(stateOf(b, build())).toBe(
    'Blocked on "Run the test suite", [[gate]] and 1 more',
  );
  b = quietPrompts(b, 10, 0);
  expect(idleFor(b, build())).toBeUndefined();
  // One task ends: still blocked on the rest. An unknown task, or one ended twice, changes nothing.
  b = taskEnded(b, "b7k2q9x", "completed", 1000);
  expect(taskEnded(b, "b7k2q9x", "failed", 1000)).toBe(b);
  expect(taskEnded(b, "zzz", "completed", 1000)).toBe(b);
  expect(stateOf(b, build())).toBe(
    'Blocked on [[gate]], "Review the parser change"',
  );
  b = changeThread(b, { id: "gate", close: "Merged." }, 20).book;
  expect(build().unblocked).toBeUndefined();
  // Waiting on background work alone, it is running, not blocked.
  expect(stateOf(b, build())).toBe('Running "Review the parser change"');
  // The history's status event names every blocker, marked as written by blocking.
  expect(
    build().events.find((e) => e.event === "status" && e.blocked),
  ).toMatchObject({
    detail:
      'Blocked on "Run the test suite", [[gate]], "Review the parser change"',
  });
  // The last ends: the thread is unblocked, named in the next prompt's context and at the turn's end.
  b = taskEnded(b, "a3f9e1c0d2", "completed", 1000);
  expect(build().unblocked).toBe(
    'the background task "Review the parser change" completed',
  );
  expect(stateOf(b, build())).toBe(
    'Taking up after the background task "Review the parser chan…',
  );
  expect(stateOf(b, build()).length).toBe(STATUS_MAX);
  expect(promptContext(b, "hi")).toContain(
    'Unblocked threads: [[build]] (the background task "Review the parser change" completed)',
  );
  expect(stopProblems(b)).toContain(
    "- [[build]]: unblocked (the background task",
  );
  // Taken up, it is a thread of Claude's work, which the end of the turn still asks to settle.
  b = changeThread(b, { id: "build", state: "Reading the review." }, 23).book;
  expect(stopProblems(b)).toContain("- [[build]]: “Reading the review.”");
});

test("a thread blocks on a one-shot cron job until it fires, and on a recurring one until each firing", async () => {
  let b = opened(opened(emptyBook(), "deploy"), "nightly");
  const once = startedTask(
    { tool: "CronCreate", cron: "30 14 28 2 *", prompt: "Check the deploy." },
    { id: "c41a", humanSchedule: "Feb 28 2:30pm", recurring: false },
  )!;
  const every = startedTask(
    {
      tool: "CronCreate",
      cron: "0 9 * * *",
      prompt: "Read the nightly report.",
    },
    { id: "c52b", humanSchedule: "every day at 9am", recurring: true },
  )!;
  expect(once).toEqual({
    id: "c41a",
    description: "Check the deploy.",
    kind: "cron",
    scheduled: { prompt: "Check the deploy.", recurring: false },
  });
  b = tasksStarted(b, [once, every]);
  b = changeThread(b, { id: "deploy", blockedBy: ["c41a"] }, 2).book;
  b = changeThread(b, { id: "nightly", blockedBy: ["c52b"] }, 2).book;
  expect(stateOf(b, threadOf(b, "deploy")!)).toBe(
    'Awaiting "Check the deploy."',
  );
  // The turn's end lists background work, which holds no scheduled jobs: they go on.
  b = tasksInFlight(b, [], 1000);
  expect(stateOf(b, threadOf(b, "deploy")!)).toBe(
    'Awaiting "Check the deploy."',
  );
  // Another prompt changes nothing; the recurring job's fires it and leaves it running.
  expect(scheduledFired(b, "Something else.", 1000)).toBe(b);
  b = scheduledFired(b, "Read the nightly  report.", 1000);
  expect(threadOf(b, "nightly")!.unblocked).toBe(
    'the scheduled job "Read the nightly report." fired',
  );
  expect(threadOf(b, "nightly")!.blockedBy).toBeUndefined();
  expect(b.tasks!.find((x) => x.id === "c52b")!.ended).toBeUndefined();
  // Blocked again, it waits for the next firing.
  b = changeThread(b, { id: "nightly", blockedBy: ["c52b"] }, 3).book;
  expect(stateOf(b, threadOf(b, "nightly")!)).toBe(
    'Awaiting "Read the nightly report."',
  );
  // The one-shot job fires once and ends.
  b = scheduledFired(b, "Check the deploy.", 1000);
  expect(threadOf(b, "deploy")!.unblocked).toBe(
    'the scheduled job "Check the deploy." fired',
  );
  expect(b.tasks!.find((x) => x.id === "c41a")!.ended).toBe("fired");
  // Deleted, the recurring job ends, and so does what waited on it.
  expect(
    endedScheduled({ tool: "CronDelete", id: "c52b" }, { id: "c52b" }),
  ).toEqual({ id: "c52b", status: "deleted" });
  b = taskEnded(b, "c52b", "deleted", 1000);
  expect(threadOf(b, "nightly")!.unblocked).toBe(
    'the scheduled job "Read the nightly report." deleted',
  );
  expect(
    changeThread(b, { id: "nightly", blockedBy: ["c52b"] }, 4).message,
  ).toContain("The scheduled job c52b");
});

test("a cron job the turn's end no longer lists has ended, and the pending wakeup with it", async () => {
  let b = opened(opened(emptyBook(), "ci"), "poll");
  const wake = startedTask(
    {
      tool: "ScheduleWakeup",
      delaySeconds: 600,
      prompt: "Check the CI run.",
      reason: "watching the CI run",
    },
    { scheduledFor: 1_000_000, clampedDelaySeconds: 600, wasClamped: false },
  )!;
  expect(wake.id).toBe("wakeup");
  b = tasksStarted(b, [
    wake,
    {
      id: "c9",
      description: "Poll the queue.",
      scheduled: { prompt: "Poll the queue.", recurring: true },
    },
  ]);
  b = changeThread(b, { id: "ci", blockedBy: ["wakeup"] }, 2).book;
  b = changeThread(b, { id: "poll", blockedBy: ["c9"] }, 2).book;
  expect(stateOf(b, threadOf(b, "ci")!)).toBe('Awaiting "watching the CI run"');
  // Listed under the engine's own id, the wakeup is still pending.
  const listed = cronsScheduled(
    b,
    [
      { id: "c9", recurring: true },
      { id: "e7f1", recurring: false },
    ],
    1000,
  );
  expect(listed).toBe(b);
  // A wakeup fires with a prompt the engine may rewrite: no job's prompt matches, so the wakeup fired.
  const fired = scheduledFired(b, "<<the loop's own text>>", 1000);
  expect(threadOf(fired, "ci")!.unblocked).toBe(
    'the scheduled job "watching the CI run" fired',
  );
  expect(threadOf(fired, "poll")!.unblocked).toBeUndefined();
  // Gone from the list, both have ended.
  const gone = cronsScheduled(b, [], 1000);
  expect(gone.tasks!.map((x) => [x.id, x.ended])).toEqual([
    ["wakeup", "ended"],
    ["c9", "ended"],
  ]);
  // Stopping the loop ends the wakeup.
  expect(
    endedScheduled(
      { tool: "ScheduleWakeup", stop: true },
      {
        scheduledFor: 0,
        clampedDelaySeconds: 0,
        wasClamped: false,
        stopped: true,
      },
    ),
  ).toEqual({ id: "wakeup", status: "stopped" });
  expect(
    startedTask(
      { tool: "ScheduleWakeup", stop: true },
      {
        scheduledFor: 0,
        clampedDelaySeconds: 0,
        wasClamped: false,
        stopped: true,
      },
    ),
  ).toBeUndefined();
});

test("a thread blocked on another session waits for that session's next message", async () => {
  let b = opened(opened(emptyBook(), "api"), "docs");
  const blocked = changeThread(
    b,
    { id: "api", blockedBy: ["session:docs-site", "docs"] },
    2,
  );
  expect(blocked.isError).toBeUndefined();
  b = blocked.book;
  expect(stateOf(b, threadOf(b, "api")!)).toBe(
    "Blocked on the session docs-site, [[docs]]",
  );
  expect(
    changeThread(b, { id: "docs", blockedBy: ["session:"] }, 2).isError,
  ).toBe(true);
  // Another session's message changes nothing.
  expect(sessionMessaged(b, "billing", 1000)).toBe(b);
  // Its message: still blocked on the open thread, no longer on the session.
  b = sessionMessaged(b, "docs-site", 1000);
  expect(threadOf(b, "api")!.blockedBy).toEqual(["docs"]);
  expect(stateOf(b, threadOf(b, "api")!)).toBe("Blocked on [[docs]]");
  b = changeThread(b, { id: "api", blockedBy: ["session:docs-site"] }, 3).book;
  b = sessionMessaged(b, "docs-site", 1000);
  expect(threadOf(b, "api")!.unblocked).toBe(
    "a message came from the session docs-site",
  );
  // The sender's name, from the origin or the message's own frame.
  expect(peerNameOf({ kind: "peer", name: "docs-site" }, "hi")).toBe(
    "docs-site",
  );
  expect(
    peerNameOf(
      { kind: "peer" },
      '<cross-session-message from="uds:/tmp/x.sock" from-name="docs-site" from-mode="prompting">\nhi\n</cross-session-message>',
    ),
  ).toBe("docs-site");
  expect(peerNameOf({ kind: "composer" }, "hi")).toBeUndefined();
});

test("blocked_by refuses a background task that ended or that threads never saw", async () => {
  let b = opened(emptyBook(), "build");
  b = tasksStarted(b, [{ id: "b1", description: "Build the docs" }]);
  b = taskEnded(b, "b1", "failed", 1000);
  const ended = changeThread(b, { id: "build", blockedBy: ["b1"] }, 3);
  expect(ended.isError).toBe(true);
  expect(ended.message).toContain('"Build the docs") ended already (failed)');
  const unknown = changeThread(b, { id: "build", blockedBy: ["b2"] }, 3);
  expect(unknown.message).toContain(
    "no running background task or scheduled job b2",
  );
  // A thread of the same id as a task is the thread.
  b = opened(b, "b1");
  expect(
    changeThread(b, { id: "build", blockedBy: ["b1"] }, 3).isError,
  ).toBeUndefined();
});

test("the turn's end is refused while background work runs that no open thread is blocked on", async () => {
  let b = opened(opened(emptyBook(), "build"), "docs");
  b = tasksStarted(b, [
    { id: "b1", description: "Build the site\nand its assets" },
    { id: "a2", description: "" },
    {
      id: "nightly",
      description: "Check the mirror",
      scheduled: { prompt: "Check the mirror", recurring: true },
    },
  ]);
  b = changeThread(b, { id: "build", state: "Building." }, 3).book;
  b = changeThread(b, { id: "docs", state: "Writing." }, 3).book;
  // Scheduled jobs are left out.
  expect(unwatchedTasks(b).map((x) => x.id)).toEqual(["b1", "a2"]);
  const check = stopChecks(b).find((c) => c.kind === "unwatched")!;
  expect(check.text).toContain(
    "These background tasks run with no open thread blocked on them",
  );
  expect(check.text).toContain("- b1: “Build the site”");
  expect(check.text).toContain("- a2\n");
  expect(check.text).not.toContain("nightly");
  expect(stopTurn(b).refusal).toContain("- b1: “Build the site”");
  // A turn's end that did not list the work in flight leaves the check out.
  expect(
    stopChecks(b, { inFlightKnown: false }).some((c) => c.kind === "unwatched"),
  ).toBe(false);
  // A thread blocked on it watches it, and one that closed does not.
  b = changeThread(b, { id: "build", blockedBy: ["b1"] }, 4).book;
  b = changeThread(b, { id: "docs", blockedBy: ["a2"] }, 4).book;
  expect(stopChecks(b).some((c) => c.kind === "unwatched")).toBe(false);
  b = changeThread(b, { id: "docs", close: "Wrote the guide." }, 5).book;
  expect(unwatchedTasks(b).map((x) => x.id)).toEqual(["a2"]);
  expect(stopChecks(b).find((c) => c.kind === "unwatched")!.text).toContain(
    "This background work runs with no open thread blocked on it:\n- a2",
  );
  // Ended work needs no thread.
  b = taskEnded(b, "a2", "completed", 6);
  expect(stopChecks(b).some((c) => c.kind === "unwatched")).toBe(false);
});

test("a subagent that another subagent started is watched through the threads blocked on the one that started it, or one above", async () => {
  let b = opened(emptyBook(), "cause");
  b = tasksStarted(b, [
    { id: "a1", description: "Find the cause", kind: "subagent" },
    { id: "a2", description: "Read the logs", kind: "subagent", parent: "a1" },
    { id: "a3", description: "Grep the logs", kind: "subagent", parent: "a2" },
    { id: "a4", description: "Elsewhere", kind: "subagent", parent: "a9" },
  ]);
  b = changeThread(b, { id: "cause", state: "Finding the cause." }, 3).book;
  expect(unwatchedTasks(b).map((x) => x.id)).toEqual(["a1", "a2", "a3", "a4"]);
  b = changeThread(b, { id: "cause", blockedBy: ["a1"] }, 4).book;
  // a4's parent is no task of the book's: nothing watches it.
  expect(unwatchedTasks(b).map((x) => x.id)).toEqual(["a4"]);
  // A parent that ended watches none of its children that still run.
  b = taskEnded(b, "a1", "completed", 5);
  expect(unwatchedTasks(b).map((x) => x.id)).toEqual(["a2", "a3", "a4"]);
  // A child seen again without its parent's id keeps it.
  b = tasksStarted(b, [{ id: "a2", description: "" }]);
  expect(b.tasks?.find((x) => x.id === "a2")?.parent).toBe("a1");
});

test("the list of work in flight at a turn's end ends the tasks it leaves out", async () => {
  let b = opened(emptyBook(), "build");
  b = tasksStarted(b, [
    { id: "b1", description: "Build" },
    { id: "b2", description: "Lint" },
  ]);
  b = changeThread(b, { id: "build", blockedBy: ["b1"] }, 3).book;
  b = tasksInFlight(
    b,
    [
      { id: "b2", description: "Lint" },
      { id: "b3", description: "Watch the logs" },
    ],
    1000,
  );
  expect(b.tasks).toEqual([
    { id: "b1", description: "Build", ended: "ended", endedAt: 1000 },
    { id: "b2", description: "Lint" },
    { id: "b3", description: "Watch the logs", startedAt: 1000 },
  ]);
  expect(threadOf(b, "build")!.unblocked).toBe(
    'the background task "Build" ended',
  );
});

test("the book keeps running tasks, ended ones an open thread names, and the latest that ended", async () => {
  let b = opened(emptyBook(), "build");
  b = tasksStarted(b, [{ id: "keep", description: "Long run" }]);
  b = changeThread(b, { id: "build", blockedBy: ["keep"] }, 3).book;
  const n = ENDED_TASKS_KEPT + 10;
  for (let i = 0; i < n; i++) {
    b = tasksStarted(b, [{ id: `t${i}`, description: `Task ${i}` }]);
    b = taskEnded(b, `t${i}`, "completed", 1000);
  }
  const ids = (b.tasks ?? []).map((x) => x.id);
  expect(ids).toContain("keep");
  expect(ids).not.toContain("t9");
  expect(ids).toContain("t10");
  expect(ids).toContain(`t${n - 1}`);
  expect(ids.length).toBe(ENDED_TASKS_KEPT + 1);
});

test("a task notification names the tasks it reports ended", () => {
  const text = [
    "<task-notification>",
    "<task-id>b7k2q9x</task-id>",
    "<status>completed</status>",
    '<summary>Background command "Run the test suite" completed (exit code 0)</summary>',
    "</task-notification>",
    "<task-notification><task-id>m1</task-id><status>running</status></task-notification>",
    "<task-notification><task-id>a9</task-id><status>killed</status></task-notification>",
  ].join("\n");
  expect(notifiedEnds(text)).toEqual([
    { id: "b7k2q9x", status: "completed" },
    { id: "a9", status: "killed" },
  ]);
  expect(notifiedEnds("no notification here")).toEqual([]);
});

test("a task keeps its kind, when it started and ended, and its output; one that runs again starts anew", () => {
  let b = tasksStarted(
    emptyBook(),
    [
      {
        id: "a3f9",
        description: "Review",
        kind: "subagent",
        output: "/tmp/a3f9.output",
      },
    ],
    100,
  );
  // Seen again while it runs, by the list of work in flight, it keeps what it had.
  b = tasksInFlight(
    b,
    [{ id: "a3f9", description: "", kind: "subagent" }],
    200,
  );
  expect(b.tasks).toEqual([
    {
      id: "a3f9",
      description: "Review",
      kind: "subagent",
      startedAt: 100,
      output: "/tmp/a3f9.output",
    },
  ]);
  b = taskEnded(b, "a3f9", "completed", 300);
  expect(b.tasks![0]).toMatchObject({ ended: "completed", endedAt: 300 });
  // Resumed, it runs again from then.
  b = tasksStarted(b, [{ id: "a3f9", description: "", kind: "subagent" }], 400);
  expect(b.tasks).toEqual([
    {
      id: "a3f9",
      description: "Review",
      kind: "subagent",
      startedAt: 400,
      output: "/tmp/a3f9.output",
    },
  ]);
  expect(kindOfType("shell")).toBe("command");
  expect(kindOfType("subagent")).toBe("subagent");
  expect(kindOfType("monitor")).toBe("monitor");
  expect(kindOfType(undefined)).toBeUndefined();
});

test("a tool call's result names the background work it started", () => {
  expect(
    startedTask(
      { tool: "Bash", description: "Run the test suite" },
      {
        stdout: "",
        backgroundTaskId: "b7k2q9x",
        backgroundOutputPath: "/tmp/work/tasks/b7k2q9x.output",
      },
    ),
  ).toEqual({
    id: "b7k2q9x",
    description: "Run the test suite",
    kind: "command",
    output: "/tmp/work/tasks/b7k2q9x.output",
  });
  expect(
    startedTask(
      { tool: "Agent", description: "Review" },
      {
        status: "async_launched",
        agentId: "a3f9",
        description: "Review",
        outputFile: "/tmp/work/tasks/a3f9.output",
      },
    ),
  ).toEqual({
    id: "a3f9",
    description: "Review",
    kind: "subagent",
    output: "/tmp/work/tasks/a3f9.output",
  });
  expect(
    startedTask(
      { tool: "Workflow" },
      {
        status: "async_launched",
        taskId: "w5",
        workflowName: "review-changes",
      },
    ),
  ).toEqual({ id: "w5", description: "review-changes", kind: "workflow" });
  expect(
    startedTask(
      { tool: "Monitor", description: "Watch the deploy" },
      { taskId: "m2", timeoutMs: 0 },
    ),
  ).toEqual({ id: "m2", description: "Watch the deploy", kind: "monitor" });
  // A subagent that ran in the foreground, and a foreground command, start nothing.
  expect(
    startedTask(
      { tool: "Agent", description: "Review" },
      { status: "completed", agentId: "a1" },
    ),
  ).toBeUndefined();
  expect(startedTask({ tool: "Bash" }, { stdout: "ok" })).toBeUndefined();
  expect(startedTask({ tool: "Read" }, "text")).toBeUndefined();
});

test("a blocked thread's history and Claude's notes name a background task by its whole description, and its status cuts it", async () => {
  let b = opened(opened(emptyBook(), "site"), "docs");
  b = tasksStarted(b, [
    { id: "b9", description: "Rebuild the search index for every locale" },
  ]);
  b = changeThread(b, { id: "site", blockedBy: ["docs", "b9"] }, 3).book;
  const site = () => threadOf(b, "site")!;
  expect(stateOf(b, site())).toBe(
    'Blocked on [[docs]], "Rebuild the search index for…"',
  );
  expect(historyOf(b, "site").at(-1)).toMatchObject({
    event: "status",
    detail: 'Blocked on [[docs]], "Rebuild the search index for every locale"',
  });
  b = changeThread(b, { id: "docs", close: "Written." }, 4).book;
  b = taskEnded(b, "b9", "completed", 1000);
  expect(site().unblocked).toBe(
    'the background task "Rebuild the search index for every locale" completed',
  );
});

// The web page's graph reads a closed thread's last blockers back from these words (lastBlockerKeys in
// web/index.html), so each kind of blocker keeps a form it can tell apart.
test("a blocked thread's history names each kind of blocker in a form of its own", async () => {
  let b = opened(opened(opened(emptyBook(), "site"), "docs"), "gate");
  b = ask(b, { thread: "gate", question: "Ship it?" }, 2).book;
  b = tasksStarted(b, [
    { id: "b9", description: 'Run the "nightly" suite, then report' },
  ]);
  b = changeThread(
    b,
    { id: "site", blockedBy: ["docs", "q1", "b9", "session:docs-site"] },
    3,
  ).book;
  expect(historyOf(b, "site").at(-1)).toMatchObject({
    event: "status",
    detail:
      "Blocked on [[docs]], q1, \"Run the 'nightly' suite, then report\", the session docs-site",
  });
});

// A thinking block's signature with a header naming its kind, as the API writes one.
const signed = (kind: string) =>
  btoa(
    `\x08\x04\x12\x40\x0a\x11\x08\x24\x18\x02\x38\x01\x42${String.fromCharCode(kind.length)}${kind}\x12\x0cABCDEFGHIJKLMNOPQRSTUVWXYZ`,
  );

test("the end of a turn is refused while an open thread is neither blocked nor waiting on the user", () => {
  let b = changeThread(
    emptyBook(),
    { id: "parser", title: "Parser", state: "Fixing the lexer." },
    1,
  ).book;
  b = changeThread(b, { id: "docs", title: "Docs" }, 1).book;
  b = changeThread(b, { id: "ci", title: "CI", state: "Watching CI." }, 1).book;
  expect(unblockedThreads(b).map((t) => t.id)).toEqual([
    "parser",
    "docs",
    "ci",
  ]);
  const problem = stopProblems(b) ?? "";
  expect(problem).toContain("- [[parser]]: “Fixing the lexer.”");
  expect(problem).toContain("- [[docs]]: no status");
  expect(problem).toContain("blocked_by");
  expect(problem).toContain("mcp__threads__ask");
  // Blocked, waiting on a question, or closed, a thread lets the turn end.
  b = changeThread(b, { id: "parser", blockedBy: ["ci"] }, 2).book;
  b = ask(b, { thread: "docs", question: "Which tone?" }, 2).book;
  expect(unblockedThreads(b).map((t) => t.id)).toEqual(["ci"]);
  b = changeThread(b, { id: "ci", close: "Passed." }, 3).book;
  // Closing ci unblocks parser, which is Claude's to take up again.
  expect(unblockedThreads(b).map((t) => t.id)).toEqual(["parser"]);
  b = changeThread(b, { id: "parser", close: "Fixed." }, 4).book;
  expect(stopProblems(b)).toBeUndefined();
  // A question on hold waits on nobody: its thread is Claude's.
  b = settle(b, { question: "q1", hold: "Until the draft is done" }, 5).book;
  expect(unblockedThreads(b).map((t) => t.id)).toEqual(["docs"]);
});

test("the end of a turn is refused while a message of the user's from the turn is in no thread", () => {
  let b = changeThread(
    emptyBook(),
    { id: "cards", title: "Cards", close: "Done." },
    1,
  ).book;
  b = startTurn(b, "Make the cards stand out", "p1", 2);
  expect(stopProblems(b)).toContain("- “Make the cards stand out”");
  expect(fileUntagged(b, ["cards"], 3, true).book).not.toBe(b);
  expect(
    stopProblems(fileUntagged(b, ["cards"], 3, true).book),
  ).toBeUndefined();
  // A message from an earlier turn, left unfiled, does not hold this one.
  b = startTurn(b, "[[cards]] and the next?", "p2", 4);
  expect(stopProblems(b)).toBeUndefined();
});

test("three ends of a turn in a row with no tool call between them end it, and a tool call starts the count again", () => {
  let b = changeThread(
    emptyBook(),
    { id: "ui", title: "UI", state: "Sketching." },
    1,
  ).book;
  const stop = () => {
    const out = stopTurn(b);
    b = out.book;
    return out.refusal;
  };
  expect(QUIET_STOPS).toBe(3);
  expect(stop()).toContain("(this is 1 of 3)");
  expect(stop()).toContain("(this is 2 of 3)");
  expect(stop()).toBeUndefined();
  // The count starts again after the turn ends.
  expect(stop()).toContain("(this is 1 of 3)");
  b = toolCalled(b).book;
  expect(stop()).toContain("(this is 1 of 3)");
  expect(stop()).toContain("(this is 2 of 3)");
  b = toolCalled(b).book;
  expect(stop()).toContain("(this is 1 of 3)");
  // A call a hook refused leaves the count: the turn ends however many such calls come.
  b = toolCalled(b, false).book;
  expect(stop()).toContain("(this is 2 of 3)");
  b = toolCalled(b, false).book;
  expect(stop()).toBeUndefined();
  // With nothing left, the turn ends at once, and the count goes.
  b = changeThread(b, { id: "ui", close: "Sketched." }, 2).book;
  expect(stop()).toBeUndefined();
  expect(b.turn.quietStops).toBeUndefined();
});

test("reply text with no tag line is hinted at once on the next tool result that runs, and the turn's end still asks for it to be filed", () => {
  let b = startTurn(emptyBook(), "go on", "p1", 1);
  b = recordReply(b, "Checking the build first.", "r1", 2);
  // A refused call's result cannot carry the hint: it waits for the next.
  expect(toolCalled(b, false).note).toBeUndefined();
  const told = toolCalled(b);
  expect(told.note).toContain(
    "Your reply text before this call has no [[thread]] tag line, so no thread holds it: “Checking the build first.”",
  );
  expect(toolCalled(told.book).note).toBeUndefined();
  expect(stopProblems(told.book)).toContain("“Checking the build first.”");
  // Filed, it is no longer asked for.
  b = changeThread(
    told.book,
    { id: "build", title: "Build", state: "Checking." },
    3,
  ).book;
  b = fileUntagged(b, ["build"], 4).book;
  expect(stopProblems(b) ?? "").not.toContain("Checking the build first.");
});

test("an update that came as narration is untagged text: told once on a tool result, and holding the turn's end until it is filed by quote", () => {
  expect(
    narrationOf([
      {
        type: "thinking",
        thinking: "Weighing it.",
        signature: signed("thinking"),
      },
    ]),
  ).toBeUndefined();
  expect(
    narrationOf([
      { type: "thinking", thinking: "", signature: signed("narration") },
    ]),
  ).toBeUndefined();
  const said = narrationOf([
    {
      type: "thinking",
      thinking: "The build is out; press Reload on the page.",
      signature: signed("narration"),
    },
  ]);
  expect(said).toBe("The build is out; press Reload on the page.");
  let b = startTurn(emptyBook(), "[[main]] go", "p1", 1);
  b = changeThread(
    b,
    { id: "build", title: "Build", state: "Building." },
    1,
  ).book;
  // Reply text under a tag line before it: the narration still goes to no thread.
  b = recordReply(b, "[[build]]\nBuilding now.", "r0", 1);
  b = recordNarration(b, said!, "r1", 2);
  expect(stopProblems(b)).toContain(
    "- “The build is out; press Reload on the page.” (came as narration)",
  );
  // A refused call's result cannot carry the note: it waits for the next.
  expect(toolCalled(b, false).note).toBeUndefined();
  const told = toolCalled(b);
  expect(told.note).toContain("came as narration");
  expect(told.note).toContain("press Reload on the page");
  expect(told.note).toContain("held no reply text");
  expect(told.note).not.toContain("has no [[thread]] tag line");
  expect(toolCalled(told.book).note).toBeUndefined();
  expect(stopProblems(told.book)).toContain("came as narration");
  // Later reply text does not take it off the list.
  b = recordReply(told.book, "[[build]]\nStill building.", "r2", 3);
  expect(stopProblems(b)).toContain("came as narration");
  // Filed by quote, it is a reply section of its thread, under its row.
  const filed = fileUntagged(b, ["build"], 4, false, "press Reload");
  expect(filed.isError).toBeFalsy();
  expect(stopProblems(filed.book) ?? "").not.toContain("narration");
  expect(
    filed.book.messages.some(
      (m) =>
        m.kind === "reply" &&
        m.uuid === "r1" &&
        m.text === "The build is out; press Reload on the page.",
    ),
  ).toBe(true);
});

test("a thread unblocked over a minute ago with no status of Claude's is told once on a tool result", async () => {
  let b = opened(opened(emptyBook(), "base"), "later");
  b = changeThread(b, { id: "later", blockedBy: ["base"] }, 10).book;
  b = changeThread(b, { id: "base", close: "Merged." }, 1_000).book;
  const later = () => b.threads.find((t) => t.id === "later")!;
  expect(later().unblockedAt).toBe(1_000);
  // Within the minute: nothing.
  expect(lateUnblocked(b, 1_000 + UNBLOCK_REMIND_MS - 1)).toEqual([]);
  expect(
    toolCalled(b, true, 1_000 + UNBLOCK_REMIND_MS - 1).note,
  ).toBeUndefined();
  // After it: the next tool result that runs names it, once.
  const at = 1_000 + UNBLOCK_REMIND_MS;
  expect(toolCalled(b, false, at).note).toBeUndefined();
  const told = toolCalled(b, true, at);
  expect(told.note).toContain(
    'Unblocked over a minute ago and not taken up since (its status is still the one the plugin drew from what freed it): [[later]] ([[base]] closed with "Merged.")',
  );
  b = told.book;
  expect(toolCalled(b, true, at + 1).note).toBeUndefined();
  // A status of Claude's takes it up, and a later unblock starts the minute again.
  b = changeThread(b, { id: "later", state: "Rebasing on base." }, at + 2).book;
  expect(later().unblocked).toBeUndefined();
  expect(later().unblockedAt).toBeUndefined();
  expect(later().unblockReminded).toBeUndefined();
  expect(lateUnblocked(b, at + 10 * UNBLOCK_REMIND_MS)).toEqual([]);
});

test("a subagent's task keeps the root cause analyses it starts", () => {
  const start = { tool: "Bash", command: "rootcause start <<'EOF'\n...\nEOF" };
  const reply = {
    stdout: "Started rc-20300101-a1b2c3. What is it for?",
    stderr: "",
  };
  expect(startedAnalysis(start, reply)).toBe("rc-20300101-a1b2c3");
  // Another command whose output names an analysis, as a search of old ones would, starts none.
  expect(
    startedAnalysis({ tool: "Bash", command: "grep -r Started ." }, reply),
  ).toBeUndefined();
  expect(
    startedAnalysis(start, { stdout: "rootcause: no symptom", stderr: "" }),
  ).toBeUndefined();
  let b = tasksStarted(emptyBook(), [
    {
      id: "a71",
      description: "Rootcause: export drops a row",
      kind: "subagent",
    },
  ]);
  b = analysisStarted(b, "a71", "rc-20300101-a1b2c3");
  b = analysisStarted(b, "a71", "rc-20300101-a1b2c3");
  b = analysisStarted(b, "a71", "rc-20300101-d4e5f6");
  expect(b.tasks?.[0].analyses).toEqual([
    "rc-20300101-a1b2c3",
    "rc-20300101-d4e5f6",
  ]);
  expect(analysisStarted(b, "nope", "rc-20300101-a1b2c3")).toBe(b);
  // The task keeps them when a turn's end lists it in flight, when it ends, and when it runs again.
  const seen = {
    id: "a71",
    description: "Rootcause: export drops a row",
    kind: "subagent",
  };
  b = tasksInFlight(b, [seen], 5);
  expect(b.tasks?.[0].analyses).toHaveLength(2);
  b = taskEnded(b, "a71", "completed", 6);
  expect(b.tasks?.[0]).toMatchObject({ ended: "completed", endedAt: 6 });
  b = tasksStarted(b, [{ id: "a71", description: "" }], 7);
  expect(b.tasks?.[0].ended).toBeUndefined();
  expect(b.tasks?.[0].endedAt).toBeUndefined();
  expect(b.tasks?.[0].startedAt).toBe(7);
  expect(b.tasks?.[0].analyses).toEqual([
    "rc-20300101-a1b2c3",
    "rc-20300101-d4e5f6",
  ]);
});
