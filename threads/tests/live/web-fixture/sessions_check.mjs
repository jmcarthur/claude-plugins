// Checks the list of sessions, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/sessions_check.mjs http://127.0.0.1:7493
//
// First with the fixture's own sessions: a question of a running one shows its text, and a press on it opens
// the question in its thread. Then with invented rows in their place, on a desk and on a phone: each session
// is in the group it belongs to, the groups in order and none empty; a row that waits on the person names its
// questions, but an ended one only counts them; a session that works while it waits says so; a row
// has a mark for each reload or restart its session needs, whose press opens a box with that state and its
// buttons, and one that is up to date has none; no row names a model; a press anywhere on a row opens its session; and nothing makes the page scroll sideways.
// SESSIONS_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It prints what
// failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const browsers = (process.env.SESSIONS_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

const row = (name, extra) => ({
  session: `${name}-id`,
  name,
  cwd: `/work/${name}`,
  running: true,
  working: false,
  background: [],
  waiting: 0,
  waitingOn: [],
  unread: 0,
  threads: 2,
  updated: Date.now() - 300_000,
  version: "1.9.0",
  versionBehind: false,
  behind: false,
  behindPlugins: [],
  reloads: true,
  restarts: true,
  claude: "2.1.41",
  claudeInstalled: "2.1.41",
  claudeBehind: false,
  restart: null,
  model: "claude-opus-9-1",
  effort: "high",
  ...extra,
});
const old = { claude: "2.1.40", claudeBehind: true };
const LONG =
  "Should the export keep the old column names for a while, so that spreadsheets that read them go on working, or change them all at once?";
const ROWS = [
  row("map-tiles", { ...old, restarting: true }),
  row("garden-planner", { working: true, unread: 1 }),
  row("old-blog", {
    running: false,
    waiting: 1,
    waitingOn: [{ id: "q1", thread: "drafts", text: "Delete the drafts?" }],
    model: null,
  }),
  row("billing-api", {
    ...old,
    working: true,
    waiting: 2,
    waitingOn: [
      { id: "q3", thread: "invoices", text: "Which day do invoices go out?" },
      { id: "q4", thread: "export", text: LONG },
    ],
    unread: 12,
  }),
  row("docs-site", {
    background: [{ type: "local_bash", description: "Serve the docs" }],
    behind: true,
    behindPlugins: ["tidy"],
    restart: { at: 0, state: "failed", error: "tmux is not installed" },
  }),
];
const WANT = {
  "Waits on you 1": ["billing-api"],
  "Claude working 2": ["garden-planner", "docs-site"],
  "Idle 1": ["map-tiles"],
  "Not running 1": ["old-blog"],
};

for (const name of browsers)
  for (const [where, viewport] of [
    ["desk", { width: 1280, height: 900 }],
    ["phone", { width: 390, height: 800 }],
  ]) {
    const browser = await playwright[name].launch();
    const at = `${name} ${where}`;
    const same = (what, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want))
        problems.push(
          `${at}: ${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`,
        );
    };
    try {
      const page = await browser.newPage({ viewport });
      page.on("pageerror", (e) => problems.push(`${at}: ${e.message}`));
      await page.goto(`${base}/`);
      const ask = page.locator(".srow .asks a").first();
      const text = await ask.textContent();
      const hash = new URL(await ask.getAttribute("href"), base).hash;
      await ask.click();
      await page.waitForURL(`**/s/**${hash}`);
      const id = hash.split("/").at(-1);
      await page
        .locator(`#card-${id}, [data-q="${id}"]`)
        .first()
        .waitFor({ timeout: 5000 });
      if (!text.trim()) problems.push(`${at}: a question shows no text`);

      await page.route("**/api/sessions", (route) =>
        route.fulfill({ json: ROWS }),
      );
      await page.goto(`${base}/`);
      await page.locator(".srow").first().waitFor();
      const drawn = await page.evaluate(() => {
        const groups = {};
        let rows;
        for (const el of document.querySelector(".stable").children)
          if (el.matches(".sgroup")) rows = groups[el.textContent.trim()] = [];
          else rows.push(el.querySelector(".sn").textContent);
        const row = (name) =>
          [...document.querySelectorAll(".srow")].find(
            (r) => r.querySelector(".sn").textContent === name,
          );
        return {
          groups,
          asks: [...row("billing-api").querySelectorAll(".asks a")].map((a) => [
            a.textContent,
            a.getAttribute("href"),
          ]),
          state: row("billing-api").querySelector(".sstate")?.textContent,
          background: row("docs-site").querySelector(".sstate")?.textContent,
          ended: [
            row("old-blog").querySelector(".pill")?.textContent,
            row("old-blog").querySelectorAll(".asks a").length,
          ],
          marks: Object.fromEntries(
            [...document.querySelectorAll(".srow")]
              .filter((r) => r.querySelector(".mark"))
              .map((r) => [
                r.querySelector(".sn").textContent,
                [...r.querySelectorAll(".mark")].map((m) => m.title),
              ]),
          ),
          models: document.querySelectorAll(".srow .smodel").length,
          wide: document.documentElement.scrollWidth - innerWidth,
        };
      });
      same("the groups", drawn.groups, WANT);
      same("the questions", drawn.asks, [
        ["Which day do invoices go out?", "/s/billing-api-id#/t/invoices/q3"],
        [LONG, "/s/billing-api-id#/t/export/q4"],
      ]);
      same("the state of one that waits and works", drawn.state, "Working");
      same(
        "the state of one in the background",
        drawn.background,
        "Background work",
      );
      same("an ended session's questions", drawn.ended, ["1 question", 0]);
      same("the marks", drawn.marks, {
        "billing-api": ["Needs a restart"],
        "docs-site": ["Needs a plugin reload", "Failed to restart"],
        "map-tiles": ["Restarting"],
      });
      same("the rows that name a model", drawn.models, 0);
      if (drawn.wide > 0)
        problems.push(`${at}: the page is ${drawn.wide}px too wide`);

      const box = async (of) => {
        await page
          .locator(".srow", { hasText: of })
          .locator(".mark")
          .first()
          .click();
        const said = await page.locator("#updbox .askpop").evaluate((el) => ({
          title: el.querySelector("h2").textContent,
          says: [...el.querySelectorAll(".upds p")].map((p) => p.textContent),
          buttons: [...el.querySelectorAll(".upds button")].map((b) => [
            b.textContent,
            b.getAttribute("aria-disabled") === "true",
          ]),
        }));
        await page.keyboard.press("Escape");
        same(
          `${of}'s box after Escape`,
          await page.locator(".askpop").count(),
          0,
        );
        return said;
      };
      same("the box of one that works", await box("billing-api"), {
        title: "billing-api",
        says: [
          "Claude Code. It runs 2.1.40, and 2.1.41 is installed. It can restart once Claude's turn and background work end.",
        ],
        buttons: [["Restart", true]],
      });
      same("the box of one with both", await box("docs-site"), {
        title: "docs-site",
        says: [
          "Plugins. A newer version of tidy is installed.",
          "Claude Code. It runs 2.1.41, the version installed. The last restart failed: tmux is not installed.",
        ],
        buttons: [["Reload plugins", false]],
      });
      same("the box of one that restarts", await box("map-tiles"), {
        title: "map-tiles",
        says: ["Claude Code. It restarts once the session is idle."],
        buttons: [],
      });

      // Below the name, where no text is: the row's link covers it.
      const target = page.locator(".srow", { hasText: "garden-planner" });
      const at0 = await target.boundingBox();
      await page.mouse.click(at0.x + at0.width / 2, at0.y + at0.height - 3);
      await page.waitForURL("**/s/garden-planner-id");
    } catch (error) {
      problems.push(`${at}: ${error.message.split("\n")[0]}`);
    } finally {
      await browser.close();
    }
  }

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
