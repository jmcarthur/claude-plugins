// Checks the thread list's groups against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/groups_check.mjs http://127.0.0.1:7493
//
// The fixture's mirror thread waits only on a running background task, so it sits under Background
// work, right after Claude working; announce waits on a thread and a question too, so it sits under
// Blocked; rollout waits on another Claude session and a scheduled job, so it sits under Waits on
// other sessions; docs-links waits on the running monitor but Claude gave it a status, so it is active
// and sits under Claude working, its status followed by a link to what it waits on. No group is drawn
// with no threads. GROUPS_CHECK_BROWSERS lists the Playwright
// browsers to run, `chromium,firefox` by default. It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.GROUPS_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];
const ORDER = [
  "Waits on you",
  "Waits on other sessions",
  "Claude working",
  "Background work",
  "Blocked",
  "Closed",
];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}/#/t/mirror`);
    await page.locator(".ghead").first().waitFor();
    // Each group's label, and the threads listed under it.
    const groups = await page.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll(".ghead, .row")) {
        if (el.classList.contains("ghead"))
          out.push({
            label: el.querySelector("span")?.textContent ?? "",
            count: el.lastElementChild?.textContent ?? "",
            rows: [],
          });
        else if (out.length > 0)
          out.at(-1).rows.push(el.querySelector(".hashtag")?.textContent ?? "");
      }
      return out;
    });
    const labels = groups.map((g) => g.label);
    const known = labels.filter((l) => ORDER.includes(l));
    const sorted = [...known].sort(
      (a, b) => ORDER.indexOf(a) - ORDER.indexOf(b),
    );
    if (known.join("|") !== sorted.join("|"))
      problems.push(
        `${name}: the groups are out of order: ${labels.join(", ")}`,
      );
    for (const g of groups)
      if (g.count === "0")
        problems.push(`${name}: the group ${g.label} is drawn with no threads`);
    const under = (id) => groups.find((g) => g.rows.includes(id))?.label;
    if (under("rollout") !== "Waits on other sessions")
      problems.push(
        `${name}: rollout is under ${under("rollout")}, not Waits on other sessions`,
      );
    if (under("mirror") !== "Background work")
      problems.push(
        `${name}: mirror is under ${under("mirror")}, not Background work`,
      );
    if (under("docs-links") !== "Claude working")
      problems.push(
        `${name}: docs-links is under ${under("docs-links")}, not Claude working`,
      );
    const links = await page
      .locator('.row[data-k="row-docs-links"] .rstatus')
      .innerText();
    if (!links.startsWith('Checking the links; waits on "Watch the registry'))
      problems.push(`${name}: docs-links shows "${links}"`);
    if (
      (await page
        .locator(
          '.row[data-k="row-docs-links"] .rstatus a.taskname[href*="tasks/b5m1"]',
        )
        .count()) === 0
    )
      problems.push(`${name}: docs-links does not link the task it waits on`);
    if (under("announce") !== "Blocked")
      problems.push(
        `${name}: announce is under ${under("announce")}, not Blocked`,
      );
  } catch (error) {
    problems.push(`${name}: ${error.message.split("\n")[0]}`);
  } finally {
    await browser.close();
  }
}

if (problems.length > 0) {
  console.log(problems.join("\n"));
  process.exit(1);
}
console.log("ok");
