import { expect, test } from "claude-code/testing";

import { queuedIn } from "./outbox";

test("the follower's output reads as its messages, keeping a line it has not finished", () => {
  const { messages, rest } = queuedIn(
    '{"id": 1, "text": "[[db]] q1: SQLite"}\nnot json\n{"id": "2", "text": "x"}\n{"id": 3, "text": "  "}\n{"id": 4, "te',
  );
  expect(messages).toEqual([
    { id: 1, kind: "message", text: "[[db]] q1: SQLite" },
  ]);
  expect(rest).toBe('{"id": 4, "te');
  expect(queuedIn(rest + 'xt": "go on"}\n')).toEqual({
    messages: [{ id: 4, kind: "message", text: "go on" }],
    rest: "",
  });
});

test("read marks and drafts read as entries of their kind, and a malformed one is skipped", () => {
  const lines = [
    { id: 1, kind: "read", ids: [3, 9] },
    { id: 2, kind: "read", ids: ["3"] },
    {
      id: 3,
      kind: "draft",
      question: "q2",
      draft: { picks: ["Yes"], note: "", revision: 1, inPrompt: true },
    },
    { id: 4, kind: "draft", question: "q2", draft: null },
    { id: 5, kind: "draft", question: "q2", draft: { picks: "Yes" } },
    { id: 6, kind: "other" },
  ];
  expect(
    queuedIn(lines.map((l) => JSON.stringify(l)).join("\n") + "\n").messages,
  ).toEqual([
    { id: 1, kind: "read", ids: [3, 9] },
    {
      id: 3,
      kind: "draft",
      question: "q2",
      draft: { picks: ["Yes"], note: "", revision: 1 },
    },
    { id: 4, kind: "draft", question: "q2", draft: null },
  ]);
});
