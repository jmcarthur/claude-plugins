import type { On, SessionMessage, SessionRateLimit } from "claude-code";
import { expect, mock, test, type TestBody } from "claude-code/testing";
import { HOUR, MINUTE } from "./time";

const NOW = Date.parse("2026-10-13T12:00:00Z");
const HOME = "/home/u";
const ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const DAY = 24 * HOUR;
const START = {
  cwd: "/work/project",
  surface: "terminal",
  isInteractive: true,
} as const;
// Runway's switch files, which tidy reads.
const LAST_SWITCH = `${HOME}/.claude/runway/switch/last-switch.json`;

type Setup = {
  stopBlock?: string;
  rateLimits?: SessionRateLimit[];
  contextTokens?: number;
  // The prompt size each main request reports, as cache reads.
  promptTokens?: number;
  files?: Record<string, { text?: string }>;
  settings?: Record<string, unknown>;
  env?: Record<string, string>;
  transcriptPath?: string;
  // What a fork asked for a handoff answers, in turn; past the last, the last
  // again. A reason in place of text is a fork that did not answer.
  handoffReplies?: ({ text: string } | { reason: string })[];
};

// A handoff with every section tidy asks for.
const HANDOFF = `## Goal
Make the parser accept trailing commas: "trailing commas should just work" (the user, at the start).

## Standing instructions
- I1 [active] "Never touch the generated grammar by hand" (the user, at the start).

## Decisions
- D1: Accept the comma in the tokenizer, not the grammar (the user decided; the grammar is generated).

## State
- Tokenizer change done; \`npm test\` passed, 41 tests.

## In progress
None.

## Next steps
1. Update the changelog.

## Dead ends and gotchas
- Editing grammar.js directly: regenerated away on build.

## Key files
- src/tokenizer.ts:88: where commas are read.
`;

const TRANSCRIPT_PATH = "/home/u/.claude/projects/p/s.jsonl";
const jsonRow = (r: Record<string, unknown>) =>
  JSON.stringify({ timestamp: "2026-10-13T10:02:03.000Z", ...r });
const TRANSCRIPT = [
  jsonRow({
    type: "user",
    message: { role: "user", content: "Indent with tabs, never spaces." },
  }),
  jsonRow({ type: "system", subtype: "compact_boundary" }),
  jsonRow({
    type: "user",
    message: { role: "user", content: "Now add the export button." },
  }),
].join("\n");

const toBase64 = (bytes: Uint8Array) =>
  (bytes as unknown as { toBase64: () => string }).toBase64();

// The log's shell append (APPEND_LOG), on the mocked files: past the cap the
// log moves to <log>.1, then the lines are appended.
function appendLog(
  files: Map<string, { text: string; mtimeMs: number }>,
  argv: readonly string[],
  stdin: string,
  now: number,
) {
  const [path, cap] = [argv[4], Number(argv[5])];
  const log = files.get(path);
  if (log && log.text.length >= cap) {
    files.set(`${path}.1`, log);
    files.delete(path);
  }
  files.set(path, {
    text: (files.get(path)?.text ?? "") + stdin,
    mtimeMs: now,
  });
}

function world(on: On, setup: Setup = {}) {
  const clock = mock.clock(on, { now: NOW });
  mock.env(on, { HOME, ...setup.env });
  const files = new Map(
    Object.entries(setup.files ?? {}).map(([path, f]) => [
      path,
      { text: f.text ?? "", mtimeMs: NOW },
    ]),
  );
  const seen = {
    toasts: [] as string[],
    prompts: [] as string[],
    // While set, a Stop stands, as after the person interrupts a turn: a plugin's prompt is dropped
    // with this reason rather than entering.
    stopped: undefined as string | undefined,
    compactions: [] as (string | undefined)[],
    forks: [] as string[],
    // The prompts of the forks that tidy asked for a handoff.
    handoffForks: [] as string[],
    commands: [] as string[],
    // What the engine puts in place at a compaction that reuses a precompute.
    reuse: undefined as SessionMessage[] | undefined,
    release: undefined as (() => void) | undefined,
  };
  const missing = (path: string) => ({ deny: `ENOENT: ${path}` });
  on("session.start", async ($, e) => ({ cwd: e.cwd }));
  on("session.id", async () => ({ value: ID }));
  on(
    "session.usage",
    async () =>
      ({
        value: {
          startedAt: NOW,
          rateLimits: setup.rateLimits ?? [],
          context: { tokens: setup.contextTokens ?? 100_000 },
        },
      }) as never,
  );
  on("settings.read", async () => ({ value: setup.settings ?? {} }) as never);
  on("tool.register", async ($, e) => ({ value: { tool: e.name } }) as never);
  on("ui.toast", async ($, e) => {
    seen.toasts.push(e.text);
    return { value: undefined };
  });
  on("prompt.submit", async ($, e) => {
    if (seen.stopped !== undefined) return { drop: seen.stopped };
    seen.prompts.push(e.text);
    return { text: e.text };
  });
  on("fs.read", async ($, e) => {
    const f = files.get(e.path);
    if (!f) return missing(e.path);
    if (e.as !== "bytes") return { value: f.text };
    const bytes = new TextEncoder().encode(f.text);
    const from = e.offset ?? 0;
    const to = e.length === undefined ? bytes.length : from + e.length;
    return { value: { base64: toBase64(bytes.slice(from, to)) } } as never;
  });
  on(
    "session.info",
    async () =>
      ({ value: { transcriptPath: setup.transcriptPath ?? "" } }) as never,
  );
  on("fs.exists", async ($, e) => ({ value: files.has(e.path) }));
  on("fs.list", async ($, e) => {
    const folder = `${e.path}/`;
    return {
      value: [...files.keys()]
        .filter(
          (p) => p.startsWith(folder) && !p.slice(folder.length).includes("/"),
        )
        .map((p) => ({
          name: p.slice(folder.length),
          kind: "file",
          size: 0,
          mtimeMs: NOW,
          isLink: false,
        })),
    } as never;
  });
  on("fs.remove", async ($, e) => {
    files.delete(e.path);
    return { value: undefined } as never;
  });
  on("fs.write", async ($, e) => {
    files.set(e.path, { text: e.text, mtimeMs: clock.now() });
    return { value: undefined };
  });
  on("process.run", async ($, e) => {
    if (e.argv[0] === "sh")
      appendLog(files, e.argv, e.init?.stdin ?? "", clock.now());
    return {
      value: {
        exitCode: e.argv[0] === "sh" ? 0 : 127,
        stdout: "",
        stderr: "",
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  });
  on("classic.StopFailure", async () => ({}) as never);
  on(
    "classic.Stop",
    async () =>
      (setup.stopBlock === undefined
        ? {}
        : { block: setup.stopBlock }) as never,
  );
  on("turn.start", async ($, e) => ({ turnId: e.turnId }) as never);
  on("turn.complete", async () => ({ text: "" }));
  on("turn.step", async function* ($, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: "",
      toolUses: [],
      stopReason: "end_turn" as const,
      usage: {
        model: "claude-opus-5-5",
        input_tokens: 10,
        output_tokens: 10,
        cache_read_input_tokens: setup.promptTokens ?? 0,
        cache_creation_input_tokens: 0,
      },
    };
  });
  // /compact, as a plugin runs it: it waits until the test runs the
  // compaction that the command starts (runCompact).
  on("command.run", async ($, e) => {
    if (e.command !== "compact")
      return { text: `Unknown command /${e.command}` };
    seen.commands.push(e.command);
    await new Promise<void>((resolve) => {
      seen.release = resolve;
    });
    return { text: "Compacted" };
  });
  on("session.compact", async ($, e) => {
    if (e.trigger !== "precompute" && seen.reuse !== undefined)
      return { messages: seen.reuse };
    seen.compactions.push(e.instructions);
    return { messages: [{ role: "user", text: "summary", toolUses: [] }] };
  });
  on("model.fork", async ($, e) => {
    if (e.prompt.startsWith("[tidy] You are a fork")) {
      const replies = setup.handoffReplies ?? [{ reason: "api-error" }];
      const reply =
        replies[seen.handoffForks.length] ?? replies[replies.length - 1];
      seen.handoffForks.push(e.prompt);
      const usage = {
        model: "claude-opus-5-5",
        input_tokens: 10,
        output_tokens: 10,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      };
      return {
        value:
          reply && "text" in reply
            ? { isAnswered: true, text: reply.text, usage }
            : {
                isAnswered: false,
                reason: reply?.reason ?? "api-error",
                usage,
              },
      } as never;
    }
    seen.forks.push(e.prompt);
    return {
      value: {
        isAnswered: true,
        text: "ok",
        usage: {
          model: "claude-opus-5-5",
          input_tokens: 10,
          output_tokens: 1,
          cache_read_input_tokens: setup.promptTokens ?? 0,
          cache_creation_input_tokens: 0,
        },
      },
    } as never;
  });
  return { clock, files, seen };
}

const eventsOf = (files: Map<string, { text: string }>, name: string) =>
  (files.get(`${HOME}/.claude/tidy/${ID}.jsonl`)?.text ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((e) => e.event === name);

// What a compaction runs over: the conversation, ending in the turn's final
// message, which the engine hands over with its handle.
const CONVERSATION = [
  { role: "user" as const, text: "Fix the parser.", toolUses: [] },
  {
    role: "assistant" as const,
    text: "Handed off; next, the changelog.",
    toolUses: [],
    handle: "h2",
  },
];

// The compaction that a /compact which tidy ran starts, as Claude Code runs
// it; then the command ends.
async function runCompact(
  $: Parameters<TestBody>[0],
  w: {
    seen: { release?: () => void };
    clock: { advance: (ms: number) => Promise<unknown> };
  },
) {
  await $.session.compact({ trigger: "manual", messages: CONVERSATION });
  w.seen.release?.();
  w.seen.release = undefined;
  await w.clock.advance(10);
}

const finishTurn = ($: Parameters<TestBody>[0], isAborted = false) =>
  $.turn.complete({
    reason: "answer",
    answer: "",
    durationMs: 1,
    turnId: "t",
    isAborted,
  });
const startTurn = ($: Parameters<TestBody>[0]) =>
  $.turn.start({ turnId: "t" } as never);
const contextOf = async ($: Parameters<TestBody>[0]) =>
  String(
    (await $.tool.call({ tool: "Read", file_path: "/work/project/a" }))
      .context ?? "",
  );
const STOP = { stop_hook_active: false } as never;
const STOP_AGAIN = { stop_hook_active: true } as never;

const steady: SessionRateLimit[] = [
  {
    kind: "five_hour",
    percentUsed: 10,
    resetsAt: new Date(NOW + 4 * HOUR).toISOString(),
  },
  {
    kind: "seven_day",
    percentUsed: 40,
    resetsAt: new Date(NOW + 4 * DAY).toISOString(),
  },
];

test(
  "settings out of range fall back to their defaults and are reported at session start",
  { options: { keepaliveBudget: -5 } },
  async ($, on) => {
    const { seen, files, clock } = world(on);
    await $.session.start(START);
    await clock.settle();
    expect(seen.toasts).toEqual([
      "tidy: keepaliveBudget -5 must be a number at least 0; using 1",
    ]);
    expect(eventsOf(files, "options-ignored")).toHaveLength(1);
  },
);

test("valid settings start the session without a toast", async ($, on) => {
  const { seen, clock } = world(on);
  await $.session.start(START);
  await clock.settle();
  expect(seen.toasts).toEqual([]);
});

// ---- Compaction ----

test("a handoff call saves the handoff, installs it in place of the engine's summary at the end of the turn, and the resume prompt follows it", async ($, on) => {
  const { seen, clock, files } = world(on, {
    transcriptPath: TRANSCRIPT_PATH,
    files: {
      [TRANSCRIPT_PATH]: { text: TRANSCRIPT },
      // A part left from a longer copy.
      [`${HOME}/.claude/tidy/handoffs/${ID}/transcript/part-02.txt`]: {
        text: "old",
      },
    },
  });
  await $.session.start(START);
  await startTurn($);
  expect(
    String(
      (
        await $.tool.call({
          tool: "mcp__tidy__handoff",
          handoff: HANDOFF,
          resume: "Continue from NOTES.md",
        })
      ).result,
    ),
  ).toContain("replaces the context");
  const path = `${HOME}/.claude/tidy/handoffs/${ID}/01.md`;
  expect(files.get(path)?.text).toBe(
    `# Handoff 1 of session ${ID}

- Written: 2026-10-13 12:00 UTC, in /work/project.
- Transcript: /home/u/.claude/projects/p/s.jsonl.
- Text copy of the transcript before this handoff: ${HOME}/.claude/tidy/handoffs/${ID}/transcript/, one "## <time> <role>" line before each entry.
- Earlier handoffs: none.

---

${HANDOFF}`,
  );
  expect(eventsOf(files, "handoff-installed")).toEqual([]);
  await finishTurn($);
  await clock.advance(1000);
  await runCompact($, { seen, clock });
  expect(seen.compactions).toEqual([]);
  expect(eventsOf(files, "handoff-installed")).toEqual([
    expect.objectContaining({ path, replaced: 2, messages: 2 }),
  ]);
  expect(seen.prompts).toEqual(["Continue from NOTES.md"]);
  const copy = `${HOME}/.claude/tidy/handoffs/${ID}/transcript`;
  expect(files.get(`${copy}/part-01.txt`)?.text).toContain(
    "## 2026-10-13 10:02:03 User\nIndent with tabs, never spaces.\n",
  );
  expect(files.get(`${copy}/part-01.txt`)?.text).not.toContain("export button");
  expect(files.has(`${copy}/part-02.txt`)).toBe(false);
  expect(eventsOf(files, "text-copy")).toEqual([
    expect.objectContaining({ folder: copy, parts: 1 }),
  ]);
});

test("a resume prompt Claude Code drops after an interrupt is not lost: a toast says so and a note carries it", async ($, on) => {
  const { seen, clock } = world(on);
  on("tool.call", async () => ({ result: "ok" }));
  await $.session.start(START);
  await startTurn($);
  await $.tool.call({
    tool: "mcp__tidy__handoff",
    handoff: HANDOFF,
    resume: "Continue from NOTES.md",
  });
  seen.stopped = "the session was stopped and nobody has sent input since";
  await finishTurn($);
  await clock.advance(1000);
  await runCompact($, { seen, clock });
  expect(seen.prompts).toEqual([]);
  expect(seen.toasts).toContainEqual(
    expect.stringContaining("did not go in: the session was stopped"),
  );
  expect(await contextOf($)).toContain("It was: Continue from NOTES.md");
});

test("a handoff without a resume prompt is followed by one that says to go on with its next step", async ($, on) => {
  const { seen, clock } = world(on);
  await $.session.start(START);
  await startTurn($);
  await $.tool.call({ tool: "mcp__tidy__handoff", handoff: HANDOFF });
  await finishTurn($);
  await clock.advance(1000);
  await runCompact($, { seen, clock });
  expect(seen.prompts).toEqual([
    expect.stringContaining("Go on with its next step."),
  ]);
});

test("a handoff with wait: true is followed by no prompt", async ($, on) => {
  const { seen, clock, files } = world(on);
  await $.session.start(START);
  await startTurn($);
  await $.tool.call({
    tool: "mcp__tidy__handoff",
    handoff: HANDOFF,
    resume: "Continue from NOTES.md",
    wait: true,
  });
  await finishTurn($);
  await clock.advance(1000);
  await runCompact($, { seen, clock });
  expect(eventsOf(files, "handoff-installed")).toHaveLength(1);
  expect(seen.prompts).toEqual([]);
});

test("a subagent cannot hand off the session", async ($, on) => {
  world(on);
  await $.session.start(START);
  expect(
    String(
      (
        await $.tool.call({
          tool: "mcp__tidy__handoff",
          agentId: "a1",
        } as never)
      ).result,
    ),
  ).toContain("Only the main session");
});

test("an interrupted turn drops the scheduled handoff", async ($, on) => {
  const { seen, clock } = world(on);
  on("tool.call", async () => ({ result: "ok" }));
  await $.session.start(START);
  await startTurn($);
  await $.tool.call({ tool: "mcp__tidy__handoff", handoff: HANDOFF });
  await finishTurn($, true);
  await clock.advance(1000);
  expect(seen.compactions).toEqual([]);
  expect(await contextOf($)).toContain("scheduled handoff was dropped");
});

const GOAL_NOT_MET = "The goal is not met: two tests still fail.";

test("a Stop hook that continues the turn after a handoff call ends it instead, and its reason follows the handoff", async ($, on) => {
  const { seen, clock } = world(on, { stopBlock: GOAL_NOT_MET });
  await $.session.start(START);
  await $.tool.call({ tool: "mcp__tidy__handoff", handoff: HANDOFF });
  expect((await $.classic.Stop(STOP)).block).toBeUndefined();
  await finishTurn($);
  await clock.advance(1000);
  await runCompact($, { seen, clock });
  expect(seen.prompts).toEqual([expect.stringContaining(GOAL_NOT_MET)]);
});

test("the held reason follows the handoff's resume prompt", async ($, on) => {
  const { seen, clock } = world(on, { stopBlock: GOAL_NOT_MET });
  await $.session.start(START);
  await $.tool.call({
    tool: "mcp__tidy__handoff",
    handoff: HANDOFF,
    resume: "Continue from NOTES.md",
  });
  await $.classic.Stop(STOP);
  await finishTurn($);
  await clock.advance(1000);
  await runCompact($, { seen, clock });
  expect(seen.prompts).toEqual([
    expect.stringMatching(/^Continue from NOTES\.md\n\n.*The goal is not met/s),
  ]);
});

test("a Stop hook continues the turn as usual when no handoff is scheduled", async ($, on) => {
  world(on, { stopBlock: GOAL_NOT_MET });
  await $.session.start(START);
  expect((await $.classic.Stop(STOP)).block).toBe(GOAL_NOT_MET);
});

function turnEndWorld(on: On, setup: Setup = {}) {
  const w = world(on, { contextTokens: 400_000, ...setup });
  on("tool.call", async () => ({ result: "ok" }) as never);
  return w;
}

test("a recorded boundary gives the handoff advice once, as a block at the end of the turn, not mid-turn", async ($, on) => {
  const { files, clock } = turnEndWorld(on);
  await $.session.start(START);
  await startTurn($);
  expect(
    String(
      (await $.tool.call({ tool: "Bash", command: "git commit -am 'x'" }))
        .context ?? "",
    ),
  ).not.toContain("compaction");
  expect((await $.classic.Stop(STOP)).block).toMatch(
    /a point to hand off: work was just recorded, and the context is 400k tokens\. Load the tidy:handoff skill and call mcp__tidy__handoff.*say in one line why not/,
  );
  expect((await $.classic.Stop(STOP_AGAIN)).block).toBeUndefined();
  await finishTurn($);
  await clock.advance(MINUTE);
  await startTurn($);
  expect((await $.classic.Stop(STOP)).block).toBeUndefined();
  expect(eventsOf(files, "compaction-prompt")).toEqual([
    expect.objectContaining({ context: 400_000 }),
  ]);
});

const waitingOn = (...ids: string[]) =>
  ({
    stop_hook_active: false,
    background_tasks: ids.map((id) => ({
      id,
      type: id.startsWith("m") ? "monitor" : "subagent",
      status: "running",
      description: id,
    })),
  }) as never;

test("a turn that ends waiting on a default-background agent gives the handoff advice, at most once every 30 minutes", async ($, on) => {
  const { files, clock } = turnEndWorld(on);
  await $.session.start(START);
  await startTurn($);
  await $.tool.call({ tool: "Agent", prompt: "build", description: "build" });
  expect((await $.classic.Stop(waitingOn("a"))).block).toMatch(
    /a point to hand off: the turn ends with background work in flight \(1 subagent\)/,
  );
  await finishTurn($);
  await clock.advance(10 * MINUTE);
  await startTurn($);
  expect((await $.classic.Stop(waitingOn("b"))).block).toBeUndefined();
  await finishTurn($);
  // The wait on b, held off by the spacing, gets its advice once the spacing allows.
  await clock.advance(30 * MINUTE);
  await startTurn($);
  expect((await $.classic.Stop(waitingOn("b"))).block).toContain(
    "a point to hand off",
  );
  await finishTurn($);
  await startTurn($);
  expect((await $.classic.Stop(STOP)).block).toBeUndefined();
  expect(eventsOf(files, "compaction-prompt")).toHaveLength(2);
});

test("long-lived background work gives the handoff advice once for its wait, through wakes and the person's new requests", async ($, on) => {
  const { files, clock } = turnEndWorld(on);
  await $.session.start(START);
  await startTurn($);
  expect((await $.classic.Stop(waitingOn("m1"))).block).toContain(
    "a point to hand off",
  );
  await finishTurn($);
  for (let k = 0; k < 3; k++) {
    await clock.advance(40 * MINUTE);
    await $.prompt.submit({
      text: "<task-notification>",
      origin: { kind: "task-notification" },
      wait: false,
    });
    await startTurn($);
    expect((await $.classic.Stop(waitingOn("m1"))).block).toBeUndefined();
    await finishTurn($);
  }
  // A new request from the person ends the wait; the monitor still running starts no new one.
  await clock.advance(40 * MINUTE);
  await $.prompt.submit({
    text: "Check the logs.",
    origin: { kind: "composer" },
    wait: false,
  });
  await startTurn($);
  expect((await $.classic.Stop(waitingOn("m1"))).block).toBeUndefined();
  await finishTurn($);
  // New work starts a new wait.
  await startTurn($);
  expect((await $.classic.Stop(waitingOn("m1", "a"))).block).toContain(
    "a point to hand off",
  );
  expect(eventsOf(files, "compaction-prompt")).toHaveLength(2);
});

test("a context under 350k tokens gives no handoff advice at a boundary", async ($, on) => {
  turnEndWorld(on, { contextTokens: 340_000 });
  await $.session.start(START);
  await startTurn($);
  await $.tool.call({ tool: "Bash", command: "git commit -m x" });
  expect((await $.classic.Stop(STOP)).block).toBeUndefined();
});

test("past 500k tokens, every turn's end gets the handoff urge once, boundary or not, with no spacing, and in place of the boundary advice", async ($, on) => {
  const { files } = turnEndWorld(on, { contextTokens: 520_000 });
  await $.session.start(START);
  for (let k = 0; k < 3; k++) {
    await startTurn($);
    if (k === 0)
      await $.tool.call({ tool: "Bash", command: "git commit -m x" });
    const block = (await $.classic.Stop(STOP)).block;
    expect(block).toMatch(
      /^\[tidy\] Hand off before this turn ends: the context is 520k tokens, past tidy's handoff limit of 500k\./,
    );
    expect(block).toContain("the handoff runs once the turn ends");
    expect(block).toContain(
      "Load the tidy:handoff skill and call mcp__tidy__handoff",
    );
    expect(block).toContain("say why in one line instead");
    expect(block).not.toContain("a point to hand off");
    expect((await $.classic.Stop(STOP_AGAIN)).block).toBeUndefined();
    expect((await $.classic.Stop(STOP)).block).toBeUndefined();
    await finishTurn($);
  }
  expect(eventsOf(files, "handoff-urge")).toHaveLength(3);
  expect(eventsOf(files, "compaction-prompt")).toHaveLength(0);
});

test("a turn that passes 500k tokens gets a note with the next tool result, once per crossing", async ($, on) => {
  const setup = { contextTokens: 450_000 };
  const { files } = world(on, setup);
  on("tool.call", async () => ({ result: "ok" }) as never);
  await $.session.start(START);
  await startTurn($);
  expect(await contextOf($)).toBe("");
  setup.contextTokens = 510_000;
  const note = await contextOf($);
  expect(note).toMatch(
    /^\[tidy\] The context just passed tidy's handoff limit of 500k tokens; it is 510k\. Head for a good point to suspend the work now, rather than completing the task you are on/,
  );
  expect(note).toContain(
    "load the tidy:handoff skill and call mcp__tidy__handoff",
  );
  setup.contextTokens = 530_000;
  expect(await contextOf($)).toBe("");
  // A handoff brings the context under the limit; passing it again notes again.
  setup.contextTokens = 60_000;
  expect(await contextOf($)).toBe("");
  setup.contextTokens = 505_000;
  expect(await contextOf($)).toContain("just passed tidy's handoff limit");
  expect(eventsOf(files, "handoff-urge-crossed")).toHaveLength(2);
});

test("a session that starts past 500k tokens gets no crossing note, only the urge at the turn's end", async ($, on) => {
  turnEndWorld(on, { contextTokens: 600_000 });
  await $.session.start(START);
  await startTurn($);
  expect(await contextOf($)).toBe("");
  expect((await $.classic.Stop(STOP)).block).toContain(
    "Hand off before this turn ends",
  );
});

test(
  "handoffUrgeTokens 0 gives neither the urge nor the crossing note",
  { options: { handoffUrgeTokens: 0 } },
  async ($, on) => {
    const setup = { contextTokens: 100_000 };
    world(on, setup);
    on("tool.call", async () => ({ result: "ok" }) as never);
    await $.session.start(START);
    await startTurn($);
    expect(await contextOf($)).toBe("");
    setup.contextTokens = 900_000;
    expect(await contextOf($)).toBe("");
    // The boundary advice still comes, from compactNudgeTokens.
    expect((await $.classic.Stop(STOP)).block).toBeUndefined();
    await $.tool.call({ tool: "Bash", command: "git commit -m x" });
    expect((await $.classic.Stop(STOP)).block).toContain("a point to hand off");
  },
);

test(
  "a small context or compactNudgeTokens 0 gives no handoff advice at a boundary",
  { options: { compactNudgeTokens: 0 } },
  async ($, on) => {
    turnEndWorld(on);
    await $.session.start(START);
    await startTurn($);
    await $.tool.call({ tool: "Bash", command: "git commit -m x" });
    expect((await $.classic.Stop(STOP)).block).toBeUndefined();
  },
);

test("a handoff call is refused once for a message the user typed during the turn, naming its time and not its words", async ($, on) => {
  const { files } = turnEndWorld(on);
  await $.session.start(START);
  await startTurn($);
  await $.prompt.submit({
    text: "Can you also check the tests?",
    origin: { kind: "composer" },
    wait: false,
    turnId: "t",
  });
  const held = String(
    (await $.tool.call({ tool: "mcp__tidy__handoff", handoff: HANDOFF }))
      .result,
  );
  expect(held).toContain("a user message at 12:00 UTC");
  expect(held).not.toContain("skill");
  expect(
    String(
      (await $.tool.call({ tool: "mcp__tidy__handoff", handoff: HANDOFF }))
        .result,
    ),
  ).toContain("replaces the context");
  expect(eventsOf(files, "compact-held")).toHaveLength(1);
});

test("a message sent from the threads pane during the turn holds the handoff too", async ($, on) => {
  turnEndWorld(on);
  await $.session.start(START);
  await startTurn($);
  await $.prompt.submit({
    text: "Wait, use the other branch.",
    origin: { kind: "plugin", name: "threads", asUser: true },
    wait: false,
    turnId: "t",
  });
  expect(
    String(
      (await $.tool.call({ tool: "mcp__tidy__handoff", handoff: HANDOFF }))
        .result,
    ),
  ).toContain("may be unanswered");
});

test("a message that started the turn does not hold the handoff", async ($, on) => {
  turnEndWorld(on);
  await $.session.start(START);
  await $.prompt.submit({
    text: "Go on.",
    origin: { kind: "composer" },
    wait: false,
  });
  await startTurn($);
  expect(
    String(
      (await $.tool.call({ tool: "mcp__tidy__handoff", handoff: HANDOFF }))
        .result,
    ),
  ).toContain("replaces the context");
});

// ---- Handoff checks ----

const handOff = async ($: Parameters<TestBody>[0], handoff = HANDOFF) =>
  String((await $.tool.call({ tool: "mcp__tidy__handoff", handoff })).result);

test("a handoff without a section is refused, naming it, and nothing is scheduled", async ($, on) => {
  const { files } = world(on);
  await $.session.start(START);
  await startTurn($);
  const refused = await handOff(
    $,
    HANDOFF.replace(
      "## Key files\n- src/tokenizer.ts:88: where commas are read.\n",
      "",
    ),
  );
  expect(refused).toContain("Not scheduled");
  expect(refused).toContain("## Key files");
  expect(refused).toContain("The tidy:handoff skill holds the sections");
  expect(eventsOf(files, "handoff-refused")).toHaveLength(1);
  expect(await handOff($, "")).toContain("give `handoff`");
  expect(await handOff($)).toContain("replaces the context");
});

test("a later handoff that drops an entry of the installed one is refused; after three refusals tidy takes it, noting why", async ($, on) => {
  const w = world(on);
  await $.session.start(START);
  await startTurn($);
  await handOff($);
  await finishTurn($);
  await w.clock.advance(1000);
  await runCompact($, w);
  await startTurn($);
  const dropped = HANDOFF.replace(/- I1 .*\n/, "");
  for (let i = 0; i < 3; i++)
    expect(await handOff($, dropped)).toContain(
      "leaves out entries of the previous handoff: I1",
    );
  expect(await handOff($, dropped)).toContain("replaces the context");
  const second = w.files.get(`${HOME}/.claude/tidy/handoffs/${ID}/02.md`)?.text;
  expect(second).toContain(
    `- Earlier handoffs: ${HOME}/.claude/tidy/handoffs/${ID}/01.md.`,
  );
  expect(second).toContain("Tidy's checks still found");
});

// ---- Compactions that tidy did not start ----

const COPY = `${HOME}/.claude/tidy/handoffs/${ID}/transcript`;
const FIRST = `${HOME}/.claude/tidy/handoffs/${ID}/01.md`;

test("a typed /compact gets a handoff that a fork writes, saved as the next handoff with tidy's header, in place of the engine's summary", async ($, on) => {
  const { seen, files, clock } = world(on, {
    transcriptPath: TRANSCRIPT_PATH,
    files: { [TRANSCRIPT_PATH]: { text: TRANSCRIPT } },
    handoffReplies: [{ text: `Here is the handoff.\n\n${HANDOFF}` }],
  });
  await $.session.start(START);
  const result = await $.session.compact({
    trigger: "manual",
    instructions: "keep the plan",
    messages: CONVERSATION,
  });
  await clock.advance(10);
  expect(seen.compactions).toEqual([]);
  expect(seen.handoffForks).toHaveLength(1);
  expect(seen.handoffForks[0]).toContain("the user typed /compact");
  expect(seen.handoffForks[0]).toContain("keep the plan");
  expect(files.get(FIRST)?.text).toContain(`# Handoff 1 of session ${ID}`);
  expect(files.get(FIRST)?.text).toContain(`---\n\n${HANDOFF}`);
  expect(files.get(FIRST)?.text).not.toContain("Here is the handoff.");
  const [opening, last] = result.messages ?? [];
  expect(opening?.text).toStartWith(
    "[tidy] Your context was replaced by a handoff that a fork of this session wrote at 2026-10-13 12:00 UTC, with no tools,",
  );
  expect(opening?.text).toContain(HANDOFF.trim());
  expect(last).toEqual(CONVERSATION[1]);
  expect(eventsOf(files, "handoff-installed")).toEqual([
    expect.objectContaining({ path: FIRST, by: "fork", trigger: "manual" }),
  ]);
  // The copy holds the whole transcript: the compaction's boundary is not written yet.
  expect(files.get(`${COPY}/part-01.txt`)?.text).toContain("export button");
});

test("Claude Code's autocompaction gets a forked handoff too, and the next handoff Claude writes carries its entries", async ($, on) => {
  const { seen, files } = world(on, {
    handoffReplies: [{ text: HANDOFF }],
  });
  await $.session.start(START);
  await $.session.compact({ trigger: "auto", messages: CONVERSATION });
  expect(seen.handoffForks[0]).toContain("the context is full");
  expect(files.has(FIRST)).toBe(true);
  await startTurn($);
  const refused = await handOff($, HANDOFF.replace(/- I1 .*\n/, ""));
  expect(refused).toContain(
    "It leaves out entries of the previous handoff: I1.",
  );
});

test("a fork's handoff that fails tidy's checks goes back to the fork with what they found", async ($, on) => {
  const { seen, files } = world(on, {
    handoffReplies: [{ text: "## Goal\nShip it." }, { text: HANDOFF }],
  });
  await $.session.start(START);
  await $.session.compact({ trigger: "manual", messages: CONVERSATION });
  expect(seen.handoffForks).toHaveLength(2);
  expect(seen.handoffForks[1]).toContain(
    "Tidy refused your last answer: It lacks these sections: ## Standing instructions",
  );
  expect(seen.handoffForks[1]).toContain(
    "<refused-handoff>\n## Goal\nShip it.\n</refused-handoff>",
  );
  expect(files.get(FIRST)?.text).toContain(HANDOFF.trim());
});

test("when the fork cannot write a handoff, the engine's summary stands, told to keep the previous handoff's entries, and Claude gets a note", async ($, on) => {
  const w = world(on, {
    handoffReplies: [{ text: HANDOFF }, { reason: "nothing-to-fork" }],
  });
  on("tool.call", async () => ({ result: "ok" }) as never);
  await $.session.start(START);
  await $.session.compact({ trigger: "manual", messages: CONVERSATION });
  const result = await $.session.compact({
    trigger: "manual",
    instructions: "keep the plan",
    messages: CONVERSATION,
  });
  expect(result.messages?.[0]?.text).toBe("summary");
  expect(w.seen.compactions).toHaveLength(1);
  expect(w.seen.compactions[0]).toStartWith(
    "keep the plan\n\nKeep the numbered",
  );
  expect(w.seen.compactions[0]).toContain("- I1 [active]");
  expect(await contextOf($)).toContain(
    "Tidy could not write a handoff for this compaction (the fork did not answer: nothing-to-fork)",
  );
  expect(eventsOf(w.files, "handoff-fallback")).toHaveLength(1);
});

test("a precompute's handoff waits as a draft; the compaction that puts it in place saves it under its number and forks nothing more", async ($, on) => {
  const { seen, files, clock } = world(on, {
    handoffReplies: [{ text: HANDOFF }],
  });
  await $.session.start(START);
  const precomputed = await $.session.compact({
    trigger: "precompute",
    messages: CONVERSATION,
  });
  const draft = `${HOME}/.claude/tidy/handoffs/${ID}/precomputed.md`;
  expect(files.has(draft)).toBe(true);
  expect(files.has(FIRST)).toBe(false);
  expect(precomputed.messages?.[0]?.text).toContain(FIRST);
  // The engine keeps that conversation and puts it in place later, with what came since.
  seen.reuse = [
    ...(precomputed.messages ?? []),
    { role: "user", text: "And the docs?", toolUses: [] },
  ];
  await $.session.compact({
    trigger: "auto",
    messages: [
      ...CONVERSATION,
      { role: "user", text: "And the docs?", toolUses: [], handle: "h3" },
    ],
  });
  await clock.advance(10);
  expect(seen.handoffForks).toHaveLength(1);
  expect(seen.compactions).toEqual([]);
  expect(files.has(draft)).toBe(false);
  expect(files.get(FIRST)?.text).toContain(HANDOFF.trim());
  expect(eventsOf(files, "handoff-installed")).toEqual([
    expect.objectContaining({ path: FIRST, precomputed: true }),
  ]);
});

test("a precompute whose run the conversation no longer holds is dropped, and the compaction forks again", async ($, on) => {
  const { seen, files } = world(on, {
    handoffReplies: [{ text: HANDOFF }],
  });
  await $.session.start(START);
  await $.session.compact({ trigger: "precompute", messages: CONVERSATION });
  await $.session.compact({
    trigger: "auto",
    messages: [
      { role: "user", text: "Start over.", toolUses: [], handle: "h9" },
    ],
  });
  expect(seen.handoffForks).toHaveLength(2);
  expect(files.has(`${HOME}/.claude/tidy/handoffs/${ID}/precomputed.md`)).toBe(
    false,
  );
  expect(files.get(FIRST)?.text).toContain(HANDOFF.trim());
});

test("no precompute is forked while Claude's own handoff waits for the turn's end", async ($, on) => {
  const { seen } = world(on, { handoffReplies: [{ text: HANDOFF }] });
  await $.session.start(START);
  await startTurn($);
  await handOff($);
  const result = await $.session.compact({
    trigger: "precompute",
    messages: CONVERSATION,
  });
  expect(result.skip).toBeDefined();
  expect(seen.handoffForks).toEqual([]);
});

test(
  "with handoffEveryCompaction off, a compaction that tidy did not start is the engine's own",
  { options: { handoffEveryCompaction: false } },
  async ($, on) => {
    const w = world(on, { handoffReplies: [{ text: HANDOFF }] });
    await $.session.start(START);
    await $.session.compact({
      trigger: "manual",
      instructions: "keep the plan",
      messages: CONVERSATION,
    });
    expect(w.seen.compactions).toEqual(["keep the plan"]);
    expect(w.seen.handoffForks).toEqual([]);
    expect(eventsOf(w.files, "handoff-installed")).toEqual([]);
  },
);

// ---- Cache keep-alive ----

const BACKGROUND = {
  stop_hook_active: false,
  background_tasks: [
    { id: "b", type: "shell", status: "running", description: "build" },
  ],
} as never;

// A main turn whose one request reads `promptTokens` from the cache, ending with `stop`.
async function turnThatEnds($: Parameters<TestBody>[0], stop = BACKGROUND) {
  await startTurn($);
  for await (const _ of $.turn.step({
    turnId: "t",
    index: 0,
    model: "claude-opus-5-5",
    messageCount: 1,
  }));
  await $.classic.Stop(stop);
  await finishTurn($);
}

test("a session that waits on background work forks a ping just before its cache expires, and logs it", async ($, on) => {
  const { seen, clock, files } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
  });
  await $.session.start(START);
  await turnThatEnds($);
  await clock.advance(54 * MINUTE);
  expect(seen.forks).toEqual([]);
  await clock.advance(MINUTE);
  expect(seen.forks).toEqual([
    "Cache keep-alive. Reply with the single word: ok",
  ]);
  expect(eventsOf(files, "keepalive")).toEqual([
    expect.objectContaining({ ping: 1, context: 200_010 }),
  ]);
  await clock.advance(55 * MINUTE);
  expect(seen.forks.length).toBe(2);
});

test("no ping for a session that waits only for the user", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
  });
  await $.session.start(START);
  await turnThatEnds($, STOP);
  await clock.advance(2 * HOUR);
  expect(seen.forks).toEqual([]);
});

test("a small context is left to expire", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 5_000,
  });
  await $.session.start(START);
  await turnThatEnds($);
  await clock.advance(2 * HOUR);
  expect(seen.forks).toEqual([]);
});

// A quarter of a rewrite buys five pings of a one-hour cache, which keeps the
// simulated wait short.
test(
  "pings stop once their reads would cost the budget's share of a rewrite",
  { options: { keepaliveBudget: 0.25 } },
  async ($, on) => {
    const { seen, clock } = world(on, {
      rateLimits: steady,
      promptTokens: 200_000,
    });
    await $.session.start(START);
    await turnThatEnds($);
    for (let hours = 0; hours < 7; hours++) await clock.advance(HOUR);
    expect(seen.forks.length).toBe(5);
  },
);

test("a new turn ends the wait and starts a new ping budget", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
  });
  await $.session.start(START);
  await turnThatEnds($);
  await clock.advance(30 * MINUTE);
  await turnThatEnds($);
  await clock.advance(54 * MINUTE);
  expect(seen.forks).toEqual([]);
  await clock.advance(MINUTE);
  expect(seen.forks.length).toBe(1);
});

test("after a compaction nothing is pinged until a request caches the new context", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
  });
  await $.session.start(START);
  await turnThatEnds($);
  await $.session.compact({
    trigger: "manual",
    messages: [{ role: "user", text: "hello", toolUses: [] }],
  } as never);
  await clock.advance(2 * HOUR);
  expect(seen.forks).toEqual([]);
});

test("after an account switch that runway records, nothing is pinged, because the new account holds no cache", async ($, on) => {
  const { seen, clock, files } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
  });
  await $.session.start(START);
  await turnThatEnds($);
  await clock.advance(10 * MINUTE);
  files.set(LAST_SWITCH, {
    text: JSON.stringify({ switchedAt: clock.now(), sessionId: "other" }),
    mtimeMs: clock.now(),
  });
  await clock.advance(HOUR);
  await clock.advance(HOUR);
  expect(seen.forks).toEqual([]);
});

test("a switch before the last request leaves its cache warm", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
    files: {
      [LAST_SWITCH]: { text: JSON.stringify({ switchedAt: NOW - MINUTE }) },
    },
  });
  await $.session.start(START);
  await turnThatEnds($);
  await clock.advance(55 * MINUTE);
  expect(seen.forks.length).toBe(1);
});

test("a session in another profile keeps its cache through a switch", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
    env: { CLAUDE_CONFIG_DIR: "/tmp/prof" },
    files: {
      [LAST_SWITCH]: {
        text: JSON.stringify({ switchedAt: NOW + 30 * MINUTE }),
      },
    },
  });
  await $.session.start(START);
  await turnThatEnds($);
  await clock.advance(55 * MINUTE);
  expect(seen.forks.length).toBe(1);
});

test("a usage limit that stops the main turn pauses keep-alive until the next main turn", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
  });
  await $.session.start(START);
  await turnThatEnds($);
  await $.classic.StopFailure({ error: "rate_limit" } as never);
  await clock.advance(2 * HOUR);
  expect(seen.forks).toEqual([]);
  await turnThatEnds($);
  await clock.advance(55 * MINUTE);
  expect(seen.forks.length).toBe(1);
});

test("a main turn that ends in an error while a window shows used up pauses keep-alive", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: [
      {
        kind: "five_hour",
        percentUsed: 100,
        resetsAt: new Date(NOW + 3 * HOUR).toISOString(),
      },
    ],
    promptTokens: 200_000,
  });
  await $.session.start(START);
  await turnThatEnds($);
  await $.turn.complete({
    reason: "error",
    answer: "",
    durationMs: 1,
    turnId: "t",
    isAborted: false,
  } as never);
  await clock.advance(2 * HOUR);
  expect(seen.forks).toEqual([]);
});

test("a subagent's limit does not pause keep-alive", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
  });
  await $.session.start(START);
  await turnThatEnds($);
  await $.classic.StopFailure({
    error: "rate_limit",
    agent_id: "a1",
  } as never);
  await clock.advance(55 * MINUTE);
  expect(seen.forks.length).toBe(1);
});

test(
  "cacheTtlMinutes 0 turns keep-alive off",
  { options: { cacheTtlMinutes: 0 } },
  async ($, on) => {
    const { seen, clock } = world(on, {
      rateLimits: steady,
      promptTokens: 200_000,
    });
    await $.session.start(START);
    await turnThatEnds($);
    await clock.advance(2 * HOUR);
    expect(seen.forks).toEqual([]);
  },
);

test("a five-minute cache, set by Claude Code's variable, is pinged every four minutes", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
    env: { FORCE_PROMPT_CACHING_5M: "1" },
  });
  await $.session.start(START);
  await turnThatEnds($);
  await clock.advance(4 * MINUTE);
  expect(seen.forks.length).toBe(1);
  await clock.advance(4 * MINUTE);
  expect(seen.forks.length).toBe(2);
});

test("caching turned off in Claude Code keeps nothing warm", async ($, on) => {
  const { seen, clock } = world(on, {
    rateLimits: steady,
    promptTokens: 200_000,
    env: { DISABLE_PROMPT_CACHING: "1" },
  });
  await $.session.start(START);
  await turnThatEnds($);
  await clock.advance(2 * HOUR);
  expect(seen.forks).toEqual([]);
});
