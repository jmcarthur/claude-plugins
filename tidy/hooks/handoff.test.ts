import type { SessionMessage } from "claude-code";
import { expect, test } from "claude-code/testing";
import {
  droppedIds,
  entryIds,
  forkPrompt,
  framing,
  handoffBody,
  handoffOf,
  handoffFile,
  handoffMessages,
  handoffProblems,
  missingSections,
  skillBody,
} from "./handoff";

const AT = Date.parse("2026-10-13T12:00:00Z");

const full = (extra = "") => `## Goal
Ship the export button.

## Standing instructions
- I1 [active] "Keep the old CSV format" (the user, about the export).
- **I2** [superseded by I3] "Use semicolons".
- I3 [active] "Use commas after all".
${extra}
## Decisions
1. D1: Stream rows instead of building the file (you decided; files reach 2 GB).

## State
None.

## In progress
None.

## Next steps
None.

## Dead ends and gotchas
None.

## Key files
None.
`;

test("a handoff with every section passes; a missing one is named", () => {
  expect(missingSections(full())).toEqual([]);
  expect(handoffProblems(full(), undefined)).toEqual([]);
  const without = full().replace("## Dead ends and gotchas\nNone.\n", "");
  expect(missingSections(without)).toEqual(["Dead ends and gotchas"]);
  expect(handoffProblems(without, undefined)).toEqual([
    expect.stringContaining("## Dead ends and gotchas"),
  ]);
});

test("headings match at levels one to three, in any case, with words after the name", () => {
  const text = full()
    .replace("## Goal", "# goal")
    .replace("## Decisions", "### Decisions (with reasons)")
    .replace("## Key files", "## Key files:");
  expect(missingSections(text)).toEqual([]);
  expect(missingSections(full().replace("## State", "#### State"))).toEqual([
    "State",
  ]);
});

test("entry numbers are read where a line of the carried sections opens with one", () => {
  expect(entryIds(full())).toEqual(["I1", "I2", "I3", "D1"]);
  // A number in running text, or in another section, defines no entry.
  expect(
    entryIds(full().replace("## State\nNone.", "## State\n- I9 is a chip.")),
  ).toEqual(["I1", "I2", "I3", "D1"]);
});

test("a handoff that drops an entry of the previous one is refused, naming it; one that keeps it retagged passes", () => {
  const previous = full();
  const dropped = full().replace(/- \*\*I2\*\*.*\n/, "");
  expect(droppedIds(previous, dropped)).toEqual(["I2"]);
  expect(handoffProblems(dropped, previous)).toEqual([
    expect.stringContaining("I2"),
  ]);
  const retagged = full().replace(
    "**I2** [superseded by I3]",
    "I2 [withdrawn]",
  );
  expect(handoffProblems(retagged, previous)).toEqual([]);
  // Mentioned only outside the carried sections, it still counts as dropped.
  const elsewhere = dropped.replace("## State\nNone.", "## State\nSee I2.");
  expect(droppedIds(previous, elsewhere)).toEqual(["I2"]);
});

test("the file holds tidy's header, then the handoff, which reads back without the header", () => {
  const file = handoffFile(
    {
      number: 2,
      sessionId: "s1",
      at: AT,
      cwd: "/work/app",
      transcriptPath: "/home/u/.claude/projects/app/s1.jsonl",
      earlier: ["/h/01.md"],
      copyFolder: "/h/transcript",
      problems: [],
    },
    full(),
  );
  expect(file).toContain("# Handoff 2 of session s1");
  expect(file).toContain("- Written: 2026-10-13 12:00 UTC, in /work/app.");
  expect(file).toContain("- Earlier handoffs: /h/01.md.");
  expect(file).toContain(
    '- Text copy of the transcript before this handoff: /h/transcript/, one "## <time> <role>" line before each entry.',
  );
  expect(handoffBody(file)).toBe(full().trim() + "\n");
});

const said = (text: string, extra: Partial<SessionMessage> = {}) =>
  ({ role: "assistant", text, toolUses: [], ...extra }) as SessionMessage;

test("the installed conversation is the framing and the handoff, then the turn's final message as the engine has it", () => {
  const final = said("Next: run the export tests.", { handle: "h9" });
  const messages = handoffMessages("FILE", AT, "/h/02.md", [
    { role: "user", text: "go", toolUses: [] },
    final,
    said("", { handle: "h10" }),
  ]);
  expect(messages).toEqual([
    {
      role: "user",
      text: `${framing(AT, "/h/02.md")}\n\nFILE`,
      toolUses: [],
    },
    final,
  ]);
  expect(messages[0]!.text).toContain(
    "a plain-text copy of the transcript before it is in /h/transcript/",
  );
  expect(messages[0]!.text).toContain("start the tidy:recall agent");
  expect(messages[0]!.text).toContain("check each one before you act on it");
});

test("a final message with tool calls goes into the handoff's message as text; none adds nothing", () => {
  const withTools = said("Running the tests now.", {
    handle: "h9",
    toolUses: [{ id: "t", name: "Bash" } as never],
  });
  const [only, ...rest] = handoffMessages("FILE", AT, "/h/02.md", [withTools]);
  expect(rest).toEqual([]);
  expect(only!.text).toMatch(
    /FILE\n\n---\n\nThe final message of that turn:\n\nRunning the tests now\.$/,
  );
  expect(handoffMessages("FILE", AT, "/h/02.md", [])).toHaveLength(1);
});

test("a fork's answer is read from its first heading, without a code fence around it", () => {
  expect(handoffOf("Sure.\n\n## Goal\nShip it.\n")).toBe("## Goal\nShip it.");
  expect(handoffOf("```markdown\n## Goal\nShip it.\n```")).toBe(
    "## Goal\nShip it.",
  );
  expect(handoffOf("## Goal\nShip it.")).toBe("## Goal\nShip it.");
});

test("the skill's text goes to the fork without its frontmatter", () => {
  expect(skillBody("---\nname: handoff\n---\n\nWrite it well.\n")).toBe(
    "Write it well.",
  );
  expect(skillBody("Write it well.")).toBe("Write it well.");
});

test("the fork's prompt says who compacts, the given focus, the guide, the previous handoff and a refusal", () => {
  const prompt = forkPrompt({
    trigger: "auto",
    instructions: "the release plan",
    guide: "GUIDE",
    previous: "PREVIOUS",
    refused: {
      answer: "ANSWER",
      problems: ["It lacks these sections: ## Key files."],
    },
  });
  expect(prompt).toStartWith(
    "[tidy] You are a fork of this session, with no tools.",
  );
  expect(prompt).toContain("(the context is full, so Claude Code compacts it)");
  expect(prompt).toContain("as given for it:\n\nthe release plan");
  expect(prompt).toContain("<guide>\nGUIDE\n</guide>");
  expect(prompt).toContain("<previous-handoff>\nPREVIOUS\n</previous-handoff>");
  expect(prompt).toContain(
    "Tidy refused your last answer: It lacks these sections: ## Key files.",
  );
  expect(forkPrompt({ trigger: "manual", guide: "G" })).not.toContain(
    "previous-handoff",
  );
});

test("the framing of a fork's handoff says a fork wrote it, and opens as every handoff's does", () => {
  const text = framing(AT, "/h/02.md", "fork");
  expect(text).toStartWith(
    "[tidy] Your context was replaced by a handoff that a fork of this session wrote at 2026-10-13 12:00 UTC, with no tools,",
  );
  expect(text).toContain("true when the conversation last checked them");
});
