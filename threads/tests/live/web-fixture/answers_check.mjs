// Checks that a settled checklist ticks the options its answer picked, when their labels hold a comma
// or a parenthesised group, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/answers_check.mjs http://127.0.0.1:7493
//
// The fixture's thumbnails thread holds q13, settled with words that name three of its four options
// (one with a comma, one with a parenthesised group, with notes after them), and q14, settled with
// words that name none and the picks Claude gave. Each card must tick those options and no other.
// ANSWERS_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It
// prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.ANSWERS_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];
const want = {
  q13: ["Resize, then crop", "Dark mode (beta)", "Sharpen"],
  q14: ["Resize, then crop", "Dark mode (beta)"],
};

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/thumbnails`);
    for (const [q, picks] of Object.entries(want)) {
      const opts = page.locator(`button.opt[data-q="${q}"]`);
      try {
        await opts.first().waitFor({ timeout: 10000 });
      } catch {
        problems.push(`${name}: no options drawn for ${q}`);
        continue;
      }
      const ticked = await opts.evaluateAll((els) =>
        els
          .filter((el) => el.getAttribute("aria-checked") === "true")
          .map((el) => el.querySelector(".oname")?.firstChild?.textContent),
      );
      if (JSON.stringify(ticked) !== JSON.stringify(picks))
        problems.push(
          `${name}: ${q} ticks ${JSON.stringify(ticked)}, not ${JSON.stringify(picks)}`,
        );
    }
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
