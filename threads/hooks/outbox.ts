import type { Draft } from "../types";
import type { Card } from "./model";
import { SLASH_NAME } from "./slash";

// What the browser queues for this session, in the local server's outbox: messages, which reach Claude as
// the person's own prompts, the read marks and drafts the person made there, which the hooks apply, a
// reload of the plugins the person asked for, which the session runs once it is idle, an interrupt of the
// running turn, and the messages the person discarded before the hooks claimed them.
// `threads-server follow` prints each entry as a line of JSON: `{"id": n, "text": ..., "at": ms}` for a
// message, with the time the person sent it and, for answers sent from cards, `"answered": [{"id": "q3",
// "picks": [...], "note": ..., "notes": {...}}, ...]`, or for the first message of a thread the person
// started on the page, `"newThread": true`, `{"id": n, "kind": "read", "ids": [...]}` and `{"id": n,
// "kind": "draft", "question": "q3", "draft": {...} or null}`, `{"id": n, "kind": "command", "command":
// "reload-plugins", "interrupt" or "restart"}`, `{"id": n, "kind": "command", "command": "model" or "effort",
// "args": ...}`, `{"id": n, "kind": "slash", "command": "compact", "args": ...}` for a slash command typed on
// the page, and `{"id": n, "kind": "discarded", "text": ...}`; the hooks submit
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
  | {
      id: number;
      kind: "command";
      command: "reload-plugins" | "interrupt" | "restart";
      args?: undefined;
    }
  | { id: number; kind: "command"; command: "model" | "effort"; args: string }
  // A slash command the person typed on the page, by its name without the slash.
  | { id: number; kind: "slash"; command: string; args: string }
  | { id: number; kind: "discarded"; text: string };

// What the page may name for /model and /effort (threads-server's MODEL_NAME and EFFORT_LEVELS).
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,79}$/;
export const EFFORT_LEVELS = [
  "auto",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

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
  // The commands the page can ask for: a reload of the plugins, an interrupt of the running turn, and a
  // restart of the session; any other is no entry.
  if (
    m.kind === "command" &&
    (m.command === "reload-plugins" ||
      m.command === "interrupt" ||
      m.command === "restart")
  )
    return [{ id, kind: "command", command: m.command }];
  // A model the page chose, by an alias or a full id, and an effort level.
  if (
    m.kind === "command" &&
    m.command === "model" &&
    typeof m.args === "string" &&
    MODEL_NAME.test(m.args)
  )
    return [{ id, kind: "command", command: "model", args: m.args }];
  if (
    m.kind === "command" &&
    m.command === "effort" &&
    typeof m.args === "string" &&
    (EFFORT_LEVELS as readonly string[]).includes(m.args)
  )
    return [{ id, kind: "command", command: "effort", args: m.args }];
  if (
    m.kind === "slash" &&
    typeof m.command === "string" &&
    SLASH_NAME.test(m.command) &&
    typeof m.args === "string"
  )
    return [{ id, kind: "slash", command: m.command, args: m.args }];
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
