// Plays script.mjs against the real web UI and records each state it reaches, for assemble.py to turn
// into GIFs. Nothing runs live: Claude's steps are applied to the session's book with the plugin's own
// model code (hooks/model.ts), the real threads-server serves that book from a scratch store, and the
// user's steps drive the page in Chromium under Playwright, with the page's clock held still between
// steps. After each step the runner waits until the page shows the new state, then takes one
// screenshot, so a run takes far less time than the GIFs it makes.
//
//   node run.mjs [--layout desktop|phone] [--video N]... [--out DIR]
//
// Writes, under DIR (default ./out), <layout>/<video>/NNNN.png and <layout>/<video>/timeline.json.
// See README.md beside this file for what it needs.

import { registerHooks, createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// model.ts imports its siblings without an extension, as the hooks' bundler allows: try `.ts`.
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (error) {
      if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec))
        return next(`${spec}.ts`, ctx);
      throw error;
    }
  },
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.resolve(HERE, "../../..");
const SERVER = path.join(PLUGIN, "bin", "threads-server");
const M = await import(path.join(PLUGIN, "hooks", "model.ts"));
const { script } = await import(path.join(HERE, "script.mjs"));
const { chromium } = createRequire(import.meta.url)("playwright");

const LAYOUTS = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  phone: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
};
// How long a caption shows unless its step gives a hold: time to read it, by its words.
const captionMs = (text) =>
  Math.max(2000, 1200 + 300 * text.trim().split(/\s+/).length);
// How long each typed character shows, and how many characters each frame of typing adds.
const CHAR_MS = 45;
const CHARS_PER_FRAME = 3;

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const layouts = opt("--layout") ? [opt("--layout")] : Object.keys(LAYOUTS);
const only = args.flatMap((a, i) =>
  args[i - 1] === "--video" ? [Number(a)] : [],
);
const OUT = path.resolve(opt("--out") ?? path.join(HERE, "out"));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The session's folder in the story (script.session.cwd) does not exist on this machine. threads-server
// runs under this shim, which maps it to the scratch copy of the project wherever the server checks or
// enters a folder or reads a file, so that a command the page runs really runs there, and a file of the
// project opens, while the page shows the story's folder. The runner a command starts is a process of its own, so the shim starts it under itself too.
const SHIM = `
import io, os, runpy, subprocess, sys
fake, real = os.environ["TOUR_CWD"], os.environ["TOUR_PROJECT"]
def mapped(p):
    p = os.fspath(p) if isinstance(p, os.PathLike) else p
    return real + p[len(fake):] if isinstance(p, str) and (p == fake or p.startswith(fake + "/")) else p
isdir, stat, opened, Popen, run = os.path.isdir, os.stat, io.open, subprocess.Popen, subprocess.run
os.path.isdir = lambda p: isdir(mapped(p))
os.stat = lambda p, *a, **k: stat(mapped(p), *a, **k)
io.open = lambda p, *a, **k: opened(mapped(p), *a, **k)
class Mapped(Popen):
    def __init__(self, *a, cwd=None, **k):
        super().__init__(*a, cwd=mapped(cwd), **k)
subprocess.Popen = Mapped
def run_shimmed(argv, *a, **k):
    if isinstance(argv, list) and len(argv) > 2 and argv[2] == server:
        argv = [argv[0], argv[1], "-c", shim, *argv[2:]]
    return run(argv, *a, **k)
subprocess.run = run_shimmed
shim, server = os.environ["TOUR_SHIM"], os.path.abspath(sys.argv[1])
sys.argv = sys.argv[1:]
runpy.run_path(server, run_name="__main__")
`;
// "90s", "3m", "1h" or milliseconds.
const msOf = (d) =>
  typeof d === "number"
    ? d
    : Number(d.slice(0, -1)) * { s: 1e3, m: 6e4, h: 36e5 }[d.at(-1)];

// The servers this run started, stopped however the run ends, so that none is left holding its port.
const servers = new Set();
process.on("exit", () => {
  for (const s of servers) s.kill();
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => process.exit(130));

for (const layout of layouts) await play(layout);

async function play(layout) {
  const scratch = fs.mkdtempSync(
    path.join(os.tmpdir(), `threads-tour-${layout}-`),
  );
  const claude = path.join(scratch, "claude");
  const folder = path.join(scratch, "threads");
  const S = script.session;
  const project = path.join(scratch, "work", path.basename(S.cwd));
  const env = {
    ...process.env,
    CLAUDE_CONFIG_DIR: claude,
    THREADS_DIR: folder,
    TOUR_CWD: S.cwd,
    TOUR_PROJECT: project,
    TOUR_SHIM: SHIM,
  };
  const port = script.port + (layout === "phone" ? 1 : 0);
  const origin = `http://127.0.0.1:${port}`;

  // ------------------------------------------------------------ the session's files
  const store = path.join(claude, "plugins", "store", "threads_tour.json");
  const transcriptOf = (s) =>
    path.join(
      claude,
      "projects",
      s.cwd.replace(/[^A-Za-z0-9]/g, "-"),
      `${s.id}.jsonl`,
    );
  for (const s of [S, ...script.others]) {
    fs.mkdirSync(path.dirname(transcriptOf(s)), { recursive: true });
    fs.writeFileSync(
      transcriptOf(s),
      JSON.stringify({
        type: "custom-title",
        customTitle: s.name,
        cwd: s.cwd,
      }) + "\n",
    );
  }
  // The session runs: Claude Code's registry names it with this process, which lives as long as the run.
  const stat = fs.readFileSync(`/proc/${process.pid}/stat`, "utf8");
  const procStart = stat
    .slice(stat.lastIndexOf(")") + 1)
    .trim()
    .split(/\s+/)[19];
  fs.mkdirSync(path.join(claude, "sessions"), { recursive: true });
  fs.writeFileSync(
    path.join(claude, "sessions", `${process.pid}.json`),
    JSON.stringify({
      sessionId: S.id,
      pid: process.pid,
      procStart,
      name: S.name,
      nameSource: "user",
      cwd: S.cwd,
    }),
  );
  // The project's files, for the diff-files blocks Claude writes and the commands the page runs.
  for (const [p, text] of Object.entries(script.files ?? {})) {
    const at = path.resolve(project, p);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, text);
    const written = new Date(script.start);
    fs.utimesSync(at, written, written);
  }

  const realProject = fs.realpathSync(project);

  // The virtual clock: the book's times and the page's agree.
  let now = Date.parse(script.start);
  const books = new Map();
  const drafts = new Map();
  let working = false;
  const bookOf = (id) => {
    if (!books.has(id)) books.set(id, M.emptyBook());
    return books.get(id);
  };
  // Each write of the store counts up, and the session's book carries the count, so that the runner can
  // tell when the page shows the latest write.
  let written = 0;
  function writeStore() {
    written++;
    const data = { sessions: {} };
    for (const [id, b] of books) {
      data.sessions[id] = b.turn?.prompt?.at ?? now;
      data[`book:${id}`] = id === S.id ? { ...b, tourWrite: written } : b;
      data[`drafts:${id}`] = drafts.get(id) ?? {};
    }
    data[`working:${S.id}`] = working;
    // The session's hooks let the page run commands, as the plugin's commands setting does.
    data[`commands:${S.id}`] = true;
    fs.mkdirSync(path.dirname(store), { recursive: true });
    fs.writeFileSync(`${store}.tmp`, JSON.stringify(data));
    fs.renameSync(`${store}.tmp`, store);
  }
  const iso = () => new Date(now).toISOString();
  const appendRow = (s, row) =>
    fs.appendFileSync(
      transcriptOf(s),
      JSON.stringify({ ...row, timestamp: iso(), cwd: s.cwd }) + "\n",
    );
  let rowCount = 0;
  const nextUuid = () =>
    `00000000-0000-4000-8000-${String(++rowCount).padStart(12, "0")}`;

  // ------------------------------------------------------------ Claude's side
  // A turn begun by the person's message, in the book as the hooks begin it and in the transcript.
  function personSays(s, text) {
    const uuid = nextUuid();
    books.set(s.id, M.startTurn(bookOf(s.id), text, uuid, now));
    appendRow(s, {
      type: "user",
      uuid,
      message: { role: "user", content: text },
    });
    return uuid;
  }
  let toolCount = 0;
  function tool(s, name, input, fn) {
    const id = `toolu_tour${String(++toolCount).padStart(4, "0")}`;
    const out = fn(bookOf(s.id), id);
    if (out.isError) throw new Error(`${name}: ${out.message}`);
    books.set(s.id, out.book);
    appendRow(s, {
      type: "assistant",
      uuid: nextUuid(),
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id, name: `mcp__threads__${name}`, input },
        ],
      },
    });
    appendRow(s, {
      type: "user",
      uuid: nextUuid(),
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: id, content: out.message },
        ],
      },
    });
  }
  // Applies one of Claude's steps, and says how much story time it let pass.
  function claudeDoes(s, op) {
    const waited = op.wait === undefined ? 0 : msOf(op.wait);
    now += waited;
    if (op.working !== undefined) working = op.working;
    if (op.says !== undefined) personSays(s, op.says);
    // Files Claude puts in the session's shared folder, dated by the story's clock.
    for (const [p, text] of Object.entries(op.share ?? {})) {
      const at = path.join(folder, "shared", s.id, p);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, text);
      fs.utimesSync(at, new Date(now), new Date(now));
    }
    // Background work, as the hooks note it: a task started (its id and description), which a thread
    // can then be blocked on, and a task that ended (its id and how), which unblocks the threads it held.
    if (op.started !== undefined)
      books.set(s.id, M.tasksStarted(bookOf(s.id), [op.started]));
    if (op.ended !== undefined)
      books.set(s.id, M.taskEnded(bookOf(s.id), op.ended.id, op.ended.how));
    if (op.thread !== undefined) {
      const { status, blocked_by, ...rest } = op.thread;
      tool(s, "thread", op.thread, (b) =>
        M.changeThread(
          b,
          {
            ...rest,
            state: status,
            ...(blocked_by === undefined ? {} : { blockedBy: blocked_by }),
          },
          now,
        ),
      );
    }
    if (op.file !== undefined)
      tool(s, "file", op.file, (b) =>
        M.fileUntagged(
          b,
          op.file.threads,
          now,
          op.file.prompts ?? false,
          op.file.quote,
        ),
      );
    if (op.ask !== undefined)
      tool(s, "ask", op.ask, (b, row) =>
        M.ask(b, { ...op.ask, row, pending: [] }, now),
      );
    if (op.settle !== undefined)
      tool(s, "settle", op.settle, (b) => M.settle(b, op.settle, now));
    if (op.reply !== undefined) {
      const uuid = nextUuid();
      let b = M.recordReply(bookOf(s.id), op.reply, uuid, now);
      const paths = [...M.diffFilesPaths(op.reply), ...M.localPaths(op.reply)];
      if (paths.length > 0) {
        const r = spawnSync(
          "python3",
          ["-I", SERVER, "snap", s.id, "--", ...paths],
          { cwd: project, env, encoding: "utf8" },
        );
        const files = JSON.parse(r.stdout);
        // A file of the project is at the story's folder for the page.
        for (const f of Object.values(files))
          if (f.local?.startsWith(realProject))
            f.local = S.cwd + f.local.slice(realProject.length);
        b = M.attachFiles(b, uuid, files);
      }
      books.set(s.id, b);
      appendRow(s, {
        type: "assistant",
        uuid,
        message: {
          role: "assistant",
          content: [{ type: "text", text: op.reply }],
        },
      });
    }
    if (op.read === "all") {
      const b = bookOf(s.id);
      books.set(
        s.id,
        M.markRead(b, [
          ...b.messages.map((m) => m.id),
          ...b.threads.flatMap((t) => (t.events ?? []).map((e) => e.id)),
        ]),
      );
    }
    return waited;
  }

  // What the page sent: messages start a turn, read marks and drafts apply, and each is acked.
  const outbox = path.join(folder, "outbox", `${S.id}.json`);
  const handled = new Set();
  function applyOutbox() {
    let queue;
    try {
      queue = JSON.parse(fs.readFileSync(outbox, "utf8"));
    } catch {
      return false;
    }
    const fresh = queue.messages.filter((m) => !handled.has(m.id));
    for (const m of fresh) {
      handled.add(m.id);
      if (m.kind === "read") books.set(S.id, M.markRead(bookOf(S.id), m.ids));
      else if (m.kind === "draft") {
        const all = { ...(drafts.get(S.id) ?? {}) };
        if (m.draft === null) delete all[m.question];
        else all[m.question] = m.draft;
        drafts.set(S.id, all);
      } else {
        // The browser built the answer from its drafts: they are done with.
        const answered = new Set(M.answersIn(bookOf(S.id), m.text));
        drafts.set(
          S.id,
          Object.fromEntries(
            Object.entries(drafts.get(S.id) ?? {}).filter(
              ([q]) => !answered.has(q),
            ),
          ),
        );
        books.set(S.id, M.noteQueued(bookOf(S.id), m.text, now));
        const uuid = personSays(S, m.text);
        // A message started with New thread keeps the outbox id the page knows it by, as the hooks keep it.
        if (m.newThread === true)
          books.set(S.id, M.markNewThread(bookOf(S.id), uuid, m.id));
        working = true;
      }
    }
    if (fresh.length === 0) return false;
    spawnSync(
      "python3",
      ["-I", SERVER, "ack", S.id, ...fresh.map((m) => String(m.id))],
      { env },
    );
    writeStore();
    return true;
  }

  // The history the tour opens on. A session's `ago` (by default an hour) says how long before the
  // tour it happened.
  for (const s of [S, ...script.others]) {
    now = Date.parse(script.start) - msOf(s.ago ?? "1h");
    for (const op of s.before ?? []) claudeDoes(s, op);
  }
  now = Date.parse(script.start);
  writeStore();

  // ------------------------------------------------------------ the server and the page
  // threads-server serve leaves a server already on the port running, and the page would then talk to
  // that one, which knows nothing of this run: the port must be free.
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", () =>
      reject(
        new Error(
          `Port ${port} is taken, perhaps by the server of a run that did not finish. Stop it first.`,
        ),
      ),
    );
    probe.listen(port, "127.0.0.1", () => probe.close(resolve));
  });
  const server = spawn(
    "python3",
    ["-I", "-c", SHIM, SERVER, "serve", "--port", String(port)],
    { env, stdio: ["ignore", "pipe", "inherit"] },
  );
  servers.add(server);
  await new Promise((resolve) => server.stdout.once("data", resolve));
  const browser = await chromium.launch(
    /^\/|^\./.test(process.env.TOUR_BROWSER ?? "")
      ? { executablePath: process.env.TOUR_BROWSER }
      : { channel: process.env.TOUR_BROWSER || undefined },
  );
  const context = await browser.newContext({
    ...LAYOUTS[layout],
    locale: "en-US",
    timezoneId: script.timezone,
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.clock.install({ time: now });
  await page.clock.setFixedTime(now);
  // The server stamps what the page sends with the wall clock; the page compares it with its own,
  // which is the story's.
  const restamp = (m) => ({ ...m, at: now });
  await page.route(/\/s\/[^/]+\/messages$/, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: restamp(await res.json()) });
  });
  await page.route(new RegExp(`/api/s/${S.id}$`), async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({
      response: res,
      json: { ...body, outbox: (body.outbox ?? []).map(restamp) },
    });
  });
  await page.addInitScript(() => {
    const css =
      "*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}";
    addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("style");
      s.textContent = css;
      document.head.append(s);
      // The spell checker underlines words a moment after they are typed, at no fixed time. Fields
      // take the setting of the nearest element that has one.
      document.documentElement.spellcheck = false;
    });
  });
  // Requests in flight, and the latest write of the store that the page has fetched.
  const counted = new WeakSet();
  let inflight = 0;
  let shown = 0;
  const isStream = (u) => /\/events$|\/outbox$/.test(u);
  page.on("request", (r) => {
    if (isStream(r.url())) return;
    counted.add(r);
    inflight++;
  });
  page.on("response", async (r) => {
    if (!r.url().endsWith(`/api/s/${S.id}`)) return;
    const body = await r.json().catch(() => null);
    shown = Math.max(shown, body?.book?.tourWrite ?? 0);
  });
  const done = (r) => {
    if (counted.has(r)) inflight--;
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);

  // Two clocks: the story's (`now`), which the book's times and the page's Date read, moves only by
  // the script's holds and waits, so every run shows the same times; the page's timers run by `tick`,
  // which settling also moves, by a fixed amount each time.
  async function tick(ms) {
    await page.clock.runFor(ms);
  }
  async function pass(ms) {
    await tick(ms);
    now += ms;
    await page.clock.setFixedTime(now);
  }
  // Runs the page until nothing it does is pending: its requests, what it sent, and the store's last
  // write reaching it. The page's timers move by the same amount each time, wherever the wall clock is.
  async function settle() {
    for (const ms of [48, 32]) {
      await tick(ms);
      let quiet = 0;
      for (let i = 0; i < 400 && quiet < 3; i++) {
        const sent = applyOutbox();
        const stale = page.url().includes(`/s/${S.id}`) && shown < written;
        quiet = inflight === 0 && !sent && !stale ? quiet + 1 : 0;
        await sleep(25);
        await tick(0);
      }
    }
  }

  // ------------------------------------------------------------ recording
  let video;
  let frames = [];
  let count = 0;
  let pointer = null;
  let last;
  const flush = () => {
    if (video === undefined) return;
    fs.writeFileSync(
      path.join(OUT, layout, video.id, "timeline.json"),
      JSON.stringify(
        {
          layout,
          title: video.title,
          viewport: LAYOUTS[layout].viewport,
          scale: LAYOUTS[layout].deviceScaleFactor,
          touch: !!LAYOUTS[layout].hasTouch,
          frames,
        },
        null,
        1,
      ),
    );
  };
  async function shot(hold, extra = {}) {
    if (video === undefined || hold <= 0) return;
    // The browser updates what the pointer hovers after the page changes under it at no fixed time;
    // a move makes it now.
    if (pointer !== null && !LAYOUTS[layout].hasTouch) {
      await page.mouse.move(pointer[0] + 1, pointer[1]);
      await page.mouse.move(...pointer);
      await tick(20);
      await sleep(15);
    }
    const file = `${String(++count).padStart(4, "0")}.png`;
    const png = await page.screenshot({
      path: path.join(OUT, layout, video.id, file),
      animations: "disabled",
      caret: "hide",
    });
    last = png;
    frames.push({ png: file, hold, pointer, ...extra });
    // The state shows for its hold, and the page lives through it: what it does meanwhile, such as
    // marking read what has been in view for a second, shows in the next frame.
    await pass(hold);
    await settle();
  }
  // Scrolls the panes that hold the element, as a person scrolls them, until it is at `block` of each
  // ("start", "center", "end", or "nearest", which moves only what is out of view), and with `inline`
  // ("start" or "end") sideways too. The document itself never scrolls in this page; a scroll of it is
  // reported.
  const bring = (target, block, inline) =>
    target.evaluate(
      (el, [block, inline]) => {
        if (inline !== undefined)
          for (
            let p = el.parentElement;
            p && p !== document.body;
            p = p.parentElement
          ) {
            if (
              !/(auto|scroll)/.test(getComputedStyle(p).overflowX) ||
              p.scrollWidth <= p.clientWidth
            )
              continue;
            const r = el.getBoundingClientRect();
            const pr = p.getBoundingClientRect();
            p.scrollLeft +=
              inline === "start"
                ? r.left - pr.left - 12
                : r.right - pr.right + 12;
          }
        for (
          let p = el.parentElement;
          p && p !== document.body;
          p = p.parentElement
        ) {
          if (
            !/(auto|scroll)/.test(getComputedStyle(p).overflowY) ||
            p.scrollHeight <= p.clientHeight
          )
            continue;
          const r = el.getBoundingClientRect();
          const pr = p.getBoundingClientRect();
          const delta =
            block === "start"
              ? r.top - pr.top - 12
              : block === "center"
                ? r.top + r.height / 2 - (pr.top + pr.height / 2)
                : block === "end"
                  ? r.bottom - pr.bottom + 12
                  : r.top < pr.top
                    ? r.top - pr.top - 12
                    : r.bottom > pr.bottom
                      ? r.bottom - pr.bottom + 12
                      : 0;
          p.scrollTop += delta;
        }
        // A question card's boxes stay at the bottom of the view while the card scrolls, over what is
        // under them: scroll on until the element is clear of its column's box.
        const box = el
          .closest(".cleft, .cright")
          ?.querySelector(":scope > .pin");
        const pane = el.closest("#flow");
        if (box && pane && !box.contains(el) && block !== "start") {
          const under =
            el.getBoundingClientRect().bottom - box.getBoundingClientRect().top;
          if (under > 0) pane.scrollTop += under + 12;
        }
      },
      [block, inline],
    );
  // What a press at the point would reach, when that is not the target: another control, or something
  // drawn over it. A row's link lies over the row's text, so a press on the text is one on the link.
  const covering = (target, at) =>
    target.evaluate((el, [x, y]) => {
      const hit = document.elementFromPoint(x, y);
      if (
        hit === null ||
        el.contains(hit) ||
        hit.contains(el) ||
        (hit.matches(".rowlink") && hit.parentElement.contains(el))
      )
        return null;
      return hit.outerHTML.slice(0, 120);
    }, at);
  async function documentScrolled(what) {
    const y = await page.evaluate(() => document.scrollingElement.scrollTop);
    if (y === 0) return;
    console.log(`${layout}: the document scrolled by ${y}px after ${what}`);
    await page.evaluate(() => document.scrollingElement.scrollTo(0, 0));
  }
  // Puts the target in view, showing the scroll as a frame of its own when it moved the page.
  const find = (selector) =>
    page.locator(selector.replaceAll("{session}", S.id));
  async function reach(selector) {
    const target = find(selector).first();
    await target.waitFor({ state: "visible", timeout: 10000 });
    await bring(target, "nearest");
    await settle();
    if (video !== undefined && last !== undefined) {
      const now = await page.screenshot({
        animations: "disabled",
        caret: "hide",
      });
      if (!now.equals(last)) await shot(350);
    }
    const box = await target.boundingBox();
    return {
      target,
      at: [
        Math.round(box.x + box.width / 2),
        Math.round(box.y + box.height / 2),
      ],
    };
  }
  // As reach, for a step that presses the target: it stops the run when the press would miss it.
  async function press(selector) {
    const found = await reach(selector);
    const over = await covering(found.target, found.at);
    if (over !== null)
      throw new Error(`A press on ${selector} would reach ${over}`);
    return found;
  }

  async function step(st) {
    try {
      await stepOnce(st);
    } catch (error) {
      // Says where the script stopped: the layout, the video and the step.
      if (!error.tourStep) {
        error.tourStep = true;
        const where = `${layout}, ${video?.id ?? "before the first video"}, step ${JSON.stringify(st).slice(0, 120)}:\n`;
        error.message = where + error.message;
        error.stack = where + error.stack;
      }
      throw error;
    }
    await documentScrolled(JSON.stringify(st).slice(0, 80));
  }
  async function stepOnce(st) {
    const hold = st.hold ?? 0;
    if (st.video !== undefined) {
      flush();
      // A video left out still plays, for the state the next one starts from, but records nothing.
      if (only.length > 0 && !only.includes(Number(st.video.split("-")[0]))) {
        video = undefined;
        return;
      }
      video = { id: st.video, title: st.title };
      frames = [];
      count = 0;
      fs.rmSync(path.join(OUT, layout, video.id), {
        recursive: true,
        force: true,
      });
      fs.mkdirSync(path.join(OUT, layout, video.id), { recursive: true });
      if (hold > 0) await shot(hold);
      return;
    }
    if (st[layout] !== undefined) {
      for (const s of st[layout]) await step(s);
      return;
    }
    if (st.desktop !== undefined || st.phone !== undefined) return;
    if (st.goto !== undefined) {
      await page.goto(origin + st.goto.replaceAll("{session}", S.id));
      await settle();
      return shot(hold);
    }
    if (st.claude !== undefined) {
      let waited = 0;
      for (const op of [st.claude].flat()) waited += claudeDoes(S, op);
      if (waited > 0) {
        await page.clock.fastForward(waited);
        await page.clock.setFixedTime(now);
      }
      writeStore();
      await settle();
      return shot(hold);
    }
    if (st.click !== undefined || st.hover !== undefined) {
      const { at } = await press(st.click ?? st.hover);
      const from = pointer;
      pointer = at;
      await page.mouse.move(...at);
      if (st.click !== undefined) {
        if (LAYOUTS[layout].hasTouch) await page.touchscreen.tap(...at);
        else await page.mouse.click(...at);
      }
      await settle();
      return shot(hold, {
        move: from === null ? null : { from, to: at },
        press: st.click !== undefined,
      });
    }
    if (st.type !== undefined) {
      if (st.into !== undefined) {
        const { target, at } = await press(st.into);
        const from = pointer;
        pointer = at;
        await target.click();
        await settle();
        await shot(250, {
          move: from === null ? null : { from, to: at },
          press: true,
        });
      }
      for (let i = 0; i < st.type.length; i += CHARS_PER_FRAME) {
        const chunk = st.type.slice(i, i + CHARS_PER_FRAME);
        await page.keyboard.type(chunk);
        // The page redraws on input, which can wait for a frame.
        for (let k = 0; k < 2; k++) {
          await tick(20);
          await sleep(15);
        }
        await shot(chunk.length * CHAR_MS);
      }
      await settle();
      return shot(hold);
    }
    if (st.until !== undefined) {
      // Waits, without moving the story's clock, until what the page or a command it ran sends shows:
      // a command runs in real time, and its output reaches the outbox when it ends.
      const target = find(st.until).first();
      for (let i = 0; i < 200 && !(await target.isVisible()); i++) {
        await sleep(50);
        await settle();
      }
      await target.waitFor({ state: "visible", timeout: 1000 });
      return shot(hold);
    }
    if (st.attach !== undefined) {
      // Picks files with the file chooser that the button opens, as a person picks them.
      const { at } = await press(st.via);
      const from = pointer;
      pointer = at;
      await page.mouse.move(...at);
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        LAYOUTS[layout].hasTouch
          ? page.touchscreen.tap(...at)
          : page.mouse.click(...at),
      ]);
      await chooser.setFiles(
        [st.attach].flat().map((f) => path.resolve(HERE, f)),
      );
      for (let i = 0; i < 100; i++) {
        await settle();
        if (!(await page.locator(".file.up, .file.uploading").count())) break;
        await sleep(50);
      }
      return shot(hold, {
        move: from === null ? null : { from, to: at },
        press: true,
      });
    }
    if (st.key !== undefined) {
      await page.keyboard.press(st.key);
      await settle();
      return shot(hold, { key: st.key });
    }
    if (st.back !== undefined) {
      await page.goBack();
      await settle();
      return shot(hold);
    }
    if (st.select !== undefined) {
      const { at } = await reach(st.select);
      const from = pointer;
      pointer = at;
      await find(st.select).first().selectOption(st.value);
      await settle();
      return shot(hold, {
        move: from === null ? null : { from, to: at },
        press: true,
      });
    }
    if (st.caption !== undefined) {
      // The state as it is, with a line of text over it and, with `at`, an arrow to that element.
      let box = null;
      if (st.at !== undefined) {
        const { target } = await reach(st.at);
        const b = await target.boundingBox();
        box = [b.x, b.y, b.width, b.height].map(Math.round);
      }
      return shot(st.hold ?? captionMs(st.caption), {
        caption: { text: st.caption, box },
      });
    }
    if (st.scroll !== undefined) {
      await bring(find(st.scroll).last(), st.block ?? "start", st.inline);
      await settle();
      return shot(hold);
    }
    if (st.hold !== undefined) return shot(hold);
    throw new Error(`A step the runner does not know: ${JSON.stringify(st)}`);
  }

  try {
    for (const st of script.steps) await step(st);
    flush();
  } finally {
    flush();
    await browser.close();
    server.kill();
    servers.delete(server);
    if (!args.includes("--keep"))
      fs.rmSync(scratch, { recursive: true, force: true });
    else console.log(`kept ${scratch}`);
  }
  console.log(`${layout}: done`);
}
