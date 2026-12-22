// Checks slash commands in the page's message boxes against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/slash_check.mjs http://127.0.0.1:7493
//
// It gives the session an invented list of commands. In a thread's box it types the start of a name and
// checks the commands offered, takes one with Tab, and sends it with an argument: the page posts it as a
// command, not a message. It checks that a command which needs the terminal is not posted and says why,
// that text which only looks like a command goes as a message, that /model opens the model box, that a
// running command and what one printed show above the box, and that a /clear takes the page to the session
// the process went on under. It answers the posts itself, so the fixture's session never runs them.
// SLASH_CHECK_BROWSERS lists the Playwright browsers to run, `chromium` by default. SLASH_CHECK_SHOTS names
// a folder for screenshots. It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const NEXT = "a1b2c3d4-e5f6-4000-8000-000000000002";
const browsers = (process.env.SLASH_CHECK_BROWSERS ?? "chromium")
  .split(",")
  .filter(Boolean);
const shots = process.env.SLASH_CHECK_SHOTS;
const problems = [];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    page.setDefaultTimeout(5000);
    const is = (what, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want))
        problems.push(
          `${name}: ${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`,
        );
    };
    const shot = (file) =>
      shots && page.screenshot({ path: `${shots}/${name}-${file}.png` });
    const posts = [];
    let id = 100;
    let sent;
    await page.route(/\/(slash|messages|model)$/, (route) => {
      const body = route.request().postDataJSON();
      id++;
      if (body.command) sent = id;
      posts.push(
        body.command ??
          (body.model ? `model ${body.model}` : `message ${body.text}`),
      );
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id, at: Date.now() }),
      });
    });
    // No event stream, and a session of the check's own making on each load.
    await page.route("**/events", (route) => route.abort());
    const fields = {
      running: true,
      working: false,
      models: true,
      model: "claude-opus-9-1",
      context: null,
      slash: [
        { name: "clear", description: "Start a new session" },
        { name: "compact", description: "Summarize the conversation so far" },
        { name: "code-review", description: "Review the current diff" },
        { name: "config", description: "Open settings", terminal: "always" },
        { name: "model", description: "Switch model", terminal: "bare" },
        { name: "rename", description: "Rename it", terminal: "bare" },
        { name: "garden:compost", description: "Plan the compost heap" },
      ],
    };
    await page.route(`**/api/s/${SESSION}`, async (route) => {
      const response = await route.fetch();
      return route.fulfill({
        response,
        json: { ...(await response.json()), ...fields },
      });
    });
    await page.route(`**/api/s/${SESSION}/next`, (route) =>
      route.fulfill({ status: 200, json: { next: NEXT } }),
    );
    await page.goto(`${base}/s/${SESSION}/#/t/db-choice`);
    const box = page.locator("#compose");
    await box.waitFor();
    // The page draws what typing changed in the next frame, so the list is read after it.
    const offered = async () => {
      await page.evaluate(
        () => new Promise((drawn) => requestAnimationFrame(drawn)),
      );
      return page.$$eval('[data-act="slashpick"] code', (els) =>
        els.map((e) => e.textContent),
      );
    };
    await box.pressSequentially("/co");
    is("the commands offered for /co", await offered(), [
      "/code-review",
      "/compact",
      "/garden:compost",
    ]);
    await shot("offered");
    await box.press("ArrowDown");
    await box.press("Tab");
    is("the box after Tab", await box.inputValue(), "/compact ");
    is("the commands offered for a whole name", await offered(), []);
    await box.pressSequentially("keep the plan");
    await box.press("Enter");
    await page.waitForTimeout(200);
    is("the posts for /compact", posts, ["/compact keep the plan"]);
    is("the box once sent", await box.inputValue(), "");
    // Escape closes the list, and Enter then sends what is typed.
    await box.pressSequentially("/com");
    await box.press("Escape");
    is("the commands offered after Escape", await offered(), []);
    await box.fill("");
    // A command that needs the terminal.
    posts.length = 0;
    await box.fill("/config");
    is(
      "the tip for /config",
      (await page.textContent(".slashpop .tip")).includes("terminal"),
      true,
    );
    await shot("terminal");
    await box.press("Enter");
    await box.fill("/rename");
    await box.press("Enter");
    is("the posts for commands that need the terminal", posts, []);
    await box.fill("/rename Garden plans");
    await box.press("Enter");
    await page.waitForTimeout(200);
    is("the posts for /rename with a name", posts, ["/rename Garden plans"]);
    // A path is a message.
    posts.length = 0;
    await box.fill("/srv/photos is full");
    await box.press("Enter");
    await page.waitForTimeout(200);
    is("the posts for a path", posts, [
      "message [[db-choice]] /srv/photos is full",
    ]);
    await box.fill("/model");
    await box.press("Enter");
    is(
      "the model box after /model",
      await page.isVisible('[data-act="pickapply"]'),
      true,
    );
    await page.click('.askpop button[data-act="pickcancel"]');
    posts.length = 0;
    await box.fill("/model haiku");
    await box.press("Enter");
    await page.waitForTimeout(200);
    is("the posts for /model haiku", posts, ["model haiku"]);
    // What runs, and what one printed.
    const bar = async (more) => {
      await page.evaluate((more) => {
        Object.assign(S.data, more);
        render();
      }, more);
      return await page.$$eval(".ranbar", (els) =>
        els.map((e) => e.textContent.replace(/\s+/g, " ").trim()),
      );
    };
    const slow = await bar({
      ran: {
        id: 7,
        command: "garden:compost",
        args: "",
        at: Date.now() - 60_000,
        state: "running",
      },
    });
    is(
      "a command that runs for long names the terminal",
      slow.length === 1 && slow[0].includes("terminal"),
      true,
    );
    is(
      "what a command of another page printed",
      await bar({
        ran: {
          id: 7,
          command: "context",
          args: "",
          at: 1,
          state: "done",
          text: "x",
        },
      }),
      [],
    );
    const printed = await bar({
      ran: {
        id: sent,
        command: "output-style",
        args: "",
        at: 1,
        state: "done",
        text: "Available styles:\n- default\n- <b>terse</b>",
      },
    });
    is("what this page's command printed", printed, [
      "/output-style printed:Available styles: - default - <b>terse</b>Close",
    ]);
    await shot("printed");
    await page.click('[data-act="ranshut"]');
    is("the output once closed", await bar({}), []);
    // /clear goes on to the new session.
    await box.fill("/clear");
    fields.running = false;
    await box.press("Enter");
    await page
      .waitForURL(`**/s/${NEXT}`, { timeout: 5000 })
      .catch(() => problems.push(`${name}: /clear stayed at ${page.url()}`));
  } finally {
    await browser.close();
  }
}
if (problems.length) {
  console.log(problems.join("\n"));
  process.exit(1);
}
console.log("ok");
