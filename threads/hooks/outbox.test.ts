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

test("a message keeps the time it was sent, when it has one", () => {
  expect(
    queuedIn(
      '{"id": 1, "text": "go on", "at": 1700000000000}\n{"id": 2, "text": "x", "at": "soon"}\n',
    ).messages,
  ).toEqual([
    { id: 1, kind: "message", text: "go on", at: 1700000000000 },
    { id: 2, kind: "message", text: "x" },
  ]);
});

test("a model and an effort the page chose are entries with what they name, and a malformed one is none", () => {
  expect(
    queuedIn(
      [
        { id: 1, kind: "command", command: "model", args: "sonnet" },
        {
          id: 2,
          kind: "command",
          command: "model",
          args: "claude-opus-9-1[1m]",
        },
        { id: 3, kind: "command", command: "model", args: "sonnet; rm -rf /" },
        { id: 4, kind: "command", command: "model" },
        { id: 5, kind: "command", command: "effort", args: "xhigh" },
        { id: 6, kind: "command", command: "effort", args: "extreme" },
      ]
        .map((m) => `${JSON.stringify(m)}\n`)
        .join(""),
    ).messages,
  ).toEqual([
    { id: 1, kind: "command", command: "model", args: "sonnet" },
    { id: 2, kind: "command", command: "model", args: "claude-opus-9-1[1m]" },
    { id: 5, kind: "command", command: "effort", args: "xhigh" },
  ]);
});

test("a slash command typed on the page is an entry with its name and arguments; one without either is none", () => {
  expect(
    queuedIn(
      [
        { id: 1, kind: "slash", command: "garden:compost", args: "" },
        { id: 2, kind: "slash", command: "compact", args: "keep the\nplan" },
        { id: 3, kind: "slash", command: "compact now", args: "" },
        { id: 4, kind: "slash", command: "compact" },
      ]
        .map((m) => `${JSON.stringify(m)}\n`)
        .join(""),
    ).messages,
  ).toEqual([
    { id: 1, kind: "slash", command: "garden:compost", args: "" },
    { id: 2, kind: "slash", command: "compact", args: "keep the\nplan" },
  ]);
});

test("the page's commands are a reload, an interrupt and a restart; any other is no entry", () => {
  expect(
    queuedIn(
      '{"id": 1, "kind": "command", "command": "reload-plugins"}\n{"id": 2, "kind": "command", "command": "interrupt"}\n{"id": 3, "kind": "command", "command": "clear"}\n{"id": 4, "kind": "command", "command": "restart"}\n',
    ).messages,
  ).toEqual([
    { id: 1, kind: "command", command: "reload-plugins" },
    { id: 2, kind: "command", command: "interrupt" },
    { id: 4, kind: "command", command: "restart" },
  ]);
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

test("a message keeps the cards the page built it from, leaving out any that is malformed", () => {
  const line = JSON.stringify({
    id: 1,
    text: "[[db]] q1: Resize, then crop",
    answered: [
      { id: "q1", picks: ["Resize, then crop"], note: "", notes: {} },
      { id: "q2", picks: ["A"], note: "soon", notes: { A: "first" } },
      { id: "q3", picks: [1] },
      { picks: [] },
    ],
  });
  expect(queuedIn(`${line}\n`).messages).toEqual([
    {
      id: 1,
      kind: "message",
      text: "[[db]] q1: Resize, then crop",
      answered: [
        { id: "q1", picks: ["Resize, then crop"] },
        { id: "q2", picks: ["A"], note: "soon", notes: { A: "first" } },
      ],
    },
  ]);
});
