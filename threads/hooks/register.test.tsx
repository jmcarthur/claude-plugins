import type { On } from "claude-code";
import { expect, mock, test, type TestBody } from "claude-code/testing";

import {
  changeThread,
  emptyBook,
  markRead,
  noteCompaction,
  recordReply,
  startTurn,
  type Book,
  NARRATION_RULE,
  REPLY_TEXT,
  type StopKind,
  TURN_MESSAGES,
} from "./model";
import { INTERRUPTED_NOTE, ago, scrollFor } from "./register";

type Dollar = Parameters<TestBody>[0];

const NOW = 1_800_000_000_000;
const ID = "session-1";

function world(on: On) {
  const clock = mock.clock(on, { now: NOW });
  const store = new Map<string, unknown>();
  const seen = {
    prompts: [] as string[],
    opened: [] as string[],
    focusAsked: [] as string[],
    toasts: [] as string[],
    model: "claude-opus-9-1",
    // While set, the store refuses a write that would take it past this many characters of JSON.
    storeLimit: undefined as number | undefined,
    // The session's id: a /clear goes on under a new one.
    sessionId: ID,
    // What the prompt box holds, and each text a fill put there.
    box: "",
    filled: [] as string[],
    // The origin of each prompt submitted, and the context the hooks attached to it.
    origins: [] as unknown[],
    // Each prompt's wait: false lets it join the running turn.
    waits: [] as (boolean | undefined)[],
    contexts: [] as (readonly string[] | undefined)[],
    // While set, a prompt a plugin sends as the person's waits for it, as one sent over a running turn does.
    hold: undefined as Promise<void> | undefined,
    // Each prompt a plugin began to submit, whether or not it has entered.
    begun: [] as string[],
    // While set, a Stop stands, as after the person interrupts a turn: Claude Code drops every prompt a
    // plugin submits, resolving with this reason rather than rejecting.
    stopped: undefined as string | undefined,
  };
  on("prompt.fill", async ($, e) => {
    seen.filled.push(e.text);
    seen.box = e.mode === "append" ? seen.box + e.text : e.text;
    return { isFilled: true } as never;
  });
  on(
    "prompt.read",
    async () =>
      ({ value: { text: seen.box, cursor: seen.box.length } }) as never,
  );
  on("store.get", async ($, e) => ({ value: store.get(e.key) }) as never);
  on("store.set", async ($, e) => {
    if (
      seen.storeLimit !== undefined &&
      JSON.stringify({ ...Object.fromEntries(store), [e.key]: e.value })
        .length > seen.storeLimit
    )
      throw new Error("The store would be over 4 MiB.");
    store.set(e.key, e.value);
    return { value: undefined } as never;
  });
  on("store.delete", async ($, e) => {
    store.delete(e.key);
    return { value: undefined } as never;
  });
  on("session.start", async ($, e) => ({ cwd: e.cwd }));
  on("session.id", async () => ({ value: seen.sessionId }));
  // The model the session runs, which a test may change.
  on("session.model", async () => ({ value: seen.model }) as never);
  on("tool.register", async ($, e) => ({ value: { tool: e.name } }) as never);
  on(
    "command.register",
    async ($, e) => ({ value: { command: e.name } }) as never,
  );
  on("ui.open", async ($, e) => {
    seen.opened.push(e.id);
    if (e.focus === true) seen.focusAsked.push(e.id);
    return { value: { isPlaced: true } } as never;
  });
  on("prompt.submit", async ($, e) => {
    if (e.origin?.kind === "plugin") seen.begun.push(e.text);
    if (e.origin?.kind === "plugin") await seen.hold;
    if (e.origin?.kind === "plugin" && seen.stopped !== undefined)
      return { drop: seen.stopped };
    seen.prompts.push(e.text);
    seen.waits.push(e.wait);
    seen.origins.push(e.origin);
    seen.contexts.push(e.context);
    return { text: e.text, context: e.context };
  });
  on("ui.toast", async ($, e) => {
    seen.toasts.push(e.text);
    return { value: undefined } as never;
  });
  on("classic.Stop", async () => ({}));
  on("classic.StopFailure", async () => ({}) as never);
  on("tool.call", async () => ({ result: "ran" }) as never);
  return { store, seen, clock };
}

const start = ($: Dollar) =>
  $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });

const prompt = async ($: Dollar, text: string, uuid: string) => {
  const entered = await $.prompt.submit({
    text,
    origin: { kind: "composer" },
  } as never);
  await $.session.append({
    message: { type: "user", role: "user", content: [{ type: "text", text }] },
    door: "prompt",
    origin: { kind: "composer" },
    uuid,
  } as never);
  return entered;
};

const reply = ($: Dollar, text: string, uuid: string) =>
  $.session.append({
    message: {
      type: "assistant",
      role: "assistant",
      content: [{ type: "text", text }],
    },
    door: "response",
    origin: { kind: "model", model: "claude-opus-5-5" },
    uuid,
  } as never);

// The band with room for the whole list.
const LIST = {
  plugin: "threads",
  component: "AbovePrompt",
  requestId: "band",
  surface: "terminal",
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 44,
    bodyColumns: 50,
    scroll: { offset: 0, bodyRows: 44 },
    view: {},
  },
} as const;

// Each rule the turn-end check enforces is stated in the instructions, so Claude meets it before a refusal:
// the sentence of the section that states each kind's rule. A new kind fails to compile until it has one.
const RULE_STATED: Record<StopKind, string> = {
  untagged: "Text before a turn's first tag line belongs to no thread",
  untitled: "a short kebab-case id and a title",
  replied:
    "When the user answers a question, or the work makes it moot, settle it at once",
  unasked: "Only open questions show as waiting on the user",
  unfiled: "A message with neither is in no thread until you file it",
  unblocked:
    "A turn cannot end while an open thread is neither blocked nor waiting on a question to the user",
  unwatched:
    "A turn cannot end while background work runs with no open thread blocked on it",
};

test("the instructions state the rule of every check of a turn's end, and the terms the refusals use", async ($, on) => {
  on("prompt.compose", async () => ({ sections: [] }));
  const [section] = (
    await $.prompt.compose({
      model: "claude-opus-5-5",
      promptModel: "claude-opus-5-5",
      surfaces: [],
      tools: [],
      outputStyle: null,
      traits: [],
    } as never)
  ).sections;
  for (const rule of Object.values(RULE_STATED))
    expect(section.text).toContain(rule);
  expect(section.text).toContain(REPLY_TEXT);
  expect(section.text).toContain(NARRATION_RULE);
  expect(section.text).toContain(TURN_MESSAGES);
});

test("the system prompt asks for a tag on every reply and threads instead of AskUserQuestion", async ($, on) => {
  on("prompt.compose", async () => ({ sections: [] }));
  const composed = (traits: string[]) =>
    $.prompt.compose({
      model: "claude-opus-5-5",
      promptModel: "claude-opus-5-5",
      surfaces: [],
      tools: [],
      outputStyle: null,
      traits,
    } as never);
  const [section] = (await composed([])).sections;
  expect(section.text).toContain("Tag every reply.");
  expect(section.text).toContain(
    "each draws as a link that filters the conversation to it",
  );
  // The rule that a wait on the user is a question is stated once, and allows a status that waits.
  expect(
    section.text.split("Only open questions show as waiting"),
  ).toHaveLength(2);
  expect(section.text).toContain(
    'may say it waits on something other than the user ("Awaiting the build")',
  );
  expect(section.text).not.toContain("Ask before you say it waits");
  expect(section.text).toContain("never with AskUserQuestion");
  expect(section.text).toContain("without being asked");
  expect(section.text).toContain("ask them as a checklist of to-dos");
  expect(section.text).toContain("ask again at once with the remaining to-dos");
  expect((await composed(["bare"])).sections).toEqual([]);
});

test("the system prompt says in a section of its own how to show each kind of diff", async ($, on) => {
  on("prompt.compose", async () => ({ sections: [] }));
  const { sections } = await $.prompt.compose({
    model: "claude-opus-5-5",
    promptModel: "claude-opus-5-5",
    surfaces: [],
    tools: [],
    outputStyle: null,
    traits: [],
  } as never);
  const diffs = sections.find((s) => s.text.startsWith("# Showing diffs"));
  expect(diffs?.text).toContain(
    "```diff-files block holding one `old: <path>`",
  );
  expect(diffs?.text).toContain(
    "paste its output unchanged in a ```diff block",
  );
  expect(diffs?.text).toContain("write a ```diff block yourself");
  expect(sections[0].text).not.toContain("diff-files");
});

test("the session names the plugin version it loaded in the store, and a session whose start could not name it does with its first turn", async ($, on) => {
  const { store, seen } = world(on);
  const read: string[] = [];
  on("fs.read", async ($, e) => {
    read.push(e.path);
    if (!e.path.endsWith("/.claude-plugin/plugin.json"))
      throw new Error("no such file");
    return { value: '{"name": "threads", "version": "1.4.0"}' } as never;
  });
  on("session.end", async () => ({ sessionId: ID }) as never);
  on("turn.start", async ($, e) => e as never);
  await start($);
  for (let i = 0; i < 50 && !store.has(`version:${ID}`); i++) await wait(10);
  expect(store.get(`version:${ID}`)).toBe("1.4.0");
  // And that these hooks run a reload the page asks for.
  expect(store.get(`reloads:${ID}`)).toBe(true);
  // The commands setting is off unless the user turns it on: the page may run no command here.
  expect(store.get(`commands:${ID}`)).toBe(false);
  await $.session.end({ reason: "clear" } as never);
  seen.sessionId = "session-2";
  await $.turn.start({ turnId: "turn-1" } as never);
  expect(store.get("version:session-2")).toBe("1.4.0");
  // The manifest is read once: a later write on disk is not the code this module runs.
  expect(read.filter((p) => p.endsWith("plugin.json"))).toHaveLength(1);
});

test("the session a process goes on under after /clear is noted at once, and the page's messages reach it", async ($, on) => {
  const { store, seen, clock } = world(on);
  on("fs.read", async ($, e) => {
    if (!e.path.endsWith("/.claude-plugin/plugin.json"))
      throw new Error("no such file");
    return { value: '{"name": "threads", "version": "1.4.0"}' } as never;
  });
  on("session.end", async () => ({ sessionId: ID }) as never);
  on("classic.SessionStart", async () => ({}) as never);
  const followed: string[] = [];
  on("process.spawn", async function* ($, e) {
    followed.push(e.argv.at(-1)!);
    for (;;) await wait(1000);
  });
  const sessionStart = (source: string) =>
    $.classic.SessionStart({ source, session_id: seen.sessionId } as never);
  // A process that starts fires SessionStart first, which begins nothing by itself.
  await sessionStart("startup");
  await wait(30);
  expect(followed).toEqual([]);
  await start($);
  for (let i = 0; i < 50 && followed.length < 1; i++) await wait(10);
  // Nor does the one after a compaction, which ends no session.
  await sessionStart("compact");
  await wait(30);
  expect(followed).toEqual([ID]);
  await $.session.end({ reason: "clear" } as never);
  seen.sessionId = "session-2";
  await sessionStart("clear");
  for (let i = 0; i < 50 && !store.has("models:session-2"); i++) await wait(10);
  expect(store.get("version:session-2")).toBe("1.4.0");
  expect(store.get("model:session-2")).toBeDefined();
  expect(Object.keys(store.get("sessions") as object)).toContain("session-2");
  expect(followed).toEqual([ID, "session-2"]);
  // A /resume in the session fires its SessionStart while the engine still names the session before.
  await $.session.end({ reason: "resume" } as never);
  await $.classic.SessionStart({
    source: "resume",
    session_id: "session-3",
  } as never);
  await clock.advance(100);
  expect(followed).toEqual([ID, "session-2"]);
  seen.sessionId = "session-3";
  await clock.advance(100);
  for (let i = 0; i < 50 && followed.length < 3; i++) await wait(10);
  expect(followed).toEqual([ID, "session-2", "session-3"]);
  // The page of the session before finds the one its process went on under.
  expect(store.get(`next:${ID}`)).toBe("session-2");
  expect(store.get("next:session-2")).toBe("session-3");
  expect(store.get("version:session-3")).toBe("1.4.0");
});

test("the session names the versions of the plugins its marketplace folder holds, and names them again after /reload-plugins", async ($, on) => {
  const { store } = world(on);
  const versions: Record<string, string> = { tidy: "0.5.0", runway: "2.1.0" };
  on("fs.read", async ($, e) => {
    if (e.path.endsWith("/.claude-plugin/marketplace.json"))
      return {
        value: JSON.stringify({
          plugins: [
            { name: "threads", source: "./threads" },
            { name: "tidy", source: "./tidy" },
            { name: "runway", source: "./runway" },
            { name: "outside", source: "../outside" },
            { name: "remote", source: { source: "github", repo: "a/b" } },
          ],
        }),
      } as never;
    const sibling = /\/(\w+)\/\.claude-plugin\/plugin\.json$/.exec(e.path);
    if (sibling && sibling[1] in versions)
      return {
        value: JSON.stringify({
          name: sibling[1],
          version: versions[sibling[1]],
        }),
      } as never;
    if (e.path.endsWith("/.claude-plugin/plugin.json"))
      return { value: '{"name": "threads", "version": "1.4.0"}' } as never;
    throw new Error("no such file");
  });
  on("command.run", async () => ({ text: "" }) as never);
  await start($);
  for (let i = 0; i < 50 && !store.has(`plugins:${ID}`); i++) await wait(10);
  expect(store.get(`plugins:${ID}`)).toEqual({
    threads: "1.4.0",
    tidy: "0.5.0",
    runway: "2.1.0",
  });
  versions.tidy = "0.6.0";
  await $.command.run({ command: "reload-plugins", args: "" } as never);
  expect(store.get(`plugins:${ID}`)).toEqual({
    threads: "1.4.0",
    tidy: "0.6.0",
    runway: "2.1.0",
  });
});

test("a plugin with no marketplace.json beside it names its own version alone", async ($, on) => {
  const { store } = world(on);
  on("fs.read", async ($, e) => {
    if (e.path.endsWith("/.claude-plugin/marketplace.json"))
      throw new Error("no such file");
    return { value: '{"name": "threads", "version": "1.4.0"}' } as never;
  });
  await start($);
  for (let i = 0; i < 50 && !store.has(`plugins:${ID}`); i++) await wait(10);
  expect(store.get(`plugins:${ID}`)).toEqual({ threads: "1.4.0" });
});

test("the session's shared folder is made at its start, named in a section of the system prompt, and a link into it opens the file from the terminal", async ($, on) => {
  world(on);
  on("prompt.compose", async () => ({ sections: [] }));
  const made: string[][] = [];
  on("process.run", async ($, e) => {
    made.push([...e.argv]);
    return {
      value: {
        exitCode: 0,
        stdout: e.argv.includes("shared")
          ? "/home/u/.claude/threads/shared/s1\n"
          : "",
        stderr: "",
      },
    } as never;
  });
  await start($);
  expect(
    made.filter((a) => a.includes("shared")).map((a) => a.slice(-2)),
  ).toEqual([["shared", ID]]);
  const { sections } = await $.prompt.compose({
    model: "claude-opus-5-5",
    promptModel: "claude-opus-5-5",
    surfaces: [],
    tools: [],
    outputStyle: null,
    traits: [],
  } as never);
  const shared = sections.find((s) => s.text.startsWith("# Sharing files"));
  expect(shared?.text).toContain("`/home/u/.claude/threads/shared/s1/`");
  expect(shared?.text).toContain("[the report](shared:report/)");
  // Made once for the session, however often it is asked.
  expect(made.filter((a) => a.includes("shared"))).toHaveLength(1);
  const row = await $.ui.mount({
    plugin: "threads",
    component: "AssistantMessage",
    requestId: "r1",
    surface: "terminal",
    props: {
      text: "See [the totals](shared:report/totals.md).",
      isFirstOfReply: true,
    },
  } as never);
  expect((await row.find({ key: "tags" }))?.text).toBe(
    "See [the totals](file:///home/u/.claude/threads/shared/s1/report/totals.md).",
  );
  await row.unmount();
});

test("a person's prompt brings each section that changed since the session's system prompt was rendered, once", async ($, on) => {
  const { store } = world(on);
  on("prompt.compose", async () => ({ sections: [] }));
  on("session.compact", async () => ({
    messages: [{ role: "user", text: "Summary of the session.", toolUses: [] }],
  }));
  await start($);
  // The sections a prompt brought, from the context that entered beside it.
  const sent = async (text: string, uuid: string) =>
    ((await prompt($, text, uuid)).context ?? []).filter((c) =>
      c.startsWith("[threads] The threads plugin's instructions changed"),
    );
  const key = `sections:${ID}`;
  // The process's first start comes with a prompt rendered with these sections: nothing to bring.
  expect(await sent("hello", "p1")).toEqual([]);
  const record = store.get(key) as Record<string, string>;
  const ids = Object.keys(record);
  expect(ids).toHaveLength(3);
  expect(JSON.stringify(record).length).toBeLessThan(200);
  const older = { ...record, [ids[1]]: "0:0" };
  // A render before the diffs section changed: the next prompt brings that section alone.
  store.set(key, older);
  const one = await sent("next", "p2");
  expect(one).toHaveLength(1);
  expect(one[0]).toContain('replaces its "Showing diffs" section');
  expect(one[0]).toContain("```diff-files block holding one `old: <path>`");
  expect(await sent("and on", "p3")).toEqual([]);
  // A start in the same process, as after a reload, and a compose call, as when the tools change,
  // render nothing that is sent: the record stays.
  store.set(key, older);
  await start($);
  await $.prompt.compose({
    model: "claude-opus-5-5",
    promptModel: "claude-opus-5-5",
    surfaces: [],
    tools: [],
    outputStyle: null,
    traits: [],
  } as never);
  expect(store.get(key)).toEqual(older);
  // A compaction renders the prompt again.
  await $.session.compact({
    trigger: "manual",
    messages: [{ role: "user", text: "[[main]] hello", toolUses: [] }],
  } as never);
  expect(store.get(key)).toEqual(record);
  expect(await sent("compacted", "p4")).toEqual([]);
  // With none recorded, a prompt brings every section, once.
  store.delete(key);
  const every = await sent("hello again", "p5");
  expect(every).toHaveLength(3);
  expect(every[0]).toContain('replaces its "Threads" section');
  expect(every[1]).toContain('replaces its "Showing diffs" section');
  expect(every[2]).toContain(
    'replaces its "Diagrams, charts and math" section',
  );
  expect(await sent("again", "p6")).toEqual([]);
});

test(
  "with the commands setting on, the store lets the server run the page's commands, and the system prompt says how",
  { options: { commands: true } },
  async ($, on) => {
    const { store } = world(on);
    on("fs.read", async ($, e) => {
      if (!e.path.endsWith("/.claude-plugin/plugin.json"))
        throw new Error("no such file");
      return { value: '{"name": "threads", "version": "1.4.0"}' } as never;
    });
    on("prompt.compose", async () => ({ sections: [] }));
    await start($);
    for (let i = 0; i < 50 && !store.has(`commands:${ID}`); i++) await wait(10);
    expect(store.get(`commands:${ID}`)).toBe(true);
    await prompt($, "hello", "p1");
    expect(Object.keys(store.get(`sections:${ID}`) as object)).toContain(
      "threads:commands",
    );
  },
);

test("AskUserQuestion is refused in the main session and left alone in a subagent", async ($, on) => {
  world(on);
  await start($);
  const main = await $.tool.call({
    tool: "AskUserQuestion",
    questions: [],
  } as never);
  expect(JSON.stringify(main)).toContain("mcp__threads__ask");
  const sub = await $.tool.call({
    tool: "AskUserQuestion",
    questions: [],
    agentId: "a1",
  } as never);
  expect(JSON.stringify(sub)).not.toContain("mcp__threads__ask");
});

test("recall gives a digest written by a model call of the plugin's from the thread's own history, or its entries as written", async ($, on) => {
  world(on);
  const asked: { model?: string; prompt: string; system: string }[] = [];
  on("model.complete", async ($, e) => {
    asked.push({
      model: e.model,
      prompt: String(e.prompt),
      system: String(e.system),
    });
    return {
      value: {
        isAnswered: true,
        text: "It plans the parser. [01-01 00:00] The user wants it short.",
        usage: {},
        model: "claude-sonnet-x",
      },
    } as never;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Parser plan",
    summary: "Plan the parser rewrite.",
    status: "Writing the plan.",
  } as never);
  const digest = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__recall",
      thread: "plan",
      question: "How short?",
    } as never),
  );
  expect(digest).toContain("Digest of [[plan]]");
  expect(digest).toContain("The user wants it short.");
  expect(asked[0].model).toBe("sonnet");
  expect(asked[0].prompt).toContain("Question: How short?");
  await $.tool.call({
    tool: "mcp__threads__recall",
    thread: "plan",
    model: "haiku",
  } as never);
  expect(asked[1].model).toBe("haiku");
  expect(asked[0].system).toContain("At most 600 words.");
  await $.tool.call({
    tool: "mcp__threads__recall",
    thread: "plan",
    words: 99_999,
  } as never);
  expect(asked[2].system).toContain("At most 2000 words.");
  expect(asked[0].prompt).toContain(
    "[[plan]] Parser plan (open: Writing the plan.)",
  );
  const verbatim = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__recall",
      thread: "plan",
      verbatim: true,
    } as never),
  );
  expect(verbatim).toContain("Summary: Plan the parser rewrite.");
  expect(verbatim).toContain("That is its whole history.");
  expect(asked).toHaveLength(3);
  const none = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__recall",
      thread: "nope",
    } as never),
  );
  expect(none).toContain("No thread [[nope]]");
});

test("a message from another session is kept for Claude to file, says so in its context, and once filed shows in recall as not the user's", async ($, on) => {
  const { seen } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "notes",
    title: "Option notes",
    status: "Building notes.",
  } as never);
  const body =
    "They did not approve the override idea. Please don't build that one.";
  // As Claude Code 2.1.346 writes it: framed, marked isMeta, with the body and sender in its origin.
  const text = `Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/peer.sock" from-name="docs-site">\n${body}\n</cross-session-message>`;
  const origin = {
    kind: "peer",
    from: "uds:/tmp/peer.sock",
    name: "docs-site",
    body,
  };
  await $.prompt.submit({ text, isMeta: true, origin } as never);
  await $.session.append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text }],
      isMeta: true,
    },
    door: "prompt",
    origin,
    uuid: "peer-1",
  } as never);
  expect(seen.contexts.flat().join("\n")).toContain(
    "This message came from another Claude session, not from the user.",
  );
  const filed = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__file",
      threads: ["notes"],
      quote: "did not approve the override idea",
    } as never),
  );
  expect(filed).toContain(
    "Filed the message from another Claude session under [[notes]]",
  );
  const recalled = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__recall",
      thread: "notes",
      verbatim: true,
    } as never),
  );
  expect(recalled).toContain(
    "From another Claude session (not the user's own words):",
  );
  expect(recalled).toContain("They did not approve the override idea.");
});

// A subagent's report as Claude Code 2.1.346 delivers it: another session's message whose origin names the
// subagent's task, with Claude Code's notice before the report and each of its lines indented.
const handBack = (agent: string, report: string) => {
  const body = `[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:\n${report
    .split("\n")
    .map((l) => `  ${l}`)
    .join("\n")}`;
  return {
    body,
    // The origin a hook gets: the transcript row's also names senderTaskId, which hooks do not see.
    origin: { kind: "peer", from: agent, body },
    framed: `Another Claude session sent a message:\n<agent-message from="${agent}">\n${body}\n</agent-message>`,
  };
};

test("a subagent's report between turns starts a turn, is kept without its frame, and files by quote as the subagent's", async ($, on) => {
  on(
    "tool.call",
    { tool: "Agent" },
    async () =>
      ({
        result: {
          status: "async_launched",
          agentId: "a1b2c3",
          description: "Probe the lexer",
          prompt: "",
          outputFile: "",
        },
      }) as never,
  );
  world(on);
  await start($);
  await $.tool.call({
    tool: "Agent",
    description: "Probe the lexer",
    prompt: "Probe it.",
    run_in_background: true,
  } as never);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "lexer",
    title: "Lexer",
    status: "Waiting on the probe.",
  } as never);
  const r = handBack(
    "a1b2c3",
    "The lexer drops a tab after a quote.\nFix it in the scanner.",
  );
  await $.prompt.submit({
    text: r.framed,
    isMeta: true,
    origin: r.origin,
  } as never);
  await $.session.append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: r.framed }],
      isMeta: true,
    },
    door: "prompt",
    origin: r.origin,
    uuid: "hb-1",
  } as never);
  const filed = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__file",
      threads: ["lexer"],
      quote: "drops a tab after a quote. Fix it in the scanner",
    } as never),
  );
  expect(filed).toContain(
    'Filed the message from the subagent \\"Probe the lexer\\" under [[lexer]]',
  );
  const recalled = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__recall",
      thread: "lexer",
      verbatim: true,
    } as never),
  );
  expect(recalled).toContain(
    'From the subagent \\"Probe the lexer\\" (not the user\'s own words):',
  );
  expect(recalled).toContain(
    "The lexer drops a tab after a quote.\\nFix it in the scanner.",
  );
  expect(recalled).not.toContain("Subagent hand-back");
});

test("messages from elsewhere that join a running turn are kept for filing, not taken for the user's", async ($, on) => {
  const { store } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "lexer",
    title: "Lexer",
    status: "Building it.",
  } as never);
  const r = handBack("d4e5f6", "Tabs are fine; spaces are not.");
  await $.session.append({
    message: {
      type: "attachment",
      name: "queued_command",
      content: [
        {
          type: "text",
          text: `<system-reminder>\nAnother Claude session sent a message while you were working:\n<agent-message from="d4e5f6">\n${r.body}\n</agent-message>\n</system-reminder>`,
        },
      ],
      isMeta: true,
    },
    door: "attachment",
    origin: r.origin,
    uuid: "hb-2",
  } as never);
  const peer = "Please keep the old lexer around for a week.";
  await $.session.append({
    message: {
      type: "attachment",
      name: "queued_command",
      content: [
        {
          type: "text",
          text: `<system-reminder>\nAnother Claude session sent a message while you were working:\n<cross-session-message from="uds:/tmp/p.sock" from-name="docs-site">\n${peer}\n</cross-session-message>\n</system-reminder>`,
        },
      ],
    },
    door: "attachment",
    origin: { kind: "peer", from: "uds:/tmp/p.sock", name: "docs-site" },
    uuid: "pm-2",
  } as never);
  for (const [quote, from] of [
    ["spaces are not", "a subagent"],
    ["old lexer around for a week", "another Claude session"],
  ])
    expect(
      JSON.stringify(
        await $.tool.call({
          tool: "mcp__threads__file",
          threads: ["lexer"],
          quote,
        } as never),
      ),
    ).toContain(`Filed the message from ${from} under [[lexer]]`);
  await $.classic.Stop({ stop_hook_active: true } as never);
  const kept = store.get(`book:${ID}`) as { unfiled?: unknown[] };
  expect(kept.unfiled ?? []).toEqual([]);
});

test("a quote that matches nothing says how many messages from elsewhere were searched", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "lexer",
    title: "Lexer",
    status: "Building it.",
  } as never);
  const said = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__file",
      threads: ["lexer"],
      quote: "words nobody wrote",
    } as never),
  );
  expect(said).toContain(
    "nor any of the 0 messages from other sessions and subagents kept for filing",
  );
});

test("a digest the model call could not write says to recall verbatim", async ($, on) => {
  world(on);
  on(
    "model.complete",
    async () =>
      ({
        value: { isAnswered: false, reason: "api-error", usage: {} },
      }) as never,
  );
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Parser plan",
    status: "Writing the plan.",
  } as never);
  const out = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__recall",
      thread: "plan",
    } as never),
  );
  expect(out).toContain("could not be written (api-error)");
  expect(out).toContain("verbatim: true");
});

test("AskUserQuestion is listed behind ToolSearch, its description saying to use mcp__threads__ask", async ($, on) => {
  world(on);
  on("tool.describe", async ($, e) => ({ description: e.description }));
  await start($);
  const out = await $.tool.describe({
    tool: "AskUserQuestion",
    description: "Ask the user questions.",
  } as never);
  expect(out.description).toContain("mcp__threads__ask");
  expect(out.isDeferred).toBe(true);
});

test("each prompt carries the open threads and questions for the model", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Approve the plan",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "plan",
    question: "Approve?",
  } as never);
  const entered = await prompt($, "[[plan]] yes", "u1");
  const context = (entered as { context?: readonly string[] }).context ?? [];
  expect(context.join("\n")).toContain("- q1 in [[plan]]: Approve?");
  expect(context.join("\n")).toContain(
    'The user filed the message that begins "[[plan]] yes" under [[plan]].',
  );
});

test("settle puts a question on hold, which frees its thread's status, and the turn's end is refused while the thread is unblocked", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "ci",
    title: "Flaky CI",
    status: "Bisecting the failures.",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "ci",
    question: "Quarantine the test?",
  } as never);
  const refused = await $.tool.call({
    tool: "mcp__threads__thread",
    id: "ci",
    status: "Reading the log.",
  } as never);
  expect(JSON.stringify(refused)).toContain("its status is theirs");
  const held = await $.tool.call({
    tool: "mcp__threads__settle",
    question: "q1",
    hold: "Until the bisect ends",
  } as never);
  expect(JSON.stringify(held)).toContain("q1 put on hold");
  const set = await $.tool.call({
    tool: "mcp__threads__thread",
    id: "ci",
    status: "Reading the log.",
  } as never);
  expect(JSON.stringify(set)).toContain("Updated [[ci]]");
  // A status of Claude's alone does not let the turn end: the thread is open and unblocked.
  await prompt($, "[[ci]] go on", "u1");
  await reply($, "[[ci]]\nFour commits left.", "r1");
  const stop = await $.classic.Stop({ stop_hook_active: false } as never);
  expect(stop.block).toContain("- [[ci]]: “Reading the log.”");
  expect(stop.block).toContain("(this is 1 of 3)");
  // Refused again with stop_hook_active set, until three ends in a row with no tool call between them.
  expect(
    (await $.classic.Stop({ stop_hook_active: true } as never)).block,
  ).toContain("(this is 2 of 3)");
  expect(
    (await $.classic.Stop({ stop_hook_active: true } as never)).block,
  ).toBeUndefined();
  // The next turn starts the count again, and a tool call clears it.
  await prompt($, "[[ci]] and now?", "u2");
  expect(
    (await $.classic.Stop({ stop_hook_active: false } as never)).block,
  ).toContain("(this is 1 of 3)");
  expect(
    (await $.classic.Stop({ stop_hook_active: true } as never)).block,
  ).toContain("(this is 2 of 3)");
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "ci",
    status: "Reading the log.",
  } as never);
  expect(
    (await $.classic.Stop({ stop_hook_active: true } as never)).block,
  ).toContain("(this is 1 of 3)");
  // Waiting on the user again, it lets the turn end.
  const asked = await $.tool.call({
    tool: "mcp__threads__ask",
    revise: "q1",
    thread: "ci",
    question: "Quarantine the test?",
    changed: "Asks again now that the bisect ended.",
  } as never);
  expect(JSON.stringify(asked)).toContain("q1");
  expect(
    (await $.classic.Stop({ stop_hook_active: true } as never)).block,
  ).toBeUndefined();
});

test("the turn's end is held for an untagged reply until it is filed", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
    status: "Planning.",
  } as never);
  await prompt($, "[[plan]] hi", "u1");
  await reply($, "Untagged words.", "r1");
  const held = await $.classic.Stop({ stop_hook_active: false } as never);
  expect(held.block).toContain("mcp__threads__file");
  expect(
    (await $.classic.Stop({ stop_hook_active: true } as never)).block,
  ).toContain("mcp__threads__file");
  const filed = await $.tool.call({
    tool: "mcp__threads__file",
    threads: ["plan"],
  } as never);
  expect(JSON.stringify(filed)).toContain("Filed under [[plan]]");
  const after = await $.classic.Stop({ stop_hook_active: true } as never);
  expect(after.block).not.toContain("tag line, so no thread holds");
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    close: "Planned.",
  } as never);
  expect(
    (await $.classic.Stop({ stop_hook_active: true } as never)).block,
  ).toBeUndefined();
});

test("a tool error reaches the model as a refusal", async ($, on) => {
  world(on);
  await start($);
  const out = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "nope",
    question: "?",
  } as never);
  expect(JSON.stringify(out)).toContain("No thread [[nope]]");
});

test("the band lists every thread, and folded, one line names those waiting on the user", async ($, on) => {
  world(on);
  await start($);
  const band = await $.ui.mount(LIST);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "plan",
    question: "Approve?",
  } as never);
  // The ? column counts them.
  expect((await band.find({ type: "Button", key: "t:plan" }))?.text).toMatch(
    /^1 /,
  );
  expect(
    await band.find({ type: "Text", text: /1 waiting on you/ }),
  ).toBeDefined();
  // Folded, one line with the ids alone; the toggle brings the list back.
  await band.press({ key: "band:fold" });
  expect(
    await band.find({ type: "Text", text: /Waiting on you/ }),
  ).toBeDefined();
  expect(await band.find({ type: "Button", key: "band:plan" })).toBeDefined();
  expect(await band.find({ type: "Button", key: "t:plan" })).toBeUndefined();
  await band.press({ key: "band:fold" });
  expect(await band.find({ type: "Button", key: "t:plan" })).toBeDefined();
  await band.unmount();
});

test("the book is kept in the store under the session at each turn's end, a few seconds after a change, and at the session's end", async ($, on) => {
  const { store, clock } = world(on);
  on("session.end", async () => ({ sessionId: ID }) as never);
  await start($);
  const saved = () =>
    (
      store.get(`book:${ID}`) as { threads: { id: string }[] } | undefined
    )?.threads.map((t) => t.id);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  // Each change is not a write of its own: the store holds one file for every session's book.
  expect(saved()).toBeUndefined();
  await $.classic.Stop({ stop_hook_active: false } as never);
  expect(saved()).toEqual(["plan"]);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "lexer",
    title: "Lexer",
  } as never);
  expect(saved()).toEqual(["plan"]);
  await clock.advance(5_000);
  expect(saved()).toEqual(["plan", "lexer"]);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "docs",
    title: "Docs",
  } as never);
  await $.session.end({ reason: "exit" } as never);
  expect(saved()).toEqual(["plan", "lexer", "docs"]);
});

test("after /clear, the new session starts with no threads, and the store's index lists the new session", async ($, on) => {
  const { store, seen, clock } = world(on);
  on("session.end", async () => ({ sessionId: ID }) as never);
  // The engine gives the session after /clear the state's initial values, which the kit does not: here
  // the book reads as never written until the plugin writes it again.
  let isCleared = false;
  on(
    "state.get",
    { plugin: "threads", key: "book" } as never,
    async ($, e, next) =>
      isCleared
        ? ({ value: { value: undefined, version: 0 } } as never)
        : next(e),
  );
  on(
    "state.set",
    { plugin: "threads", key: "book" } as never,
    async ($, e, next) => {
      if (!isCleared) return next(e);
      isCleared = false;
      const { ifVersion: _, ...write } = e as never as Record<string, unknown>;
      return next(write as never);
    },
  );
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await $.session.end({ reason: "clear" } as never);
  isCleared = true;
  seen.sessionId = "session-2";
  const rows = async () => {
    const pane = await $.ui.mount(LIST);
    const lexer = (await pane.find({ type: "Button", key: "t:lexer" }))?.text;
    const plan = await pane.find({ type: "Button", key: "t:plan" });
    await pane.unmount();
    return { lexer: lexer?.trimEnd(), hasPlan: plan !== undefined };
  };
  expect(await rows()).toEqual({ lexer: undefined, hasPlan: false });
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "lexer",
    title: "Lexer",
  } as never);
  await clock.advance(2 * 60_000);
  expect((await rows()).lexer).toMatch(/ 2m$/);
  await $.classic.Stop({ stop_hook_active: false } as never);
  expect(Object.keys(store.get("sessions") as object)).toContain("session-2");
});

test("an age fits its 4 cells for any time, and an undated one draws nothing", () => {
  const now = 1_800_000_000_000;
  expect(ago(now, 0)).toBe("");
  const minute = 60_000;
  for (const back of [
    0,
    1,
    59.4,
    59.6,
    61,
    47.6 * 60,
    48 * 60,
    999.4 * 1440,
    999.6 * 1440,
    1e6 * 1440,
    now / minute - 1,
  ])
    expect(ago(now, now - back * minute).length).toBeLessThanOrEqual(4);
  expect([
    ago(now, now - 5 * minute),
    ago(now, now - 3 * 60 * minute),
    ago(now, now - 3 * 1440 * minute),
    ago(now, now - 2000 * 1440 * minute),
    ago(now, 1),
  ]).toEqual(["5m", "3h", "3d", "5y", "57y"]);
});

test("a resumed session in a new process gets its book back from the store", async ($, on) => {
  const { store } = world(on);
  store.set(`book:${ID}`, {
    threads: [
      {
        id: "main",
        title: "The session as a whole",
        summary: "",
        status: "open",
        createdAt: 0,
        updatedAt: 0,
        touchedTurn: 0,
        entries: [],
      },
      {
        id: "plan",
        title: "Approve the plan",
        summary: "Waiting.",
        status: "open",
        createdAt: 0,
        updatedAt: 0,
        touchedTurn: 0,
        entries: [],
      },
    ],
    questions: [],
    nextQuestion: 1,
    // Untagged text stored as strings, which the book reads as pieces.
    turn: { n: 2, active: [], touched: [], untagged: ["Old words."] },
  });
  await start($);
  const list = await $.ui.mount(LIST);
  expect((await list.find({ type: "Button", key: "t:plan" }))?.text).toContain(
    "Approve the plan",
  );
  await list.unmount();
  expect(
    (await $.classic.Stop({ stop_hook_active: false } as never)).block,
  ).toContain("- “Old words.”");
});

test("the transcript draws a reply's tag lines as links, and a summary's as markers", async ($, on) => {
  world(on);
  let drawn = "";
  on("ui.render", async ($, e) => {
    drawn = (e.props as { text?: string }).text ?? "";
    const { Text } = $.ui.resolve(e);
    return <Text>engine</Text>;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "lexer",
    title: "Lexer",
  } as never);
  const mount = (isSummary?: true) =>
    $.ui.mount({
      plugin: "threads",
      component: "AssistantMessage",
      requestId: "r1",
      surface: "terminal",
      props: {
        text: "[[plan]]\nThe plan, see [[lexer]].",
        isFirstOfReply: true,
        ...(isSummary ? { isSummary } : {}),
      },
    } as never);
  const row = await mount();
  // The bullet every terminal draws as text, never as an emoji.
  expect(await row.find({ type: "Text", text: "●" })).toBeDefined();
  expect((await row.find({ key: "tags" }))?.text).toBe(
    "[▸ plan](https://threads.invalid/0/plan)\nThe plan, see [\\[\\[lexer\\]\\]](https://threads.invalid/ref/lexer).",
  );
  await row.unmount();
  const summary = await mount(true);
  expect(drawn).toBe("`▸ plan`\nThe plan, see [[lexer]].");
  await summary.unmount();
});

// The band above the prompt, as the engine draws it.
const BAND = {
  plugin: "threads",
  component: "AbovePrompt",
  requestId: "band-2",
  surface: "terminal",
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 8,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 8 },
    view: {},
  },
} as const;

// What the band says the main view is filtered to, written as "[[plan]]" or "q1 in [[plan]]", or "all".
const showing = async (band: {
  find: (q: object) => Promise<{ text: string } | undefined>;
}) => {
  const text = (await band.find({ key: "band:filter" }))?.text;
  const m = text?.match(/^ (q\d+)  in ([\w-]+)|^ ([\w-]+) /);
  if (m === undefined || m === null) return "all";
  return m[1] !== undefined ? `${m[1]} in [[${m[2]}]]` : `[[${m[3]}]]`;
};

test("a reference in a reply's prose is a link that filters the main view to its thread or its question's subthread", async ($, on) => {
  world(on);
  let engine = 0;
  on("ui.render", async ($, e) => {
    if (e.component === "AssistantMessage") engine += 1;
    const { Text } = $.ui.resolve(e);
    return <Text>engine</Text>;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "plan",
    question: "Approve?",
    options: ["Yes", "No"],
  } as never);
  const mount = (text: string, requestId: string) =>
    $.ui.mount({
      plugin: "threads",
      component: "AssistantMessage",
      requestId,
      surface: "terminal",
      props: { text, isFirstOfReply: true },
    } as never);
  // A reply with no tag line and no reference is the engine's to draw.
  const plain = await mount("Nothing to link, not even [[nope]].", "r0");
  expect(engine).toBe(1);
  await plain.unmount();
  // One that names a thread or question in its prose draws here, with its bullet and the links.
  const row = await mount("As [[plan]] says, q1 waits.", "r1");
  expect(engine).toBe(1);
  expect(await row.find({ type: "Text", text: "●" })).toBeDefined();
  expect((await row.find({ key: "tags" }))?.text).toBe(
    "As [\\[\\[plan\\]\\]](https://threads.invalid/ref/plan) says, [q1](https://threads.invalid/ref/q1) waits.",
  );
  const band = await $.ui.mount(BAND as never);
  await row.press({
    key: "tags",
    link: { href: "https://threads.invalid/ref/q1" },
  } as never);
  expect(await showing(band)).toBe("q1 in [[plan]]");
  // The row is no message of q1's: filtered to it, the main view draws nothing of the row.
  expect(await row.find({ key: "tags" })).toBeUndefined();
  await band.press({ key: "band:all" });
  await row.press({
    key: "tags",
    link: { href: "https://threads.invalid/ref/plan" },
  } as never);
  expect(await showing(band)).toBe("[[plan]]");
  // A summary of a reply keeps the engine's drawing, its references as written.
  await band.press({ key: "band:all" });
  const summary = $.ui.mount({
    plugin: "threads",
    component: "AssistantMessage",
    requestId: "r2",
    surface: "terminal",
    props: { text: "See q1.", isFirstOfReply: true, isSummary: true },
  } as never);
  await (await summary).unmount();
  expect(engine).toBe(2);
  await Promise.all([row, band].map((m) => m.unmount()));
});

test("the band lists every thread whatever its rows, for the engine to scroll, and a press keeps the list", async ($, on) => {
  world(on);
  await start($);
  const ids = Array.from(
    { length: 30 },
    (_, i) => `t${String(i + 1).padStart(2, "0")}`,
  );
  for (const id of ids)
    await $.tool.call({ tool: "mcp__threads__thread", id, title: id } as never);
  const pane = await $.ui.mount({
    ...LIST,
    props: { ...LIST.props, maxRows: 20, scroll: { offset: 0, bodyRows: 19 } },
  } as never);
  const rows = async () =>
    (await pane.findAll({ type: "Button" })).filter((x) =>
      x.key?.startsWith("t:"),
    );
  expect(await rows()).toHaveLength(30);
  expect(
    await pane.find({ type: "Text", text: /open · .* closed/ }),
  ).toBeDefined();
  expect(await pane.find({ type: "Button", key: "sort:age" })).toBeDefined();
  await pane.press({ key: "t:t30" });
  expect(await showing(pane)).toBe("[[t30]]");
  expect(await rows()).toHaveLength(30);
  await pane.unmount();
});

test("a tag in the main view filters it to its thread, where the row draws only that thread's sections", async ($, on) => {
  world(on);
  await start($);
  for (const id of ["plan", "other"])
    await $.tool.call({ tool: "mcp__threads__thread", id, title: id } as never);
  await prompt($, "go", "p1");
  const text = "[[plan]]\nStep one.\n\n[[plan]] [[other]]\nShared.";
  await reply($, text, "r1");
  const row = await $.ui.mount({
    plugin: "threads",
    component: "AssistantMessage",
    requestId: "r1",
    surface: "terminal",
    props: { text, isFirstOfReply: true },
  } as never);
  const band = await $.ui.mount(BAND as never);
  await row.press({
    key: "tags",
    link: { href: "https://threads.invalid/1/other" },
  } as never);
  expect(await showing(band)).toBe("[[other]]");
  const tags = (await row.find({ key: "tags" }))?.text ?? "";
  expect(tags).toContain("Shared.");
  expect(tags).not.toContain("Step one.");
  // Its tag goes to plan, where the row draws both sections.
  await row.press({
    key: "tags",
    link: { href: "https://threads.invalid/0/plan" },
  } as never);
  expect(await showing(band)).toBe("[[plan]]");
  expect((await row.find({ key: "tags" }))?.text).toContain("Step one.");
  await Promise.all([row, band].map((m) => m.unmount()));
});

// A question's row in the main view, where Claude asked it.
const askRow = (
  $: Dollar,
  output: unknown,
  requestId = "t1",
  onScreen: { first: number; last: number; of: number } | null = null,
) =>
  $.ui.mount({
    plugin: "threads",
    component: "ToolUse",
    requestId,
    surface: "terminal",
    props: {
      tool_use_id: requestId,
      tool: "mcp__threads__ask",
      input: {},
      output,
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      onScreen,
    },
  } as never);

// Filters the main view to a thread, as a press on its row in the list does.
const filterTo = async ($: Dollar, thread: string) => {
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: `t:${thread}` });
  await pane.unmount();
};

// The band's Send answers: its label, or undefined while it is not drawn; and a press on it. Each mounts a
// band of its own, beside any a test holds.
const SENDER = { ...BAND, requestId: "band-send" };
const bandSend = async ($: Dollar) => {
  const band = await $.ui.mount(SENDER as never);
  const label = (await band.find({ type: "Button", key: "band:send" }))?.props
    .label;
  await band.unmount();
  return label as string | undefined;
};
// Send answers puts them in the prompt box, and the person's Enter sends what the box holds, which the
// transcript records as the person's prompt. It resolves with what the box held.
let sends = 0;
const sendFromBand = async (
  $: Dollar,
  seen: { box: string; prompts: string[] },
) => {
  const band = await $.ui.mount(SENDER as never);
  await band.press({ key: "band:send" });
  await band.unmount();
  const text = seen.box;
  seen.box = "";
  const before = seen.prompts.length;
  await $.prompt.submit({ text, origin: { kind: "composer" } } as never);
  if (seen.prompts.length > before)
    await $.session.append({
      message: {
        type: "user",
        role: "user",
        content: [{ type: "text", text: seen.prompts.at(-1) }],
      },
      door: "prompt",
      origin: { kind: "composer" },
      uuid: `sent-${++sends}`,
    } as never);
  return text;
};

test("a checklist question toggles its picks and shows the preview of the last one picked", async ($, on) => {
  const { seen } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await filterTo($, "db");
  const asked = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which stores?",
    kind: "checklist",
    options: [
      { label: "JSON", description: "No dependencies." },
      { label: "SQLite", preview: "create table cache" },
    ],
  } as never);
  const row = await askRow($, asked);
  expect(
    await row.find({ type: "Text", text: "No dependencies." }),
  ).toBeDefined();
  await row.press({ key: "opt:q1:0" });
  await row.press({ key: "opt:q1:1" });
  expect((await row.find({ type: "Button", key: "opt:q1:0" }))?.text).toContain(
    "[x] JSON",
  );
  expect(
    await row.find({ type: "Markdown", text: "create table cache" }),
  ).toBeDefined();
  await row.press({ key: "opt:q1:1" });
  expect(
    await row.find({ type: "Markdown", text: "create table cache" }),
  ).toBeUndefined();
  await row.press({ key: "opt:q1:1" });
  await sendFromBand($, seen);
  expect(seen.prompts.at(-1)).toBe("[[db]] q1: JSON, SQLite");
  // None of the above is a checklist's item of its own: it cannot be checked while another is, and
  // while it is, the others cannot be.
  const second = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which did you clear?",
    kind: "checklist",
    options: ["Cache dir", "Lock file"],
  } as never);
  const other = await askRow($, second, "t2");
  const item = async (key: string) =>
    (await other.find({ type: "Button", key }))!;
  await other.press({ key: "opt:q2:0" });
  expect((await item("none:q2")).props.dimColor).toBe(true);
  await other.press({ key: "none:q2" });
  expect((await item("none:q2")).text).toContain("[ ] None of the above");
  await other.press({ key: "opt:q2:0" });
  expect((await item("none:q2")).props.dimColor).toBe(false);
  await other.press({ key: "none:q2" });
  expect((await item("none:q2")).text).toContain("[x] None of the above");
  expect((await item("opt:q2:0")).props.dimColor).toBe(true);
  await other.press({ key: "opt:q2:0" });
  expect((await item("opt:q2:0")).text).toContain("[ ] Cache dir");
  expect(await bandSend($)).toBe("Send 1 answer");
  await sendFromBand($, seen);
  expect(seen.prompts.at(-1)).toBe("[[db]] q2: none checked");
  // Settled, each row says how.
  await $.tool.call({
    tool: "mcp__threads__settle",
    question: "q2",
    retract: "Tabled",
  } as never);
  expect(
    await other.find({ type: "Text", text: /retracted: Tabled/ }),
  ).toBeDefined();
  await Promise.all([row, other].map((m) => m.unmount()));
});

test("the thread list lines its rows up in columns sized to the band", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "A very long title that will not fit the column",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which?",
  } as never);
  const pane = await $.ui.mount(LIST);
  const rows = [
    (await pane.find({ type: "Button", key: "t:plan" }))!.text,
    (await pane.find({ type: "Button", key: "t:db" }))!.text,
  ];
  expect(rows[0].length).toBe(rows[1].length);
  expect(rows[0]).toMatch(/ now$/);
  expect(rows[0].length).toBeLessThanOrEqual(LIST.props.bodyColumns);
  expect(rows[1]).toContain("…");
  // The count of questions waiting leads the row, beside the toggle that unfolds them.
  expect(rows[1].startsWith("1 ")).toBe(true);
  await pane.unmount();
});

test("the thread list shows each thread's status in a column, cut to fit, and drops it before it would cut a title", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "notes",
    title: "Notes on the whole of the session",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Database",
    status: "Waiting on the migration review, then the release.",
  } as never);
  const wide = await $.ui.mount({
    ...LIST,
    props: { ...LIST.props, bodyColumns: 80 },
  });
  const db = (await wide.find({ type: "Button", key: "t:db" }))!.text;
  const notes = (await wide.find({ type: "Button", key: "t:notes" }))!.text;
  expect(db).toContain("Database");
  expect(db).toContain("Waiting on the migration");
  expect(db.length).toBe(notes.length);
  expect(db.length).toBeLessThanOrEqual(80);
  expect(JSON.stringify(await wide.drawn())).toMatch(/"status +"/);
  await wide.unmount();
  const narrow = await $.ui.mount({
    ...LIST,
    props: { ...LIST.props, bodyColumns: 54 },
  });
  // Too narrow for a useful status beside the whole longest title: the titles keep the room.
  const cut = (await narrow.find({ type: "Button", key: "t:db" }))!.text;
  expect(cut).not.toContain("Waiting");
  const whole = (await narrow.find({ type: "Button", key: "t:notes" }))!.text;
  expect(whole).toContain("Notes on the whole of the session");
  expect(JSON.stringify(await narrow.drawn())).not.toMatch(/"status +"/);
  await narrow.unmount();
});

test("pressing a column title sorts the list by it, again turns it round, and the title shows which", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "beta",
    title: "Beta",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "alpha",
    title: "Alpha",
  } as never);
  const pane = await $.ui.mount({
    ...LIST,
    props: { ...LIST.props, bodyColumns: 80 },
  });
  const order = async () =>
    (await pane.findAll({ type: "Button" }))
      .map((x) => (x as { key?: string }).key ?? "")
      .filter((k) => k.startsWith("t:"));
  expect(await order()).toEqual(["t:beta", "t:alpha"]);
  await pane.press({ key: "sort:id" });
  expect(await order()).toEqual(["t:alpha", "t:beta"]);
  expect((await pane.find({ type: "Button", key: "sort:id" }))!.text).toContain(
    "id▲",
  );
  await pane.press({ key: "sort:id" });
  expect(await order()).toEqual(["t:beta", "t:alpha"]);
  expect((await pane.find({ type: "Button", key: "sort:id" }))!.text).toContain(
    "id▼",
  );
  expect(
    (await pane.find({ type: "Button", key: "sort:title" }))!.text,
  ).not.toMatch(/[▲▼]/);
  await pane.unmount();
});

test("real row shapes: the prompt row's own text, a context row, a turn of thinking and tools, a mid-turn message, a card-sent answer", async ($, on) => {
  const { store } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  const append = (row: object) => $.session.append(row as never);
  // The book as the store keeps it, which a turn's end writes.
  type Kept = {
    turn: { n: number; prompt?: { text: string }; untagged: unknown[] };
    messages: {
      kind: string;
      text: string;
      uuid?: string;
      threads: string[];
      home: string[];
    }[];
    unfiled?: { text: string; uuid?: string }[];
  };
  let held: Kept = undefined as never;
  const book = () => held;
  const look = async () => {
    await $.classic.Stop({ stop_hook_active: true } as never);
    held = store.get(`book:${ID}`) as Kept;
  };
  // A typed prompt: prompt.submit attaches context, which arrives as a row of its own.
  await $.prompt.submit({
    text: "Plan the parser",
    origin: { kind: "composer" },
  } as never);
  await append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: "Plan the parser" }],
    },
    door: "prompt",
    origin: { kind: "composer" },
    uuid: "p1",
  });
  await append({
    message: {
      type: "attachment",
      name: "hook_additional_context",
      content: [{ type: "text", text: "[threads] Open threads: ..." }],
    },
    door: "attachment",
    origin: { kind: "plugin", name: "threads" },
    uuid: "c1",
  });
  // A response of thinking and tool calls holds no reply text.
  await append({
    message: {
      type: "assistant",
      role: "assistant",
      content: [
        { type: "thinking", thinking: "", signature: "x" },
        { type: "tool_use", id: "t1", name: "Bash", input: {} },
      ],
    },
    door: "response",
    origin: { kind: "model", model: "claude-opus-5-5" },
    uuid: "r1",
  });
  await reply($, "[[plan]]\nDrafting.", "r2");
  // A message typed over the running turn joins it as a queued_command attachment.
  await $.prompt.submit({
    text: "Keep the old lexer",
    turnId: "turn-1",
    origin: { kind: "composer" },
  } as never);
  // A background task's notification is delivered the same way, and is not the person's message.
  const notice =
    "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>";
  await $.prompt.submit({
    text: notice,
    turnId: "turn-1",
    origin: { kind: "task-notification" },
  } as never);
  await append({
    message: {
      type: "attachment",
      name: "queued_command",
      content: [{ type: "text", text: notice }],
    },
    door: "attachment",
    origin: { kind: "task-notification" },
    uuid: "n1row",
  });
  await append({
    message: {
      type: "attachment",
      name: "queued_command",
      content: [
        {
          type: "text",
          text: "<system-reminder>\nThe user sent a new message while you were working:\nKeep the old lexer\n\nThis is how Claude Code surfaces messages the user sends mid-turn.\n</system-reminder>",
        },
      ],
    },
    door: "attachment",
    origin: { kind: "composer" },
    uuid: "q1row",
  });
  // The messages a thread holds, in order.
  const heldBy = (id: string) =>
    book().messages.filter((m) => m.threads.includes(id));
  await look();
  // Untagged, the prompt and the mid-turn message are in no thread yet.
  expect(heldBy("plan").at(-1)).toEqual(
    expect.objectContaining({ kind: "reply", text: "Drafting.", uuid: "r2" }),
  );
  expect(book().messages.some((x) => x.kind === "prompt")).toBe(false);
  expect(book().unfiled?.map((x) => [x.text, x.uuid])).toEqual([
    ["Plan the parser", "p1"],
    ["Keep the old lexer", "q1row"],
  ]);
  // Claude files them under plan, where they show as added to it. The turn holds two of the user's
  // messages, so each is named by quote.
  for (const quote of ["Plan the parser", "Keep the old lexer"])
    await $.tool.call({
      tool: "mcp__threads__file",
      threads: ["plan"],
      prompts: true,
      quote,
    } as never);
  await look();
  expect(
    heldBy("plan")
      .filter((x) => x.kind === "prompt")
      .map((x) => [x.text, x.home]),
  ).toEqual([
    ["Plan the parser", []],
    ["Keep the old lexer", []],
  ]);
  expect(book().unfiled).toEqual([]);
  await look();
  expect(book().turn.untagged).toEqual([]);
  // A card's answer reaches the plugin as a row alone: its prompt.submit hook does not run on it.
  await append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: "[[plan]] q1: Approve" }],
    },
    door: "prompt",
    origin: { kind: "plugin", name: "threads", asUser: true },
    uuid: "p2",
  });
  await look();
  expect(book().turn.prompt?.text).toBe("[[plan]] q1: Approve");
  expect(heldBy("plan").at(-1)).toEqual(
    expect.objectContaining({
      kind: "prompt",
      text: "[[plan]] q1: Approve",
      uuid: "p2",
    }),
  );
  // A notification that starts a turn of its own starts it with no prompt,
  // filed nowhere.
  await append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: notice }],
    },
    door: "prompt",
    origin: { kind: "task-notification" },
    uuid: "n2row",
  });
  await look();
  expect(book().turn.prompt).toBeUndefined();
  expect(
    book().messages.some((x) => x.text.includes("task-notification")),
  ).toBe(false);
});

test("the transcript draws nothing for a threads call that went through", async ($, on) => {
  world(on);
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine row</Text>;
  });
  const drawn = async (
    component: "ToolUse" | "ToolResult",
    props: Record<string, unknown>,
  ) => {
    const row = await $.ui.mount({
      plugin: "threads",
      component,
      requestId: "t1",
      surface: "terminal",
      props: { tool_use_id: "t1", input: {}, output: "ok", ...props },
    } as never);
    const engine = await row.find({ type: "Text", text: "engine row" });
    await row.unmount();
    return engine !== undefined;
  };
  const call = { isRunning: false, isErrored: false, isInterrupted: false };
  expect(await drawn("ToolUse", { ...call, tool: "mcp__threads__ask" })).toBe(
    false,
  );
  expect(
    await drawn("ToolResult", { tool: "mcp__threads__file", isErrored: false }),
  ).toBe(false);
  expect(
    await drawn("ToolUse", {
      ...call,
      tool: "mcp__threads__ask",
      isErrored: true,
    }),
  ).toBe(true);
  expect(
    await drawn("ToolResult", { tool: "mcp__threads__ask", isErrored: true }),
  ).toBe(true);
  expect(
    await drawn("ToolUse", {
      ...call,
      tool: "mcp__threads__settle",
      isExpanded: true,
    }),
  ).toBe(true);
  expect(await drawn("ToolUse", { ...call, tool: "Bash" })).toBe(true);
});

// A reply's row in the main view, on screen or not.
const replyRow = (
  $: Dollar,
  requestId: string,
  text: string,
  onScreen: { first: number; last: number; of: number } | null = null,
) =>
  $.ui.mount({
    plugin: "threads",
    component: "AssistantMessage",
    requestId,
    surface: "terminal",
    props: { text, isFirstOfReply: true, onScreen },
  } as never);

// A row's drawing that read the book would copy all of it, which in a long session takes milliseconds,
// on every draw of every row; and every write of the book draws again every row that read it.
test("filtered, a row's drawing reads none of the book, and drawing it again with nothing new on it writes nothing", async ($, on) => {
  const { clock } = world(on);
  const count = { isOn: false, reads: 0, writes: 0 };
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine {(e.props as { text?: string }).text ?? ""}</Text>;
  });
  on(
    "state.get",
    { plugin: "threads", key: "book" } as never,
    async ($, e, next) => {
      if (count.isOn) count.reads += 1;
      return next(e);
    },
  );
  on(
    "state.set",
    { plugin: "threads", key: "book" } as never,
    async ($, e, next) => {
      count.writes += 1;
      return next(e);
    },
  );
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await prompt($, "[[plan]] go", "p1");
  await reply($, "[[plan]]\nStarted.", "r1");
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    status: "Testing it.",
  } as never);
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  await pane.unmount();
  const onScreen = { first: 0, last: 1, of: 2 };
  const drawAll = async () => {
    count.isOn = true;
    expect(
      await drawnRow($, "AssistantMessage", "r1", {
        text: "[[plan]]\nStarted.",
        isFirstOfReply: true,
        onScreen,
      }),
    ).toContain("Started.");
    expect(
      await drawnRow($, "UserMessage", "p1", {
        text: "[[plan]] go",
        origin: { kind: "composer" },
        isExpanded: true,
        onScreen,
      }),
    ).toContain("go");
    expect(
      await drawnRow($, "ToolUse", "t1", {
        tool: "mcp__threads__thread",
        input: { id: "plan", status: "Testing it." },
        isRunning: false,
        isErrored: false,
        isInterrupted: false,
        onScreen,
      }),
    ).toContain("Testing it.");
    count.isOn = false;
  };
  await drawAll();
  expect(count.reads).toBe(0);
  // What showed is marked read in one write; drawn again, the rows have nothing new to mark.
  await clock.advance(1000);
  expect(count.writes).toBeGreaterThan(0);
  count.writes = 0;
  await drawAll();
  await clock.advance(1000);
  expect(count.reads).toBe(0);
  expect(count.writes).toBe(0);
});

test("the thread list marks a thread unread until its replies have been on screen in the filtered main view, and not in the unfiltered one", async ($, on) => {
  const { clock } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "demo",
    title: "Demo",
  } as never);
  const pane = await $.ui.mount(LIST);
  const rowText = async () =>
    (await pane.find({ type: "Button", key: "t:demo" }))?.text ?? "";
  // Opened, it holds no news yet; what Claude says there is.
  expect(await rowText()).not.toContain("●");
  await prompt($, "go", "p1");
  await reply($, "[[demo]]\nStarted.", "r1");
  expect(await rowText()).toContain("●");
  expect(await pane.find({ type: "Text", text: /1 unread/ })).toBeDefined();
  // On screen in the unfiltered main view, it stays unread.
  const unfiltered = await replyRow($, "r1", "[[demo]]\nStarted.", {
    first: 0,
    last: 2,
    of: 3,
  });
  await clock.advance(1000);
  expect(await rowText()).toContain("●");
  await unfiltered.unmount();
  // Filtered to it, a row off screen is not read; once its drawing says it is on screen, it is.
  await pane.press({ key: "t:demo" });
  const off = await replyRow($, "r1", "[[demo]]\nStarted.");
  await clock.advance(1000);
  expect(await rowText()).toContain("●");
  await off.unmount();
  const seen = await replyRow($, "r1", "[[demo]]\nStarted.", {
    first: 0,
    last: 2,
    of: 3,
  });
  await clock.advance(1000);
  expect(await rowText()).not.toContain("●");
  expect(await pane.find({ type: "Text", text: /0 unread/ })).toBeDefined();
  await seen.unmount();
  await clock.advance(60_000);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "demo",
    question: "Go on?",
  } as never);
  expect(await rowText()).toContain("●");
  await pane.unmount();
});

test("folded, the band names unread threads other than the one the main view is filtered to", async ($, on) => {
  world(on);
  await start($);
  const band = await $.ui.mount(LIST);
  await band.press({ key: "band:fold" });
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "The plan",
  } as never);
  await reply($, "[[plan]]\nStarted.", "r-plan");
  expect(await band.find({ type: "Text", text: /Unread/ })).toBeDefined();
  expect(await band.find({ type: "Button", key: "band:plan" })).toBeDefined();
  // Its name filters the main view to it; then the band shows it as the filter, not as unread.
  await band.press({ key: "band:plan" });
  expect(await band.find({ type: "Button", key: "band:plan" })).toBeUndefined();
  expect(await showing(band)).toBe("[[plan]]");
  await band.unmount();
});

test("the thread list redraws its ages as time passes, with nothing else changing", async ($, on) => {
  const { clock } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  const pane = await $.ui.mount(LIST);
  const age = async () =>
    (await pane.find({ type: "Button", key: "t:plan" }))?.text ?? "";
  expect(await age()).toContain("now");
  await clock.advance(5 * 60_000);
  expect(await age()).toContain("5m");
  await pane.unmount();
});

test("a reply in the transcript shows a mark per thread it is unread in, gone once read, and a thread whose replies are all read is read", async ($, on) => {
  const { clock } = world(on);
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine</Text>;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await clock.advance(1000);
  await prompt($, "go", "p1");
  await reply($, "[[plan]]\nStep one.\n\n[[aside]]\nAside.", "r1");
  await clock.advance(1000);
  await prompt($, "more", "p2");
  await reply($, "[[plan]]\nStep two.", "r2");
  const row = (requestId: string) =>
    $.ui.mount({
      plugin: "threads",
      component: "AssistantMessage",
      requestId,
      surface: "terminal",
      // A summary row, drawn by the engine, marks its threads below it.
      props: { text: "[[plan]]\nStep.", isFirstOfReply: true, isSummary: true },
    } as never);
  const pane = await $.ui.mount(LIST);
  const planRow = async () =>
    (await pane.find({ type: "Button", key: "t:plan" }))?.text ?? "";
  expect(await planRow()).toContain("●");
  const r1 = await row("r1");
  const mark = async (r: typeof r1, id: string) =>
    (await r.find({ type: "Button", key: `read:${id}` }))?.text;
  // A mark per thread the reply files an unread section under, each on its own.
  expect(await mark(r1, "plan")).toBe("○ plan");
  expect(await mark(r1, "aside")).toBe("○ aside");
  expect(await r1.find({ type: "Text", text: "unread:" })).toBeDefined();
  await r1.press({ key: "read:plan" });
  expect(await mark(r1, "plan")).toBeUndefined();
  expect(await mark(r1, "aside")).toBe("○ aside");
  // The plan's opening event and its first reply are read; its second reply is not yet.
  expect(await planRow()).toContain("●");
  const r2 = await row("r2");
  expect(await mark(r2, "aside")).toBeUndefined();
  await r2.press({ key: "read:plan" });
  expect(await planRow()).not.toContain("●");
  // With every thread's sections read, the row draws no marks at all.
  expect(await r2.find({ type: "Text", text: "unread:" })).toBeUndefined();
  // Marking plan left aside's own section of r1 unread, until its own mark is pressed.
  await r1.press({ key: "read:aside" });
  expect(await r1.find({ type: "Text", text: "unread:" })).toBeUndefined();
  // A row no thread holds gets no mark.
  const other = await row("x9");
  expect(await other.find({ type: "Text", text: "unread:" })).toBeUndefined();
  await Promise.all([r1, r2, other, pane].map((m) => m.unmount()));
});

test("a question draws where Claude asked it in the transcript, to answer there", async ($, on) => {
  const { seen, clock } = world(on);
  seen.box = "";
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await filterTo($, "db");
  const output = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  const row = await $.ui.mount({
    plugin: "threads",
    component: "ToolUse",
    requestId: "t1",
    surface: "terminal",
    props: {
      tool_use_id: "t1",
      tool: "mcp__threads__ask",
      input: {},
      output,
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
    },
  } as never);
  expect(
    await row.find({ type: "Text", text: /Waiting on you/ }),
  ).toBeDefined();
  expect(await bandSend($)).toBeUndefined();
  // No field: a transcript row never holds the keyboard. The note goes in the prompt box instead.
  await row.press({ key: "opt:q1:0" });
  await row.press({ key: "note:q1" });
  expect(seen.filled).toEqual(["q1: "]);
  // Send answers stays while the note is in the prompt, and a second press adds no second line.
  expect(await bandSend($)).toBeDefined();
  expect(
    await row.find({ type: "Text", text: /Enter there keeps it on this card/ }),
  ).toBeDefined();
  await row.press({ key: "note:q1" });
  expect(seen.filled).toEqual(["q1: "]);
  // The picks stay on the card, to change while the note is written.
  expect((await row.find({ type: "Button", key: "opt:q1:0" }))?.text).toContain(
    "(•) JSON",
  );
  await row.press({ key: "opt:q1:1" });
  expect((await row.find({ type: "Button", key: "opt:q1:1" }))?.text).toContain(
    "(•) SQLite",
  );
  // Enter on nothing but the note keeps it on the card, sends nothing, and empties the box.
  seen.box = "q1: fast lookups";
  const kept = await $.prompt.submit({
    text: seen.box,
    origin: { kind: "composer" },
  } as never);
  expect(kept.drop).toContain("q1's card");
  expect(seen.prompts).toEqual([]);
  await clock.advance(300);
  expect(seen.box).toBe("");
  expect(await row.find({ type: "Text", text: "fast lookups" })).toBeDefined();
  expect(
    await row.find({ type: "Text", text: /Enter there keeps it/ }),
  ).toBeUndefined();
  expect((await row.find({ type: "Button", key: "note:q1" }))?.text).toContain(
    "Change the note",
  );
  // ✎ again puts the note back in the prompt, to change.
  await row.press({ key: "note:q1" });
  expect(seen.box).toBe("q1: fast lookups");
  seen.box = "";
  // The band's Send answers sends the picks with the note.
  await sendFromBand($, seen);
  expect(seen.prompts.at(-1)).toBe("[[db]] q1: SQLite (fast lookups)");
  expect(await row.find({ type: "Text", text: /you replied/ })).toBeDefined();
  await $.tool.call({
    tool: "mcp__threads__settle",
    question: "q1",
    answer: "SQLite",
  } as never);
  expect(
    await row.find({ type: "Text", text: /answered: SQLite/ }),
  ).toBeDefined();
  expect(await row.find({ type: "Button", key: "opt:q1:0" })).toBeUndefined();
  await row.unmount();
});

test("a note on an option, written in the prompt, stays on the card while boxes are checked and unchecked", async ($, on) => {
  const { seen, clock } = world(on);
  seen.box = "";
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await filterTo($, "db");
  const asked = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which stores?",
    kind: "checklist",
    options: ["JSON", "SQLite"],
  } as never);
  const row = await askRow($, asked);
  await row.press({ key: "onote:q1:1" });
  expect(seen.filled).toEqual(["q1.2: "]);
  seen.box = "q1.2: one writer";
  await row.press({ key: "note:q1" });
  seen.box = "q1.2: one writer\nq1: for now";
  const kept = await $.prompt.submit({
    text: seen.box,
    origin: { kind: "composer" },
  } as never);
  expect(kept.drop).toContain("q1's card");
  await clock.advance(300);
  expect(await row.find({ type: "Text", text: "one writer" })).toBeDefined();
  // None of the above, checked and unchecked, then JSON checked, and SQLite checked and unchecked.
  await row.press({ key: "none:q1" });
  await row.press({ key: "none:q1" });
  await row.press({ key: "opt:q1:0" });
  await row.press({ key: "opt:q1:1" });
  await row.press({ key: "opt:q1:1" });
  expect(await row.find({ type: "Text", text: "one writer" })).toBeDefined();
  expect(await row.find({ type: "Text", text: "for now" })).toBeDefined();
  await sendFromBand($, seen);
  expect(seen.prompts.at(-1)).toBe(
    "[[db]] q1: JSON (for now); not checked: SQLite [note: one writer]",
  );
  await row.unmount();
});

test("no transcript row the plugin draws holds a field, since a transcript row never takes the keys", async ($, on) => {
  world(on);
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine</Text>;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await prompt($, "go", "p1");
  await reply($, "[[db]]\nWhich?", "r1");
  const free = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Why?",
  } as never);
  const choice = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which?",
    kind: "checklist",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  const call = {
    tool_use_id: "t1",
    tool: "mcp__threads__ask",
    input: {},
    isRunning: false,
    isErrored: false,
    isInterrupted: false,
  };
  const rows: [string, Record<string, unknown>, string][] = [
    ["ToolUse", { ...call, output: free }, "t1"],
    ["ToolUse", { ...call, output: choice }, "t2"],
    ["ToolResult", { ...call, output: choice }, "t2"],
    [
      "AssistantMessage",
      { text: "[[db]]\nWhich?", isFirstOfReply: true },
      "r1",
    ],
    [
      "UserMessage",
      { text: "go", origin: { kind: "composer" }, isExpanded: false },
      "p1",
    ],
  ];
  for (const [component, props, requestId] of rows) {
    const row = await $.ui.mount({
      plugin: "threads",
      component,
      requestId,
      surface: "terminal",
      props,
    } as never);
    expect(await row.find({ type: "Input" })).toBeUndefined();
    expect(await row.find({ type: "Select" })).toBeUndefined();
    await row.unmount();
  }
});

test("a question the user replied to leaves Waiting on you, and a revision brings it back as clarified", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await filterTo($, "db");
  const asked = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  const toolRow = (output: unknown, requestId: string) =>
    $.ui.mount({
      plugin: "threads",
      component: "ToolUse",
      requestId,
      surface: "terminal",
      props: {
        tool_use_id: "t",
        tool: "mcp__threads__ask",
        input: {},
        output,
        isRunning: false,
        isErrored: false,
        isInterrupted: false,
      },
    } as never);
  const first = await toolRow(asked, "t1");
  const pane = await $.ui.mount(LIST);
  const listRow = async () =>
    (await pane.find({ type: "Button", key: "t:db" }))?.text ?? "";
  expect(await listRow()).toMatch(/^1 /);
  // Asked about at the prompt, it waits on Claude, and the context says how to clear it.
  const entered = await prompt($, "q1: what is the difference?", "u1");
  const context = (
    (entered as { context?: readonly string[] }).context ?? []
  ).join("\n");
  expect(context).toContain("revise: q1");
  expect(await listRow()).toMatch(/^ {3}/);
  expect(await first.find({ type: "Text", text: /you replied/ })).toBeDefined();
  // Revised, it keeps its id, waits on the user again, and the first row points to the new one.
  const revised = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store: JSON (no dependencies) or SQLite (fast lookups)?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
    revise: "q1",
    changed: "Says what each store is good for.",
  } as never);
  expect(JSON.stringify(revised)).toContain("Revised q1");
  expect(await listRow()).toMatch(/^1 /);
  expect(
    await first.find({ type: "Text", text: /was revised below/ }),
  ).toBeDefined();
  const second = await toolRow(revised, "t2");
  expect(
    await second.find({ type: "Markdown", text: /fast lookups/ }),
  ).toBeDefined();
  expect(await second.find({ type: "Button", key: "opt:q1:0" })).toBeDefined();
  expect(
    await second.find({
      type: "Text",
      text: "Changed in v2: Says what each store is good for.",
    }),
  ).toBeDefined();
  // A settled question cannot be revised.
  await $.tool.call({
    tool: "mcp__threads__settle",
    question: "q1",
    answer: "SQLite",
  } as never);
  const late = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Again?",
    revise: "q1",
  } as never);
  expect(JSON.stringify(late)).toContain("already answered");
  await Promise.all([first, second, pane].map((m) => m.unmount()));
});

test("the note button adds its line below what the prompt box holds, never over it", async ($, on) => {
  const { seen } = world(on);
  seen.box = "draft about something else";
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await filterTo($, "db");
  const output = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Why?",
  } as never);
  const row = await $.ui.mount({
    plugin: "threads",
    component: "ToolUse",
    requestId: "t1",
    surface: "terminal",
    props: {
      tool_use_id: "t1",
      tool: "mcp__threads__ask",
      input: {},
      output,
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
    },
  } as never);
  await row.press({ key: "note:q1" });
  expect(seen.box).toBe("draft about something else\nq1: ");
  await row.unmount();
});

test("a note's line sent with other words goes to Claude, and a line no longer in the box leaves the card as it was", async ($, on) => {
  const { seen } = world(on);
  seen.box = "";
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await filterTo($, "db");
  const output = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  const row = await askRow($, output);
  await row.press({ key: "opt:q1:1" });
  await row.press({ key: "note:q1" });
  // With words besides the note, the message goes as typed, the picks joined to the note.
  await prompt($, "q1: fast\nAnd how big is the cache?", "u1");
  expect(seen.prompts.at(-1)).toBe(
    "q1: SQLite (fast)\nAnd how big is the cache?",
  );
  const second = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which size?",
    options: [{ label: "Small" }, { label: "Large" }],
  } as never);
  const row2 = await askRow($, second, "t2");
  await row2.press({ key: "opt:q2:0" });
  await row2.press({ key: "note:q2" });
  // The person deletes the line and sends something else: the band keeps Send answers, the card no hint.
  seen.box = "";
  await prompt($, "Something else", "u2");
  expect(
    await row2.find({ type: "Text", text: /Enter there keeps it/ }),
  ).toBeUndefined();
  expect(await bandSend($)).toBeDefined();
  // A line for q2 typed now, with no ✎ press, goes to Claude as an answer.
  await prompt($, "q2: small is fine", "u3");
  expect(seen.prompts.at(-1)).toBe("q2: Small (small is fine)");
  await Promise.all([row, row2].map((r) => r.unmount()));
});

test("unfiltered, a waiting question is one line that filters to its subthread, where it draws its card", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  const asked = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?\nThe second line stays on the card.",
    context: "Both fit.",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  const row = await askRow($, asked, "t7");
  const line = await row.find({ type: "Button", key: "brief:q1" });
  expect(line?.text).toBe("? q1 in [[db]] Which store?");
  expect(await row.find({ type: "Button", key: "opt:q1:0" })).toBeUndefined();
  expect(
    await row.find({ type: "Markdown", text: "Both fit." }),
  ).toBeUndefined();
  const band = await $.ui.mount(BAND as never);
  await row.press({ key: "brief:q1" });
  expect(await showing(band)).toBe("q1 in [[db]]");
  // Filtered, the row draws the card, which has no Send button of its own.
  expect(await row.find({ type: "Button", key: "opt:q1:0" })).toBeDefined();
  await row.press({ key: "opt:q1:0" });
  expect(await row.find({ type: "Button", key: "send:q1" })).toBeUndefined();
  expect(await bandSend($)).toBe("Send 1 answer");
  await Promise.all([row, band].map((m) => m.unmount()));
});

test("an answer on its way holds off a revision, and a draft on an old version says so", async ($, on) => {
  const { seen } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await filterTo($, "plan");
  const ask = (question: string, revise?: string) =>
    $.tool.call({
      tool: "mcp__threads__ask",
      thread: "plan",
      question,
      options: [{ label: "Yes" }, { label: "No" }],
      ...(revise === undefined ? {} : { revise, changed: "Asks it again." }),
    } as never);
  const asked = await ask("Ship it?");
  const card = await askRow($, asked);
  await card.press({ key: "opt:q1:0" });
  await sendFromBand($, seen);
  expect(seen.prompts.at(-1)).toBe("[[plan]] q1: Yes");
  // An answer typed over the turn has not reached Claude until its row joins: a revision is refused.
  await $.prompt.submit({
    text: "q1: Yes, today",
    origin: { kind: "composer" },
    turnId: "turn-1",
  } as never);
  expect(JSON.stringify(await ask("Ship it today?", "q1"))).toContain(
    "on its way",
  );
  await $.session.append({
    message: {
      type: "attachment",
      name: "queued_command",
      content: [
        {
          type: "text",
          text: "<system-reminder>\nThe user sent a new message while you were working:\n[[plan]] q1: Yes, today\n</system-reminder>",
        },
      ],
    },
    door: "attachment",
    origin: { kind: "composer" },
    uuid: "u2",
  } as never);
  const revised = await ask("Ship it today?", "q1");
  expect(JSON.stringify(revised)).toContain("Revised q1 in [[plan]] (v2)");

  const row2 = await askRow($, revised, "t2");
  expect(
    await row2.find({ type: "Markdown", text: /\*\*q1\*\* \(v2\)/ }),
  ).toBeDefined();
  // Drafted on v2, then revised to v3: the card and the band say the draft is for v2, and it is sent as
  // such.
  await row2.press({ key: "opt:q1:1" });
  const third = await ask("Ship it this week?", "q1");
  const row3 = await askRow($, third, "t3");
  expect(
    await row3.find({
      type: "Text",
      text: /Drafted for v2: check it against this version/,
    }),
  ).toBeDefined();
  const band = await $.ui.mount(BAND as never);
  expect(
    (await band.findAll({ type: "Text", text: "✓ " })).map(
      (x) => x.props.color,
    ),
  ).toEqual(["warning"]);
  await band.unmount();
  await sendFromBand($, seen);
  expect(seen.prompts.at(-1)).toBe("[[plan]] q1 (v2): No");
  await Promise.all([card, row2, row3].map((m) => m.unmount()));
});

test("the recommended option is marked on the question's card", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await filterTo($, "db");
  const asked = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite", recommended: true }],
  } as never);
  const row = await askRow($, asked);
  expect((await row.find({ type: "Button", key: "opt:q1:1" }))?.text).toContain(
    "SQLite (recommended)",
  );
  expect(
    (await row.find({ type: "Button", key: "opt:q1:0" }))?.text,
  ).not.toContain("recommended");
  await row.unmount();
});

test("the list draws the id of what the main view is filtered to inverted, and pressing it shows the whole conversation", async ($, on) => {
  world(on);
  await start($);
  for (const id of ["db", "ui"])
    await $.tool.call({ tool: "mcp__threads__thread", id, title: id } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
  } as never);
  const pane = await $.ui.mount(LIST);
  // The list's inverted ids; the filter line's, padded with a space each side, are left out.
  const inverted = async () =>
    (await pane.findAll({ type: "Text" }))
      .filter((x) => x.props.inverse === true && !x.text?.startsWith(" "))
      .map((x) => x.text?.trimEnd());
  expect(await inverted()).toEqual([]);
  await pane.press({ key: "t:ui" });
  expect(await inverted()).toEqual(["ui"]);
  // A subthread's own row when it is shown, its thread's when folded away.
  await pane.press({ key: "x:db" });
  await pane.press({ key: "s:q1" });
  expect(await inverted()).toEqual(["q1"]);
  await pane.press({ key: "x:db" });
  expect(await inverted()).toEqual(["db"]);
  await pane.press({ key: "t:db" });
  expect(await inverted()).toEqual([]);
  await pane.press({ key: "t:ui" });
  await pane.press({ key: "t:ui" });
  expect(await inverted()).toEqual([]);
  await pane.unmount();
});

test("a closed thread stays above the fold until read, and a read one shows only while the fold is open", async ($, on) => {
  const { clock } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  const pane = await $.ui.mount(LIST);
  const band = await $.ui.mount(BAND as never);
  const viewing = async () => (await showing(band)) === "[[plan]]";
  await pane.press({ key: "t:plan" });
  expect(await viewing()).toBe(true);
  // Closed while the main view is filtered to it, with the fold folded, it holds news: its row stays
  // above the fold and the filter stays.
  const closing = { tool: "mcp__threads__thread", id: "plan", close: "Done." };
  await $.tool.call(closing as never);
  expect(await viewing()).toBe(true);
  expect(await pane.find({ key: "t:plan" })).toBeDefined();
  // Its close's row on screen reads it; shown whole again, it moves into the folded fold.
  const row = await $.ui.mount({
    plugin: "threads",
    component: "ToolUse",
    requestId: "t1",
    surface: "terminal",
    props: {
      tool_use_id: "t1",
      tool: "mcp__threads__thread",
      input: closing,
      output: "Closed [[plan]].",
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      onScreen: { first: 0, last: 0, of: 1 },
    },
  } as never);
  expect(
    await row.find({ type: "Text", text: /closed: Done\./ }),
  ).toBeDefined();
  await clock.advance(1000);
  await pane.press({ key: "t:plan" });
  expect(await viewing()).toBe(false);
  expect(await pane.find({ key: "t:plan" })).toBeUndefined();
  // Filtered to it again, here by a reference in a reply, it opens the fold so its row shows.
  const said = await $.ui.mount({
    plugin: "threads",
    component: "AssistantMessage",
    requestId: "r1",
    surface: "terminal",
    props: { text: "As [[plan]] says.", isFirstOfReply: true },
  } as never);
  await said.press({
    key: "tags",
    link: { href: "https://threads.invalid/ref/plan" },
  } as never);
  expect(await viewing()).toBe(true);
  expect(await pane.find({ key: "t:plan" })).toBeDefined();
  // Folding the fold shows the whole conversation again.
  await pane.press({ key: "closed" });
  expect(await viewing()).toBe(false);
  await Promise.all([pane, band, row, said].map((m) => m.unmount()));
});

test("a question's subthread lists under its thread, and filters the main view to what it holds", async ($, on) => {
  world(on);
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine</Text>;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite", recommended: true }],
  } as never);
  await prompt($, "go", "p1");
  const first = "[[db]]\nThe plan.\n\n[[db]] [[q1]]\nq1: which store?";
  await reply($, first, "r1");
  await prompt($, "[[q1]] tell me more", "p2");
  await reply($, "[[q1]]\nSQLite is one file.", "r2");
  const pane = await $.ui.mount(LIST);
  // Collapsed, the list shows the thread alone; expanded, a row per open question under it.
  expect(await pane.find({ key: "s:q1" })).toBeUndefined();
  expect((await pane.find({ key: "x:db" }))?.text).toContain("▸");
  await pane.press({ key: "x:db" });
  const sub = (await pane.find({ key: "s:q1" }))?.text ?? "";
  expect(sub).toContain("q1");
  expect(sub).toContain("Which store?");
  expect(sub).toContain("●");
  expect(sub).toContain("?");
  await pane.press({ key: "s:q1" });
  const drawn = async (component: string, requestId: string, props: object) => {
    const row = await $.ui.mount({
      plugin: "threads",
      component,
      requestId,
      surface: "terminal",
      props,
    } as never);
    const text = JSON.stringify(await row.drawn());
    await row.unmount();
    return text;
  };
  // The first reply draws its q1 section alone; the second, and the message tagged [[q1]], whole.
  const r1 = await drawn("AssistantMessage", "r1", {
    text: first,
    isFirstOfReply: true,
  });
  expect(r1).toContain("which store?");
  expect(r1).not.toContain("The plan.");
  expect(
    await drawn("AssistantMessage", "r2", {
      text: "[[q1]]\nSQLite is one file.",
      isFirstOfReply: true,
    }),
  ).toContain("SQLite is one file.");
  const user = (requestId: string, text: string) =>
    drawn("UserMessage", requestId, {
      text,
      origin: { kind: "composer" },
      isExpanded: true,
    });
  expect(await user("p2", "[[q1]] tell me more")).toContain("engine");
  expect(await user("p1", "go")).not.toContain("engine");
  // The open row closes it, the subthreads folded as left.
  await pane.press({ key: "s:q1" });
  expect(await pane.find({ key: "s:q1" })).toBeDefined();
  expect(await user("p1", "go")).toContain("engine");
  await pane.press({ key: "x:db" });
  expect(await pane.find({ key: "s:q1" })).toBeUndefined();
  await pane.unmount();
});

test("the user's own acts are no news: an answer sent from a card, settled after, leaves no dot; Claude's reply does", async ($, on) => {
  const { seen, clock } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  const asked = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "plan",
    question: "Approve?",
    options: [{ label: "Approve" }, { label: "Revise" }],
  } as never);
  const pane = await $.ui.mount(LIST);
  const dot = async () =>
    ((await pane.find({ key: "t:plan" }))?.text ?? "").includes("●");
  // The question is news until its card has been on screen in the filtered main view.
  expect(await dot()).toBe(true);
  await pane.press({ key: "t:plan" });
  const card = await askRow($, asked, "t1", { first: 0, last: 9, of: 10 });
  await clock.advance(1000);
  expect(await dot()).toBe(false);
  await card.press({ key: "opt:q1:0" });
  await sendFromBand($, seen);
  await pane.press({ key: "t:plan" });
  await $.session.append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: "[[plan]] q1: Approve" }],
    },
    door: "prompt",
    origin: { kind: "plugin", asUser: true },
    uuid: "p1",
  } as never);
  expect(await dot()).toBe(false);
  await $.tool.call({
    tool: "mcp__threads__settle",
    question: "q1",
    answer: "Approve",
  } as never);
  expect(await dot()).toBe(false);
  // Claude's reply after it is its own new text, and news.
  await reply($, "[[plan]]\nApproved; going ahead.", "r1");
  expect(await dot()).toBe(true);
  await Promise.all([pane, card].map((m) => m.unmount()));
});

test("a tag in the main view carries its thread's unread mark: the dot marks it read, the name opens it", async ($, on) => {
  world(on);
  await start($);
  for (const id of ["plan", "other"])
    await $.tool.call({ tool: "mcp__threads__thread", id, title: id } as never);
  await prompt($, "go", "p1");
  const text = "Lead.\n\n[[plan]]\nStep.\n\n[[other]]\nAside.";
  await reply($, text, "r1");
  const row = await $.ui.mount({
    plugin: "threads",
    component: "AssistantMessage",
    requestId: "r1",
    surface: "terminal",
    props: { text, isFirstOfReply: true },
  } as never);
  const tags = async () => (await row.find({ key: "tags" }))?.text ?? "";
  expect(await tags()).toContain(
    "[●](https://threads.invalid/read/plan) [plan](https://threads.invalid/0/plan)",
  );
  // Marked on the tag, a thread draws no mark below the reply.
  expect(await row.find({ key: "read:plan" })).toBeUndefined();
  await row.press({
    key: "tags",
    link: { href: "https://threads.invalid/read/plan" },
  } as never);
  expect(await tags()).toContain("[▸ plan](https://threads.invalid/0/plan)");
  expect(await tags()).toContain("[●](https://threads.invalid/read/other)");
  await row.unmount();
});

test("a thread's id in the list is bold only while it is unread", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  const pane = await $.ui.mount(LIST);
  const id = async () =>
    (await pane.findAll({ type: "Text" })).find(
      (x) => x.text?.trimEnd() === "plan",
    );
  expect((await id())?.props).toMatchObject({ bold: false });
  await reply($, "[[plan]]\nStarted.", "r1");
  expect((await id())?.props).toMatchObject({ bold: true });
  await pane.unmount();
});

test("a book whose events are words, left in the store, comes back typed, its news unread", async ($, on) => {
  const { store } = world(on);
  const thread = (id: string, entries: object[]) => ({
    id,
    title: id === "main" ? "The session as a whole" : "Cache store",
    summary: "",
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    touchedTurn: 0,
    entries,
  });
  store.set(`book:${ID}`, {
    threads: [
      thread("main", []),
      thread("db", [
        { kind: "event", text: "Opened.", at: 1 },
        { kind: "event", text: "Summary updated:\nPick a **store**.", at: 2 },
        { kind: "event", text: "Status: Asking.", at: 2 },
        {
          kind: "event",
          text: "Asked q1: Which store?",
          at: 3,
          question: "q1",
        },
        { kind: "event", text: "Answered q1: SQLite", at: 4, question: "q1" },
      ]),
    ],
    questions: [
      {
        id: "q1",
        thread: "db",
        text: "Which store?",
        status: "answered",
        askedAt: 3,
        resolution: "SQLite",
        settledAt: 4,
      },
    ],
    nextQuestion: 2,
    turn: { n: 1, active: [], touched: [], untagged: [] },
  });
  await start($);
  const pane = await $.ui.mount(LIST);
  // The answer is news, as it was in the store: the thread is unread.
  expect((await pane.find({ type: "Button", key: "t:db" }))?.text).toContain(
    "●",
  );
  await pane.unmount();
  // Kept again, the book holds its events typed.
  await $.classic.Stop({ stop_hook_active: true } as never);
  const kept = store.get(`book:${ID}`) as {
    threads: { id: string; events: { event?: string; text?: string }[] }[];
  };
  expect(
    kept.threads.find((t) => t.id === "db")!.events.map((x) => x.event),
  ).toEqual(["opened", "summary", "status", "asked", "answered"]);
  expect(
    kept.threads.find((t) => t.id === "db")!.events.some((x) => "text" in x),
  ).toBe(false);
});

test("a book with a copy of a message in each thread, left in the store, comes back with it kept once", async ($, on) => {
  const { store } = world(on);
  const thread = (id: string, entries: object[]) => ({
    id,
    title: id,
    summary: "",
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    touchedTurn: 0,
    entries,
  });
  store.set(`book:${ID}`, {
    threads: [
      thread("main", [{ kind: "prompt", text: "Plan it", uuid: "u1", at: 2 }]),
      thread("plan", [
        { kind: "event", event: "opened", at: 1 },
        { kind: "prompt", text: "Plan it", uuid: "u1", at: 2, from: ["main"] },
        { kind: "reply", text: "Shared.", uuid: "r1", at: 3 },
      ]),
      thread("other", [
        { kind: "event", event: "opened", at: 1 },
        { kind: "reply", text: "Shared.", uuid: "r1", at: 3 },
      ]),
    ],
    questions: [],
    nextQuestion: 1,
    turn: { n: 1, active: [], touched: [], untagged: [] },
  });
  await start($);
  await $.classic.Stop({ stop_hook_active: true } as never);
  const kept = store.get(`book:${ID}`) as {
    messages: { text: string; threads: string[] }[];
  };
  expect(kept.messages.map((m) => [m.text, m.threads])).toEqual([
    ["Plan it", ["main", "plan"]],
    ["Shared.", ["plan", "other"]],
  ]);
});

test("a reply that shows a shared image keeps the copy snap made then, after the file changes and a later reply shows it again", async ($, on) => {
  const { store } = world(on);
  // snap as the server answers it: the shared file's bytes now, by their hash.
  const shas = ["a".repeat(64), "b".repeat(64)];
  const snapped: string[][] = [];
  on("process.run", async ($, e) => {
    // Any other command fails, so the book stays in the store.
    if (!e.argv.includes("snap"))
      return { value: { exitCode: 1, stdout: "", stderr: "" } } as never;
    const paths = e.argv.slice(e.argv.indexOf("--") + 1);
    snapped.push(paths);
    const sha = shas[snapped.length - 1];
    return {
      value: {
        exitCode: 0,
        stdout: JSON.stringify(
          Object.fromEntries(paths.map((p) => [p, { sha, size: 3 }])),
        ),
        stderr: "",
      },
    } as never;
  });
  await start($);
  await prompt($, "Plot it", "u1");
  await reply($, "[[main]]\nHere: ![runs](shared:charts/runs.png)", "r1");
  await prompt($, "Make it blue", "u2");
  await reply($, "[[main]]\nBlue now: ![runs](shared:charts/runs.png)", "r2");
  await $.classic.Stop({ stop_hook_active: true } as never);
  expect(snapped).toEqual([
    ["shared:charts/runs.png"],
    ["shared:charts/runs.png"],
  ]);
  const kept = store.get(`book:${ID}`) as {
    messages: { uuid?: string; files?: Record<string, { sha?: string }> }[];
  };
  const files = (uuid: string) =>
    kept.messages.find((m) => m.uuid === uuid)?.files;
  expect(files("r1")).toEqual({
    "shared:charts/runs.png": { sha: shas[0], size: 3 },
  });
  expect(files("r2")).toEqual({
    "shared:charts/runs.png": { sha: shas[1], size: 3 },
  });
});

// `threads-server book` as the hooks run it: a save hands the book on stdin, a read asks for the path.
function bookFiles(on: On) {
  const files = new Map<string, string>();
  const path = (id: string) => `/home/u/.claude/threads/books/${id}.json`;
  on("process.run", async ($, e) => {
    const at = e.argv.indexOf("book");
    if (at < 0)
      return { value: { exitCode: 0, stdout: "", stderr: "" } } as never;
    const id = e.argv[at + 1];
    if (!e.argv.includes("--path"))
      files.set(
        path(id),
        JSON.stringify({
          session: id,
          written: NOW,
          book: JSON.parse(e.init?.stdin ?? "null"),
        }),
      );
    return {
      value: { exitCode: 0, stdout: `${path(id)}\n`, stderr: "" },
    } as never;
  });
  on("fs.exists", async ($, e) => ({ value: files.has(e.path) }) as never);
  on("fs.read", async ($, e) => {
    const text = files.get(e.path);
    if (text === undefined) throw new Error("no such file");
    const offset = e.offset ?? 0;
    return {
      value: text.slice(offset, offset + (e.length ?? text.length)),
    } as never;
  });
  return { files, path };
}

test("a save writes the book to the session's own file and takes it out of the store, leaving other sessions' books alone", async ($, on) => {
  const { store } = world(on);
  const { files, path } = bookFiles(on);
  store.set("sessions", { old1: NOW - 2 * 86_400_000 });
  store.set("book:old1", { threads: [] });
  await start($);
  // A copy an earlier save left in the store.
  store.set(`book:${ID}`, { threads: [] });
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await $.classic.Stop({ stop_hook_active: true } as never);
  const kept = JSON.parse(files.get(path(ID))!) as {
    book: { threads: { id: string }[] };
  };
  expect(kept.book.threads.map((t) => t.id)).toEqual(["plan"]);
  expect(store.has(`book:${ID}`)).toBe(false);
  expect(store.has("book:old1")).toBe(true);
  expect(Object.keys(store.get("sessions") as object).sort()).toEqual(
    ["old1", ID].sort(),
  );
});

test("a book that cannot get its own file goes to the store, and a full store deletes no other session's book", async ($, on) => {
  const { store, seen } = world(on);
  const big = { threads: [], filler: "x".repeat(3000) };
  store.set("sessions", { old1: NOW - 2 * 86_400_000, old2: NOW - 86_400_000 });
  store.set("book:old1", big);
  store.set("book:old2", big);
  await start($);
  seen.storeLimit = 6000;
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await $.classic.Stop({ stop_hook_active: true } as never);
  expect(store.has("book:old1")).toBe(true);
  expect(store.has("book:old2")).toBe(true);
});

test("a resumed session in a new process gets its book back from its file", async ($, on) => {
  const { store } = world(on);
  const { files, path } = bookFiles(on);
  const thread = (id: string, title: string) => ({
    id,
    title,
    summary: "",
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    touchedTurn: 0,
    entries: [],
  });
  files.set(
    path(ID),
    JSON.stringify({
      session: ID,
      written: NOW,
      book: {
        threads: [
          thread("main", "The session as a whole"),
          {
            ...thread("plan", "Approve the plan"),
            summary: "Waiting.",
          },
        ],
        questions: [],
        nextQuestion: 1,
        turn: { n: 2, active: [], touched: [], untagged: [] },
      },
    }),
  );
  store.set(`book:${ID}`, { threads: [thread("main", "Stale")] });
  await start($);
  const list = await $.ui.mount(LIST);
  expect((await list.find({ type: "Button", key: "t:plan" }))?.text).toContain(
    "Approve the plan",
  );
  await list.unmount();
});

// A book whose JSON is over the 4 MiB a state value holds: threads with long summaries.
const bigBook = (threads: number) => {
  const thread = (id: string) => ({
    id,
    title: id,
    summary: "s".repeat(200_000),
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    touchedTurn: 0,
    entries: [],
  });
  return {
    threads: [
      thread("main"),
      ...Array.from({ length: threads }, (_, i) => thread(`t${i}`)),
    ],
    questions: [],
    nextQuestion: 1,
    turn: { n: 2, active: [], touched: [], untagged: [] },
  };
};

// The pieces of the book written to the state, by id, as the last write left each.
function bookPieces(on: On) {
  const pieces = new Map<string, string>();
  on(
    "state.set",
    { plugin: "threads", key: "bookParts" } as never,
    async ($, e, next) => {
      const { id, value } = e as never as { id: string; value: string };
      pieces.set(id, value);
      return next(e);
    },
  );
  return pieces;
}

test("a book over the 4 MiB of a state value lives in the state in pieces, and a write keeps every thread", async ($, on) => {
  const { store } = world(on);
  const { files, path } = bookFiles(on);
  const pieces = bookPieces(on);
  files.set(
    path(ID),
    JSON.stringify({ session: ID, written: NOW, book: bigBook(30) }),
  );
  store.set(`book:${ID}`, { threads: [] });
  await start($);
  expect(JSON.stringify(bigBook(30)).length).toBeGreaterThan(4 * 2 ** 20);
  const live = [...pieces.values()].filter((p) => p !== "");
  expect(live.length).toBeGreaterThan(4);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  const list = await $.ui.mount(LIST);
  expect(await list.find({ type: "Button", key: "t:t29" })).toBeDefined();
  expect(await list.find({ type: "Button", key: "t:plan" })).toBeDefined();
  await list.unmount();
  // The write took another bank and blanked the pieces the old head named: one book's pieces are
  // left, beside the mark naming their write, and they join into it.
  const left = [...pieces.entries()].filter(
    ([id, p]) => p !== "" && !id.endsWith(":w"),
  );
  expect(
    [...pieces.entries()].filter(([id, p]) => p !== "" && id.endsWith(":w")),
  ).toHaveLength(1);
  const banks = new Set(left.map(([id]) => id.split(":")[0]));
  expect(banks.size).toBe(1);
  const joined = JSON.parse(
    left
      .sort(([a], [b]) => Number(a.split(":")[1]) - Number(b.split(":")[1]))
      .map(([, p]) => p)
      .join(""),
  ) as { threads: { id: string }[] };
  expect(joined.threads.map((t) => t.id)).toContain("plan");
  expect(joined.threads).toHaveLength(32);
});

// Reads of the book as Claude Code serves them to one dispatch: from the moment `from` gives, until a
// write with ifVersion misses, after which the book key reads what stands. A piece the dispatch wrote
// reads as written; every other piece reads as it stood at that moment.
function staleReads(on: On, pieces: Map<string, string>) {
  let moment:
    | {
        book: unknown;
        parts: Map<string, string>;
        written: Set<string>;
        isMissed: boolean;
      }
    | undefined;
  on(
    "state.get",
    { plugin: "threads", key: "book" } as never,
    async ($, e, next) =>
      moment !== undefined && !moment.isMissed
        ? ({ value: moment.book } as never)
        : next(e),
  );
  on(
    "state.get",
    { plugin: "threads", key: "bookParts" } as never,
    async ($, e, next) => {
      const { id } = e as never as { id: string };
      return moment !== undefined && !moment.written.has(id)
        ? ({ value: { value: moment.parts.get(id), version: 1 } } as never)
        : next(e);
    },
  );
  on(
    "state.set",
    { plugin: "threads", key: "bookParts" } as never,
    async ($, e, next) => {
      moment?.written.add((e as never as { id: string }).id);
      return next(e);
    },
  );
  // The book key as the last write that landed left it.
  let book: unknown;
  on(
    "state.set",
    { plugin: "threads", key: "book" } as never,
    async ($, e, next) => {
      const out = await next(e);
      const set = (out as { value?: { isSet?: boolean; version?: number } })
        .value;
      if (moment !== undefined && set?.isSet === false) moment.isMissed = true;
      if (set?.isSet === true)
        book = {
          value: (e as never as { value: unknown }).value,
          version: set.version,
        };
      return out;
    },
  );
  return {
    // The state as it stands now, for a later dispatch to read.
    take: () => ({ book, parts: new Map(pieces) }),
    from: (at: { book: unknown; parts: Map<string, string> } | undefined) => {
      moment = at && { ...at, written: new Set(), isMissed: false };
    },
  };
}

test("a write of a book in pieces that read the book at an older moment keeps the write that landed meanwhile", async ($, on) => {
  const { store } = world(on);
  const { files, path } = bookFiles(on);
  const pieces = bookPieces(on);
  const reads = staleReads(on, pieces);
  files.set(
    path(ID),
    JSON.stringify({ session: ID, written: NOW, book: bigBook(30) }),
  );
  store.set(`book:${ID}`, { threads: [] });
  await start($);
  const before = reads.take();
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "alpha",
    title: "Alpha",
    status: "Testing.",
  } as never);
  // The next dispatch reads the book as it stood before the write of alpha landed.
  reads.from(before);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "beta",
    title: "Beta",
    status: "Testing.",
  } as never);
  reads.from(undefined);
  const list = await $.ui.mount(LIST);
  expect(await list.find({ type: "Button", key: "t:alpha" })).toBeDefined();
  expect(await list.find({ type: "Button", key: "t:beta" })).toBeDefined();
  expect(await list.find({ type: "Button", key: "t:t29" })).toBeDefined();
  await list.unmount();
});

test("a book that shrinks to fit one state value is whole in the book key again, and its pieces are blank", async ($, on) => {
  const { store } = world(on);
  const { files, path } = bookFiles(on);
  const pieces = bookPieces(on);
  const book = bigBook(30);
  files.set(path(ID), JSON.stringify({ session: ID, written: NOW, book }));
  store.set(`book:${ID}`, { threads: [] });
  await start($);
  expect([...pieces.values()].some((p) => p !== "")).toBe(true);
  for (let i = 0; i < 30; i++)
    await $.tool.call({
      tool: "mcp__threads__thread",
      id: `t${i}`,
      summary: "Short.",
    } as never);
  expect([...pieces.values()].every((p) => p === "")).toBe(true);
  const list = await $.ui.mount(LIST);
  expect(await list.find({ type: "Button", key: "t:t29" })).toBeDefined();
  await list.unmount();
});

test(
  "the band turned off draws the engine's own, with questions waiting and threads unread",
  { options: { band: false } },
  async ($, on) => {
    world(on);
    on("ui.render", async ($, e) => {
      const { Text } = $.ui.resolve(e);
      return <Text>engine</Text>;
    });
    await start($);
    await $.tool.call({
      tool: "mcp__threads__thread",
      id: "plan",
      title: "Plan",
    } as never);
    await $.tool.call({
      tool: "mcp__threads__ask",
      thread: "plan",
      question: "Approve?",
    } as never);
    await prompt($, "go", "p1");
    await reply($, "[[plan]]\nNews.", "r1");
    const band = await $.ui.mount({
      plugin: "threads",
      component: "AbovePrompt",
      requestId: "band",
      surface: "terminal",
      props: {
        hasSurvey: false,
        isCollapsed: false,
        isWorking: false,
        maxRows: 5,
        bodyColumns: 80,
        scroll: { offset: 0, bodyRows: 5 },
      },
    } as never);
    expect(await band.find({ type: "Text", text: "engine" })).toBeDefined();
    expect(await band.find({ key: "t:plan" })).toBeUndefined();
    await band.unmount();
  },
);

test("the band's fold toggle sits at the far right of its first row, after a gap, in both layouts", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "plan",
    question: "Approve?",
  } as never);
  const band = await $.ui.mount({
    plugin: "threads",
    component: "AbovePrompt",
    requestId: "band",
    surface: "terminal",
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 5,
      bodyColumns: 80,
      scroll: { offset: 0, bodyRows: 5 },
    },
  } as never);
  type Node = {
    type?: string;
    props?: { key?: string; flexGrow?: number };
    children?: unknown[];
  };
  // The row holding the toggle, and what ends it: the last two of its children.
  const ending = async () => {
    const find = (n: unknown): Node | undefined => {
      const x = n as Node;
      if (x === null || typeof x !== "object") return undefined;
      if (x.children?.some((c) => (c as Node)?.props?.key === "band:fold"))
        return x;
      for (const c of x.children ?? []) {
        const hit = find(c);
        if (hit !== undefined) return hit;
      }
      return undefined;
    };
    const row = find(await band.drawn());
    return (row?.children ?? [])
      .slice(-2)
      .map((c) => [
        (c as Node).type,
        (c as Node).props?.key,
        (c as Node).props?.flexGrow,
      ]);
  };
  const expected = [
    ["Box", "band:gap", 1],
    ["Button", "band:fold", undefined],
  ];
  expect(await ending()).toEqual(expected);
  expect((await band.find({ key: "band:fold" }))?.text).toContain("one line");
  await band.press({ key: "band:fold" });
  expect((await band.find({ key: "band:fold" }))?.text).toContain("list");
  expect(await ending()).toEqual(expected);
  await band.unmount();
});

// A row of the main view drawn through the plugin: what it draws, as text, or "" for nothing.
const drawnRow = async (
  $: Dollar,
  component: string,
  requestId: string,
  props: object,
  viewport?: object,
) => {
  const row = await $.ui.mount({
    plugin: "threads",
    component,
    requestId,
    surface: "terminal",
    props,
    ...(viewport === undefined ? {} : { viewport }),
  } as never);
  const texts = (await row.findAll({})).flatMap((x) =>
    typeof x.text === "string" && x.text !== "" ? [x.text] : [],
  );
  await row.unmount();
  return texts.join("\n");
};

test("while a subagent's transcript is in view, the band and the rows draw as the engine's, and a prompt goes on untouched", async ($, on) => {
  const { clock, seen } = world(on);
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine {(e.props as { text?: string }).text ?? ""}</Text>;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await prompt($, "go", "p1");
  await reply($, "[[plan]]\nStep one.", "r1");
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  await pane.unmount();
  const row = (requestId: string, text: string) =>
    drawnRow($, "AssistantMessage", requestId, { text, isFirstOfReply: true });
  // Filtered, a row of no thread draws nothing.
  expect(await row("a1", "The agent's report.")).toBe("");
  const agentBand = await $.ui.mount({
    ...LIST,
    props: { ...LIST.props, view: { agentId: "agent-1" } },
  } as never);
  expect((await agentBand.findAll({})).some((x) => x.text === "engine ")).toBe(
    true,
  );
  await clock.advance(100);
  expect(await row("a1", "The agent's report.")).toBe(
    "engine The agent's report.",
  );
  // Typed while filtered, a prompt would open with the filter's tag.
  await $.prompt.submit({
    text: "carry on",
    origin: { kind: "composer" },
  } as never);
  expect(seen.prompts.at(-1)).toBe("carry on");
  await agentBand.unmount();
  // Back on the main conversation, the filter holds again.
  const mainBand = await $.ui.mount(LIST);
  await clock.advance(100);
  expect(await row("a1", "The agent's report.")).toBe("");
  await mainBand.unmount();
});

test("an ask whose question the rows' state lacks draws its card from the book", async ($, on) => {
  const { clock } = world(on);
  on("state.set", async ($, e, next) => {
    // The question's member is written as holding nothing, as a write that never landed leaves it.
    if ((e as { key?: string }).key === "questions")
      return next({
        ...(e as object),
        value: { shape: "questions-1", value: null },
      } as never);
    return next(e);
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await filterTo($, "db");
  const output = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  await clock.advance(100);
  const row = await $.ui.mount({
    plugin: "threads",
    component: "ToolUse",
    requestId: "t1",
    surface: "terminal",
    props: {
      tool_use_id: "t1",
      tool: "mcp__threads__ask",
      input: {},
      output,
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
    },
  } as never);
  expect(
    await row.find({ type: "Text", text: /Waiting on you/ }),
  ).toBeDefined();
  await row.unmount();
});

test("filtered to a thread, the main view draws only what the thread holds, and the rows that belong to no thread draw nothing", async ($, on) => {
  world(on);
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine {(e.props as { text?: string }).text ?? ""}</Text>;
  });
  await start($);
  for (const id of ["plan", "other"])
    await $.tool.call({ tool: "mcp__threads__thread", id, title: id } as never);
  await prompt($, "go", "p1");
  const mixed = "Lead.\n\n[[plan]]\nStep one.\n\n[[other]]\nAside.";
  await reply($, mixed, "r1");
  // Claude files the untagged lead under plan: it counts as plan's.
  await $.tool.call({
    tool: "mcp__threads__file",
    threads: ["plan"],
  } as never);
  await prompt($, "[[plan]] more", "p2");
  await reply($, "[[other]]\nOnly other.", "r2");
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  const assistant = (requestId: string, text: string, viewport?: object) =>
    drawnRow(
      $,
      "AssistantMessage",
      requestId,
      { text, isFirstOfReply: true },
      viewport,
    );
  const r1 = await assistant("r1", mixed);
  expect(r1).toContain("Lead.");
  expect(r1).toContain("Step one.");
  expect(r1).not.toContain("Aside.");
  expect(await assistant("r2", "[[other]]\nOnly other.")).toBe("");
  const user = (requestId: string, text: string) =>
    drawnRow($, "UserMessage", requestId, {
      text,
      origin: { kind: "composer" },
      isExpanded: true,
    });
  expect(await user("p2", "[[plan]] more")).toContain("engine");
  expect(await user("p1", "go")).toBe("");
  // Another tool's call, a turn's duration and a background task's notice draw nothing.
  const call = { isRunning: false, isErrored: false, isInterrupted: false };
  expect(
    await drawnRow($, "ToolUse", "t1", { ...call, tool: "Bash", input: {} }),
  ).toBe("");
  expect(
    await drawnRow($, "TurnDuration", "d1", {
      word: "Baked",
      durationMs: 3000,
    }),
  ).toBe("");
  expect(
    await drawnRow($, "UserMessage", "n1", {
      text: "Task done",
      origin: { kind: "task-notification" },
      isExpanded: false,
    }),
  ).toBe("");
  // A threads call that changed plan says how, dim, in its place.
  expect(
    await drawnRow($, "ToolUse", "t2", {
      ...call,
      tool: "mcp__threads__thread",
      input: { id: "plan", status: "Testing the parser." },
      output: "Updated [[plan]].",
    }),
  ).toBe("◇ status: Testing the parser.");
  expect(
    await drawnRow($, "ToolUse", "t3", {
      ...call,
      tool: "mcp__threads__thread",
      input: { id: "other", status: "Elsewhere." },
      output: "Updated [[other]].",
    }),
  ).toBe("");
  // The terminal's main screen has printed its rows into scrollback already: there the main view is
  // never filtered.
  const main = { columns: 100, rows: 40, isFullscreen: false };
  expect(await assistant("r2", "[[other]]\nOnly other.", main)).toContain(
    "Only other.",
  );
  // Pressed again, the row shows the whole conversation.
  await pane.press({ key: "t:plan" });
  expect(await user("p1", "go")).toContain("engine");
  expect(
    await drawnRow($, "ToolUse", "t1", { ...call, tool: "Bash", input: {} }),
  ).toContain("engine");
  await pane.unmount();
});

test("on the terminal's main screen, a press in the list says the main view filters only in the fullscreen layout", async ($, on) => {
  const { seen } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  const pane = await $.ui.mount({
    ...LIST,
    props: { ...LIST.props, placement: "inline" },
    viewport: { columns: 100, rows: 40, isFullscreen: false },
  } as never);
  await pane.press({ key: "t:plan" });
  expect(seen.toasts.at(-1)).toContain("fullscreen");
  const band = await $.ui.mount(BAND as never);
  expect(await showing(band)).toBe("all");
  await Promise.all([pane, band].map((m) => m.unmount()));
});

test("the band shows what the main view is filtered to, its status and what it is about, and show all ends it", async ($, on) => {
  const { seen } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Parser plan",
    summary: "Rewrites the parser in two steps.",
    status: "Testing the lexer.",
  } as never);
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  const band = await $.ui.mount(BAND as never);
  const head = (await band.find({ key: "band:filter" }))?.text ?? "";
  expect(head).toMatch(/^ plan  Parser plan/);
  expect(head).not.toContain("Showing");
  // A rule in the prompt box's color across the band's top, and a dim one under the filter's section.
  const rules = await band.findAll({ type: "Text", text: /^─+$/ });
  expect(rules.map((r) => r.props.color ?? "dim")).toEqual([
    "promptBorder",
    "dim",
  ]);
  expect(head).toContain("Testing the lexer.");
  expect(head).not.toContain("What you send goes to");
  expect(head).not.toContain("Rewrites the parser");
  await band.press({ key: "band:about" });
  expect((await band.find({ key: "band:filter" }))?.text).toContain(
    "Rewrites the parser in two steps.",
  );
  // A message typed while filtered, naming no thread, goes to the filter's thread; one that names
  // another goes there.
  await prompt($, "go ahead", "p1");
  expect(seen.prompts.at(-1)).toBe("[[plan]] go ahead");
  await prompt($, "[[main]] an aside", "p2");
  expect(seen.prompts.at(-1)).toBe("[[main]] an aside");
  // A slash command with no command set keeps its text; a path is no command.
  await prompt($, "/reload-plugins", "p4");
  expect(seen.prompts.at(-1)).toBe("/reload-plugins");
  expect(seen.contexts.at(-1) ?? []).toEqual([]);
  // Handed to a running turn as text, it never runs: the person and Claude are told so.
  await $.prompt.submit({
    text: "/reload-plugins",
    origin: { kind: "composer" },
    turnId: "t1",
  } as never);
  expect(seen.prompts.at(-1)).toBe("/reload-plugins");
  expect(seen.contexts.at(-1)?.join("\n")).toContain(
    "it did not run and will not",
  );
  expect(seen.toasts.at(-1)).toContain(
    "/reload-plugins reached Claude as text while it worked",
  );
  await prompt($, "/compact keep the plan", "p5");
  expect(seen.prompts.at(-1)).toBe("/compact keep the plan");
  await prompt($, "/src/parser.py fails", "p6");
  expect(seen.prompts.at(-1)).toBe("[[plan]] /src/parser.py fails");
  await band.press({ key: "band:all" });
  expect(await showing(band)).toBe("all");
  await prompt($, "and now", "p3");
  expect(seen.prompts.at(-1)).toBe("and now");
  await Promise.all([pane, band].map((m) => m.unmount()));
});

test("/threads hides the band and shows the whole conversation, and shows the band again; a link's filter shows it too", async ($, on) => {
  const { seen } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Parser plan",
  } as never);
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  const band = await $.ui.mount(BAND as never);
  expect(await showing(band)).toBe("[[plan]]");
  const hid = await $.command.run({ command: "threads", args: "" } as never);
  expect((hid as { text?: string }).text).toContain("the band is hidden");
  // Hidden, the band draws none of its own, and a message goes on unfiltered.
  expect(await band.find({ key: "band:filter" })).toBeUndefined();
  expect(await pane.find({ key: "t:plan" })).toBeUndefined();
  await prompt($, "go ahead", "p1");
  expect(seen.prompts.at(-1)).toBe("go ahead");
  const shown = await $.command.run({ command: "threads", args: "" } as never);
  expect((shown as { text?: string }).text).toContain("the band is shown");
  expect(await pane.find({ key: "t:plan" })).toBeDefined();
  expect(await showing(band)).toBe("all");
  // A tag in the conversation filters, and so shows the band again.
  await $.command.run({ command: "threads", args: "" } as never);
  const row = await $.ui.mount({
    plugin: "threads",
    component: "AssistantMessage",
    requestId: "r1",
    surface: "terminal",
    props: { text: "As [[plan]] says.", isFirstOfReply: true },
  } as never);
  await row.press({
    key: "tags",
    link: { href: "https://threads.invalid/ref/plan" },
  } as never);
  expect(await showing(band)).toBe("[[plan]]");
  await Promise.all([pane, band, row].map((m) => m.unmount()));
});

test("filtered, the band lists the filter's waiting questions, a line each that moves the main view to its card", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  for (const question of ["Which parser?", "Which lexer?"])
    await $.tool.call({
      tool: "mcp__threads__ask",
      thread: "plan",
      question,
      options: [{ label: "Pratt", recommended: true }, { label: "Other" }],
    } as never);
  // Unfiltered, the band lists none of them.
  let band = await $.ui.mount(BAND as never);
  expect(await band.find({ key: "band:cards" })).toBeUndefined();
  await band.unmount();
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  band = await $.ui.mount(BAND as never);
  expect((await band.find({ key: "band:line:q1" }))?.text).toContain(
    "q1 Which parser?",
  );
  expect((await band.find({ key: "band:line:q2" }))?.text).toContain(
    "q2 Which lexer?",
  );
  // No card: what the band draws is a line per question.
  expect(await band.find({ key: "opt:q1:0" })).toBeUndefined();
  await band.press({ key: "band:jump:q1" });
  expect(await showing(band)).toBe("[[plan]]");
  // Filtered to a question, only its line shows.
  await pane.press({ key: "x:plan" });
  await pane.press({ key: "s:q2" });
  expect(await showing(band)).toBe("q2 in [[plan]]");
  expect(await band.find({ key: "band:line:q2" })).toBeDefined();
  expect(await band.find({ key: "band:line:q1" })).toBeUndefined();
  await Promise.all([pane, band].map((m) => m.unmount()));
});

test("filtered, the band marks what each question has drafted, and Send answers above its lines puts them in the prompt box for Enter to send", async ($, on) => {
  const { seen, clock } = world(on);
  seen.box = "";
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  const rows = [];
  for (const [i, question] of [
    "Parser?",
    "Lexer?",
    "Printer?",
    "Linter?",
  ].entries()) {
    const output = await $.tool.call({
      tool: "mcp__threads__ask",
      thread: "plan",
      question,
      options: [{ label: "Yes" }, { label: "No" }],
    } as never);
    rows.push(await askRow($, output, `t${i + 1}`));
  }
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  const band = await $.ui.mount(BAND as never);
  // The two marks lead each line, before the id.
  const marks = async (id: string) =>
    (await band.find({ key: `band:line:${id}` }))?.text?.slice(0, 2);
  // Nothing drafted: no marks, and no Send answers.
  expect(await marks("q1")).toBe("  ");
  expect(await band.find({ key: "band:send" })).toBeUndefined();
  // q1 picks only, q2 a note only, q3 both; q4 nothing.
  await rows[0].press({ key: "opt:q1:0" });
  await rows[2].press({ key: "opt:q3:1" });
  await rows[1].press({ key: "note:q2" });
  await rows[2].press({ key: "note:q3" });
  seen.box = "q2: Why not both?\nq3: Later.";
  await $.prompt.submit({
    text: seen.box,
    origin: { kind: "composer" },
  } as never);
  await clock.advance(300);
  expect(await marks("q1")).toBe("✓ ");
  expect(await marks("q2")).toBe(" ✎");
  expect(await marks("q3")).toBe("✓✎");
  expect(await marks("q4")).toBe("  ");
  expect(
    (await band.findAll({ type: "Text", text: "✓ " })).map(
      (x) => x.props.color,
    ),
  ).toEqual(["suggestion"]);
  expect((await band.find({ key: "band:line:q1" }))?.text).toContain(
    "q1 Parser?",
  );
  // Send answers counts the thread's drafted answers and puts them in the prompt box, below what it
  // holds; the plugin sends nothing itself, and the drafts stay on their cards.
  const send = await band.find({ type: "Button", key: "band:send" });
  expect(send?.props.label).toBe("Send 3 answers");
  expect(send?.props.variant).toBe("primary");
  const sent = seen.prompts.length;
  seen.box = "About the plan:";
  await band.press({ key: "band:send" });
  const message = "[[plan]]\nq1: Yes\nq2: Why not both?\nq3: No (Later.)";
  expect(seen.box).toBe(`About the plan:\n${message}`);
  expect(seen.prompts).toHaveLength(sent);
  expect(await marks("q3")).toBe("✓✎");
  expect(
    await rows[2].find({ type: "Text", text: /Your answer is in the prompt/ }),
  ).toBeDefined();
  // Pressed again, it adds no second copy.
  await band.press({ key: "band:send" });
  expect(seen.box).toBe(`About the plan:\n${message}`);
  // Enter sends the box as it reads, the picks not joined in again, and the drafts are done with.
  await $.prompt.submit({
    text: seen.box,
    origin: { kind: "composer" },
  } as never);
  seen.box = "";
  expect(seen.prompts.at(-1)).toBe(`About the plan:\n${message}`);
  await $.session.append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: seen.prompts.at(-1) }],
    },
    door: "prompt",
    origin: { kind: "composer" },
    uuid: "p1",
  } as never);
  // Sent, they wait on Claude and leave the band; q4 still waits, and nothing is drafted.
  expect(await band.find({ key: "band:line:q1" })).toBeUndefined();
  expect(await marks("q4")).toBe("  ");
  expect(await band.find({ key: "band:send" })).toBeUndefined();
  await Promise.all([pane, band, ...rows].map((m) => m.unmount()));
});

test("answers Send answers put in the prompt box and the person took out stay drafted on their cards", async ($, on) => {
  const { seen } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await filterTo($, "db");
  const asked = await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  const card = await askRow($, asked);
  await card.press({ key: "opt:q1:1" });
  const band = await $.ui.mount(SENDER as never);
  await band.press({ key: "band:send" });
  expect(seen.box).toBe("[[db]] q1: SQLite");
  // The person sends something else instead: the card keeps its pick, and Send answers puts it back.
  await $.prompt.submit({
    text: "[[db]] what about Redis?",
    origin: { kind: "composer" },
  } as never);
  seen.box = "";
  expect(seen.prompts.at(-1)).toBe("[[db]] what about Redis?");
  expect(
    await card.find({ type: "Text", text: /Your answer is in the prompt/ }),
  ).toBeUndefined();
  expect(
    (await card.find({ type: "Button", key: "opt:q1:1" }))?.text,
  ).toContain("(•) SQLite");
  await band.press({ key: "band:send" });
  expect(seen.box).toBe("[[db]] q1: SQLite");
  await Promise.all([band, card].map((m) => m.unmount()));
});

test("filtered, the band draws inverted the ids of the questions whose rows are on screen", async ($, on) => {
  const { clock } = world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  const asked = [];
  for (const question of ["Which parser?", "Which lexer?"])
    asked.push(
      await $.tool.call({
        tool: "mcp__threads__ask",
        thread: "plan",
        question,
        options: [{ label: "Pratt" }, { label: "Other" }],
      } as never),
    );
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  await pane.press({ key: "x:plan" });
  const band = await $.ui.mount(BAND as never);
  const inverted = async (id: string) =>
    (await band.findAll({ type: "Text", text: new RegExp(`^${id}\s*$`) })).map(
      (x) => x.props.inverse === true,
    );
  expect(await inverted("q2")).toEqual([false, false]);
  // q2's card comes on screen: its id is inverted in the band's line and the list's subthread row.
  let row = await askRow($, asked[1], "t2", { first: 0, last: 5, of: 6 });
  await clock.advance(100);
  expect(await inverted("q2")).toEqual([true, true]);
  expect(await inverted("q1")).toEqual([false, false]);
  await row.unmount();
  // Scrolled off, it is not.
  row = await askRow($, asked[1], "t2", null);
  await clock.advance(100);
  expect(await inverted("q2")).toEqual([false, false]);
  await row.unmount();
  // Unfiltered, nothing is inverted for being on screen.
  row = await askRow($, asked[1], "t2", { first: 0, last: 5, of: 6 });
  await pane.press({ key: "t:plan" });
  expect(
    (await band.findAll({ type: "Text", text: /^q2\s*$/ })).map(
      (x) => x.props.inverse === true,
    ),
  ).toEqual([false]);
  await Promise.all([row, pane, band].map((m) => m.unmount()));
});

test("filtered, the Unread line marks the first message that was unread when the filter came", async ($, on) => {
  const { clock } = world(on);
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine</Text>;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await prompt($, "go", "p1");
  await reply($, "[[plan]]\nRead 1.", "r1");
  await $.tool.call({
    tool: "mcp__threads__file",
    threads: ["plan"],
    prompts: true,
  } as never);
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  const onScreen = { first: 0, last: 1, of: 2 };
  const seen = await replyRow($, "r1", "[[plan]]\nRead 1.", onScreen);
  await clock.advance(1000);
  await seen.unmount();
  await pane.press({ key: "t:plan" });
  await prompt($, "[[plan]] more", "p2");
  await reply($, "[[plan]]\nNew 2.", "r2");
  await prompt($, "[[plan]] again", "p3");
  await reply($, "[[plan]]\nNew 3.", "r3");
  await pane.press({ key: "t:plan" });
  const has = async (requestId: string, text: string) => {
    const row = await replyRow($, requestId, text);
    const line = await row.find({ key: "unread" });
    await row.unmount();
    return line !== undefined;
  };
  expect(await has("r1", "[[plan]]\nRead 1.")).toBe(false);
  expect(await has("r2", "[[plan]]\nNew 2.")).toBe(true);
  expect(await has("r3", "[[plan]]\nNew 3.")).toBe(false);
  // Read as it shows, the line stays where it was until the filter changes.
  const r2 = await replyRow($, "r2", "[[plan]]\nNew 2.", onScreen);
  await clock.advance(1000);
  expect(await r2.find({ key: "unread" })).toBeDefined();
  await r2.unmount();
  await pane.unmount();
});

test("filtering moves the main view: the first unread message near the middle, the latest at the foot, and back, the top row it had", () => {
  const book: Book = {
    ...emptyBook(),
    threads: [
      ...emptyBook().threads,
      {
        id: "plan",
        title: "Plan",
        summary: "",
        status: "open",
        createdAt: 0,
        updatedAt: 0,
        touchedTurn: 0,
        events: [],
      },
    ],
  };
  // Ten replies of four lines each, the first six read.
  let b = book;
  for (let i = 1; i <= 10; i++)
    b = recordReply(
      startTurn(b, undefined, undefined, i),
      `[[plan]]\nLine ${i}a\nLine ${i}b\nLine ${i}c\nLine ${i}d`,
      `r${i}`,
      i,
    );
  b = markRead(
    b,
    b.messages.slice(0, 6).map((m) => m.id),
  );
  const boot = { before: 0, kept: [] };
  const size = { rows: 30, columns: 80 };
  const plan = { thread: "plan" };
  // Above the first unread, r7, the rows that come to half the screen go to the top.
  expect(scrollFor(b, boot, plan, new Set(), size)).toEqual({
    to: { requestId: "r4" },
    block: "start",
  });
  // A row too tall to leave it on screen above it: its own row goes to the middle.
  const tall = { rows: 8, columns: 80 };
  expect(scrollFor(b, boot, plan, new Set(), tall)).toEqual({
    to: { requestId: "r7" },
    block: "center",
  });
  // All read, the latest row goes to the foot.
  const all = markRead(
    b,
    b.messages.map((m) => m.id),
  );
  expect(scrollFor(all, boot, plan, new Set(), size)).toEqual({
    to: { requestId: "r10" },
    block: "end",
  });
  // Shown whole again, the earliest row the filter had on screen stays at the top.
  expect(scrollFor(b, boot, undefined, new Set(["r9", "r8"]), size)).toEqual({
    to: { requestId: "r8" },
    block: "start",
  });
  expect(scrollFor(b, boot, undefined, new Set(), size)).toBeUndefined();
});

test("a compaction notes what the compacted conversation kept, and a process that starts on it draws the rest above the first row while filtered", async ($, on) => {
  const { store } = world(on);
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine</Text>;
  });
  on("session.compact", async () => ({
    messages: [
      { role: "user", text: "Summary of the session.", toolUses: [] },
      { role: "assistant", text: "[[plan]]\nKept step.", toolUses: [] },
    ],
  }));
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "plan",
    title: "Plan",
  } as never);
  await prompt($, "[[plan]] start", "p1");
  await reply($, "[[plan]]\nOld step.", "r1");
  await prompt($, "[[plan]] go on", "p2");
  await reply($, "[[plan]]\nKept step.", "r2");
  await $.session.compact({
    trigger: "manual",
    messages: [{ role: "user", text: "[[plan]] start", toolUses: [] }],
  } as never);
  await $.classic.Stop({ stop_hook_active: true } as never);
  const kept = store.get(`book:${ID}`) as {
    compacted?: { before: number; kept: number[] };
    messages: { id: number; text: string }[];
  };
  expect(kept.compacted?.kept).toEqual(
    kept.messages.filter((m) => m.text === "Kept step.").map((m) => m.id),
  );
  // This process drew every row itself, so it draws no Earlier block.
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  expect(
    await drawnRow($, "AssistantMessage", "r2", {
      text: "[[plan]]\nKept step.",
      isFirstOfReply: true,
    }),
  ).not.toContain("Earlier in");
  await pane.unmount();
});

test("a process that starts on a compacted session draws, while filtered, the entries the compaction dropped above the first row it draws", async ($, on) => {
  const { store } = world(on);
  on("ui.render", async ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine</Text>;
  });
  let b = emptyBook();
  b = changeThread(b, { id: "plan", title: "Plan" }, 1).book;
  b = startTurn(b, "[[plan]] start", "p1", 2);
  b = recordReply(b, "[[plan]]\nOld step.", "r1", 3);
  b = startTurn(b, "[[plan]] go on", "p2", 4);
  b = recordReply(b, "[[plan]]\nKept step.", "r2", 5);
  b = noteCompaction(b, ["[[plan]]\nKept step."]);
  b = startTurn(b, "[[plan]] after", "p3", 6);
  store.set(`book:${ID}`, b);
  await start($);
  const pane = await $.ui.mount(LIST);
  await pane.press({ key: "t:plan" });
  // The first row this process draws is the reply the compaction kept: the Earlier block is above it.
  const top = await drawnRow($, "AssistantMessage", "r2", {
    text: "[[plan]]\nKept step.",
    isFirstOfReply: true,
  });
  expect(top).toContain("Earlier in [[plan]]");
  expect(top).toContain("Old step.");
  expect(top).toContain("[[plan]] start");
  expect(top.indexOf("Old step.")).toBeLessThan(top.indexOf("Kept step."));
  expect(
    await drawnRow($, "UserMessage", "p3", {
      text: "[[plan]] after",
      origin: { kind: "composer" },
      isExpanded: true,
    }),
  ).not.toContain("Earlier in");
  // Shown whole, the main view draws no Earlier block.
  await pane.press({ key: "t:plan" });
  expect(
    await drawnRow($, "AssistantMessage", "r2", {
      text: "[[plan]]\nKept step.",
      isFirstOfReply: true,
    }),
  ).not.toContain("Earlier in");
  await pane.unmount();
});

test("a message the browser queued reaches Claude as the person's own prompt, and is acked once submitted", async ($, on) => {
  const { seen } = world(on);
  const spawned: string[][] = [];
  on("process.spawn", async function* ($, e) {
    spawned.push([...e.argv]);
    // A line can come in pieces; the same message printed again is delivered once.
    yield {
      stream: "stdout",
      text: '{"id": 7, "text": "[[db]] q1: SQL',
    } as never;
    yield {
      stream: "stdout",
      text: 'ite"}\n{"id": 7, "text": "[[db]] q1: SQLite"}\n',
    } as never;
    yield {
      stream: "stderr",
      text: '{"id": 8, "text": "not a message"}\n',
    } as never;
    return { value: { code: 0 } } as never;
  });
  const ran: string[][] = [];
  on("process.run", async ($, e) => {
    // The shared folder the start makes is no part of the outbox's work.
    if (!e.argv.includes("shared") && !e.argv.includes("book"))
      ran.push([...e.argv]);
    // No book file: the book stays in the store, where the test reads it.
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  await start($);
  // The follower runs on after the start, so the test waits for its ack.
  for (let i = 0; i < 200 && ran.length === 0; i++)
    await new Promise((resolve) =>
      (
        globalThis as unknown as {
          setTimeout: (f: (v?: unknown) => void, ms: number) => unknown;
        }
      ).setTimeout(resolve, 10),
    );
  expect(spawned).toHaveLength(1);
  expect(spawned[0]?.slice(0, 2)).toEqual(["python3", "-I"]);
  expect(spawned[0]?.slice(-2)).toEqual(["follow", ID]);
  expect(seen.prompts.filter((p) => p === "[[db]] q1: SQLite")).toHaveLength(1);
  expect(seen.origins).toContainEqual(
    expect.objectContaining({ kind: "plugin", asUser: true }),
  );
  // The follower claims the message, so that the page can no longer discard it, then submits and acks it.
  expect(ran.map((a) => a.slice(-3))).toEqual([
    ["claim", ID, "7"],
    ["ack", ID, "7"],
  ]);
});

// A real wait, for a test that lets the follower run.
const wait = (ms: number) =>
  new Promise<void>((resolve) =>
    (
      globalThis as unknown as {
        setTimeout: (f: () => void, ms: number) => unknown;
      }
    ).setTimeout(resolve, ms),
  );

test("a message submitted before a reload, and not yet entered, is acked by the new follower and not submitted again", async ($, on) => {
  const { seen } = world(on);
  // The submission waits, as one made during a turn waits for the prompt to enter.
  let release = () => {};
  seen.hold = new Promise<void>((resolve) => (release = resolve));
  let spawns = 0;
  // Each follower is printed the entry, which nobody has acked yet.
  on("process.spawn", async function* () {
    spawns++;
    yield {
      stream: "stdout",
      text: '{"id": 5, "text": "mark a whole thread read"}\n',
    } as never;
    return { value: { code: 0 } } as never;
  });
  const acks: string[] = [];
  on("process.run", async ($, e) => {
    if (e.argv.includes("ack")) acks.push(...e.argv.slice(-1));
    return { value: { exitCode: 0, stdout: "", stderr: "" } } as never;
  });
  await start($);
  for (let i = 0; i < 200 && spawns === 0; i++) await wait(10);
  await wait(30);
  // A reload: the module starts again, with a follower of its own, while the submission waits.
  await start($);
  for (let i = 0; i < 200 && acks.length === 0; i++) await wait(10);
  expect(spawns).toBe(2);
  expect(acks).toEqual(["5"]);
  release();
  for (let i = 0; i < 200 && acks.length < 2; i++) await wait(10);
  await wait(30);
  expect(seen.prompts).toEqual(["mark a whole thread read"]);
});

test("a message Claude Code drops after an interrupt stays queued, held for the page, and goes in once a turn ends", async ($, on) => {
  const { seen, store } = world(on);
  seen.stopped = "the session was stopped and nobody has sent input since";
  on("turn.complete", async () => ({ text: "" }));
  const logged: string[] = [];
  on("ui.log", async ($, e) => {
    logged.push(e.text);
    return { value: undefined } as never;
  });
  let spawns = 0;
  // Each follower is printed what nobody has acked: the message, and a draft queued after it.
  on("process.spawn", async function* () {
    spawns++;
    yield {
      stream: "stdout",
      text: '{"id": 3, "text": "[[db]] Which index?"}\n{"id": 4, "text": "[[db]] And the cache?"}\n{"id": 5, "kind": "draft", "question": "q1", "draft": null}\n',
    } as never;
    for (;;) await wait(1000);
  });
  const acks: string[] = [];
  on("process.run", async ($, e) => {
    if (e.argv.includes("ack"))
      acks.push(...e.argv.slice(e.argv.indexOf("ack") + 2));
    return { value: { exitCode: 0, stdout: "", stderr: "" } } as never;
  });
  await start($);
  for (let i = 0; i < 200 && !store.has(`held:${ID}`); i++) await wait(10);
  await wait(30);
  // Neither message is acked or entered, and the second never went ahead of the first; the draft applies.
  expect(seen.prompts).toEqual([]);
  expect(acks).toEqual(["5"]);
  expect(store.get(`held:${ID}`)).toEqual(
    expect.objectContaining({ reason: seen.stopped }),
  );
  expect(seen.toasts.filter((t) => t.includes("held"))).toHaveLength(1);
  expect(logged.filter((t) => t.includes(seen.stopped!))).toHaveLength(1);
  // The person types; once that turn ends, the follower tries again, and both go in, in order.
  seen.stopped = undefined;
  await $.turn.complete({
    turnId: "turn-1",
    reason: "answer",
    answer: "",
    durationMs: 1,
    isAborted: false,
  } as never);
  for (let i = 0; i < 200 && acks.length < 3; i++) await wait(10);
  expect(spawns).toBe(2);
  expect(seen.prompts).toEqual([
    "[[db]] Which index?",
    "[[db]] And the cache?",
  ]);
  expect(acks).toEqual(["5", "3", "4"]);
  expect(store.has(`held:${ID}`)).toBe(false);
});

test("a reload the page asks for is acked before it runs, and runs once though the reload starts a new follower", async ($, on) => {
  world(on);
  let spawns = 0;
  // Each follower is printed the entry, as one that saw it before the ack landed would be.
  on("process.spawn", async function* () {
    spawns++;
    yield {
      stream: "stdout",
      text: '{"id": 9, "kind": "command", "command": "reload-plugins"}\n{"id": 10, "kind": "command", "command": "clear"}\n',
    } as never;
    return { value: { code: 0 } } as never;
  });
  const order: string[] = [];
  on("process.run", async ($, e) => {
    if (e.argv.includes("ack")) order.push(`ack ${e.argv.at(-1)}`);
    return { value: { exitCode: 0, stdout: "", stderr: "" } } as never;
  });
  // The reload replaces the module: the old follower's call settles only once the new module started.
  let reloaded = () => {};
  const reloading = new Promise<void>((resolve) => (reloaded = resolve));
  on("command.run", async ($, e) => {
    order.push(`run ${e.command}`);
    await reloading;
    return { text: "" } as never;
  });
  await start($);
  for (let i = 0; i < 200 && !order.includes("run reload-plugins"); i++)
    await wait(10);
  // The reload starts the module again, whose follower is printed the entry once more.
  await start($);
  reloaded();
  for (let i = 0; i < 200 && spawns < 2; i++) await wait(10);
  await wait(50);
  expect(order).toEqual(["ack 9", "run reload-plugins", "ack 9"]);
});

// A follower printed the page's reload, then a message the person sent after it, and a read mark: what
// each follower is printed, what the outbox heard, and the reload's run, which Claude Code holds until
// the session is idle, as it does while a turn runs, until the test lets it run.
function reloadThenMessage(on: On) {
  const seen = { spawns: 0, outbox: [] as string[], runs: 0 };
  const acked = new Set<number>();
  // Each follower is printed what nobody has acked yet.
  on("process.spawn", async function* () {
    seen.spawns++;
    const entries = [
      { id: 9, kind: "command", command: "reload-plugins" },
      { id: 10, text: "Sort the photos by date", newThread: true },
      { id: 11, kind: "read", ids: [1] },
    ].filter((m) => !acked.has(m.id));
    yield {
      stream: "stdout",
      text: entries.map((m) => `${JSON.stringify(m)}\n`).join(""),
    } as never;
    for (;;) await wait(1000);
  });
  on("process.run", async ($, e) => {
    const verb = ["claim", "unclaim", "ack"].find((v) => e.argv.includes(v));
    if (verb !== undefined) {
      const ids = e.argv.slice(e.argv.indexOf(verb) + 2);
      seen.outbox.push(`${verb} ${ids.join(" ")}`);
      if (verb === "ack") for (const id of ids) acked.add(Number(id));
    }
    // No book file: the book stays in the store.
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  let ran = () => {};
  const running = new Promise<void>((resolve) => (ran = resolve));
  on("command.run", async () => {
    seen.runs++;
    await running;
    return { text: "" } as never;
  });
  return { seen, ran };
}

test("a message the page sends after its reload waits, unclaimed, until the reload has run, and the reloaded module's follower submits it", async ($, on) => {
  const { seen } = world(on);
  const reload = reloadThenMessage(on);
  await start($);
  for (let i = 0; i < 200 && reload.seen.runs === 0; i++) await wait(10);
  await wait(50);
  // The read mark applies meanwhile; the message is neither claimed nor submitted.
  expect(reload.seen.outbox).toEqual(["ack 9", "ack 11"]);
  expect(seen.begun).toEqual([]);
  // The reload runs, and starts the module again, whose follower is printed the message.
  await start($);
  reload.ran();
  for (let i = 0; i < 200 && seen.prompts.length === 0; i++) await wait(10);
  await wait(50);
  expect(seen.prompts).toEqual(["Sort the photos by date"]);
  expect(reload.seen.outbox).toEqual(["ack 9", "ack 11", "claim 10", "ack 10"]);
  expect(reload.seen.runs).toBe(1);
});

test("a message the page sends after its reload goes in once the reload has run, when the reload leaves the module loaded", async ($, on) => {
  const { seen } = world(on);
  const reload = reloadThenMessage(on);
  await start($);
  for (let i = 0; i < 200 && reload.seen.runs === 0; i++) await wait(10);
  await wait(50);
  expect(seen.begun).toEqual([]);
  reload.ran();
  for (let i = 0; i < 200 && seen.prompts.length === 0; i++) await wait(10);
  await wait(50);
  expect(seen.prompts).toEqual(["Sort the photos by date"]);
  expect(reload.seen.outbox).toEqual(["ack 9", "ack 11", "claim 10", "ack 10"]);
  expect(reload.seen.spawns).toBe(2);
  expect(reload.seen.runs).toBe(1);
});

// A follower printed the page's restart, then a message the person sent after it: what the outbox and
// the relauncher heard, and the commands run, which never settle, as the session's process ends.
function restartThenMessage(
  on: On,
  relaunched: { exitCode: number; stderr: string },
) {
  const seen = { order: [] as string[], spawns: 0 };
  const acked = new Set<number>();
  on("process.spawn", async function* () {
    seen.spawns++;
    const entries = [
      { id: 9, kind: "command", command: "restart" },
      { id: 10, text: "Sort the photos by date" },
    ].filter((m) => !acked.has(m.id));
    if (entries.length > 0)
      yield {
        stream: "stdout",
        text: entries.map((m) => `${JSON.stringify(m)}\n`).join(""),
      } as never;
    for (;;) await wait(1000);
  });
  on("process.run", async ($, e) => {
    const verb = ["claim", "ack", "relaunch"].find((v) => e.argv.includes(v));
    if (verb !== undefined) {
      const rest = e.argv.slice(e.argv.indexOf(verb) + 1);
      seen.order.push(
        verb === "relaunch"
          ? `relaunch ${rest.join(" ")}`
          : `${verb} ${rest.slice(1).join(" ")}`,
      );
      if (verb === "ack") for (const id of rest.slice(1)) acked.add(Number(id));
    }
    if (verb === "relaunch")
      return { value: { ...relaunched, stdout: "" } } as never;
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  on("command.run", async ($, e) => {
    seen.order.push(`run ${e.command}`);
    for (;;) await wait(1000);
  });
  return seen;
}

test("a restart the page asks for is acked, starts the relauncher, then runs /exit, and the message after it waits for the restarted session", async ($, on) => {
  const { seen } = world(on);
  const restart = restartThenMessage(on, { exitCode: 0, stderr: "" });
  await start($);
  for (let i = 0; i < 200 && !restart.order.includes("run exit"); i++)
    await wait(10);
  await wait(50);
  expect(restart.order).toEqual(["ack 9", `relaunch ${ID}`, "run exit"]);
  expect(seen.prompts).toEqual([]);
});

test("a restart whose relauncher cannot start says why, runs no /exit, and lets the message after it go in", async ($, on) => {
  const { seen } = world(on);
  const restart = restartThenMessage(on, {
    exitCode: 1,
    stderr: "threads-server: tmux is not installed\n",
  });
  await start($);
  for (let i = 0; i < 200 && seen.prompts.length === 0; i++) await wait(10);
  await wait(50);
  expect(seen.toasts.at(-1)).toContain("tmux is not installed");
  expect(restart.order).toEqual([
    "ack 9",
    `relaunch ${ID}`,
    "claim 10",
    "ack 10",
  ]);
  expect(seen.prompts).toEqual(["Sort the photos by date"]);
});

// A step's answer, for tests whose steps only need to run.
function answerSteps(on: On) {
  on("turn.step", async function* ($, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: "",
      toolUses: [],
      stopReason: "end_turn" as const,
      usage: {
        model: e.model,
        input_tokens: 10,
        output_tokens: 10,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    } as never;
  });
}

test("each request of the main conversation notes the model and effort it runs on, and a subagent's notes nothing", async ($, on) => {
  const { store } = world(on);
  answerSteps(on);
  await start($);
  for (let i = 0; i < 50 && !store.has(`model:${ID}`); i++) await wait(10);
  expect(store.get(`model:${ID}`)).toEqual({ model: "claude-opus-9-1" });
  const step = async (more: Record<string, unknown>) => {
    for await (const _ of $.turn.step({
      turnId: "t",
      index: 0,
      model: "claude-opus-9-1",
      messageCount: 1,
      ...more,
    } as never));
    await wait(20);
  };
  await step({ effort: "high" });
  expect(store.get(`model:${ID}`)).toEqual({
    model: "claude-opus-9-1",
    effort: "high",
  });
  await step({ model: "claude-haiku-9-1", effort: "low", agentId: "a1" });
  expect(store.get(`model:${ID}`)).toEqual({
    model: "claude-opus-9-1",
    effort: "high",
  });
  // A model that takes no effort.
  await step({ model: "claude-haiku-9-1" });
  expect(store.get(`model:${ID}`)).toEqual({ model: "claude-haiku-9-1" });
});

test("a model the page chooses runs /model with its name once the session is idle, the message after it waits until it has run, and the new model is noted", async ($, on) => {
  const { seen, store } = world(on);
  const acked = new Set<number>();
  on("process.spawn", async function* () {
    const entries = [
      { id: 9, kind: "command", command: "model", args: "sonnet" },
      { id: 10, text: "Sort the photos by date" },
    ].filter((m) => !acked.has(m.id));
    if (entries.length > 0)
      yield {
        stream: "stdout",
        text: entries.map((m) => `${JSON.stringify(m)}\n`).join(""),
      } as never;
    for (;;) await wait(1000);
  });
  const order: string[] = [];
  on("process.run", async ($, e) => {
    const verb = ["claim", "ack"].find((v) => e.argv.includes(v));
    if (verb !== undefined) {
      const ids = e.argv.slice(e.argv.indexOf(verb) + 2);
      order.push(`${verb} ${ids.join(" ")}`);
      if (verb === "ack") for (const id of ids) acked.add(Number(id));
    }
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  let ran = () => {};
  const running = new Promise<void>((resolve) => (ran = resolve));
  on("command.run", async ($, e) => {
    order.push(`run ${e.command} ${e.args}`);
    await running;
    seen.model = "claude-sonnet-9-1";
    return { text: "" } as never;
  });
  await start($);
  for (let i = 0; i < 200 && !order.includes("run model sonnet"); i++)
    await wait(10);
  await wait(50);
  expect(order).toEqual(["ack 9", "run model sonnet"]);
  expect(seen.prompts).toEqual([]);
  ran();
  for (let i = 0; i < 200 && seen.prompts.length === 0; i++) await wait(10);
  await wait(50);
  expect(seen.prompts).toEqual(["Sort the photos by date"]);
  expect(order).toEqual(["ack 9", "run model sonnet", "claim 10", "ack 10"]);
  expect(store.get(`model:${ID}`)).toEqual({ model: "claude-sonnet-9-1" });
});

test("a slash command from the page runs once, the message after it waits, and the store says that it runs, then what it printed or why it did not run", async ($, on) => {
  const { seen, store } = world(on);
  on("command.list", async () => ({
    value: [
      { name: "context", description: "Show the context", source: "builtin" },
      { name: "config", description: "Open settings", source: "builtin" },
      { name: "garden", description: "x".repeat(300), source: "plugin" },
    ],
  }));
  const acked = new Set<number>();
  on("process.spawn", async function* () {
    const entries = [
      { id: 9, kind: "slash", command: "context", args: "all" },
      { id: 10, kind: "slash", command: "garden", args: "" },
      { id: 11, text: "Sort the photos by date" },
    ].filter((m) => !acked.has(m.id));
    if (entries.length > 0)
      yield {
        stream: "stdout",
        text: entries.map((m) => `${JSON.stringify(m)}\n`).join(""),
      } as never;
    for (;;) await wait(1000);
  });
  on("process.run", async ($, e) => {
    if (e.argv.includes("ack"))
      for (const id of e.argv.slice(e.argv.indexOf("ack") + 2))
        acked.add(Number(id));
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  const ran: string[] = [];
  on("command.run", async ($, e) => {
    ran.push(`${e.command} ${e.args}`);
    if (e.command === "garden") throw new Error("no such garden");
    await printing;
    return { text: "Plenty left" } as never;
  });
  const noted = () => store.get(`ran:${ID}`) as Record<string, unknown>;
  const until = async (isSo: () => boolean) => {
    for (let i = 0; i < 200 && !isSo(); i++) await wait(10);
  };
  await start($);
  await until(() => ran.length > 0);
  await wait(50);
  expect(noted()).toMatchObject({
    id: 9,
    command: "context",
    state: "running",
  });
  expect(ran).toEqual(["context all"]);
  expect(store.get(`slash:${ID}`)).toEqual([
    { name: "context", description: "Show the context" },
    { name: "config", description: "Open settings", terminal: "always" },
    { name: "garden", description: `${"x".repeat(99)}…` },
  ]);
  print();
  await until(() => seen.prompts.length > 0);
  await wait(50);
  expect(ran).toEqual(["context all", "garden "]);
  expect(noted()).toMatchObject({ id: 10, state: "failed" });
  expect(String(noted().text)).toContain("Error");
  expect(seen.prompts).toEqual(["Sort the photos by date"]);
});

test("Claude Code's question before a model switch is answered for the page's /model while it runs, and for nothing else", async ($, on) => {
  world(on);
  on("classic.PreModelSwitch", async () => ({}) as never);
  let acked = false;
  on("process.spawn", async function* () {
    if (!acked)
      yield {
        stream: "stdout",
        text: '{"id": 9, "kind": "command", "command": "model", "args": "Opus"}\n',
      } as never;
    for (;;) await wait(1000);
  });
  on("process.run", async ($, e) => {
    if (e.argv.includes("ack")) acked = true;
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  const sw = (requested: string, source = "command") =>
    $.classic.PreModelSwitch({
      from_model: "claude-opus-9-1",
      to_model: "claude-opus-9-2",
      requested_model: requested,
      source,
      context_tokens: 40_000,
      prompt_cache_warm: true,
    } as never);
  let ran = () => {};
  const running = new Promise<void>((resolve) => (ran = resolve));
  const answers: unknown[] = [];
  on("command.run", async () => {
    answers.push((await sw("opus")).permissionDecision);
    answers.push((await sw("sonnet")).permissionDecision);
    answers.push((await sw("opus", "picker")).permissionDecision);
    await running;
    return { text: "" } as never;
  });
  // A /model typed at the terminal, before the page asks for one.
  expect((await sw("opus")).permissionDecision).toBeUndefined();
  await start($);
  for (let i = 0; i < 200 && answers.length < 3; i++) await wait(10);
  expect(answers).toEqual(["allow", undefined, undefined]);
  ran();
  await wait(50);
  expect((await sw("opus")).permissionDecision).toBeUndefined();
});

test("a reload the page asks for names the versions of the plugins it loaded", async ($, on) => {
  const { store } = world(on);
  const versions: Record<string, string> = { tidy: "0.5.0" };
  on("fs.read", async ($, e) => {
    if (e.path.endsWith("/.claude-plugin/marketplace.json"))
      return {
        value: JSON.stringify({
          plugins: [
            { name: "threads", source: "./threads" },
            { name: "tidy", source: "./tidy" },
          ],
        }),
      } as never;
    if (e.path.endsWith("/tidy/.claude-plugin/plugin.json"))
      return {
        value: JSON.stringify({ name: "tidy", version: versions.tidy }),
      } as never;
    if (e.path.endsWith("/.claude-plugin/plugin.json"))
      return { value: '{"name": "threads", "version": "1.4.0"}' } as never;
    throw new Error("no such file");
  });
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  on("process.spawn", async function* () {
    await printing;
    yield {
      stream: "stdout",
      text: '{"id": 9, "kind": "command", "command": "reload-plugins"}\n',
    } as never;
    return { value: { code: 0 } } as never;
  });
  on("process.run", async () => {
    return { value: { exitCode: 0, stdout: "", stderr: "" } } as never;
  });
  let ran = false;
  on("command.run", async ($, e) => {
    if (e.command === "reload-plugins") ran = true;
    return { text: "" } as never;
  });
  await start($);
  for (let i = 0; i < 50 && !store.has(`plugins:${ID}`); i++) await wait(10);
  expect(store.get(`plugins:${ID}`)).toEqual({
    threads: "1.4.0",
    tidy: "0.5.0",
  });
  versions.tidy = "0.6.0";
  print();
  for (let i = 0; i < 200 && !ran; i++) await wait(10);
  await wait(50);
  expect(store.get(`plugins:${ID}`)).toEqual({
    threads: "1.4.0",
    tidy: "0.6.0",
  });
});

test("a message the page started a thread with says so in its context, and keeps its outbox id once in the book", async ($, on) => {
  const { seen, store } = world(on);
  const session = mock.session(on);
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  on("process.spawn", async function* () {
    await printing;
    yield {
      stream: "stdout",
      text: '{"id": 7, "text": "Sort the photos by date", "newThread": true}\n',
    } as never;
    return { value: { code: 0 } } as never;
  });
  // The book cannot get its own file, so the store keeps it.
  on(
    "process.run",
    async ($, e) =>
      ({
        value: {
          exitCode: e.argv.includes("book") ? 1 : 0,
          stdout: "",
          stderr: "",
        },
      }) as never,
  );
  await start($);
  print();
  for (let i = 0; i < 200 && seen.prompts.length === 0; i++) await wait(10);
  expect(seen.prompts).toEqual(["Sort the photos by date"]);
  await $.session.append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: "Sort the photos by date" }],
    },
    door: "prompt",
    origin: { kind: "plugin", name: "threads", asUser: true },
    uuid: "n1",
  } as never);
  const notes = session
    .appended()
    .filter((r) => r.door === "note")
    .map((r) =>
      r.message.content
        .map((c) => (c as unknown as { text: string }).text)
        .join("\n"),
    );
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain("New thread button");
  expect(notes[0]).toContain("has no tag, so it is in no thread yet");
  await $.classic.Stop({ stop_hook_active: true } as never);
  type Kept = { unfiled?: { text: string; newThread?: number }[] };
  expect((store.get(`book:${ID}`) as Kept).unfiled).toEqual([
    expect.objectContaining({ text: "Sort the photos by date", newThread: 7 }),
  ]);
  // Filed under the thread Claude opened for it, the message keeps the id.
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "photos",
    title: "Sort the photos",
    status: "Sorting.",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__file",
    threads: ["photos"],
    prompts: true,
  } as never);
  await $.classic.Stop({ stop_hook_active: true } as never);
  type Filed = {
    messages: { text: string; threads: string[]; newThread?: number }[];
  };
  expect(
    (store.get(`book:${ID}`) as Filed).messages.find(
      (m) => m.text === "Sort the photos by date",
    ),
  ).toMatchObject({ threads: ["photos"], newThread: 7 });
});

// The submitted record as the follower writes it when it submits the message the person started a
// thread with, entry 7, before the ack lands.
const SUBMITTED_NEW_THREAD = {
  shape: "submitted-1",
  value: {
    session: ID,
    ids: [7],
    texts: [{ id: 7, text: "Sort the photos by date", newThread: 7 }],
  },
};

// Each value the module writes to one of its state keys, in order.
function stateWrites(on: On, key: string) {
  const writes: unknown[] = [];
  on("state.set", { plugin: "threads", key } as never, async ($, e, next) => {
    writes.push((e as never as { value: unknown }).value);
    return next(e);
  });
  return writes;
}

// A reload of the module between two steps of a test. The kit loads the module once per test, its
// memory empty, so a test stands for the module a reload loads by starting it over the state value an
// earlier load left: the key reads as that value until the module writes it. It reads at version 0, the
// kit's own for a key nobody wrote, so that the module's first write over it lands.
function leftByEarlierLoad(on: On, key: string, value: unknown) {
  let isLeft = true;
  on("state.get", { plugin: "threads", key } as never, async ($, e, next) =>
    isLeft ? ({ value: { value, version: 0 } } as never) : next(e),
  );
  on("state.set", { plugin: "threads", key } as never, async ($, e, next) => {
    isLeft = false;
    return next(e);
  });
}

// The page's New thread message, printed to every follower until it is acked.
function newThreadMessage(on: On) {
  const outbox: string[] = [];
  let isAcked = false;
  on("process.spawn", async function* () {
    if (!isAcked)
      yield {
        stream: "stdout",
        text: '{"id": 7, "text": "Sort the photos by date", "newThread": true}\n',
      } as never;
    for (;;) await wait(1000);
  });
  on("process.run", async ($, e) => {
    const verb = ["claim", "ack"].find((v) => e.argv.includes(v));
    if (verb !== undefined) {
      outbox.push(`${verb} ${e.argv.at(-1)}`);
      if (verb === "ack") isAcked = true;
    }
    // No book file: the book stays in the store, where the test reads it.
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  return outbox;
}

const newThreadRow = ($: Dollar) =>
  $.session.append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: "Sort the photos by date" }],
    },
    door: "prompt",
    origin: { kind: "plugin", name: "threads", asUser: true },
    uuid: "n1",
  } as never);

test("a submitted message stays in the submitted record after its ack, until its row comes", async ($, on) => {
  const { seen } = world(on);
  const writes = stateWrites(on, "submitted");
  const outbox = newThreadMessage(on);
  await start($);
  for (let i = 0; i < 200 && !outbox.includes("ack 7"); i++) await wait(10);
  await wait(30);
  expect(seen.prompts).toEqual(["Sort the photos by date"]);
  // Written before the message is submitted: what a reload of the module finds.
  expect(writes).toContainEqual(SUBMITTED_NEW_THREAD);
  const acked = {
    ...SUBMITTED_NEW_THREAD,
    value: { ...SUBMITTED_NEW_THREAD.value, ids: [] },
  };
  expect(writes.at(-1)).toEqual(acked);
  await newThreadRow($);
  expect(writes.at(-1)).toEqual({
    ...acked,
    value: { ...acked.value, texts: [] },
  });
});

test("a message submitted before a reload of the module, whose row comes after it, still gets its context and keeps its New thread mark", async ($, on) => {
  const { store } = world(on);
  const session = mock.session(on);
  leftByEarlierLoad(on, "submitted", SUBMITTED_NEW_THREAD);
  const outbox = newThreadMessage(on);
  await start($);
  // The reloaded module's follower is printed the message, which the earlier one submitted.
  for (let i = 0; i < 200 && !outbox.includes("ack 7"); i++) await wait(10);
  expect(outbox).toEqual(["ack 7"]);
  await newThreadRow($);
  const notes = session
    .appended()
    .filter((r) => r.door === "note")
    .map((r) =>
      r.message.content
        .map((c) => (c as unknown as { text: string }).text)
        .join("\n"),
    );
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain("New thread button");
  await $.classic.Stop({ stop_hook_active: true } as never);
  type Kept = { unfiled?: { text: string; newThread?: number }[] };
  expect((store.get(`book:${ID}`) as Kept).unfiled).toEqual([
    expect.objectContaining({ text: "Sort the photos by date", newThread: 7 }),
  ]);
});

test("a message the browser queued reaches Claude with the context a typed prompt gets, as a row its turn carries", async ($, on) => {
  const { seen, store } = world(on);
  const session = mock.session(on);
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  on("process.spawn", async function* () {
    await printing;
    yield {
      stream: "stdout",
      text: '{"id": 4, "text": "[[db]] q1: SQLite"}\n',
    } as never;
    return { value: { code: 0 } } as never;
  });
  on(
    "process.run",
    async () => ({ value: { exitCode: 0, stdout: "", stderr: "" } }) as never,
  );
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  // A render before the diffs section changed.
  const record = store.get(`sections:${ID}`) as Record<string, string>;
  const [, diffsId] = Object.keys(record);
  store.set(`sections:${ID}`, { ...record, [diffsId]: "0:0" });
  print();
  for (let i = 0; i < 200 && seen.prompts.length === 0; i++) await wait(10);
  expect(seen.prompts).toEqual(["[[db]] q1: SQLite"]);
  // The engine need not run the plugin's own hook on its own prompt; where it does, the hook adds nothing.
  expect(seen.contexts.flat().join("\n")).not.toContain("[threads]");
  await $.session.append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: "[[db]] q1: SQLite" }],
    },
    door: "prompt",
    origin: { kind: "plugin", name: "threads", asUser: true },
    uuid: "b1",
  } as never);
  const notes = session
    .appended()
    .filter((r) => r.door === "note")
    .map((r) =>
      r.message.content.map((c) => (c as unknown as { text: string }).text),
    );
  expect(notes).toHaveLength(1);
  const [threads, diffs] = notes[0];
  expect(threads).toContain("[threads] Open threads: [[db]] Cache store.");
  expect(threads).toContain("[[db]] Cache store");
  expect(threads).toContain("q1 in [[db]]: Which store?");
  expect(threads).toContain("under [[db]]");
  expect(diffs).toContain('replaces its "Showing diffs" section');
  expect(notes[0]).toHaveLength(2);
  // Another plugin's prompt, or a typed one, gets no row: its context comes from the hook.
  await prompt($, "[[db]] more", "p1");
  expect(session.appended().filter((r) => r.door === "note")).toHaveLength(1);
});

test("a message the browser queued after Claude's last reply, and held while Claude went on, says when it was sent and what Claude did since", async ($, on) => {
  const { seen, clock } = world(on);
  const session = mock.session(on);
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  const sent = NOW + 30_000;
  on("process.spawn", async function* () {
    await printing;
    yield {
      stream: "stdout",
      text: `{"id": 4, "text": "[[db]] Use the cache too.", "at": ${sent}}\n{"id": 5, "text": "[[db]] And no ORM."}\n`,
    } as never;
    return { value: { code: 0 } } as never;
  });
  on(
    "process.run",
    async () => ({ value: { exitCode: 0, stdout: "", stderr: "" } }) as never,
  );
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await reply($, "[[db]]\nWhich store do you want?", "r1");
  // The person sends a message from the page; Claude goes on meanwhile.
  await clock.advance(60_000);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  await reply($, "[[db]]\nI asked which store.", "r2");
  await clock.advance(60_000);
  print();
  for (let i = 0; i < 200 && seen.prompts.length < 2; i++) await wait(10);
  const row = async (text: string, uuid: string) =>
    $.session.append({
      message: {
        type: "user",
        role: "user",
        content: [{ type: "text", text }],
      },
      door: "prompt",
      origin: { kind: "plugin", name: "threads", asUser: true },
      uuid,
    } as never);
  await row("[[db]] Use the cache too.", "b1");
  await row("[[db]] And no ORM.", "b2");
  const notes = session
    .appended()
    .filter((r) => r.door === "note")
    .map((r) =>
      r.message.content
        .map((c) => (c as unknown as { text: string }).text)
        .join("\n"),
    );
  expect(notes).toHaveLength(2);
  const time = (at: number) =>
    `${new Date(at).toISOString().slice(0, 19).replace("T", " ")} UTC`;
  expect(notes[0]).toContain(
    `[threads] The user sent this message from the page at ${time(sent)}, and it reached you at ${time(NOW + 120_000)}, 90 s later`,
  );
  expect(notes[0]).toContain(
    `The last reply of yours they could have read begins "Which store do you want?" (${time(NOW)}).`,
  );
  expect(notes[0]).toContain(
    "After they sent it, you: asked q1 in [[db]]; wrote replies in [[db]].",
  );
  // A message with no time says nothing of it.
  expect(notes[1]).not.toContain("sent this message from the page");
});

test("an answer the browser queued counts as on its way until its prompt row arrives", async ($, on) => {
  const { seen } = world(on);
  let release = () => {};
  seen.hold = new Promise<void>((resolve) => (release = resolve));
  // The follower prints the message once the question is asked.
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  on("process.spawn", async function* () {
    await printing;
    yield {
      stream: "stdout",
      text: '{"id": 3, "text": "[[db]] q1: SQLite"}\n',
    } as never;
    return { value: { code: 0 } } as never;
  });
  const ran: string[][] = [];
  on("process.run", async ($, e) => {
    // The shared folder the start makes is no part of the outbox's work, and the claim no part of this test.
    if (["shared", "book", "claim"].every((x) => !e.argv.includes(x)))
      ran.push([...e.argv]);
    // No book file: the book stays in the store, where the test reads it.
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  print();
  const revise = () =>
    $.tool.call({
      tool: "mcp__threads__ask",
      thread: "db",
      question: "Which store, JSON or SQLite?",
      revise: "q1",
      changed: "Names both.",
    } as never);
  // The message waits in submit: the answer is on its way, and revising is refused.
  await wait(200);
  const held = JSON.stringify(await revise());
  expect(held).toContain("q1 has the user's answer on its way");
  expect(ran).toEqual([]);
  // Its row arrives: the answer is delivered, and the question may be revised.
  release();
  await $.session.append({
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: "[[db]] q1: SQLite" }],
    },
    door: "prompt",
    origin: { kind: "plugin", asUser: true },
    uuid: "w1",
  } as never);
  for (let i = 0; i < 200 && ran.length === 0; i++) await wait(10);
  expect(JSON.stringify(await revise())).toContain("Revised q1");
});

test("messages the browser queues while a turn runs go in at once to join it, and the follower reads on while they wait to enter", async ($, on) => {
  const { seen, store, clock } = world(on);
  on("turn.start", async ($, e) => e as never);
  on("turn.complete", async () => ({ text: "" }));
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  let more = () => {};
  const later = new Promise<void>((resolve) => (more = resolve));
  on("process.spawn", async function* () {
    await printing;
    yield {
      stream: "stdout",
      text: '{"id": 3, "text": "[[db]] q1: SQLite"}\n{"id": 4, "text": "[[db]] And the cache?"}\n',
    } as never;
    await later;
    yield {
      stream: "stdout",
      text: '{"id": 5, "kind": "draft", "question": "q1", "draft": null}\n',
    } as never;
    for (;;) await wait(1000);
  });
  const ran: string[][] = [];
  on("process.run", async ($, e) => {
    if (["shared", "book"].every((x) => !e.argv.includes(x)))
      ran.push(e.argv.slice(-3));
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  await $.turn.start({ turnId: "turn-1" } as never);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  // The submissions wait to enter, as they do until the running tool calls end.
  let release = () => {};
  seen.hold = new Promise<void>((resolve) => (release = resolve));
  print();
  for (let i = 0; i < 200 && seen.begun.length < 2; i++) await wait(10);
  expect(seen.begun).toEqual(["[[db]] q1: SQLite", "[[db]] And the cache?"]);
  expect(ran).toEqual([
    ["claim", ID, "3"],
    ["claim", ID, "4"],
  ]);
  // Meanwhile the follower reads on: the draft cleared on the page applies and is acked.
  more();
  for (let i = 0; i < 200 && ran.length < 3; i++) await wait(10);
  expect(ran[2]).toEqual(["ack", ID, "5"]);
  // The answer is on its way, and the book knows both texts as joining the turn.
  type Kept = {
    questions: { id: string; onItsWay?: true }[];
    turn: { typed?: { text: string }[] };
  };
  await clock.advance(5_000);
  const kept = store.get(`book:${ID}`) as Kept;
  expect(kept.questions.find((q) => q.id === "q1")?.onItsWay).toBe(true);
  expect(kept.turn.typed?.map((t) => t.text)).toEqual([
    "[[db]] q1: SQLite",
    "[[db]] And the cache?",
  ]);
  release();
  for (let i = 0; i < 200 && ran.length < 5; i++) await wait(10);
  expect(ran.slice(3)).toEqual([
    ["ack", ID, "3"],
    ["ack", ID, "4"],
  ]);
  expect(seen.prompts).toEqual(["[[db]] q1: SQLite", "[[db]] And the cache?"]);
  expect(seen.waits).toEqual([false, false]);
});

test("a message the browser queues while an earlier one waits to enter goes in at once too, not after it", async ($, on) => {
  const { seen } = world(on);
  on("turn.start", async ($, e) => e as never);
  on("turn.complete", async () => ({ text: "" }));
  let more = () => {};
  const later = new Promise<void>((resolve) => (more = resolve));
  on("process.spawn", async function* () {
    yield {
      stream: "stdout",
      text: '{"id": 3, "text": "[[main]] Use SQLite."}\n',
    } as never;
    await later;
    yield {
      stream: "stdout",
      text: '{"id": 4, "text": "[[main]] And no ORM."}\n',
    } as never;
    for (;;) await wait(1000);
  });
  const acked: string[] = [];
  on("process.run", async ($, e) => {
    if (e.argv.includes("ack")) acked.push(e.argv.at(-1)!);
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  await $.turn.start({ turnId: "turn-1" } as never);
  // The first submission waits to enter, as it does until the running tool calls end.
  let release = () => {};
  seen.hold = new Promise<void>((resolve) => (release = resolve));
  await start($);
  for (let i = 0; i < 200 && seen.begun.length < 1; i++) await wait(10);
  expect(seen.begun).toEqual(["[[main]] Use SQLite."]);
  // The second comes in a later piece while the first still waits: it is submitted at once.
  more();
  for (let i = 0; i < 200 && seen.begun.length < 2; i++) await wait(10);
  expect(seen.begun).toEqual(["[[main]] Use SQLite.", "[[main]] And no ORM."]);
  expect(acked).toEqual([]);
  release();
  for (let i = 0; i < 200 && acked.length < 2; i++) await wait(10);
  expect(acked).toEqual(["3", "4"]);
  expect(seen.prompts).toEqual([
    "[[main]] Use SQLite.",
    "[[main]] And no ORM.",
  ]);
});

test("a browser message that joins the running turn is filed at the row that brings it in, with its context beside it, and its answer is no longer on its way", async ($, on) => {
  const { seen, store, clock } = world(on);
  const session = mock.session(on);
  on("turn.start", async ($, e) => e as never);
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  on("process.spawn", async function* () {
    await printing;
    yield {
      stream: "stdout",
      text: `{"id": 3, "text": "[[db]] q1: SQLite", "at": ${NOW - 1_000}}\n`,
    } as never;
    for (;;) await wait(1000);
  });
  on(
    "process.run",
    async ($, e) =>
      ({
        value: {
          exitCode: e.argv.includes("book") ? 1 : 0,
          stdout: "",
          stderr: "",
        },
      }) as never,
  );
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  await $.turn.start({ turnId: "turn-1" } as never);
  print();
  for (let i = 0; i < 200 && seen.prompts.length === 0; i++) await wait(10);
  await clock.advance(1_000);
  // The engine brings it into the turn as a row of its rendering.
  await $.session.append({
    message: {
      type: "attachment",
      name: "queued_command",
      content: [
        {
          type: "text",
          text: "The user sent a new message while you were working:\n[[db]] q1: SQLite",
        },
      ],
    },
    door: "attachment",
    origin: { kind: "plugin", name: "threads", asUser: true },
    uuid: "j1",
  } as never);
  const notes = session
    .appended()
    .filter((r) => r.door === "note")
    .map((r) =>
      r.message.content
        .map((c) => (c as unknown as { text: string }).text)
        .join("\n"),
    );
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain("[threads] Open threads: [[db]] Cache store.");
  expect(notes[0]).toContain("q1 in [[db]]");
  // Sent before Claude opened the thread and asked q1, it says so.
  expect(notes[0]).toContain(
    "After they sent it, you: opened [[db]]; asked q1 in [[db]].",
  );
  await clock.advance(5_000);
  type Kept = {
    questions: { id: string; onItsWay?: true }[];
    messages: { kind: string; text: string; threads: string[] }[];
  };
  const kept = store.get(`book:${ID}`) as Kept;
  expect(kept.questions.find((q) => q.id === "q1")?.onItsWay).toBeUndefined();
  expect(
    kept.messages.find((x) => x.kind === "prompt" && x.text.includes("SQLite"))
      ?.threads,
  ).toContain("db");
});

test("an interrupt the page asks for stops the running turn only while a message of the page's waits to enter, and a message the stopped turn took in gets a turn", async ($, on) => {
  const { seen } = world(on);
  on("turn.start", async ($, e) => e as never);
  on("turn.complete", async () => ({ text: "" }));
  on("ui.log", async () => ({ value: undefined }) as never);
  const aborted: string[] = [];
  on("turn.abort", async ($, e) => {
    aborted.push(e.turnId);
    return { value: undefined } as never;
  });
  const lines: string[] = [];
  let wake = () => {};
  on("process.spawn", async function* () {
    for (;;) {
      await new Promise<void>((resolve) => (wake = resolve));
      yield { stream: "stdout", text: lines.splice(0).join("") } as never;
    }
  });
  const acked: string[] = [];
  on("process.run", async ($, e) => {
    if (e.argv.includes("ack")) acked.push(e.argv.at(-1)!);
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  const print = async (...entries: object[]) => {
    lines.push(entries.map((x) => `${JSON.stringify(x)}\n`).join(""));
    wake();
    await wait(30);
  };
  const ended = (turnId: string) =>
    $.turn.complete({
      turnId,
      reason: "answer",
      answer: "",
      durationMs: 1,
      isAborted: true,
    } as never);
  let release = () => {};
  const holdNext = () =>
    (seen.hold = new Promise<void>((resolve) => (release = resolve)));
  await start($);
  await $.turn.start({ turnId: "turn-1" } as never);
  // A subagent's turn is not the one it stops.
  await $.turn.start({ turnId: "sub-1", agentId: "a1" } as never);
  await wait(20);
  // No message of the page's waits: the interrupt is acked and stops nothing.
  await print({ id: 7, kind: "command", command: "interrupt" });
  expect(acked).toContain("7");
  expect(aborted).toEqual([]);
  // A message still waits in the queue: the turn stops, and the message starts the next one, so no note goes.
  holdNext();
  await print(
    { id: 8, text: "[[db]] Stop, and use SQLite." },
    { id: 9, kind: "command", command: "interrupt" },
  );
  expect(acked).toContain("9");
  expect(aborted).toEqual(["turn-1"]);
  await ended("turn-1");
  release();
  await $.turn.start({ turnId: "turn-2" } as never);
  await wait(30);
  expect(seen.prompts).toEqual(["[[db]] Stop, and use SQLite."]);
  // The running turn takes the message in at a step end just as the interrupt stops it: once that turn
  // ends, a note starts a turn to answer it.
  holdNext();
  await print(
    { id: 10, text: "[[db]] Postgres after all." },
    { id: 11, kind: "command", command: "interrupt" },
  );
  expect(aborted).toEqual(["turn-1", "turn-2"]);
  await $.session.append({
    message: {
      type: "attachment",
      name: "queued_command",
      content: [
        {
          type: "text",
          text: "<system-reminder>\nThe user sent a new message while you were working:\n[[db]] Postgres after all.\n</system-reminder>",
        },
      ],
      isMeta: true,
    },
    door: "attachment",
    uuid: "j-1",
  } as never);
  release();
  await wait(30);
  expect(seen.prompts).not.toContain(INTERRUPTED_NOTE);
  await ended("turn-2");
  for (let i = 0; i < 100 && !seen.prompts.includes(INTERRUPTED_NOTE); i++)
    await wait(10);
  expect(seen.prompts.at(-1)).toBe(INTERRUPTED_NOTE);
  // With no turn running, an interrupt stops nothing.
  await print({ id: 12, kind: "command", command: "interrupt" });
  expect(acked).toContain("12");
  expect(aborted).toEqual(["turn-1", "turn-2"]);
});

test("a message the page discarded is not submitted, and its discarded entry is acked", async ($, on) => {
  const { seen, store, clock } = world(on);
  const gate = (() => {
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  })();
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  on("process.spawn", async function* () {
    await printing;
    yield {
      stream: "stdout",
      text: '{"id": 3, "text": "[[db]] q1: SQLite"}\n',
    } as never;
    await gate.opened;
    yield {
      stream: "stdout",
      text: '{"id": 4, "kind": "discarded", "text": "[[db]] q1: SQLite"}\n',
    } as never;
    for (;;) await wait(1000);
  });
  const ran: string[][] = [];
  on("process.run", async ($, e) => {
    if (["shared", "book"].every((x) => !e.argv.includes(x)))
      ran.push(e.argv.slice(-3));
    // No book file: the book stays in the store. The page discarded message 3 first.
    const exitCode =
      e.argv.includes("book") || e.argv.includes("claim") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  print();
  // The claim finds the message gone: nothing is submitted, and its answer was never on its way.
  for (let i = 0; i < 200 && ran.length === 0; i++) await wait(10);
  await wait(30);
  expect(ran).toEqual([["claim", ID, "3"]]);
  expect(seen.prompts).toEqual([]);
  gate.open();
  for (let i = 0; i < 200 && ran.length < 2; i++) await wait(10);
  expect(ran[1]).toEqual(["ack", ID, "4"]);
  type Kept = { questions: { id: string; onItsWay?: true; sent?: unknown }[] };
  await clock.advance(5_000);
  const q1 = (store.get(`book:${ID}`) as Kept).questions.find(
    (q) => q.id === "q1",
  );
  expect(q1?.onItsWay).toBeUndefined();
  expect(q1?.sent).toBeUndefined();
});

test("a message the page discards while it waits behind a dropped one takes its answer back at once", async ($, on) => {
  const { seen, store, clock } = world(on);
  seen.stopped = "the session was stopped";
  const gate = (() => {
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  })();
  let print = () => {};
  const printing = new Promise<void>((resolve) => (print = resolve));
  let more = () => {};
  const later = new Promise<void>((resolve) => (more = resolve));
  on("process.spawn", async function* () {
    await printing;
    yield { stream: "stdout", text: '{"id": 3, "text": "go on"}\n' } as never;
    await later;
    yield {
      stream: "stdout",
      text: '{"id": 4, "text": "[[db]] q1: SQLite"}\n',
    } as never;
    await gate.opened;
    yield {
      stream: "stdout",
      text: '{"id": 5, "kind": "discarded", "text": "[[db]] q1: SQLite"}\n',
    } as never;
    for (;;) await wait(1000);
  });
  const ran: string[][] = [];
  on("process.run", async ($, e) => {
    if (["shared", "book"].every((x) => !e.argv.includes(x)))
      ran.push(e.argv.slice(-3));
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  print();
  // Claude Code drops the first message: it is given back, and what comes after it waits.
  for (let i = 0; i < 200 && ran.length < 2; i++) await wait(10);
  expect(ran).toEqual([
    ["claim", ID, "3"],
    ["unclaim", ID, "3"],
  ]);
  more();
  type Kept = { questions: { id: string; onItsWay?: true; sent?: unknown }[] };
  const q1 = () =>
    (store.get(`book:${ID}`) as Kept | undefined)?.questions.find(
      (q) => q.id === "q1",
    );
  for (let i = 0; i < 200 && !q1()?.onItsWay; i++) {
    await clock.advance(1_000);
    await wait(10);
  }
  expect(q1()?.onItsWay).toBe(true);
  // The page discards it: the follower, holding it, still reads the stream.
  gate.open();
  for (let i = 0; i < 200 && ran.length < 3; i++) await wait(10);
  expect(ran[2]).toEqual(["ack", ID, "5"]);
  await clock.advance(5_000);
  expect(q1()?.sent).toBeUndefined();
  expect(q1()?.onItsWay).toBeUndefined();
  expect(seen.prompts).toEqual([]);
});

test("read marks and drafts the browser queued apply to the book and the cards, and a message answering a drafted question goes as the browser wrote it", async ($, on) => {
  const { seen, store, clock } = world(on);
  const gates = [0, 1].map(() => {
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  });
  const lines: string[] = [];
  on("process.spawn", async function* () {
    for (const gate of gates) {
      await gate.opened;
      yield { stream: "stdout", text: lines.splice(0).join("") } as never;
    }
    return { value: { code: 0 } } as never;
  });
  const ran: string[][] = [];
  on("process.run", async ($, e) => {
    // The shared folder the start makes is no part of the outbox's work, and the claim no part of this test.
    if (["shared", "book", "claim"].every((x) => !e.argv.includes(x)))
      ran.push([...e.argv]);
    // No book file: the book stays in the store, where the test reads it.
    const exitCode = e.argv.includes("book") ? 1 : 0;
    return { value: { exitCode, stdout: "", stderr: "" } } as never;
  });
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "db",
    title: "Cache store",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "db",
    question: "Which store?",
    options: [{ label: "JSON" }, { label: "SQLite" }],
  } as never);
  await clock.advance(5_000);
  type Kept = {
    threads: {
      id: string;
      events: { id: number; event: string; read?: boolean }[];
    }[];
  };
  const asked = () =>
    (store.get(`book:${ID}`) as Kept).threads
      .find((t) => t.id === "db")!
      .events.find((x) => x.event === "asked")!;
  expect(asked().read).toBeUndefined();
  lines.push(
    `${JSON.stringify({ id: 1, kind: "draft", question: "q1", draft: { picks: ["SQLite"], note: "" } })}\n`,
    `${JSON.stringify({ id: 2, kind: "read", ids: [asked().id] })}\n`,
  );
  gates[0].open();
  for (let i = 0; i < 200 && ran.length === 0; i++) await wait(10);
  expect(ran.map((a) => a.slice(-4))).toEqual([["ack", ID, "1", "2"]]);
  await clock.advance(5_000);
  expect(store.get(`drafts:${ID}`)).toEqual({
    q1: { picks: ["SQLite"], note: "" },
  });
  expect(asked().read).toBe(true);
  lines.push(
    `${JSON.stringify({ id: 3, text: "[[db]] q1: SQLite (one worker)" })}\n`,
  );
  gates[1].open();
  for (let i = 0; i < 200 && ran.length === 1; i++) await wait(10);
  expect(ran.map((a) => a.slice(-3))[1]).toEqual(["ack", ID, "3"]);
  expect(seen.prompts).toContain("[[db]] q1: SQLite (one worker)");
  await clock.advance(1_000);
  expect(store.get(`drafts:${ID}`)).toEqual({});
});

test("each Stop of the main conversation keeps the background work still in flight, for the local server", async ($, on) => {
  const { store } = world(on);
  await start($);
  await $.classic.Stop({
    stop_hook_active: true,
    background_tasks: [
      {
        id: "a1",
        type: "subagent",
        status: "running",
        description: "Review the parser",
      },
      { id: "b2", status: "running", description: "no type" },
    ],
  } as never);
  expect(store.get(`background:${ID}`)).toEqual([
    { type: "subagent", description: "Review the parser" },
  ]);
  await $.classic.Stop({ stop_hook_active: true } as never);
  expect(store.get(`background:${ID}`)).toEqual([]);
});

test(
  "with the server setting off, nothing follows the outbox",
  { options: { server: false } },
  async ($, on) => {
    world(on);
    const spawned: string[][] = [];
    on("process.spawn", async function* ($, e) {
      spawned.push([...e.argv]);
      return { value: { code: 0 } } as never;
    });
    await start($);
    expect(spawned).toEqual([]);
  },
);

test("the text Claude Code shows in place of a reply when a request fails is no reply: no thread files it, and the stop check lets it be", async ($, on) => {
  const { store } = world(on);
  await start($);
  await $.session.append({
    door: "prompt",
    origin: { kind: "composer" },
    uuid: "p1",
    message: {
      type: "user",
      role: "user",
      content: [{ type: "text", text: "Carry on" }],
    },
  } as never);
  await $.session.append({
    door: "response",
    uuid: "r1",
    message: {
      type: "assistant",
      content: [
        {
          type: "text",
          text: "Login reached its time limit · Please run /login",
        },
      ],
    },
  } as never);
  await $.classic.StopFailure({ error: "authentication_failed" } as never);
  // The stop check asks only to file the user's message, not the stand-in.
  const stop = (await $.classic.Stop({ stop_hook_active: false } as never))
    .block;
  expect(stop).toContain("- “Carry on”");
  expect(stop).not.toContain("Login reached");
  const kept = store.get(`book:${ID}`) as {
    messages: { uuid?: string }[];
    turn: { untagged: unknown[] };
  };
  expect(kept.messages.map((m) => m.uuid)).not.toContain("r1");
  expect(kept.turn.untagged).toEqual([]);
});

test("a subagent's failed request leaves the main conversation's last reply where it is", async ($, on) => {
  const { store } = world(on);
  await start($);
  await $.session.append({
    door: "response",
    uuid: "r1",
    message: {
      type: "assistant",
      content: [{ type: "text", text: "[[main]]\nAll set." }],
    },
  } as never);
  await $.classic.StopFailure({
    error: "authentication_failed",
    agent_id: "a1",
  } as never);
  await $.classic.Stop({ stop_hook_active: true } as never);
  const kept = store.get(`book:${ID}`) as { messages: { uuid?: string }[] };
  expect(kept.messages.map((m) => m.uuid)).toContain("r1");
});

test("the ask tool reopens a settled question only with reopen: true", async ($, on) => {
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "cache",
    title: "Cache store",
    status: "Choosing a store.",
  } as never);
  await $.tool.call({
    tool: "mcp__threads__ask",
    thread: "cache",
    question: "Which store?",
    options: [{ label: "Memory" }, { label: "Disk" }],
  } as never);
  await $.tool.call({
    tool: "mcp__threads__settle",
    question: "q1",
    answer: "Memory",
    picks: ["Memory"],
  } as never);
  const again = {
    tool: "mcp__threads__ask",
    thread: "cache",
    question: "Which store, now that disk is cheap?",
    options: [{ label: "Memory" }, { label: "Disk" }],
    revise: "q1",
    changed: "Asks again after disk got cheaper.",
  };
  const refused = JSON.stringify(await $.tool.call(again as never));
  expect(refused).toContain("revise it with reopen: true");
  const reopened = JSON.stringify(
    await $.tool.call({ ...again, reopen: true } as never),
  );
  expect(reopened).toContain("Reopened q1 in [[cache]] as v2");
  const twice = JSON.stringify(
    await $.tool.call({ ...again, reopen: true } as never),
  );
  expect(twice).toContain("q1 is open: revise it without reopen");
});

test("a subagent that ended and runs again can block a thread, which its next end unblocks; one that ended says to take the thread up", async ($, on) => {
  on(
    "tool.call",
    { tool: "Agent" },
    async () =>
      ({
        result: {
          status: "async_launched",
          agentId: "a9f3",
          description: "Review",
          prompt: "",
          outputFile: "",
        },
      }) as never,
  );
  const { seen } = world(on);
  let agents: unknown[] | undefined = [];
  on("agent.list", async () => {
    if (agents === undefined) throw new Error("no list");
    return { value: agents } as never;
  });
  on("ui.log", async () => ({ value: undefined }) as never);
  await start($);
  const thread = async (args: object) =>
    JSON.stringify(
      await $.tool.call({ tool: "mcp__threads__thread", ...args } as never),
    );
  const agent = (status: string) => [
    { id: "a9f3", description: "Review", type: "general-purpose", status },
  ];
  await $.tool.call({
    tool: "Agent",
    description: "Review",
    prompt: "Review it.",
    run_in_background: true,
  } as never);
  await thread({
    id: "review",
    title: "Review",
    summary: "The review.",
    status: "Starting.",
  });
  agents = agent("completed");
  const ended =
    "<task-notification>\n<task-id>a9f3</task-id>\n<status>completed</status>\n</task-notification>";
  await $.prompt.submit({
    text: ended,
    origin: { kind: "task-notification" },
  } as never);
  // Ended, and the engine lists it as ended: the refusal says what to do instead.
  expect(await thread({ id: "review", blocked_by: ["a9f3"] })).toContain(
    "ended already (completed): what it was for is done or its result is in. Take the thread up now",
  );
  // The engine's list cannot be read: the refusal says how to wait in any session.
  agents = undefined;
  expect(await thread({ id: "review", blocked_by: ["a9f3"] })).toContain(
    "to check whether a9f3 runs again: if you resumed it, block the thread on a one-shot cron job (CronCreate)",
  );
  // Resumed (from anywhere): the engine lists it running before the book has heard of it.
  agents = agent("running");
  expect(await thread({ id: "review", blocked_by: ["a9f3"] })).toContain(
    'Running \\"Review\\"',
  );
  agents = agent("completed");
  await $.prompt.submit({
    text: ended,
    origin: { kind: "task-notification" },
  } as never);
  expect(seen.contexts.at(-1)?.join("\n")).toContain(
    'Unblocked threads: [[review]] (the background task "Review" completed)',
  );
});

test("a subagent or background command that a subagent starts is a task of the book's at once, under that subagent", async ($, on) => {
  let next = 0;
  on(
    "tool.call",
    { tool: "Agent" },
    async () =>
      ({
        result: {
          status: "async_launched",
          agentId: ["a1", "a2"][next++],
          description: "",
          prompt: "",
          outputFile: "",
        },
      }) as never,
  );
  on(
    "tool.call",
    { tool: "Bash" },
    async () =>
      ({ result: { backgroundTaskId: "b7", stdout: "", stderr: "" } }) as never,
  );
  const { store } = world(on);
  on("ui.log", async () => ({ value: undefined }) as never);
  await start($);
  await $.tool.call({
    tool: "Agent",
    description: "Find the cause",
    prompt: "Find it.",
    run_in_background: true,
  } as never);
  await $.tool.call({
    tool: "Agent",
    description: "Read the logs",
    prompt: "Read them.",
    run_in_background: true,
    agentId: "a1",
  } as never);
  await $.tool.call({
    tool: "Bash",
    command: "sleep 60",
    run_in_background: true,
    agentId: "a1",
  } as never);
  await $.classic.Stop({ stop_hook_active: true } as never);
  const kept = store.get(`book:${ID}`) as {
    tasks: { id: string; parent?: string; ended?: string }[];
  };
  expect(kept.tasks.map((x) => [x.id, x.parent, x.ended])).toEqual([
    ["a1", undefined, undefined],
    ["a2", "a1", undefined],
    ["b7", "a1", undefined],
  ]);
});

test("a subagent in flight that another subagent started keeps its parent's id, from the engine's list", async ($, on) => {
  const { store } = world(on);
  on(
    "agent.list",
    async () =>
      ({
        value: [
          {
            id: "a1b2",
            description: "Find the cause",
            type: "rootcause",
            status: "running",
          },
          {
            id: "a5d6",
            description: "Read the logs",
            type: "Explore",
            status: "running",
            parentId: "a1b2",
          },
        ],
      }) as never,
  );
  on("ui.log", async () => ({ value: undefined }) as never);
  await start($);
  await $.classic.Stop({
    stop_hook_active: true,
    background_tasks: [
      {
        id: "a1b2",
        type: "subagent",
        status: "running",
        description: "Find the cause",
      },
      {
        id: "a5d6",
        type: "subagent",
        status: "running",
        description: "Read the logs",
      },
    ],
  } as never);
  const kept = store.get(`book:${ID}`) as {
    tasks: { id: string; parent?: string }[];
  };
  expect(kept.tasks.map((x) => [x.id, x.parent])).toEqual([
    ["a1b2", undefined],
    ["a5d6", "a1b2"],
  ]);
});

test("a subagent whose start the book missed is taken from the engine's list: running, it can block a thread; ended, the refusal says so", async ($, on) => {
  const { seen } = world(on);
  let agents: unknown[] | undefined = [];
  on("agent.list", async () => {
    if (agents === undefined) throw new Error("no list");
    return { value: agents } as never;
  });
  on("ui.log", async () => ({ value: undefined }) as never);
  await start($);
  const thread = async (args: object) =>
    JSON.stringify(
      await $.tool.call({ tool: "mcp__threads__thread", ...args } as never),
    );
  await thread({
    id: "review",
    title: "Review",
    summary: "The review.",
    status: "Starting.",
  });
  agents = [
    {
      id: "a1b2",
      description: "Read the draft",
      type: "general-purpose",
      status: "running",
    },
    {
      id: "a3c4",
      description: "Second pass",
      type: "general-purpose",
      status: "completed",
    },
    {
      id: "a5d6",
      description: "Nested",
      type: "general-purpose",
      status: "running",
      parentId: "a1b2",
    },
  ];
  // Ended before the call, and named alone: the refusal says so, not that the id is unknown.
  expect(await thread({ id: "review", blocked_by: ["a3c4"] })).toContain(
    'a3c4 (\\\"Second pass\\\") ended already (completed): what it was for is done',
  );
  // Named with running work: the thread is blocked on the rest, and the result says the ended one is done.
  const both = await thread({ id: "review", blocked_by: ["a1b2", "a3c4"] });
  expect(both).toContain('Running \\\"Read the draft\\\"');
  expect(both).toContain(
    'It is not blocked on the background task a3c4 (\\\"Second pass\\\"), which ended already (completed): what it was for is done or its result is in, so take that up now.',
  );
  // A subagent of another subagent is no work of the main conversation.
  expect(await thread({ id: "review", blocked_by: ["a5d6"] })).toContain(
    "No thread [[a5d6]]",
  );
  expect(await thread({ id: "review", blocked_by: ["a1b2"] })).toContain(
    'Running \\"Read the draft\\"',
  );
  agents = [
    {
      id: "a1b2",
      description: "Read the draft",
      type: "general-purpose",
      status: "completed",
    },
  ];
  await $.prompt.submit({
    text: "<task-notification>\n<task-id>a1b2</task-id>\n<status>completed</status>\n</task-notification>",
    origin: { kind: "task-notification" },
  } as never);
  expect(seen.contexts.at(-1)?.join("\n")).toContain(
    'Unblocked threads: [[review]] (the background task "Read the draft" completed)',
  );
  // The list cannot be read: the unknown-id refusal says the id may be a subagent, and how to wait.
  agents = undefined;
  const refused = await thread({ id: "review", blocked_by: ["a7e8"] });
  expect(refused).toContain("No thread [[a7e8]]");
  expect(refused).toContain(
    "to check whether a7e8 is a subagent of this session: if it is, block the thread on a one-shot cron job (CronCreate)",
  );
  // A refusal about another rule adds nothing about the list.
  expect(
    await thread({ id: "review", blocked_by: ["a7e8"], close: "Done." }),
  ).not.toContain("could not read");
});

test("a subagent resumed with SendMessage counts as running again at once", async ($, on) => {
  on(
    "tool.call",
    { tool: "SendMessage" },
    async () =>
      ({
        result: {
          success: true,
          message: "Resuming agent a9f3",
          resumedAgentId: "a9f3",
        },
      }) as never,
  );
  on(
    "tool.call",
    { tool: "Agent" },
    async () =>
      ({
        result: {
          status: "async_launched",
          agentId: "a9f3",
          description: "Review",
          prompt: "",
          outputFile: "",
        },
      }) as never,
  );
  world(on);
  // The engine's list is unreadable: only the SendMessage result tells the book.
  on("agent.list", async () => {
    throw new Error("no list");
  });
  on("ui.log", async () => ({ value: undefined }) as never);
  await start($);
  await $.tool.call({
    tool: "Agent",
    description: "Review",
    prompt: "Review it.",
    run_in_background: true,
  } as never);
  await $.prompt.submit({
    text: "<task-notification>\n<task-id>a9f3</task-id>\n<status>completed</status>\n</task-notification>",
    origin: { kind: "task-notification" },
  } as never);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "review",
    title: "Review",
    summary: "The review.",
    status: "Starting.",
  } as never);
  await $.tool.call({
    tool: "SendMessage",
    to: "a9f3",
    message: "Look again.",
  } as never);
  expect(
    JSON.stringify(
      await $.tool.call({
        tool: "mcp__threads__thread",
        id: "review",
        blocked_by: ["a9f3"],
      } as never),
    ),
  ).toContain('Running \\"Review\\"');
});

test("a thread blocked on background work is unblocked when its notification comes, when its subagent stops, or when a turn's end no longer lists it", async ($, on) => {
  on(
    "tool.call",
    { tool: "Bash" },
    async ($, e) =>
      ({
        result: {
          stdout: "",
          stderr: "",
          interrupted: false,
          backgroundTaskId:
            (e as { agentId?: string }).agentId === undefined ? "b7k2" : "b9s1",
        },
      }) as never,
  );
  on(
    "tool.call",
    { tool: "Agent" },
    async () =>
      ({
        result: {
          status: "async_launched",
          agentId: "a9f3",
          description: "Review",
          prompt: "",
          outputFile: "",
        },
      }) as never,
  );
  const { seen } = world(on);
  let agents: unknown[] = [];
  on("agent.list", async () => ({ value: agents }) as never);
  on("turn.complete", async () => ({ text: "" }));
  const logged: string[] = [];
  on("ui.log", async ($, e) => {
    logged.push(String(e.text));
    return { value: undefined } as never;
  });
  await start($);
  const thread = async (args: object) =>
    JSON.stringify(
      await $.tool.call({ tool: "mcp__threads__thread", ...args } as never),
    );
  await $.tool.call({
    tool: "Bash",
    command: "make test",
    description: "Run the test suite",
    run_in_background: true,
  } as never);
  await $.tool.call({
    tool: "Agent",
    description: "Review",
    prompt: "Review it.",
    run_in_background: true,
  } as never);
  // A subagent's own background command is its own task, under that subagent.
  await $.tool.call({
    tool: "Bash",
    command: "make",
    description: "Sub",
    agentId: "a9f3",
  } as never);
  for (const id of ["tests", "review", "docs"])
    await thread({ id, title: id, summary: `The ${id}.`, status: "Starting." });
  expect(await thread({ id: "tests", blocked_by: ["b7k2"] })).toContain(
    'Running \\"Run the test suite\\"',
  );
  expect(await thread({ id: "review", blocked_by: ["a9f3"] })).toContain(
    "Updated [[review]]",
  );
  expect(await thread({ id: "docs", blocked_by: ["c1"] })).toContain(
    "no running background task or scheduled job c1",
  );
  // The command's notification ends it: the notification's prompt says to take the thread up.
  await $.prompt.submit({
    text: "<task-notification>\n<task-id>b7k2</task-id>\n<status>completed</status>\n</task-notification>",
    origin: { kind: "task-notification" },
  } as never);
  expect(seen.contexts.at(-1)?.join("\n")).toContain(
    'Unblocked threads: [[tests]] (the background task "Run the test suite" completed)',
  );
  // A subagent that stops while its own background work runs is notified as completed, but the engine
  // lists it as waiting: it has not ended.
  agents = [
    {
      id: "a9f3",
      description: "Review",
      type: "general-purpose",
      status: "waiting",
    },
  ];
  await $.prompt.submit({
    text: '<task-notification>\n<task-id>a9f3</task-id>\n<status>completed</status>\n<summary>Agent "Review" is waiting on its own background work</summary>\n</task-notification>',
    origin: { kind: "task-notification" },
  } as never);
  expect(seen.contexts.at(-1)?.join("\n")).not.toContain("[[review]] (");
  expect(await thread({ id: "review", status: "Reading." })).toContain(
    "blocked_by",
  );
  // The main turn's end leaves it out of the work in flight, as the engine lists only running and
  // pending tasks there, but the list of subagents still gives it as waiting: it has not ended.
  expect(
    JSON.stringify(
      await $.classic.Stop({
        stop_hook_active: false,
        background_tasks: [],
      } as never),
    ),
  ).not.toContain("[[review]]: unblocked");
  expect(await thread({ id: "review", status: "Reading." })).toContain(
    "blocked_by",
  );
  // The subagent's turn ends while it still runs, then it completes.
  agents = [
    {
      id: "a9f3",
      description: "Review",
      type: "general-purpose",
      status: "running",
    },
  ];
  await $.turn.complete({
    turnId: "sub-1",
    agentId: "a9f3",
    reason: "answer",
    answer: "",
  } as never);
  agents = [
    {
      id: "a9f3",
      description: "Review",
      type: "general-purpose",
      status: "completed",
    },
  ];
  await $.turn.complete({
    turnId: "sub-2",
    agentId: "a9f3",
    reason: "answer",
    answer: "",
  } as never);
  const stop = await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [],
  } as never);
  expect(JSON.stringify(stop)).toContain(
    '[[review]]: unblocked (the background task \\"Review\\" completed)',
  );
  expect(JSON.stringify(stop)).toContain("[[tests]]");
  expect(logged.filter((t) => /background|subagents/.test(t))).toEqual([]);
});

test("a turn's end ends the background work it no longer lists, and unblocks what waited on it", async ($, on) => {
  world(on);
  await start($);
  await $.classic.Stop({
    stop_hook_active: true,
    background_tasks: [
      {
        id: "m4",
        type: "monitor",
        status: "running",
        description: "Watch the deploy",
      },
    ],
  } as never);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "ship",
    title: "Ship",
    summary: "Ship it.",
    blocked_by: ["m4"],
  } as never);
  const stop = await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [],
  } as never);
  expect(JSON.stringify(stop)).toContain(
    '[[ship]]: unblocked (the background task \\"Watch the deploy\\" ended)',
  );
});

test("a turn's end is refused while background work it lists runs with no open thread blocked on it", async ($, on) => {
  world(on);
  await start($);
  const inFlight = [
    {
      id: "m4",
      type: "monitor",
      status: "running",
      description: "Watch the deploy",
    },
  ];
  const first = await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: inFlight,
  } as never);
  expect(JSON.stringify(first)).toContain(
    "This background work runs with no open thread blocked on it:\\n- m4: “Watch the deploy”",
  );
  // A turn's end with no list of the work in flight leaves it be.
  const unlisted = await $.classic.Stop({ stop_hook_active: true } as never);
  expect(JSON.stringify(unlisted)).not.toContain("m4");
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "ship",
    title: "Ship",
    summary: "Ship it.",
    blocked_by: ["m4"],
  } as never);
  const blocked = await $.classic.Stop({
    stop_hook_active: true,
    background_tasks: inFlight,
  } as never);
  expect(JSON.stringify(blocked)).not.toContain("m4");
});

test("a thread blocked on a cron job, the pending wakeup or another session is unblocked when it fires, ends or sends", async ($, on) => {
  on(
    "tool.call",
    { tool: "CronCreate" },
    async () =>
      ({
        result: {
          id: "c41a",
          humanSchedule: "Feb 28 2:30pm",
          recurring: false,
        },
      }) as never,
  );
  on(
    "tool.call",
    { tool: "ScheduleWakeup" },
    async () =>
      ({
        result: {
          scheduledFor: 1_000_000,
          clampedDelaySeconds: 600,
          wasClamped: false,
        },
      }) as never,
  );
  on(
    "tool.call",
    { tool: "CronDelete" },
    async () => ({ result: { id: "c41a" } }) as never,
  );
  const { seen } = world(on);
  const logged: string[] = [];
  on("ui.log", async ($, e) => {
    logged.push(String(e.text));
    return { value: undefined } as never;
  });
  await start($);
  const thread = async (args: object) =>
    JSON.stringify(
      await $.tool.call({ tool: "mcp__threads__thread", ...args } as never),
    );
  for (const id of ["deploy", "ci", "api"])
    await thread({ id, title: id, summary: `The ${id}.`, status: "Starting." });
  await $.tool.call({
    tool: "CronCreate",
    cron: "30 14 28 2 *",
    prompt: "Check the deploy.",
    recurring: false,
  } as never);
  await $.tool.call({
    tool: "ScheduleWakeup",
    delaySeconds: 600,
    prompt: "Check the CI run.",
    reason: "watching the CI run",
  } as never);
  expect(await thread({ id: "deploy", blocked_by: ["c41a"] })).toContain(
    'Awaiting \\"Check the deploy.\\"',
  );
  await thread({ id: "ci", blocked_by: ["wakeup"] });
  await thread({ id: "api", blocked_by: ["session:docs-site"] });
  // Background work at the turn's end leaves the scheduled jobs be; the engine still lists them.
  await $.classic.Stop({
    stop_hook_active: true,
    background_tasks: [],
    session_crons: [
      {
        id: "c41a",
        schedule: "30 14 28 2 *",
        recurring: false,
        prompt: "Check the deploy.",
      },
      {
        id: "w1",
        schedule: "40 14 28 2 *",
        recurring: false,
        prompt: "Check the CI run.",
      },
    ],
  } as never);
  await $.prompt.submit({
    text: "Check the deploy.",
    origin: { kind: "scheduled-trigger" },
    // Claude Code marks a firing, and another session's message, as the engine's own.
    isMeta: true,
  } as never);
  const fired = seen.contexts.at(-1)?.join("\n") ?? "";
  expect(fired).toContain(
    'Unblocked threads: [[deploy]] (the scheduled job \\"Check the deploy.\\" fired)'.replace(
      /\\"/g,
      '"',
    ),
  );
  expect(fired).not.toContain("[[ci]] (");
  await $.prompt.submit({
    text: '<cross-session-message from="uds:/tmp/p.sock" from-name="docs-site" from-mode="prompting">\nThe docs are up.\n</cross-session-message>',
    origin: { kind: "peer", name: "docs-site" },
    isMeta: true,
  } as never);
  expect(seen.contexts.at(-1)?.join("\n")).toContain(
    "[[api]] (a message came from the session docs-site)",
  );
  // Another prompt of the engine's gets no threads context.
  const before = seen.contexts.length;
  await $.prompt.submit({
    text: "The session was idle.",
    origin: { kind: "unclassified" },
    isMeta: true,
  } as never);
  expect(seen.contexts.slice(before).flat().join("\n")).not.toContain(
    "[threads]",
  );
  // Gone from the engine's list, the wakeup has ended.
  const stop = await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [],
    session_crons: [],
  } as never);
  expect(JSON.stringify(stop)).toContain(
    '[[ci]]: unblocked (the scheduled job \\"watching the CI run\\" ended)',
  );
  expect(logged.filter((t) => /scheduled|session|background/.test(t))).toEqual(
    [],
  );
});

test("an update that came as narration is untagged text: told on the next tool result, holding the turn's end until it is filed by quote; a subagent's end is never held", async ($, on) => {
  on("tool.call", { tool: "Bash" }, async () => ({ result: "done" }) as never);
  world(on);
  await start($);
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "build",
    title: "Build",
    status: "Building.",
  } as never);
  await prompt($, "[[build]] go", "u1");
  // Ordinary thinking has no text; a narration's signature names its kind.
  const head = (kind: string) =>
    btoa(
      `\x08\x04\x12\x40\x0a\x11\x08\x24\x18\x02\x38\x01\x42${String.fromCharCode(kind.length)}${kind}\x12\x0cABCDEFGHIJKLMNOPQRSTUVWXYZ`,
    );
  for (const [uuid, thinking, kind] of [
    ["t1", "", "thinking"],
    ["t2", "The build is out; press Reload on the page.", "narration"],
  ])
    await $.session.append({
      message: {
        type: "assistant",
        role: "assistant",
        content: [{ type: "thinking", thinking, signature: head(kind) }],
      },
      door: "response",
      origin: { kind: "model", model: "claude-opus-5-5" },
      uuid,
    } as never);
  const ran = await $.tool.call({ tool: "Bash", command: "true" } as never);
  expect(JSON.stringify(ran)).toContain("came as narration");
  expect(JSON.stringify(ran)).toContain("press Reload on the page");
  expect(JSON.stringify(ran)).toContain("rather than write it again");
  // The recorded words can differ from Claude's own; with one block, no quote is needed.
  expect(JSON.stringify(ran)).toContain("can differ from the words you wrote");
  expect(JSON.stringify(ran)).toContain(
    "no quote: it is this turn's only untagged text",
  );
  const again = await $.tool.call({ tool: "Bash", command: "true" } as never);
  expect(JSON.stringify(again)).not.toContain("narration");
  // A subagent's end is not the main conversation's.
  expect(
    (await $.classic.Stop({ stop_hook_active: false, agent_id: "a1" } as never))
      .block,
  ).toBeUndefined();
  const held = await $.classic.Stop({ stop_hook_active: false } as never);
  expect(held.block).toContain(
    "- “The build is out; press Reload on the page.” (came as narration)",
  );
  // Reply text under a tag line does not file it: only Claude, naming its threads, does.
  await reply($, "[[build]]\nChecking the page next.", "r1");
  expect(
    (await $.classic.Stop({ stop_hook_active: true } as never)).block,
  ).toContain("press Reload on the page");
  // Quoting the words Claude meant, not the recorded ones, misses; the refusal shows the recorded ones.
  const missed = JSON.stringify(
    await $.tool.call({
      tool: "mcp__threads__file",
      threads: ["build"],
      quote: "Reload the page now",
    } as never),
  );
  expect(missed).toContain(
    "This turn's untagged text, which a quote can name, opens: “The build is out; press Reload on the page.” (a narration, in its recorded words",
  );
  const filed = await $.tool.call({
    tool: "mcp__threads__file",
    threads: ["build"],
    quote: "The build is out",
  } as never);
  expect(JSON.stringify(filed)).toContain("Filed under [[build]]");
  await $.tool.call({
    tool: "mcp__threads__thread",
    id: "build",
    close: "Built.",
  } as never);
  expect(
    (await $.classic.Stop({ stop_hook_active: true } as never)).block,
  ).toBeUndefined();
});

test("a subagent's task keeps the root cause analysis it started through a turn's end that lists it in flight", async ($, on) => {
  on(
    "tool.call",
    { tool: "Agent" },
    async () =>
      ({
        result: {
          status: "async_launched",
          agentId: "a9f3",
          description: "Rootcause: export drops a row",
          prompt: "",
          outputFile: "",
        },
      }) as never,
  );
  on(
    "tool.call",
    { tool: "Bash" },
    async () =>
      ({
        result: {
          stdout: "Started rc-20300101-a1b2c3. What is it for?",
          stderr: "",
          interrupted: false,
        },
      }) as never,
  );
  const { store } = world(on);
  await start($);
  await $.tool.call({
    tool: "Agent",
    description: "Rootcause: export drops a row",
    prompt: "Find why.",
    run_in_background: true,
  } as never);
  await $.tool.call({
    tool: "Bash",
    command: "rootcause start <<'EOF'\nsymptom: The export drops a row\nEOF",
    agentId: "a9f3",
  } as never);
  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [
      {
        id: "a9f3",
        type: "local_agent",
        status: "running",
        description: "Rootcause: export drops a row",
      },
    ],
  } as never);
  const kept = store.get(`book:${ID}`) as {
    tasks?: { id: string; analyses?: string[] }[];
  };
  expect(kept.tasks?.find((x) => x.id === "a9f3")?.analyses).toEqual([
    "rc-20300101-a1b2c3",
  ]);
});

test("a blocked thread Claude gives a status is active until the main conversation's turn ends, or until the next prompt", async ($, on) => {
  const { store } = world(on);
  on("turn.complete", async () => ({ text: "" }));
  on("ui.log", async () => ({ value: undefined }) as never);
  await start($);
  const thread = async (args: object) =>
    JSON.stringify(
      await $.tool.call({ tool: "mcp__threads__thread", ...args } as never),
    );
  // The store holds the book as a Stop saved it.
  const fix = async () => {
    await $.classic.Stop({ stop_hook_active: false } as never);
    return (
      store.get(`book:${ID}`) as {
        threads: { id: string; state?: string; blockedBy?: string[] }[];
      }
    ).threads.find((x) => x.id === "fix")!;
  };
  await thread({
    id: "base",
    title: "Base",
    summary: "The base.",
    status: "Building.",
  });
  await thread({
    id: "fix",
    title: "Fix",
    summary: "The fix.",
    blocked_by: ["base"],
  });
  expect(
    await thread({
      id: "fix",
      status: "Building the fix.",
      blocked_by: ["base"],
    }),
  ).toContain("active while this turn runs");
  expect(await fix()).toMatchObject({
    state: "Building the fix.",
    blockedBy: ["base"],
  });
  // A subagent's turn ending leaves it active.
  await $.turn.complete({
    turnId: "sub-1",
    agentId: "a1b2",
    reason: "answer",
    answer: "",
    durationMs: 1,
    isAborted: false,
  } as never);
  expect((await fix()).state).toBe("Building the fix.");
  await $.turn.complete({
    turnId: "turn-1",
    reason: "answer",
    answer: "",
    durationMs: 1,
    isAborted: false,
  } as never);
  expect((await fix()).state).toBeUndefined();
  expect((await fix()).blockedBy).toEqual(["base"]);
  // Should no turn.complete come, the next prompt ends it.
  await thread({ id: "fix", status: "Testing the fix." });
  expect((await fix()).state).toBe("Testing the fix.");
  await prompt($, "go on", "u-go-on");
  expect((await fix()).state).toBeUndefined();
});
