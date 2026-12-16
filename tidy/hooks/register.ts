import type {
  EngineInterface,
  PromptOrigin,
  Register,
  SessionCompacted,
  SessionCompactInput,
  SessionCompactResult,
  SessionMessage,
} from "claude-code";
import type { TidySnapshot } from "../types";
import {
  cacheLifetime,
  cachePolicy,
  coldCache,
  lifetimeMs,
  promptTokens,
  shouldPing,
  touched,
  uncached,
  type CachePolicy,
  type CacheState,
  type Lifetime,
  type LifetimeSignals,
} from "./cache";
import {
  boundaryNote,
  crossingNote,
  urgeNote,
  boundaryOf,
  isPersonsPrompt,
  nextWait,
  waitOf,
  workOf,
  type Wait,
} from "./compaction";
import {
  handoffBody,
  handoffFile,
  handoffFolder,
  copyFolderOf,
  forkPrompt,
  handoffMessages,
  handoffOf,
  handoffProblems,
  missingSections,
  skillBody,
} from "./handoff";
import { appendLog } from "./log";
import { readConfig, type Config } from "./options";
import {
  isDefaultProfile,
  isExhausted,
  LAST_SWITCH_FILE,
  switchedAtOf,
} from "./signals";
import { MINUTE } from "./time";
import {
  entriesBeforeLastCompaction,
  HANDOFF_OPENING,
  linesOf,
  textParts,
} from "./transcript";

const HANDOFF_TOOL = "mcp__tidy__handoff";
// The skill that holds how to write a handoff.
const HANDOFF_SKILL = "tidy:handoff";
// Tidy accepts a handoff after this many refusals, its problems noted in its header.
const MAX_REFUSALS = 3;
// The text copy of a transcript, in files of at most this many characters,
// under the 4 MiB that one write takes.
const PART_CHARS = 2_000_000;
const NUDGE_SPACING = 30 * MINUTE;
// A handoff still scheduled when the session restarts belongs to work long past.
const STALE_COMPACTION = 10 * MINUTE;
const KEEPALIVE_TICK = 30_000;
const KEEPALIVE_PROMPT = "Cache keep-alive. Reply with the single word: ok";
const SAVE_SPACING = 10_000;
const SESSION_STATE = { plugin: "tidy", key: "session" } as const;

const HANDOFF_DESCRIPTION = `Replace this session's context with a handoff that you write, in the same session: once this turn ends, the context holds a short note from tidy, the handoff and this turn's final message, and nothing else of the conversation. The transcript, background work and what plugins keep for the session carry on.

Call it at a boundary with enough work ahead: work just recorded, a phase finished, a wait on background work about to begin, or a stop at a usage limit that resets more than an hour away. A large context makes every later step cost more; a handoff costs this turn and loses what it leaves out. Finish the step you are on first.

Load the tidy:handoff skill first and write the handoff as it says. Tidy refuses a handoff that lacks one of its sections or drops a numbered entry of the previous handoff.

The handoff runs when this turn ends: end the turn right after this call. Your final message stays verbatim after the handoff, so name the next step there. Then tidy submits a prompt that continues the session: \`resume\` when you give it, else one that says to go on with the handoff's next step. Give \`wait: true\` only when nothing must start the session at once, such as at a stop at a usage limit.`;

const DEFAULT_RESUME =
  "[tidy] The handoff above replaced the context. Go on with its next step. If that step waits on the user, background work or a scheduled wakeup, say what it waits on and end the turn.";

// A Stop hook that continues the turn (a /goal check, for one) would hold off
// the compaction until the work it asks for is done; tidy ends the turn
// instead and hands the hook's reason on after the compaction, in `continuation`.
type PendingCompaction = {
  // The handoff file to install.
  handoff?: string;
  resume?: string;
  continuation?: string;
  at: number;
  isDeferred?: boolean;
};

// A handoff that a fork wrote while Claude Code prepared a compaction ahead
// of time. The engine keeps the conversation that tidy answered with, and puts
// it in place at the next compaction if the conversation still holds what the
// precompute ran over; the file is saved under its number only then.
type Precomputed = {
  // Where the handoff waits, and the numbered file it becomes.
  draft: string;
  path: string;
  number: number;
  // The conversation the precompute ran over: its length and the handles of
  // its first and last messages.
  count: number;
  first?: string;
  last?: string;
};

type State = {
  config: Config;
  sessionId?: string;
  logPath?: string;
  cwd?: string;
  // The handoff files installed in this session, oldest first.
  handoffs: string[];
  // The handoff a fork wrote for a precompute, until a compaction installs it.
  precomputed?: Precomputed;
  // Handoff calls refused since the last handoff was scheduled.
  refusals: number;
  isDefaultProfile: boolean;
  notes: string[];
  isTurnRunning: boolean;
  // When the main turn started; turn.start fires for subagents too.
  turnAt: number;
  pendingCompact?: PendingCompaction;
  boundary?: { text: string; at: number };
  // The wait on background work the session is in, and the work in flight at
  // the last turn end.
  wait?: Wait;
  inFlight?: string[];
  nudgedBoundaryAt?: number;
  lastNudgeAt: number;
  // Whether tidy urged a handoff at this main turn's end, and whether the
  // context was under handoffUrgeTokens at the last main tool call.
  isUrged?: boolean;
  wasUnderUrge?: boolean;
  midTurnPromptAt?: number;
  heldPromptAt?: number;
  lastResponseAt: number;
  // When a usage limit stopped the main turn, until the next main turn starts.
  limitedAt?: number;
  // The main thread's prompt cache, kept warm while the session waits on
  // background work.
  cache: CacheState;
  cacheLifetime?: Lifetime;
};

async function home($: EngineInterface) {
  return (await $.env.get("HOME")) ?? "";
}

async function logEvent(
  $: EngineInterface,
  s: State,
  event: Record<string, unknown>,
) {
  const path = s.logPath;
  if (!path) return;
  const line = JSON.stringify({
    at: new Date(await $.clock.now()).toISOString(),
    ...event,
  });
  await appendLog($, path, line);
}

// Submits a prompt of the plugin's own. $.prompt.submit resolves with { drop }, rather than rejecting,
// when the prompt does not enter: a hook's refusal, or Claude Code's own, as while a Stop stands after
// the person interrupts a turn, until they type a prompt of their own. A prompt that does not enter is
// not retried, since an interrupt means the person took over, but it is never lost in silence: a toast
// says so, and a note gives Claude the prompt's text with the next tool call.
function submitOwn($: EngineInterface, s: State, what: string, text: string) {
  const dropped = (reason: string) => {
    note($, s, `[tidy] ${what} did not go in (${reason}). It was: ${text}`);
    void $.ui.toast(`tidy: ${what} did not go in: ${reason}`, {
      timeoutMs: 10_000,
    });
  };
  void $.prompt.submit({ text }).then(
    (entered) => {
      if (entered.drop !== undefined) dropped(entered.drop);
    },
    (error) => dropped(String(error)),
  );
}

function note($: EngineInterface, s: State, text: string) {
  s.notes.push(text);
  void save($, s);
  void logEvent($, s, {
    event: "note",
    text: text.split("\n")[0].slice(0, 200),
  });
}

let savedSnapshot = "";

async function save($: EngineInterface, s: State) {
  const { config, ...kept } = s;
  const snapshot = JSON.stringify(kept);
  if (snapshot === savedSnapshot) return;
  savedSnapshot = snapshot;
  await $.state.set(SESSION_STATE, JSON.parse(snapshot) as TidySnapshot);
}

async function restore($: EngineInterface, s: State, sessionId: string) {
  const { value } = await $.state.get(SESSION_STATE);
  if (value?.sessionId === sessionId) Object.assign(s, value as Partial<State>);
}

// ---- Compaction ----

// Refuses the compact tool once for a message the user typed during this turn.
// Expected false positives: a message the session already answered (one extra call).
// Expected false negatives: Claude Code's own autocompaction, which this cannot hold.
async function compactHold(
  $: EngineInterface,
  s: State,
): Promise<string | undefined> {
  const at = s.midTurnPromptAt;
  if (at === undefined || at < s.turnAt || s.heldPromptAt === at)
    return undefined;
  s.heldPromptAt = at;
  await logEvent($, s, {
    event: "compact-held",
    messageAt: new Date(at).toISOString(),
  });
  return `[tidy] Not scheduled: a user message at ${new Date(at).toISOString().slice(11, 16)} UTC came in during this turn and may be unanswered; the handoff can drop it. Read it, answer it in your final message or in the handoff, then call ${HANDOFF_TOOL} again.`;
}

// A message typed over a running turn reaches the model mid-turn, where a
// compaction in the same turn can drop it. A new request from the person ends
// the wait on background work: the turn it starts is not part of the wait.
async function notePrompt(
  $: EngineInterface,
  s: State,
  e: { text: string; origin: PromptOrigin; turnId?: string; wait: boolean },
) {
  if (!isPersonsPrompt(e.origin, e.text)) return;
  s.wait = undefined;
  if (e.turnId !== undefined && !e.wait)
    s.midTurnPromptAt = await $.clock.now();
}

// The compaction advice at the turn's end, the one moment compacting costs no
// unfinished work; once per boundary. The boundary is the wait the turn ends
// in (once per wait, however many turns it spans), else work recorded during
// the turn.
// Expected false positives: a boundary with more work right after it (a one-line reply).
// Expected false negatives: work recorded by a tool other than boundaryOf's
// version-control commands.
async function boundaryBlock(
  $: EngineInterface,
  s: State,
  wait: string | undefined,
): Promise<string | undefined> {
  if (s.config.nudgeTokens <= 0) return undefined;
  const now = await $.clock.now();
  const recorded = s.boundary;
  const b = [
    wait && s.wait ? { text: wait, at: s.wait.at } : undefined,
    recorded && recorded.at >= s.turnAt ? recorded : undefined,
  ].find((x) => x !== undefined && x.at !== s.nudgedBoundaryAt);
  if (!b || now - s.lastNudgeAt < NUDGE_SPACING) return undefined;
  const context = (await $.session.usage()).context.tokens;
  if (context === undefined || context < s.config.nudgeTokens) return undefined;
  s.nudgedBoundaryAt = b.at;
  s.lastNudgeAt = now;
  await logEvent($, s, { event: "compaction-prompt", context });
  return boundaryNote(b.text, context, HANDOFF_TOOL, HANDOFF_SKILL);
}

// Past handoffUrgeTokens, the handoff urge at every main turn's end, boundary
// or not, once per turn and with no spacing: with Claude Code's autocompaction
// off, nothing else keeps the context from filling. Past it, the urge stands
// in for the boundary advice, so a turn gets at most one of the two.
async function turnEndBlock(
  $: EngineInterface,
  s: State,
  wait: string | undefined,
): Promise<string | undefined> {
  const context = (await $.session.usage()).context.tokens;
  const isPast =
    s.config.urgeTokens > 0 &&
    context !== undefined &&
    context >= s.config.urgeTokens;
  if (!isPast) return boundaryBlock($, s, wait);
  if (s.isUrged) return undefined;
  s.isUrged = true;
  await logEvent($, s, { event: "handoff-urge", context });
  return urgeNote(context, s.config.urgeTokens, HANDOFF_TOOL, HANDOFF_SKILL);
}

// The note for a main tool result when the context has passed
// handoffUrgeTokens since the last main tool call: once per crossing. A
// session that starts or resumes past the limit gets the urge at the turn's
// end instead.
async function crossing(
  $: EngineInterface,
  s: State,
): Promise<string | undefined> {
  if (s.config.urgeTokens <= 0) return undefined;
  const context = (await $.session.usage()).context.tokens;
  if (context === undefined) return undefined;
  const wasUnder = s.wasUnderUrge;
  s.wasUnderUrge = context < s.config.urgeTokens;
  if (s.wasUnderUrge || !wasUnder || s.pendingCompact) return undefined;
  await logEvent($, s, { event: "handoff-urge-crossed", context });
  return crossingNote(
    context,
    s.config.urgeTokens,
    HANDOFF_TOOL,
    HANDOFF_SKILL,
  );
}

let isCompactionRunning = false;
// The handoff file that tidy's own /compact is installing, and what came of it.
let runningHandoff: string | undefined;
let handoffOutcome: "installed" | "fallback" | undefined;

// Runs the compaction that installs the handoff. A plugin's own
// $.session.compact skips that plugin's own hooks, so tidy runs /compact as
// the person would, and its session.compact hook answers with the handoff.
async function handOff($: EngineInterface, s: State, job: PendingCompaction) {
  const path = job.handoff;
  if (path === undefined) {
    const result = await $.session.compact({});
    await logEvent($, s, { event: "compact", skip: result.skip });
    return;
  }
  runningHandoff = path;
  handoffOutcome = undefined;
  try {
    const ran = await $.command.run({ command: "compact" });
    await logEvent($, s, {
      event: "compact",
      handoff: path,
      outcome: handoffOutcome ?? "none",
      output: ran.text,
    });
    if (handoffOutcome === "installed") {
      const folder = copyFolderOf(path);
      const parts = await writeTextCopy($, folder).catch((error: unknown) => {
        note(
          $,
          s,
          `[tidy] Tidy could not write the text copy of the transcript to ${folder}: ${String(error)}. The tidy:recall agent can read the transcript itself.`,
        );
        return 0;
      });
      await logEvent($, s, { event: "text-copy", folder, parts });
    }
    if (handoffOutcome === "fallback")
      note(
        $,
        s,
        `[tidy] Tidy could not install the handoff, so Claude Code compacted with its own summary, told to keep the handoff whole. The handoff is at ${path}.`,
      );
    else if (handoffOutcome === undefined)
      note(
        $,
        s,
        `[tidy] The handoff did not run${ran.text ? `: ${ran.text}` : ""}. Call ${HANDOFF_TOOL} again at the next boundary.`,
      );
  } finally {
    runningHandoff = undefined;
  }
}

// The job stays in s.pendingCompact, which survives a plugin reload, until it ends.
async function runPendingCompaction($: EngineInterface, s: State) {
  const job = s.pendingCompact;
  if (!job || isCompactionRunning) return;
  isCompactionRunning = true;
  try {
    if (await runCompaction($, s, job)) s.pendingCompact = undefined;
  } finally {
    isCompactionRunning = false;
    await save($, s);
  }
}

// Resolves false when a turn started first, which leaves the job for that turn's end.
async function runCompaction(
  $: EngineInterface,
  s: State,
  job: PendingCompaction,
): Promise<boolean> {
  let lastError = "";
  for (let attempt = 0; attempt < 10; attempt++) {
    // A queued message or wake can start a turn the moment the calling turn
    // ends, and a compaction waits for the session to be idle.
    if (s.isTurnRunning) {
      if (!job.isDeferred)
        note(
          $,
          s,
          "[tidy] A new turn started before the scheduled handoff could run, so it runs when this turn ends.",
        );
      job.isDeferred = true;
      return false;
    }
    try {
      await handOff($, s, job);
      const followUp = followUpOf(job);
      if (followUp === undefined) return true;
      if (s.isTurnRunning) {
        note(
          $,
          s,
          `[tidy] Another turn started right after the handoff, so tidy did not submit the resume prompt as a turn of its own. The resume prompt was: ${followUp}`,
        );
        return true;
      }
      submitOwn($, s, "the prompt after the handoff", followUp);
      return true;
    } catch (error) {
      lastError = String(error);
      await logEvent($, s, {
        event: "compact-rejected",
        error: lastError,
        isTurnRunning: s.isTurnRunning,
      });
      await $.clock.sleep(2000);
    }
  }
  note(
    $,
    s,
    `[tidy] The handoff failed: ${lastError}. Call ${HANDOFF_TOOL} again at the next boundary.`,
  );
  if (job.continuation !== undefined && !s.isTurnRunning)
    submitOwn(
      $,
      s,
      "the prompt after the handoff",
      continuationPrompt(job.continuation),
    );
  return true;
}

function followUpOf(job: PendingCompaction): string | undefined {
  const parts = [
    job.resume,
    job.continuation === undefined
      ? undefined
      : continuationPrompt(job.continuation),
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join("\n\n");
}

function continuationPrompt(reason: string): string {
  return `[tidy] A Stop hook continued the turn that the handoff needed to end. Tidy ended that turn for the handoff, and passes on what the hook said: ${reason}`;
}

// ---- Handoff ----

// The next handoff's number, path and file, with tidy's header.
async function nextHandoffFile(
  $: EngineInterface,
  s: State,
  handoff: string,
  problems: readonly string[],
  at: number,
) {
  const info = await $.session.info().catch(() => undefined);
  const number = s.handoffs.length + 1;
  const folder = handoffFolder(await home($), s.sessionId ?? "");
  const path = `${folder}/${String(number).padStart(2, "0")}.md`;
  const file = handoffFile(
    {
      number,
      sessionId: s.sessionId ?? "",
      at,
      cwd: s.cwd,
      transcriptPath: info?.transcriptPath || undefined,
      copyFolder: `${folder}/transcript`,
      earlier: s.handoffs,
      problems,
    },
    handoff,
  );
  return { number, path, file };
}

// The handoff that the next one carries over, without tidy's header.
async function previousHandoff(
  $: EngineInterface,
  s: State,
): Promise<string | undefined> {
  const earlier = s.handoffs.at(-1);
  return earlier === undefined
    ? undefined
    : $.fs.read(earlier).then(handoffBody, () => undefined);
}

// Checks a handoff, saves it with tidy's header and schedules it for the end of
// the turn; or refuses it, saying what to fix. A handoff that still fails the
// checks after MAX_REFUSALS refusals is accepted, with what they found in its header.
async function scheduleHandoff(
  $: EngineInterface,
  s: State,
  handoff: string,
  resume: string | undefined,
): Promise<string> {
  const previous = await previousHandoff($, s);
  const problems = handoffProblems(handoff, previous);
  if (s.refusals < MAX_REFUSALS && problems.length > 0) {
    s.refusals++;
    await logEvent($, s, { event: "handoff-refused", problems });
    return `[tidy] Not scheduled. ${problems.join(" ")} The ${HANDOFF_SKILL} skill holds the sections and their rules: load it if you have not. Then call ${HANDOFF_TOOL} again.`;
  }
  const now = await $.clock.now();
  const { path, file } = await nextHandoffFile($, s, handoff, problems, now);
  await $.fs.write(path, file);
  s.refusals = 0;
  await dropPrecomputed($, s);
  s.pendingCompact = { handoff: path, resume, at: now };
  await logEvent($, s, {
    event: "handoff-scheduled",
    path,
    chars: handoff.length,
    problems,
  });
  return (
    `The handoff is saved at ${path} and replaces the context at the end of this turn. End the turn now. Your final message stays verbatim after the handoff: ` +
    (resume
      ? "keep it short and name the next step, because the prompt that tidy submits after the handoff points to it."
      : "name the next step and where the state lives, because nothing else starts the session again until its next wake.")
  );
}

// The conversation after tidy's own handoff: the handoff in place of the
// summary that the engine would write.
async function installHandoff(
  $: EngineInterface,
  s: State,
  messages: readonly SessionMessage[],
  path: string,
  at: number,
): Promise<SessionCompacted> {
  const file = await $.fs.read(path);
  const installed = handoffMessages(file, at, path, messages);
  handoffOutcome = "installed";
  s.handoffs.push(path);
  await dropPrecomputed($, s);
  await logEvent($, s, {
    event: "handoff-installed",
    path,
    replaced: messages.length,
    messages: installed.length,
  });
  return { messages: installed };
}

// ---- Handoffs for compactions that tidy did not start ----

type CompactNext = (e: SessionCompactInput) => Promise<SessionCompactResult>;

// A handoff that a fork of the session wrote, checked and with tidy's header;
// or why there is none.
type Forked =
  | { path: string; number: number; file: string; at: number }
  | { failure: string };

// Asks a fork of the session for a handoff, and checks it as the handoff tool
// checks Claude's: a refused answer goes back to the fork with what the checks
// found, up to MAX_REFUSALS times. Past that, a handoff that has every section
// is taken with its problems in its header, and one that lacks a section is
// not.
async function forkHandoff(
  $: EngineInterface,
  s: State,
  e: SessionCompactInput,
): Promise<Forked> {
  const previous = await previousHandoff($, s);
  const guide = await $.fs
    .read(`${$.plugin.root}/skills/handoff/SKILL.md`)
    .then(skillBody, () => "");
  let refused: { answer: string; problems: string[] } | undefined;
  for (let refusals = 0; ; refusals++) {
    const reply = await $.model.fork({
      prompt: forkPrompt({
        trigger: e.trigger,
        instructions: e.instructions,
        guide,
        previous,
        refused,
      }),
    });
    if (!reply.isAnswered)
      return { failure: `the fork did not answer: ${reply.reason}` };
    const handoff = handoffOf(reply.text);
    const problems = handoffProblems(handoff, previous);
    if (problems.length === 0 || refusals >= MAX_REFUSALS) {
      const missing = missingSections(handoff);
      if (missing.length > 0)
        return {
          failure: `the fork's handoff lacks sections: ${missing.join(", ")}`,
        };
      const at = await $.clock.now();
      return { ...(await nextHandoffFile($, s, handoff, problems, at)), at };
    }
    refused = { answer: handoff, problems };
    await logEvent($, s, {
      event: "handoff-refused",
      by: "fork",
      trigger: e.trigger,
      problems,
    });
  }
}

// Records a handoff that a compaction put in place, and writes the text copy
// of the transcript, which still ends where the compaction began.
async function noteInstalled(
  $: EngineInterface,
  s: State,
  path: string,
  event: Record<string, unknown>,
) {
  s.handoffs.push(path);
  await logEvent($, s, { event: "handoff-installed", path, ...event });
  const folder = copyFolderOf(path);
  void writeTextCopy($, folder, true).then(
    (parts) => logEvent($, s, { event: "text-copy", folder, parts }),
    (error: unknown) =>
      note(
        $,
        s,
        `[tidy] Tidy could not write the text copy of the transcript to ${folder}: ${String(error)}. The tidy:recall agent can read the transcript itself.`,
      ),
  );
}

async function dropPrecomputed($: EngineInterface, s: State) {
  const held = s.precomputed;
  if (held === undefined) return;
  s.precomputed = undefined;
  await $.fs.remove(held.draft).catch(() => undefined);
}

// Whether a compaction's conversation still holds what a precompute ran over.
const holdsRun = (held: Precomputed, messages: readonly SessionMessage[]) =>
  messages.length >= held.count &&
  messages[0]?.handle === held.first &&
  messages[held.count - 1]?.handle === held.last;

// Claude Code's own summary, when no handoff could be written; told to keep
// the previous handoff's numbered entries.
async function engineSummary(
  $: EngineInterface,
  s: State,
  e: SessionCompactInput,
  next: CompactNext,
  failure: string,
): Promise<SessionCompactResult> {
  await logEvent($, s, {
    event: "handoff-fallback",
    by: "fork",
    trigger: e.trigger,
    error: failure,
  });
  if (e.trigger !== "precompute")
    note(
      $,
      s,
      `[tidy] Tidy could not write a handoff for this compaction (${failure}), so Claude Code's own summary replaced the context.`,
    );
  const previous = await previousHandoff($, s);
  if (previous === undefined) return next(e);
  const keep = `Keep the numbered Standing instructions (I1, I2, ...) and Decisions (D1, D2, ...) of this earlier handoff whole and word for word, with any that changed since retagged:\n\n${previous}`;
  return next({
    ...e,
    instructions: e.instructions?.trim()
      ? `${e.instructions}\n\n${keep}`
      : keep,
  });
}

// A compaction that tidy did not start: a fork of the session writes a
// handoff in its place. A precompute's handoff is kept by the engine and put
// in place by the compaction that uses it, which then forks nothing.
async function forkedCompaction(
  $: EngineInterface,
  s: State,
  e: SessionCompactInput,
  next: CompactNext,
): Promise<SessionCompactResult> {
  if (e.trigger === "precompute") {
    await dropPrecomputed($, s);
    // Claude's own handoff replaces the context once this turn ends.
    if (s.pendingCompact) return { skip: "tidy hands off at this turn's end" };
    const forked = await forkHandoff($, s, e).catch(
      (error: unknown): Forked => ({ failure: String(error) }),
    );
    if ("failure" in forked)
      return engineSummary($, s, e, next, forked.failure);
    const draft = `${forked.path.slice(0, forked.path.lastIndexOf("/"))}/precomputed.md`;
    await $.fs.write(draft, forked.file);
    s.precomputed = {
      draft,
      path: forked.path,
      number: forked.number,
      count: e.messages.length,
      first: e.messages[0]?.handle,
      last: e.messages.at(-1)?.handle,
    };
    await logEvent($, s, { event: "handoff-precomputed", path: forked.path });
    return {
      messages: handoffMessages(
        forked.file,
        forked.at,
        forked.path,
        e.messages,
        "fork",
      ),
    };
  }
  const held = s.precomputed;
  if (
    held !== undefined &&
    !e.instructions?.trim() &&
    held.number === s.handoffs.length + 1 &&
    holdsRun(held, e.messages)
  ) {
    const result = await next(e);
    const opening = result.messages?.[0]?.text ?? "";
    const isOurs =
      opening.startsWith(HANDOFF_OPENING) && opening.includes(held.path);
    if (isOurs) {
      const file = await $.fs.read(held.draft).catch(() => undefined);
      if (file !== undefined) await $.fs.write(held.path, file);
      await dropPrecomputed($, s);
      await noteInstalled($, s, held.path, {
        by: "fork",
        trigger: e.trigger,
        precomputed: true,
      });
    } else {
      await dropPrecomputed($, s);
      await logEvent($, s, { event: "precomputed-unused", trigger: e.trigger });
    }
    return result;
  }
  await dropPrecomputed($, s);
  const forked = await forkHandoff($, s, e).catch((error: unknown): Forked => ({
    failure: String(error),
  }));
  if ("failure" in forked) return engineSummary($, s, e, next, forked.failure);
  await $.fs.write(forked.path, forked.file);
  const messages = handoffMessages(
    forked.file,
    forked.at,
    forked.path,
    e.messages,
    "fork",
  );
  await noteInstalled($, s, forked.path, {
    by: "fork",
    trigger: e.trigger,
    replaced: e.messages.length,
    messages: messages.length,
  });
  return { messages };
}

// Claude Code's runtime has Uint8Array.fromBase64, which TypeScript's
// libraries for this target do not declare yet.
const fromBase64 = (base64: string) =>
  (
    Uint8Array as unknown as { fromBase64: (s: string) => Uint8Array }
  ).fromBase64(base64);

// Writes the plain-text copy of the transcript before the last compaction,
// in parts, and removes parts left from a longer copy. Resolves how many
// parts it wrote.
async function writeTextCopy(
  $: EngineInterface,
  folder: string,
  isWhole = false,
): Promise<number> {
  const { transcriptPath } = await $.session.info();
  if (!transcriptPath) return 0;
  const read = async (offset: number, length: number) => {
    const { base64 } = await $.fs.read(transcriptPath, {
      as: "bytes",
      offset,
      length,
    });
    return fromBase64(base64);
  };
  const { entries } = await entriesBeforeLastCompaction(linesOf(read), isWhole);
  const parts = textParts(entries, PART_CHARS);
  const names = parts.map(
    (_, i) => `part-${String(i + 1).padStart(2, "0")}.txt`,
  );
  for (const [i, part] of parts.entries())
    await $.fs.write(`${folder}/${names[i]}`, part);
  const old = await $.fs.list(folder).catch(() => []);
  for (const f of old)
    if (/^part-\d+\.txt$/.test(f.name) && !names.includes(f.name))
      await $.fs.remove(`${folder}/${f.name}`);
  return parts.length;
}

// ---- Cache keep-alive ----

async function isSubscriber($: EngineInterface, s: State): Promise<boolean> {
  const { rateLimits } = await $.session.usage();
  if (rateLimits.some((l) => l.kind === "five_hour" || l.kind === "seven_day"))
    return true;
  // Tidy is for subscriptions: without a response yet, assume one.
  return s.lastResponseAt === 0;
}

// The environment is fixed for the process, so it is read once, at session start.
let lifetimeEnv: LifetimeSignals["env"] = {};

async function readLifetimeEnv($: EngineInterface) {
  lifetimeEnv = {
    DISABLE_PROMPT_CACHING: await $.env.get("DISABLE_PROMPT_CACHING"),
    FORCE_PROMPT_CACHING_5M: await $.env.get("FORCE_PROMPT_CACHING_5M"),
    CLAUDE_CODE_PROMPT_CACHE_TTL: await $.env.get(
      "CLAUDE_CODE_PROMPT_CACHE_TTL",
    ),
    ENABLE_PROMPT_CACHING_1H: await $.env.get("ENABLE_PROMPT_CACHING_1H"),
    ENABLE_PROMPT_CACHING_1H_BEDROCK: await $.env.get(
      "ENABLE_PROMPT_CACHING_1H_BEDROCK",
    ),
    CLAUDE_CODE_USE_BEDROCK: await $.env.get("CLAUDE_CODE_USE_BEDROCK"),
    CLAUDE_CODE_USE_VERTEX: await $.env.get("CLAUDE_CODE_USE_VERTEX"),
    CLAUDE_CODE_USE_FOUNDRY: await $.env.get("CLAUDE_CODE_USE_FOUNDRY"),
  };
}

async function refreshCacheLifetime($: EngineInterface, s: State) {
  const [settings, isSubscribed] = await Promise.all([
    $.settings.read(),
    isSubscriber($, s),
  ]);
  const lifetime = cacheLifetime({
    env: lifetimeEnv,
    settingTtl: settings.promptCacheTtl,
    isSubscriber: isSubscribed,
  });
  if (lifetime === s.cacheLifetime) return;
  s.cacheLifetime = lifetime;
  await logEvent($, s, {
    event: "cache-lifetime",
    lifetime,
    override: s.config.cacheTtlOverride,
  });
}

function keepAlivePolicy(s: State): CachePolicy {
  const override = s.config.cacheTtlOverride;
  const ttl = override ?? lifetimeMs(s.cacheLifetime ?? "1h");
  return cachePolicy(ttl, s.config.keepaliveBudget);
}

// The last account switch that runway recorded; 0 without one.
async function lastSwitchAt($: EngineInterface, s: State): Promise<number> {
  if (!s.isDefaultProfile) return 0;
  const path = `${await home($)}/${LAST_SWITCH_FILE}`;
  return switchedAtOf(await $.fs.read(path).catch(() => ""));
}

// While the session waits on background work, a fork of the main thread reads
// its cache just before it expires, so the turn that the work's report starts
// need not write the whole context again.
async function keepCacheWarm($: EngineInterface, s: State) {
  if (s.isTurnRunning || isCompactionRunning || s.limitedAt !== undefined)
    return;
  const now = await $.clock.now();
  if (!shouldPing(s.cache, keepAlivePolicy(s), now)) return;
  // A switch moved the login to another account, whose cache holds nothing of
  // this session. Read only before a ping: until a request caches the context
  // again, a switch since the last one changes nothing else.
  const switchedAt = await lastSwitchAt($, s);
  if (switchedAt > s.cache.lastTouchAt) {
    s.cache = uncached(s.cache, switchedAt);
    return;
  }
  s.cache.lastTouchAt = now;
  s.cache.pings++;
  const reply = await $.model.fork({ prompt: KEEPALIVE_PROMPT });
  await logEvent($, s, {
    event: "keepalive",
    ping: s.cache.pings,
    context: s.cache.contextTokens,
    ...(reply.isAnswered ? { usage: reply.usage } : { failed: reply.reason }),
  });
}

export const register: Register = (on, options) => {
  const { config, problems } = readConfig(options);
  const s: State = {
    config,
    isDefaultProfile: true,
    handoffs: [],
    refusals: 0,
    notes: [],
    isTurnRunning: false,
    turnAt: 0,
    lastNudgeAt: 0,
    lastResponseAt: 0,
    cache: coldCache(),
  };

  on("session.start", async ($, e, next) => {
    const result = await next(e);
    const tools = Promise.all([
      $.tool.register({
        name: "handoff",
        description: HANDOFF_DESCRIPTION,
        isDeferred: false,
        inputSchema: {
          type: "object",
          properties: {
            handoff: {
              type: "string",
              description:
                "The handoff, in Markdown, with the sections and rules that the tidy:handoff skill sets out.",
            },
            resume: {
              type: "string",
              description:
                "The prompt the session continues with after the handoff. Without it, tidy submits one that says to go on with the handoff's next step.",
            },
            wait: {
              type: "boolean",
              description:
                "True when nothing must start the session after the handoff, such as at a stop at a usage limit: tidy then submits no prompt.",
            },
          },
          required: ["handoff"],
        },
      }),
    ]);
    const [id, h, configDir] = await Promise.all([
      $.session.id(),
      home($),
      $.env.get("CLAUDE_CONFIG_DIR"),
      readLifetimeEnv($),
      tools,
    ]);
    await restore($, s, id);
    s.sessionId = id;
    s.cwd = e.cwd;
    s.logPath = `${h}/.claude/tidy/${id}.jsonl`;
    s.isDefaultProfile = isDefaultProfile(configDir, h);
    if (problems.length > 0) {
      $.ui.toast(problems.join("\n"));
      await logEvent($, s, { event: "options-ignored", problems });
    }
    if (
      s.pendingCompact &&
      (await $.clock.now()) - s.pendingCompact.at > STALE_COMPACTION
    )
      s.pendingCompact = undefined;
    if (s.pendingCompact && !s.isTurnRunning)
      $.clock.after(500, () => void runPendingCompaction($, s));
    $.clock.every(SAVE_SPACING, () => void save($, s));
    $.clock.every(KEEPALIVE_TICK, () => void keepCacheWarm($, s));
    await refreshCacheLifetime($, s);
    return result;
  });

  on("tool.call", { tool: HANDOFF_TOOL }, async ($, e) => {
    if (e.agentId !== undefined) {
      return {
        result:
          "Only the main session hands off this way. A subagent should finish its task and return a concise report instead.",
      };
    }
    const held = await compactHold($, s);
    if (held) return { result: held };
    const x = e as Record<string, unknown>;
    const handoff = typeof x.handoff === "string" ? x.handoff.trim() : "";
    if (handoff === "")
      return {
        result: `[tidy] Not scheduled: give \`handoff\`, the Markdown that the ${HANDOFF_SKILL} skill sets out.`,
      };
    const resume =
      x.wait === true
        ? undefined
        : typeof x.resume === "string" && x.resume.trim() !== ""
          ? x.resume
          : DEFAULT_RESUME;
    return { result: await scheduleHandoff($, s, handoff, resume) };
  });

  on("tool.call", async ($, e, next) => {
    const result = await next(e);
    if (e.agentId !== undefined) return result;
    const boundary = result.isError ? undefined : boundaryOf(e);
    if (boundary) s.boundary = { text: boundary, at: await $.clock.now() };
    const crossed = await crossing($, s);
    if (crossed !== undefined) s.notes.push(crossed);
    if (s.notes.length === 0 || result.deny !== undefined) return result;
    const delivered = s.notes;
    s.notes = [];
    return { ...result, context: [...(result.context ?? []), ...delivered] };
  }).catch(($, e, next) => next(e));

  // StopFailure fires for a subagent's failed request too (with agent_id); only
  // the main turn's limit stops the session.
  on("classic.StopFailure", async ($, e, next) => {
    if (e.error === "rate_limit" && e.agent_id === undefined)
      s.limitedAt ??= await $.clock.now();
    return next(e);
  });

  // Blocks the end of a turn once with the handoff urge past
  // handoffUrgeTokens, else once per boundary with the handoff advice. A
  // block from another Stop hook while a compaction is scheduled is held for
  // after the compaction.
  on("classic.Stop", async ($, e, next) => {
    const wait = waitOf(e);
    s.cache.hasBackgroundWork = wait !== undefined;
    const work = workOf(e);
    s.wait = nextWait(s.wait, s.inFlight ?? [], work, await $.clock.now());
    s.inFlight = work;
    const result = await next(e);
    if (isCompactionRunning) return result;
    if (result.block === undefined) {
      const block =
        e.stop_hook_active || s.pendingCompact
          ? undefined
          : await turnEndBlock($, s, wait);
      return block === undefined ? result : { ...result, block };
    }
    if (!s.pendingCompact) return result;
    s.pendingCompact.continuation = result.block;
    await logEvent($, s, { event: "continuation-held" });
    const { block: _, ...ended } = result;
    return ended;
  });

  // The /compact that tidy runs for a scheduled handoff installs the handoff in
  // place of a summary; any other compaction of the main conversation gets a
  // handoff that a fork writes, unless that is turned off. A compaction of the main
  // conversation, by anyone, leaves nothing cached until the next request
  // writes the new context.
  on("session.compact", async ($, e, next) => {
    const job = s.pendingCompact;
    const path = job?.handoff;
    const result =
      e.agentId === undefined &&
      e.trigger !== "precompute" &&
      job &&
      path &&
      path === runningHandoff
        ? await installHandoff($, s, e.messages ?? [], path, job.at).catch(
            async (error: unknown) => {
              handoffOutcome = "fallback";
              await logEvent($, s, {
                event: "handoff-fallback",
                error: String(error),
              });
              const text = await $.fs.read(path).catch(() => "");
              return next(
                text === ""
                  ? e
                  : {
                      ...e,
                      instructions: `Keep this handoff, which Claude wrote, whole and word for word:\n\n${text}`,
                    },
              );
            },
          )
        : e.agentId === undefined && s.config.isEveryCompaction
          ? await forkedCompaction($, s, e, next)
          : await next(e);
    if (e.agentId === undefined && e.trigger !== "precompute" && !result.skip)
      s.cache = uncached(s.cache, await $.clock.now());
    return result;
  });

  on("prompt.submit", async ($, e, next) => {
    await notePrompt($, s, e);
    return next(e);
  });

  on("turn.step", async function* ($, e, next) {
    const result = yield* next(e);
    if (e.agentId === undefined && result.usage) {
      s.lastResponseAt = await $.clock.now();
      s.cache = touched(s.cache, s.lastResponseAt, promptTokens(result.usage));
    }
    return result;
  });

  on("turn.start", async ($, e, next) => {
    if (e.agentId === undefined) {
      s.turnAt = await $.clock.now();
      s.isTurnRunning = true;
      s.isUrged = false;
      // A new main turn resumes the session, whether the person, Claude Code's
      // auto-continue or runway started it; if it hits the limit again, its
      // StopFailure says so.
      s.limitedAt = undefined;
      // The Stop at this turn's end says again what it leaves running; a turn
      // that a limit stops has no Stop and leaves nothing to keep warm.
      s.cache.hasBackgroundWork = false;
    }
    return next(e);
  });

  on("turn.complete", async ($, e, next) => {
    const result = await next(e);
    if (e.agentId !== undefined) return result;
    s.isTurnRunning = false;
    await refreshCacheLifetime($, s);
    // A main turn that ended in an error while a window shows exhausted, in
    // case no StopFailure came.
    if (e.reason === "error" && s.limitedAt === undefined) {
      const now = await $.clock.now();
      if (isExhausted((await $.session.usage()).rateLimits, now))
        s.limitedAt = now;
    }
    if (s.pendingCompact && e.isAborted && !isCompactionRunning) {
      s.pendingCompact = undefined;
      note(
        $,
        s,
        "[tidy] The turn was interrupted, so the scheduled handoff was dropped.",
      );
    } else if (s.pendingCompact)
      $.clock.after(500, () => void runPendingCompaction($, s));
    await save($, s);
    return result;
  });
};
