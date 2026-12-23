// Checks the session's model and effort control against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/model_check.mjs http://127.0.0.1:7493
//
// In a session's page, it gives the session an invented model, effort and context, and checks the
// model's name as the box behind the session's name shows it, and a choice not yet run after an arrow.
// From there it opens the box for the model, picks
// Sonnet and high, and presses Apply: with the context under twice its start, the page posts the model
// and the effort with no question; at twice its start or more, it asks first, and a dismissed question
// posts nothing. Then it picks max, then an exact version whose catalog efforts leave max out, which
// unpicks max, and checks what Apply posts. It answers the posts and the list of exact versions itself,
// so the fixture's session never runs them.
// MODEL_CHECK_BROWSERS lists the Playwright browsers to run, `chromium` by default. It prints what
// failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.MODEL_CHECK_BROWSERS ?? "chromium")
  .split(",")
  .filter(Boolean);
const problems = [];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    const posts = [];
    await page.route(/\/(model|effort)$/, (route) => {
      posts.push(
        `${new URL(route.request().url()).pathname.split("/").at(-1)} ${JSON.stringify(route.request().postDataJSON())}`,
      );
      return route.fulfill({ status: 200, body: "{}" });
    });
    let asked = "";
    let answer = false;
    page.on("dialog", (d) => {
      asked = d.message();
      void (answer ? d.accept() : d.dismiss());
    });
    // No event stream: the page keeps the session it loaded, with the fields the check gives it.
    await page.route("**/events", (route) => route.abort());
    // The exact models the server would find.
    await page.route("**/api/models", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            id: "claude-opus-9-1",
            name: "Opus 9.1",
            efforts: ["low", "medium", "high"],
          },
          { id: "claude-haiku-9-1" },
        ]),
      }),
    );
    await page.goto(`${base}/s/${SESSION}/`);
    await page.waitForFunction(() => S.data && BOOK.threads.length > 0);
    const fake = (context, choosing = []) =>
      page.evaluate(
        ([context, choosing]) => {
          Object.assign(S.data, {
            running: true,
            models: true,
            model: "claude-opus-9-1[1m]",
            effort: "high",
            context,
            choosing,
          });
          render();
        },
        [context, choosing],
      );
    await fake({ start: 40_000, now: 60_000 }, [
      { command: "effort", args: "max" },
    ]);
    const openPick = async () => {
      if (!(await page.isVisible('button[data-act="modelpick"]')))
        await page.click(".hdr .sname");
      await page.click('button[data-act="modelpick"]');
    };
    await page.click(".hdr .sname");
    const label = await page.textContent('button[data-act="modelpick"]');
    if (
      label.replace(/\s+/g, " ").trim() !==
      "Opus 9.1 (1M) · high → max when idle"
    )
      problems.push(`${name}: the box shows ${JSON.stringify(label)}`);
    const pick = async () => {
      await openPick();
      await page.click('button[data-act="pickmodel"][data-v="sonnet"]');
      await page.click('button[data-act="pickeffort"][data-v="high"]');
      await page.click('button[data-act="pickapply"]');
      await page.waitForTimeout(300);
    };
    await fake({ start: 40_000, now: 60_000 });
    await pick();
    if (asked)
      problems.push(
        `${name}: under twice the start it asked ${JSON.stringify(asked)}`,
      );
    if (
      posts.join(", ") !== 'model {"model":"sonnet"}, effort {"effort":"high"}'
    )
      problems.push(
        `${name}: under twice the start it posted ${posts.join(", ")}`,
      );
    posts.length = 0;
    await fake({ start: 40_000, now: 80_000 });
    await pick();
    if (
      !asked.includes("80k") ||
      !asked.includes("2.0×") ||
      !asked.includes("40k")
    )
      problems.push(
        `${name}: at twice the start it asked ${JSON.stringify(asked)}`,
      );
    if (posts.length)
      problems.push(`${name}: a dismissed question posted ${posts.join(", ")}`);
    // The box stays open for another choice; Cancel closes it.
    if (!(await page.isVisible('button[data-act="pickapply"]')))
      problems.push(`${name}: a dismissed question closed the box`);
    await page.click('.askpop button[data-act="pickcancel"]');
    asked = "";
    answer = true;
    await fake({ start: 40_000, now: 80_000 });
    await pick();
    if (
      posts.join(", ") !== 'model {"model":"sonnet"}, effort {"effort":"high"}'
    )
      problems.push(`${name}: an accepted question posted ${posts.join(", ")}`);
    // An exact version, named as the catalog names it or from its id, whose catalog efforts leave out
    // the others.
    posts.length = 0;
    await fake({ start: 40_000, now: 50_000 });
    await openPick();
    await page.click('button[data-act="pickeffort"][data-v="max"]');
    await page.click('button[data-act="pickmodel"][data-v="claude-opus-9-1"]');
    const exact = await page.$$eval(
      'button[data-act="pickmodel"][data-v^="claude-"]',
      (bs) => bs.map((b) => b.textContent),
    );
    if (exact.join(", ") !== "Opus 9.1, Haiku 9.1")
      problems.push(`${name}: the exact versions read ${exact.join(", ")}`);
    const max = await page.getAttribute(
      'button[data-act="pickeffort"][data-v="max"]',
      "aria-disabled",
    );
    if (max !== "true")
      problems.push(`${name}: max is not disabled for a model that takes none`);
    await page.click('button[data-act="pickapply"]');
    await page.waitForTimeout(300);
    if (posts.join(", ") !== 'model {"model":"claude-opus-9-1"}')
      problems.push(`${name}: an exact version posted ${posts.join(", ")}`);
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
