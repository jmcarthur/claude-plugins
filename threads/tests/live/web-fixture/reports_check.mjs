// Checks that a subagent's report filed under a thread is folded by default, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/reports_check.mjs http://127.0.0.1:7493
//
// The fixture's parser thread holds a report from the subagent "Review the CSV parser for edge cases",
// which is a task of the book (a7f3e1). On a desk and on a phone, the thread shows the report folded:
// a Show the report button, a link to its task in the Background view, and its first line, but not
// its last line. Pressing the button shows the whole report and the button reads Hide the report;
// pressing it again folds it. REPORTS_CHECK_BROWSERS lists the Playwright browsers to run,
// `chromium,firefox` by default. It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.REPORTS_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];
const LAST = "Last line of the report";

for (const name of browsers)
  for (const [where, viewport] of [
    ["desk", { width: 1280, height: 900 }],
    ["phone", { width: 390, height: 800 }],
  ]) {
    const browser = await playwright[name].launch();
    const at = `${name} ${where}`;
    try {
      const page = await browser.newPage({ viewport });
      await page.goto(`${base}/s/${SESSION}/#/t/parser`);
      const bar = page.locator(".report").first();
      await bar.waitFor();
      const button = bar.locator('[data-act="report"]');
      const folded = await bar.evaluate((el) => ({
        button: el.querySelector('[data-act="report"]')?.textContent,
        task: el.querySelector("a.taskname")?.getAttribute("href"),
        preview: el.querySelector(".rpreview")?.textContent ?? "",
        shown: el
          .closest(".msg, .pm")
          ?.textContent.includes("Last line of the report"),
      }));
      if (folded.button !== "Show the report")
        problems.push(
          `${at}: the folded report's button reads ${folded.button}`,
        );
      if (folded.task !== "#/tasks/a7f3e1")
        problems.push(
          `${at}: the report links to ${folded.task}, not its task`,
        );
      if (!folded.preview.startsWith("Two edge cases in the CSV parser"))
        problems.push(`${at}: the folded report shows "${folded.preview}"`);
      if (folded.shown)
        problems.push(`${at}: the folded report shows its last line`);
      await button.click();
      await page.getByText(LAST).first().waitFor({ timeout: 5000 });
      if (
        (await bar.locator('[data-act="report"]').textContent()) !==
        "Hide the report"
      )
        problems.push(
          `${at}: the open report's button does not read Hide the report`,
        );
      await page.locator('.report [data-act="report"]').first().click();
      await page
        .getByText(LAST)
        .first()
        .waitFor({ state: "detached", timeout: 5000 });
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
