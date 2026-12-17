import type { Draft } from "../types";
import type { Card } from "./model";

// What the browser queues for this session, in the local server's outbox: messages, which reach Claude as
// the person's own prompts, the read marks and drafts the person made there, which the hooks apply, a
// reload of the plugins the person asked for, which the session runs once it is idle, an interrupt of the
// running turn, and the messages the person discarded before the hooks claimed them.
// `threads-server follow` prints each entry as a line of JSON: `{"id": n, "text": ..., "at": ms}` for a
// message, with the time the person sent it and, for answers sent from cards, `"answered": [{"id": "q3",
// "picks": [...], "note": ..., "notes": {...}}, ...]`, or for the first message of a thread the person
// started on the page, `"newThread": true`, `{"id": n, "kind": "read", "ids": [...]}` and `{"id": n,
// "kind": "draft", "question": "q3", "draft": {...} or null}`, `{"id": n, "kind": "command", "command":
// "reload-plugins" or "interrupt"}` and `{"id": n, "kind": "discarded", "text": ...}`; the hooks submit
// or apply it, then `threads-server ack` drops it from the queue. A message may carry `"taken": true`,
// which the hooks set with `threads-server claim`.

// One entry of the outbox, with its id, which counts up within the session and is never reused.
export type Queued =
  | {
      id: number;
      kind: "message";
      text: string;
      at?: number;
      answered?: Card[];
      // The person started a new thread with it: Claude opens and names the thread.
      newThread?: true;
    }
  | { id: number; kind: "read"; ids: number[] }
  | { id: number; kind: "draft"; question: string; draft: Draft | null }
  | { id: number; kind: "command"; command: "reload-plugins" | "interrupt" }
  | { id: number; kind: "discarded"; text: string };

const isDraft = (d: unknown): d is Draft => {
  if (typeof d !== "object" || d === null) return false;
  const x = d as Record<string, unknown>;
  return (
    Array.isArray(x.picks) &&
    x.picks.every((p) => typeof p === "string") &&
    typeof x.note === "string" &&
    (x.notes === undefined ||
      (typeof x.notes === "object" &&
        x.notes !== null &&
        !Array.isArray(x.notes) &&
        Object.values(x.notes).every((n) => typeof n === "string"))) &&
    (x.none === undefined || x.none === true) &&
    (x.revision === undefined || typeof x.revision === "number")
  );
};

const isNotes = (x: unknown): x is Record<string, string> =>
  typeof x === "object" &&
  x !== null &&
  !Array.isArray(x) &&
  Object.values(x).every((n) => typeof n === "string");

// The cards a message was built from, as the page sent them: each with a question id and its picks;
// any that is not is left out.
const cardsOf = (x: unknown): Card[] =>
  Array.isArray(x)
    ? x.flatMap((c: unknown): Card[] => {
        if (typeof c !== "object" || c === null) return [];
        const y = c as Record<string, unknown>;
        if (
          typeof y.id !== "string" ||
          !Array.isArray(y.picks) ||
          !y.picks.every((p) => typeof p === "string")
        )
          return [];
        return [
          {
            id: y.id,
            picks: y.picks as string[],
            ...(typeof y.note === "string" && y.note !== ""
              ? { note: y.note }
              : {}),
            ...(isNotes(y.notes) && Object.keys(y.notes).length > 0
              ? { notes: y.notes }
              : {}),
          },
        ];
      })
    : [];

// An entry as the web made it: only the fields a draft has, so that a draft from the browser never
// carries the prompt box's marks.
const draftOf = (d: Draft): Draft => ({
  picks: d.picks,
  note: d.note,
  ...(d.notes && Object.keys(d.notes).length > 0 ? { notes: d.notes } : {}),
  ...(d.none ? { none: true as const } : {}),
  ...(d.revision ? { revision: d.revision } : {}),
});

const entryOf = (line: string): Queued[] => {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (typeof m !== "object" || m === null || typeof m.id !== "number")
    return [];
  const id = m.id;
  if (m.kind === undefined)
    return typeof m.text === "string" && m.text.trim() !== ""
      ? [
          {
            id,
            kind: "message",
            text: m.text,
            ...(typeof m.at === "number" ? { at: m.at } : {}),
            ...(cardsOf(m.answered).length > 0
              ? { answered: cardsOf(m.answered) }
              : {}),
            ...(m.newThread === true ? { newThread: true as const } : {}),
          },
        ]
      : [];
  if (m.kind === "read")
    return Array.isArray(m.ids) && m.ids.every((i) => typeof i === "number")
      ? [{ id, kind: "read", ids: m.ids as number[] }]
      : [];
  if (m.kind === "draft" && typeof m.question === "string")
    return m.draft === null
      ? [{ id, kind: "draft", question: m.question, draft: null }]
      : isDraft(m.draft)
        ? [{ id, kind: "draft", question: m.question, draft: draftOf(m.draft) }]
        : [];
  if (m.kind === "discarded")
    return typeof m.text === "string"
      ? [{ id, kind: "discarded", text: m.text }]
      : [];
  // The commands the page can ask for: a reload of the plugins, and an interrupt of the running turn; any
  // other is no entry.
  if (
    m.kind === "command" &&
    (m.command === "reload-plugins" || m.command === "interrupt")
  )
    return [{ id, kind: "command", command: m.command }];
  return [];
};

// The entries in what the follower has printed so far, and the start of a line it has not finished.
export const queuedIn = (
  printed: string,
): { messages: Queued[]; rest: string } => {
  const lines = printed.split("\n");
  const rest = lines.pop() ?? "";
  return { messages: lines.flatMap(entryOf), rest };
};
