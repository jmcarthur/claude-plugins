import type { Draft } from "../types";

// What the browser queues for this session, in the local server's outbox: messages, which reach Claude as
// the person's own prompts, the read marks and drafts the person made there, which the hooks apply, and a
// reload of the plugins the person asked for, which the session runs once it is idle, and the messages
// the person discarded before the hooks claimed them.
// `threads-server follow` prints each entry as a line of JSON: `{"id": n, "text": ...}` for a message,
// `{"id": n, "kind": "read", "ids": [...]}` and `{"id": n, "kind": "draft", "question": "q3", "draft":
// {...} or null}`, `{"id": n, "kind": "command", "command": "reload-plugins"}` and `{"id": n, "kind":
// "discarded", "text": ...}`; the hooks submit or apply it, then `threads-server ack` drops it from the
// queue. A message may carry `"taken": true`, which the hooks set with `threads-server claim`.

// One entry of the outbox, with its id, which counts up within the session and is never reused.
export type Queued =
  | { id: number; kind: "message"; text: string }
  | { id: number; kind: "read"; ids: number[] }
  | { id: number; kind: "draft"; question: string; draft: Draft | null }
  | { id: number; kind: "command"; command: "reload-plugins" }
  | { id: number; kind: "discarded"; text: string };

const isDraft = (d: unknown): d is Draft => {
  if (typeof d !== "object" || d === null) return false;
  const x = d as Record<string, unknown>;
  return (
    Array.isArray(x.picks) &&
    x.picks.every((p) => typeof p === "string") &&
    typeof x.note === "string" &&
    (x.none === undefined || x.none === true) &&
    (x.revision === undefined || typeof x.revision === "number")
  );
};

// An entry as the web made it: only the fields a draft has, so that a draft from the browser never
// carries the prompt box's marks.
const draftOf = (d: Draft): Draft => ({
  picks: d.picks,
  note: d.note,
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
      ? [{ id, kind: "message", text: m.text }]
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
  // The one command the page can ask for; any other is no entry.
  if (m.kind === "command" && m.command === "reload-plugins")
    return [{ id, kind: "command", command: "reload-plugins" }];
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
