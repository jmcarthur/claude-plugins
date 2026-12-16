// Reads a Claude Code transcript (one JSON row per line) into entries: the
// user's messages, Claude's text, tool calls and their results, and a mark at
// each compaction, and writes them as plain text that Grep can search.

export type Role =
  | "User"
  | "Claude"
  | "Tool call"
  | "Tool result"
  | "Summary"
  | "Handoff"
  | "Compaction";

export type Entry = { at: string; role: Role; tool?: string; text: string };

export const HANDOFF_OPENING = "[tidy] Your context was replaced by a handoff";

// The lines of a file read by byte ranges, split at newline bytes so that no
// range cuts a character.
export async function* linesOf(
  read: (offset: number, length: number) => Promise<Uint8Array>,
  chunk = 4 * 1024 * 1024,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let offset = 0;
  let carry = new Uint8Array(0);
  for (;;) {
    const bytes = await read(offset, chunk);
    offset += bytes.length;
    const all = new Uint8Array(carry.length + bytes.length);
    all.set(carry);
    all.set(bytes, carry.length);
    const end = all.lastIndexOf(10);
    if (end >= 0) {
      yield* decoder.decode(all.subarray(0, end)).split("\n");
      carry = all.slice(end + 1);
    } else carry = all;
    if (bytes.length < chunk) break;
  }
  if (carry.length > 0) yield decoder.decode(carry);
}

type Block = {
  type?: string;
  text?: string;
  name?: string;
  id?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
};

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Block[])
    .map((b) => (b.type === "text" ? (b.text ?? "") : `[${b.type}]`))
    .join("\n");
}

// A user row's role: a summary that a compaction wrote, a handoff that tidy
// installed, or the user's own message.
const roleOf = (row: Record<string, unknown>, text: string): Role =>
  row.isCompactSummary === true
    ? "Summary"
    : text.startsWith(HANDOFF_OPENING)
      ? "Handoff"
      : "User";

const timeOf = (iso: unknown) =>
  typeof iso === "string" ? iso.slice(0, 19).replace("T", " ") : "";

// The entries of the main conversation before its last compaction, or all of
// them with isWhole (for a compaction under way, whose boundary is not written
// yet), and how many compactions it has had. Rows of other kinds
// (attachments, requests, subagents' rows, hook notes) are left out.
export async function entriesBeforeLastCompaction(
  lines: Iterable<string> | AsyncIterable<string>,
  isWhole = false,
): Promise<{
  entries: Entry[];
  compactions: number;
}> {
  const entries: Entry[] = [];
  const tools = new Map<string, string>();
  let end = 0;
  let compactions = 0;
  for await (const line of lines) {
    if (
      !line.includes('"type":"user"') &&
      !line.includes('"type":"assistant"') &&
      !line.includes('"compact_boundary"')
    )
      continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (row.isSidechain === true || row.isMeta === true) continue;
    const at = timeOf(row.timestamp);
    if (row.type === "system" && row.subtype === "compact_boundary") {
      entries.push({
        at,
        role: "Compaction",
        text: "The context was replaced here.",
      });
      compactions++;
      end = entries.length;
      continue;
    }
    const content = (row.message as { content?: unknown } | undefined)?.content;
    if (row.type === "user") {
      if (typeof content === "string") {
        entries.push({ at, role: roleOf(row, content), text: content });
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const b of content as Block[]) {
        if (b.type === "text" && b.text)
          entries.push({ at, role: roleOf(row, b.text), text: b.text });
        else if (b.type === "tool_result")
          entries.push({
            at,
            role: "Tool result",
            tool: tools.get(b.tool_use_id ?? ""),
            text: resultText(b.content),
          });
      }
    } else if (row.type === "assistant" && Array.isArray(content)) {
      for (const b of content as Block[]) {
        if (b.type === "text" && b.text?.trim())
          entries.push({ at, role: "Claude", text: b.text });
        else if (b.type === "tool_use") {
          if (b.id && b.name) tools.set(b.id, b.name);
          entries.push({
            at,
            role: "Tool call",
            tool: b.name,
            text: JSON.stringify(b.input ?? {}, null, 2),
          });
        }
      }
    }
  }
  return { entries: isWhole ? entries : entries.slice(0, end), compactions };
}

// An entry as the text copy holds it: one header line with its time, role
// and tool, then its text whole.
export const copiedEntry = (e: Entry) =>
  `## ${e.at} ${e.role}${e.tool ? ` ${e.tool}` : ""}\n${e.text}\n`;

// The text copy in parts of at most `size` characters, split between entries.
// An entry larger than a part takes a part of its own, cut in the middle to
// fit, with a mark saying how much went.
export function textParts(entries: readonly Entry[], size: number): string[] {
  const parts: string[] = [];
  let current: string[] = [];
  let used = 0;
  for (const e of entries) {
    let text = copiedEntry(e);
    if (text.length > size) {
      const mark = `\n[… ${text.length - size} characters cut …]\n`;
      const keep = size - mark.length;
      text = `${text.slice(0, Math.ceil(keep / 2))}${mark}${text.slice(text.length - Math.floor(keep / 2))}`;
    }
    if (used + text.length + 1 > size && current.length > 0) {
      parts.push(current.join("\n"));
      current = [];
      used = 0;
    }
    current.push(text);
    used += text.length + 1;
  }
  if (current.length > 0) parts.push(current.join("\n"));
  return parts;
}
