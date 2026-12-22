// Checks that the graph hangs subagents that other subagents started under them, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/nested_check.mjs http://127.0.0.1:7493
//
// In the page, it gives the graph's model (dagModel) an invented book: thread review blocked on subagent
// p1 and on p1's own subagent c1; thread lone blocked on c3, whose parent p2 blocks nothing. p1 started
// c1 and c2, both running, and c4, which ended; c1 started g1. The model has arrows from review to p1,
// from p1 to c1 and c2, and from c1 to g1, but none from review to c1 (p1 holds it), none to c4, which
// ended, and lone's to c3 with no p2 above it. Then the page draws that model, and the drawing has an
// arrow for each. NESTED_CHECK_BROWSERS lists the Playwright browsers to run, `chromium` by default.
// It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.NESTED_CHECK_BROWSERS ?? "chromium")
  .split(",")
  .filter(Boolean);
const problems = [];

const WANT = [
  "t:lone -> k:c3",
  "t:review -> k:p1",
  "k:c1 -> k:g1",
  "k:p1 -> k:c1",
  "k:p1 -> k:c2",
].sort();

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}/`);
    await page.waitForFunction(() => BOOK.threads.length > 0);
    const got = await page.evaluate(() => {
      const now = Date.now();
      const task = (id, extra) => ({
        id,
        description: `Subagent ${id}`,
        kind: "subagent",
        startedAt: now - 60_000,
        ...extra,
      });
      const thread = (id, blockedBy) => ({
        id,
        title: `Thread ${id}`,
        status: "open",
        blockedBy,
        events: [],
        updatedAt: now,
      });
      const book = {
        ...BOOK,
        threads: [thread("review", ["p1", "c1"]), thread("lone", ["c3"])],
        questions: [],
        tasks: [
          task("p1"),
          task("p2"),
          task("c1", { parent: "p1" }),
          task("c2", { parent: "p1" }),
          task("c4", { parent: "p1", ended: "completed", endedAt: now }),
          task("c3", { parent: "p2" }),
          task("g1", { parent: "c1" }),
        ],
      };
      const model = dagModel(book, { age: 2, closed: false }, now);
      const drawn = dagSources(book, model, false).graph.src;
      return {
        edges: model.edges.map((e) => `${e.from} -> ${e.to}`).sort(),
        arrows: drawn.split("\n").filter((l) => / --> /.test(l)).length,
      };
    });
    if (JSON.stringify(got.edges) !== JSON.stringify(WANT))
      problems.push(
        `${name}: the model's arrows are ${JSON.stringify(got.edges)}`,
      );
    if (got.arrows !== WANT.length)
      problems.push(
        `${name}: the drawing has ${got.arrows} arrows, not ${WANT.length}`,
      );
  } catch (error) {
    problems.push(`${name}: ${error.message.split("\n")[0]}`);
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
