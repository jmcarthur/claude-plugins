// Checks the Restart button and the note on a session's last restart, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/restart_check.mjs http://127.0.0.1:7493
//
// In the page, it gives updateRows, which fills the box about a session, invented sessions: one idle on an
// older Claude Code than the one installed, whose hooks restart it, which gets both versions and an enabled
// Restart button; the same while Claude works, whose button is disabled; one whose hooks cannot restart it,
// which gets no button; one on the installed Claude Code, which gets nothing; one whose restart is queued,
// which says Restarting…; and one whose last restart failed, which says so. aboutHtml says how to reach one
// that restarted in tmux. Then it opens
// the box behind the mark on the first one's row in the list of sessions, presses the button there, dismisses the confirmation, and checks that the page asked
// for nothing. RESTART_CHECK_BROWSERS lists the Playwright browsers to run, `chromium` by default. It
// prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const browsers = (process.env.RESTART_CHECK_BROWSERS ?? "chromium")
  .split(",")
  .filter(Boolean);
const problems = [];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/`);
    await page.waitForFunction(() => (S.list || []).length > 0);
    const got = await page.evaluate(() => {
      const now = Date.now() / 1000;
      const s = (extra) => ({
        session: "a1b2c3d4-e5f6-4000-8000-0000000000aa",
        name: "billing-api",
        running: true,
        working: false,
        background: [],
        restarts: true,
        claude: "2.1.40",
        claudeInstalled: "2.1.41",
        claudeBehind: true,
        restart: null,
        ...extra,
      });
      const rows = (x) => updateRows(x).join("");
      const text = (html) => {
        const div = document.createElement("div");
        div.innerHTML = html;
        return {
          text: div.textContent,
          button: div.querySelector('button[data-act="restart"]')
            ? div
                .querySelector('button[data-act="restart"]')
                .getAttribute("aria-disabled") === "true"
              ? "disabled"
              : "enabled"
            : "none",
        };
      };
      return {
        idle: text(rows(s({}))),
        working: text(rows(s({ working: true }))),
        background: text(
          rows(
            s({ background: [{ type: "local_bash", description: "Watch" }] }),
          ),
        ),
        oldHooks: text(rows(s({ restarts: false }))),
        current: text(rows(s({ claude: "2.1.41", claudeBehind: false }))),
        queued: text(rows(s({ restarting: true }))),
        started: text(
          aboutHtml(
            s({
              claudeBehind: false,
              restart: { at: now - 60, state: "started", tmux: "billing-api" },
            }),
          ),
        ),
        failed: text(
          rows(
            s({
              restart: {
                at: now - 60,
                state: "failed",
                error: "tmux is not installed",
              },
            }),
          ),
        ),
      };
    });
    const behind = "Claude Code. It runs 2.1.40, and 2.1.41 is installed.";
    const want = {
      idle: { text: `${behind} A restart brings it back`, button: "enabled" },
      working: {
        text: `${behind} It can restart once Claude's turn`,
        button: "disabled",
      },
      background: {
        text: `${behind} It can restart once Claude's turn`,
        button: "disabled",
      },
      oldHooks: { text: `${behind} Reload its plugins`, button: "none" },
      current: { text: "", button: "none" },
      queued: { text: "Claude Code. It restarts once", button: "none" },
      started: { text: "tmux attach -t billing-api", button: "none" },
      failed: {
        text: "The last restart failed: tmux is not installed.",
        button: "enabled",
      },
    };
    for (const [k, w] of Object.entries(want)) {
      const g = got[k];
      if ((w.text ? !g.text.includes(w.text) : g.text) || g.button !== w.button)
        problems.push(
          `${name}: ${k} shows ${JSON.stringify(g)}, not ${JSON.stringify(w)}`,
        );
    }
    // A press that the person does not confirm asks for nothing.
    const posts = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/restart"))
        posts.push(r.url());
    });
    let asked = "";
    page.on("dialog", (d) => {
      asked = d.message();
      void d.dismiss();
    });
    await page.evaluate(() => {
      const row = S.list[0];
      Object.assign(row, {
        restarts: true,
        claude: "2.1.40",
        claudeInstalled: "2.1.41",
        claudeBehind: true,
        working: false,
        background: [],
      });
      render();
    });
    await page.click('.srow button[data-act="updates"]');
    await page.click('button[data-act="restart"]');
    await page.waitForTimeout(300);
    if (!asked.includes("2.1.41") || !asked.includes("tmux"))
      problems.push(`${name}: the confirmation reads ${JSON.stringify(asked)}`);
    if (posts.length)
      problems.push(`${name}: a dismissed press posted ${posts.join(", ")}`);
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
