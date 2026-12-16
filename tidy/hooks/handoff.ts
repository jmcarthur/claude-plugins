import type { SessionMessage } from "claude-code";

// The sections a handoff must have, in order, each under a heading of its own.
export const SECTIONS = [
  "Goal",
  "Standing instructions",
  "Decisions",
  "State",
  "In progress",
  "Next steps",
  "Dead ends and gotchas",
  "Key files",
] as const;

// The sections whose numbered entries (I1, D1, ...) each later handoff carries over.
const CARRIED = ["Standing instructions", "Decisions"] as const;

// Between the header that tidy writes and the handoff that Claude wrote.
const BODY_MARK = "\n\n---\n\n";

const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

// The handoff's sections by heading (any level from # to ###), each with the
// text under it up to the next heading of those levels.
function sectionsOf(text: string): Map<string, string> {
  const found = new Map<string, string>();
  let current: string | undefined;
  let lines: string[] = [];
  const close = () => {
    if (current !== undefined && !found.has(current))
      found.set(current, lines.join("\n"));
  };
  for (const line of text.split("\n")) {
    const heading = /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      close();
      const name = normalize(heading[1] ?? "");
      current = SECTIONS.map(normalize).find(
        (s) =>
          name === s || name.startsWith(`${s} `) || name.startsWith(`${s}:`),
      );
      lines = [];
    } else lines.push(line);
  }
  close();
  return found;
}

export function missingSections(text: string): string[] {
  const found = sectionsOf(text);
  return SECTIONS.filter((s) => !found.has(normalize(s)));
}

// The entry numbers a handoff defines: an I or D number that opens a line of
// Standing instructions or Decisions, as "- I3:", "1. **D2**", "I4." or "D5 ".
export function entryIds(text: string): string[] {
  const found = sectionsOf(text);
  const ids = new Set<string>();
  for (const section of CARRIED) {
    const body = found.get(normalize(section)) ?? "";
    for (const line of body.split("\n")) {
      const m = /^\s*(?:[-*+]|\d+[.)])?\s*[*_[(]{0,3}([ID]\d+)\b/.exec(line);
      if (m?.[1]) ids.add(m[1]);
    }
  }
  return [...ids];
}

// The numbers of the previous handoff that the new one no longer mentions.
export function droppedIds(previous: string, next: string): string[] {
  const kept = sectionsOf(next);
  const text = CARRIED.map((s) => kept.get(normalize(s)) ?? "").join("\n");
  return entryIds(previous).filter(
    (id) => !new RegExp(`\\b${id}\\b`).test(text),
  );
}

// What tidy's checks found wrong with a handoff, as lines; none when it passes.
export function handoffProblems(
  text: string,
  previous: string | undefined,
): string[] {
  const problems: string[] = [];
  const missing = missingSections(text);
  if (missing.length > 0)
    problems.push(
      `It lacks these sections: ${missing.map((s) => `## ${s}`).join(", ")}. Write "None." under a heading with nothing to say.`,
    );
  if (previous !== undefined) {
    const dropped = droppedIds(previous, text);
    if (dropped.length > 0)
      problems.push(
        `It leaves out entries of the previous handoff: ${dropped.join(", ")}. Carry each over under its number, tagged [superseded by ...] or [withdrawn] if it no longer holds.`,
      );
  }
  return problems;
}

// Where a session's handoffs and the text copy of its transcript are kept.
export const handoffFolder = (home: string, sessionId: string) =>
  `${home}/.claude/tidy/handoffs/${sessionId}`;

export type HeaderFacts = {
  number: number;
  sessionId: string;
  at: number;
  cwd?: string;
  transcriptPath?: string;
  // Where tidy writes the text copy of the transcript before this handoff.
  copyFolder: string;
  earlier: readonly string[];
  problems: readonly string[];
};

export const utc = (at: number) =>
  `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

// The handoff file: a header that tidy writes from what it knows, then the
// handoff as Claude wrote it.
export function handoffFile(h: HeaderFacts, handoff: string): string {
  const lines = [
    `# Handoff ${h.number} of session ${h.sessionId}`,
    "",
    `- Written: ${utc(h.at)}${h.cwd ? `, in ${h.cwd}` : ""}.`,
  ];
  if (h.transcriptPath) lines.push(`- Transcript: ${h.transcriptPath}.`);
  lines.push(
    `- Text copy of the transcript before this handoff: ${h.copyFolder}/, one "## <time> <role>" line before each entry.`,
  );
  lines.push(
    `- Earlier handoffs: ${h.earlier.length === 0 ? "none" : h.earlier.join(", ")}.`,
  );
  if (h.problems.length > 0)
    lines.push(
      `- Tidy's checks still found, when it accepted this handoff: ${h.problems.join(" ")}`,
    );
  return `${lines.join("\n")}${BODY_MARK}${handoff.trim()}\n`;
}

// The handoff that Claude wrote, without tidy's header.
export function handoffBody(file: string): string {
  const at = file.indexOf(BODY_MARK);
  return at < 0 ? file : file.slice(at + BODY_MARK.length);
}

// The folder of the text copy, beside the handoff files.
export const copyFolderOf = (path: string) =>
  `${path.slice(0, path.lastIndexOf("/"))}/transcript`;

// Who wrote a handoff: Claude with the handoff tool, or a fork of the session
// that tidy asked during a compaction that it did not start.
export type Writer = "claude" | "fork";

export function framing(
  at: number,
  path: string,
  writer: Writer = "claude",
): string {
  const who =
    writer === "fork"
      ? `a handoff that a fork of this session wrote at ${utc(at)}, with no tools, from the full conversation`
      : `a handoff that you wrote at ${utc(at)}, from the full conversation`;
  return (
    `[tidy] Your context was replaced by ${who}, in place of a compaction summary. ` +
    `This is the same session: its transcript, background work and what plugins keep for it carry on. The handoff is saved at ${path}, and a plain-text copy of the transcript before it is in ${copyFolderOf(path)}/.\n\n` +
    `Its claims about files, commands and background work were true when ${writer === "fork" ? "the conversation last checked them" : "you wrote it"}: check each one before you act on it. ` +
    `Whenever it says nothing about something you need (the reason for a decision, the user's exact words, an earlier error or result, what was tried), start the tidy:recall agent with a specific question before you guess or ask the user again. ` +
    "A step that waits on the user still waits on them."
  );
}

// What the conversation holds after the handoff: the framing and the handoff,
// then the turn's final message as the engine has it, when it is plain text.
// A final message with tool calls cannot stand alone, so its text goes into
// the handoff's message instead.
export function handoffMessages(
  file: string,
  at: number,
  path: string,
  messages: readonly SessionMessage[],
  writer: Writer = "claude",
): SessionMessage[] {
  // A message of thinking alone has neither text nor tool calls.
  const last = [...messages]
    .reverse()
    .find(
      (m) =>
        m.role === "assistant" &&
        (m.text.trim() !== "" || m.toolUses.length > 0),
    );
  const text = `${framing(at, path, writer)}\n\n${file.trim()}`;
  if (!last || last.text.trim() === "")
    return [{ role: "user", text, toolUses: [] }];
  if (last.toolUses.length === 0 && last.handle !== undefined)
    return [{ role: "user", text, toolUses: [] }, last];
  return [
    {
      role: "user",
      text: `${text}\n\n---\n\nThe final message of that turn:\n\n${last.text.trim()}`,
      toolUses: [],
    },
  ];
}

// What starts a compaction that tidy did not start, as the fork's prompt says it.
const STARTED_BY: Record<string, string> = {
  manual: "the user typed /compact",
  auto: "the context is full, so Claude Code compacts it",
  plugin: "a plugin asked for it",
  precompute:
    "Claude Code prepares its next compaction ahead of time, to put in place when the context fills or after the session has been idle",
};

// The skill's text without its frontmatter.
export function skillBody(skill: string): string {
  const m = /^---\n[\s\S]*?\n---\n/.exec(skill);
  return (m ? skill.slice(m[0].length) : skill).trim();
}

export type ForkAsk = {
  trigger: string;
  // What the user typed after /compact, or a plugin's instructions.
  instructions?: string;
  // The tidy:handoff skill's text.
  guide: string;
  // The previous handoff, as Claude or a fork wrote it.
  previous?: string;
  // The fork's last answer and what tidy's checks found wrong with it.
  refused?: { answer: string; problems: readonly string[] };
};

// The prompt that asks a fork of the session for a handoff in place of the
// summary of a compaction that tidy did not start.
export function forkPrompt(a: ForkAsk): string {
  const parts = [
    `[tidy] You are a fork of this session, with no tools. The conversation is being compacted (${STARTED_BY[a.trigger] ?? a.trigger}), and tidy puts a handoff that you write in place of the compaction summary: the next context holds a short note from tidy, the handoff and the conversation's last message, and nothing else of it.`,
  ];
  if (a.instructions?.trim())
    parts.push(
      `What the compaction should keep or stress, as given for it:\n\n${a.instructions.trim()}`,
    );
  parts.push(
    "Write the handoff as the guide below says, with these changes, since you cannot run tools: take every claim from the conversation, say where in it the claim was last checked, and mark UNVERIFIED anything the conversation did not check; save nothing to disk; and skip what the guide says about calling the handoff tool and ending the turn. Answer with the handoff alone, in Markdown, starting with its `## Goal` heading, with nothing before or after it.",
    `<guide>\n${a.guide.trim()}\n</guide>`,
  );
  if (a.previous !== undefined)
    parts.push(
      `The previous handoff, whose numbered entries yours carries over:\n\n<previous-handoff>\n${a.previous.trim()}\n</previous-handoff>`,
    );
  if (a.refused)
    parts.push(
      `Tidy refused your last answer: ${a.refused.problems.join(" ")} Write the whole handoff again with that fixed. Your last answer was:\n\n<refused-handoff>\n${a.refused.answer.trim()}\n</refused-handoff>`,
    );
  return parts.join("\n\n");
}

// The handoff in a fork's answer: from its first heading on, without a code
// fence around it.
export function handoffOf(answer: string): string {
  let text = answer.trim();
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/.exec(text);
  if (fenced) text = (fenced[1] ?? "").trim();
  const at = text.search(/^#{1,3}\s/m);
  return at > 0 ? text.slice(at) : text;
}
