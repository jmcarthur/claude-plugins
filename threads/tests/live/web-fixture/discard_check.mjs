// Checks that an answer discarded before it reaches Claude gives its card back, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/discard_check.mjs http://127.0.0.1:7493
//
// An option picked on a card and sent locks the card while the answer waits in the outbox; Discard on the
// waiting message unlocks it again, with the option still picked, so the answer can be changed or sent
// again. DISCARD_CHECK_BROWSERS lists the Playwright browsers to run, `chromium` by default. It prints
// what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const QUESTION = "q3";
const browsers = (process.env.DISCARD_CHECK_BROWSERS ?? "chromium")
  .split(",")
  .filter(Boolean);
const problems = [];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/db-choice`);
    const option = page
      .locator(`[data-act="pick"][data-q="${QUESTION}"][data-i="0"]`)
      .first();
    await option.waitFor();
    await option.click();
    await page.click('.compose [data-act="send"]');
    await page.locator('[data-act="discard"]').first().waitFor();
    if ((await option.getAttribute("aria-disabled")) !== "true")
      problems.push(`${name}: the card is not locked while its answer waits`);
    await page.locator('[data-act="discard"]').first().click();
    let unlocked = false;
    for (let i = 0; i < 50 && !unlocked; i++) {
      await page.waitForTimeout(100);
      unlocked = (await option.getAttribute("aria-disabled")) !== "true";
    }
    if (!unlocked)
      problems.push(
        `${name}: the card stays locked after its answer was discarded`,
      );
    else if ((await option.getAttribute("aria-checked")) !== "true")
      problems.push(
        `${name}: the discarded answer's pick is not back on the card`,
      );
  } catch (error) {
    problems.push(`${name}: ${String(error).split("\n")[0]}`);
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
