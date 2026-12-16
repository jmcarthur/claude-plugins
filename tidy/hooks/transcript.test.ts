import { expect, test } from "claude-code/testing";
import {
  copiedEntry,
  entriesBeforeLastCompaction,
  linesOf,
  textParts,
  type Entry,
} from "./transcript";

const row = (r: Record<string, unknown>) =>
  JSON.stringify({ timestamp: "2026-10-13T10:02:03.456Z", ...r });
const user = (content: unknown, extra: Record<string, unknown> = {}) =>
  row({ type: "user", message: { role: "user", content }, ...extra });
const assistant = (content: unknown[]) =>
  row({ type: "assistant", message: { role: "assistant", content } });
const boundary = row({ type: "system", subtype: "compact_boundary" });

const TRANSCRIPT = [
  row({ type: "queue-operation", operation: "enqueue" }),
  user("Indent with tabs, never spaces."),
  user("<local-command-caveat>…</local-command-caveat>", { isMeta: true }),
  assistant([
    { type: "thinking", thinking: "" },
    { type: "text", text: "Understood: tabs." },
    {
      type: "tool_use",
      id: "tu1",
      name: "Bash",
      input: { command: "make fmt" },
    },
  ]),
  user([
    { type: "tool_result", tool_use_id: "tu1", content: "formatted 3 files" },
  ]),
  row({ type: "attachment", attachment: { type: "date" } }),
  assistant([{ type: "text", text: "A subagent's reply." }]).replace(
    '"type":"assistant"',
    '"isSidechain":true,"type":"assistant"',
  ),
  boundary,
  user("Summary of the work so far.", { isCompactSummary: true }),
  user("Now add the export button."),
  boundary,
  user("[tidy] Your context was replaced by a handoff that you wrote …"),
  user("What did I say about indentation?"),
];

test("the entries are the conversation before the last compaction, with tool calls named and rows of other kinds left out", async () => {
  const { entries, compactions } =
    await entriesBeforeLastCompaction(TRANSCRIPT);
  expect(compactions).toBe(2);
  expect(entries.map((e) => [e.role, e.tool, e.text])).toEqual([
    ["User", undefined, "Indent with tabs, never spaces."],
    ["Claude", undefined, "Understood: tabs."],
    ["Tool call", "Bash", '{\n  "command": "make fmt"\n}'],
    ["Tool result", "Bash", "formatted 3 files"],
    ["Compaction", undefined, "The context was replaced here."],
    ["Summary", undefined, "Summary of the work so far."],
    ["User", undefined, "Now add the export button."],
    ["Compaction", undefined, "The context was replaced here."],
  ]);
  expect(entries[0]!.at).toBe("2026-10-13 10:02:03");
});

test("a session with no compaction has no entries before one", async () => {
  const { entries, compactions } = await entriesBeforeLastCompaction([
    user("hello"),
  ]);
  expect(compactions).toBe(0);
  expect(entries).toEqual([]);
});

test("lines read by byte ranges come back whole, even where a range cuts a character", async () => {
  const text = "first é line\nsecond ✓ line\nthird";
  const bytes = new TextEncoder().encode(text);
  const read = async (offset: number, length: number) =>
    bytes.slice(offset, offset + length);
  const lines: string[] = [];
  for await (const line of linesOf(read, 7)) lines.push(line);
  expect(lines).toEqual(["first é line", "second ✓ line", "third"]);
});

test("each entry of the text copy opens with one line of its time, role and tool, and keeps its text whole", async () => {
  const output = `start ${"x".repeat(5000)} end`;
  const { entries } = await entriesBeforeLastCompaction([
    assistant([
      { type: "tool_use", id: "t1", name: "Bash", input: { command: "make" } },
    ]),
    user([{ type: "tool_result", tool_use_id: "t1", content: output }]),
    boundary,
  ]);
  const [copy] = textParts(entries, 1_000_000);
  expect(copy).toContain(
    '## 2026-10-13 10:02:03 Tool call Bash\n{\n  "command": "make"\n}\n',
  );
  expect(copy).toContain(
    `## 2026-10-13 10:02:03 Tool result Bash\n${output}\n`,
  );
  expect(copy).toContain("## 2026-10-13 10:02:03 Compaction\n");
});

const entry = (text: string): Entry => ({
  at: "2026-10-13 10:00:00",
  role: "User",
  text,
});

test("the text copy splits between entries, and an entry larger than a part takes one of its own, cut in the middle to fit", () => {
  const entries = [entry("a".repeat(50)), entry("b".repeat(50))];
  expect(textParts(entries, 100)).toHaveLength(2);
  expect(textParts(entries, 1000)).toHaveLength(1);
  const big = entry(`${"c".repeat(300)}`);
  const parts = textParts([entries[0]!, big], 200);
  expect(parts).toHaveLength(2);
  expect(parts[1]!.length).toBeLessThanOrEqual(200);
  expect(parts[1]).toContain(
    `[… ${copiedEntry(big).length - 200} characters cut …]`,
  );
});
