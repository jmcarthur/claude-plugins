// Checks that a paragraph draws its markup on every line, not only its first, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/markup_check.mjs http://127.0.0.1:7493
//
// The fixture's last reply in the parser thread holds, on the second line of one paragraph, a shared
// image, a link to a shared file and a question's id; each must draw as an image that loads, a link and
// a chip. MARKUP_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It
// prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.MARKUP_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/parser`);
    const para = page
      .locator("p", { hasText: "for the notes beside it" })
      .first();
    await para.waitFor();
    const img = para.locator("img");
    if (!(await img.count()))
      problems.push(`${name}: no image on the second line`);
    else {
      await img.first().scrollIntoViewIfNeeded();
      await page.waitForFunction(
        (el) => el.complete,
        await img.first().elementHandle(),
        { timeout: 5000 },
      );
      if (!(await img.first().evaluate((el) => el.naturalWidth > 0)))
        problems.push(`${name}: the image on the second line did not load`);
    }
    if (!(await para.locator("a.shlink").count()))
      problems.push(`${name}: no link on the second line`);
    if (!(await para.locator("button.qc").count()))
      problems.push(`${name}: no question chip on the second line`);
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
