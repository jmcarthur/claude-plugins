// Checks that a question reopened after it was answered keeps the answer of the version it replaced, against the
// web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/reopen_check.mjs http://127.0.0.1:7493
//
// The fixture's thumbnails thread holds q15, answered "256 px" as v1, reopened as v2 with a third option,
// and answered "512 px". Its card ticks 512 px, its discussion and the thread say it was reopened as v2,
// and picking v1 in the Version list shows v1's two options with 256 px ticked and v1's answer.
// REOPEN_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It prints
// what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.REOPEN_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

const ticked = (page) =>
  page
    .locator('#card-q15 button.opt[data-q="q15"]')
    .evaluateAll((els) =>
      els.map(
        (el) =>
          `${el.querySelector(".oname")?.firstChild?.textContent}${el.getAttribute("aria-checked") === "true" ? " ✓" : ""}`,
      ),
    );

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/thumbnails`);
    const card = page.locator("#card-q15");
    try {
      await card.locator("button.opt").first().waitFor({ timeout: 10000 });
    } catch {
      problems.push(`${name}: no card drawn for q15`);
      continue;
    }
    const now = await ticked(page);
    if (
      JSON.stringify(now) !== JSON.stringify(["128 px", "256 px", "512 px ✓"])
    )
      problems.push(`${name}: v2 shows ${JSON.stringify(now)}`);
    if (!(await card.locator(".dn", { hasText: "Reopened as v2" }).count()))
      problems.push(
        `${name}: the discussion does not say q15 was reopened as v2`,
      );
    if (!(await page.locator(".ev", { hasText: "reopened as v2" }).count()))
      problems.push(`${name}: the thread does not say q15 was reopened as v2`);
    await page.selectOption("#ver-q15", "1");
    await card
      .locator(".verbar", {
        hasText: "v1 was answered before q15 was reopened",
      })
      .waitFor({ timeout: 5000 })
      .catch(() =>
        problems.push(
          `${name}: v1's version bar does not say it was answered before the reopen`,
        ),
      );
    const then = await ticked(page);
    if (JSON.stringify(then) !== JSON.stringify(["128 px", "256 px ✓"]))
      problems.push(`${name}: v1 shows ${JSON.stringify(then)}`);
    const line = (await card.locator(".aline").textContent())?.trim();
    if (line !== "Settled · 256 px")
      problems.push(`${name}: v1's answer line reads ${JSON.stringify(line)}`);
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
