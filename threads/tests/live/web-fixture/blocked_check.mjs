// Checks that a thread blocked on a background task names the task in its status, against the web
// fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/blocked_check.mjs http://127.0.0.1:7493
//
// The fixture's announce thread is blocked on a thread (publish), a question (q4), a background task
// still running ("Watch the registry mirror until it has v2.4") and one that ended ("Build the docs").
// Its status in the list and in its header names the first three and not the one that ended: the header
// with the task's whole description, the list with it cut, and both with the whole one on hover. The
// status event in the thread's history and a preview of the thread name it in full too, and the pointer
// reaches the list's cut name, past the row's link. The mirror thread, blocked on that task alone, is
// running it: its row reads Running and the cut name, with no "on". BLOCKED_CHECK_BROWSERS lists
// the Playwright browsers to run, `chromium,firefox` by default. It prints what failed and exits 1, or
// prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.BLOCKED_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];
const WHOLE = "Watch the registry mirror until it has v2.4";
const CUT = "Watch the registry mirror unt…";

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/announce`);
    await page.locator(".tstatus .taskname").first().waitFor();
    // The thread's header names the task by its whole description; its row in the list cuts it, with
    // the whole description on hover. Neither names the task that ended.
    const drawn = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.tstatus .taskname, .row[data-k="row-announce"] .taskname',
        ),
      ].map((el) => ({
        where: el.closest(".tstatus") ? "header" : "list",
        text: el.textContent,
        title: el.title,
        status:
          el.parentElement?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      })),
    );
    const header = drawn.filter((x) => x.where === "header");
    const list = drawn.filter((x) => x.where === "list");
    if (header.length !== 1 || header[0].text !== `"${WHOLE}"`)
      problems.push(
        `${name}: the header does not name the task in full: ${JSON.stringify(header)}`,
      );
    if (list.length < 1 || !list.every((x) => x.text === `"${CUT}"`))
      problems.push(
        `${name}: the list does not name the task cut: ${JSON.stringify(list)}`,
      );
    // A thread waiting on background work alone is running it.
    const mirror = await page
      .locator('.row[data-k="row-mirror"] .taskname')
      .first()
      .evaluate((el) => el.parentElement.textContent.replace(/\s+/g, " "))
      .catch(() => "");
    if (!mirror.includes(`Running "${CUT}"`) || /Blocked|on "/.test(mirror))
      problems.push(
        `${name}: the mirror thread's row does not say it is running the task: ${JSON.stringify(mirror)}`,
      );
    // A thread blocked on another session and a scheduled job names both in its row.
    const rollout = await page
      .locator('.row[data-k="row-rollout"] .rstatus')
      .evaluate((el) => el.textContent.replace(/\s+/g, " ").trim())
      .catch(() => "");
    if (
      !rollout.includes("the session infra-oncall") ||
      / on and /.test(rollout)
    )
      problems.push(
        `${name}: the rollout thread's row does not name what it is blocked on: ${JSON.stringify(rollout)}`,
      );
    // In the list, the pointer reaches the cut name, not the row's link over it, so its hover shows.
    // The row may sit below the list's fold, under the newer blocked threads.
    await page
      .locator('.row[data-k="row-announce"] .taskname')
      .scrollIntoViewIfNeeded();
    const under = await page.evaluate(() => {
      const el = document.querySelector(
        '.row[data-k="row-announce"] .taskname',
      );
      // Its first line's box: a name that wraps spans the row's width in its bounding box.
      const r = el.getClientRects()[0];
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        ?.className;
    });
    if (under !== "taskname")
      problems.push(
        `${name}: the pointer over the list's task name reaches ${under}, not the name`,
      );
    // A preview of the thread, as a press on its chip in a message opens, names the task in full.
    await page.evaluate(() => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "tc";
      chip.dataset.act = "chip";
      chip.dataset.kind = "t";
      chip.dataset.id = "announce";
      chip.textContent = "announce";
      document.querySelector("#flow .flow").prepend(chip);
      chip.click();
    });
    await page.locator(".pk-th .taskname").waitFor();
    const peek = await page.locator(".pk-th .taskname").textContent();
    if (peek !== `"${WHOLE}"`)
      problems.push(
        `${name}: the thread's preview does not name the task in full: ${peek}`,
      );
    await page.keyboard.press("Escape");
    // The thread's history, its runs of updates opened, names each task by its whole description.
    for (const fold of await page.locator(".evfold").all()) await fold.click();
    const event = await page.evaluate(
      () =>
        [...document.querySelectorAll(".ev")]
          .map((el) => el.textContent.replace(/\s+/g, " "))
          .find((text) => text.includes("Status set: Blocked on")) ?? "",
    );
    if (!event.includes(WHOLE))
      problems.push(
        `${name}: the history's status event does not name the task in full: ${event}`,
      );
    for (const x of drawn) {
      if (!x.title.includes(WHOLE))
        problems.push(
          `${name}: the ${x.where}'s task name has no whole description on hover: ${JSON.stringify(x)}`,
        );
      for (const want of ["Blocked", "publish"])
        if (!x.status.includes(want))
          problems.push(
            `${name}: the ${x.where}'s status lacks ${want}: ${x.status}`,
          );
      if (x.status.includes("Build the docs"))
        problems.push(
          `${name}: the ${x.where}'s status names a task that ended: ${x.status}`,
        );
    }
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
