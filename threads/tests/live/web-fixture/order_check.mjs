// Checks that a question whose asked event a long thread's history no longer holds is drawn where it was
// asked, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/order_check.mjs http://127.0.0.1:7493
//
// The fixture's log-rotation thread kept only its latest entries: q16's answer, two replies and the
// closing, but not q16's asked event. q16 was asked before all of them, so its card comes before the
// first entry's text, not after the last. ORDER_CHECK_BROWSERS lists the Playwright browsers to run,
// `chromium,firefox` by default. It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.ORDER_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/log-rotation`);
    await page.locator("#card-q16").waitFor();
    // Where the card sits against each reply's text: before both, as q16 was asked before them.
    const order = await page.evaluate(() => {
      const card = document.querySelector("#card-q16");
      const texts = [
        "Set the worker to rotate its log daily",
        "The disk alert now has two weeks of headroom",
      ];
      return texts.map((t) => {
        const el = [...document.querySelectorAll("*")].find(
          (e) => e.childElementCount === 0 && (e.textContent ?? "").includes(t),
        );
        if (!el) return `missing: ${t}`;
        return card.compareDocumentPosition(el) &
          Node.DOCUMENT_POSITION_FOLLOWING
          ? "after the card"
          : "before the card";
      });
    });
    if (order.some((o) => o !== "after the card"))
      problems.push(
        `${name}: the replies sit ${JSON.stringify(order)}, but q16's card should come before both`,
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
