// Checks the Background view and the links to it, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/tasks_check.mjs http://127.0.0.1:7493
//
// The fixture's background work: a monitor still running ("Watch the registry mirror until it has v2.4",
// b5m1) with 600 lines of output, a command that ended (b2x9), a recurring cron job (c7k2), a subagent
// that ended (a7f3e1) with a transcript, a command still running that no thread is blocked on (b8q4), and
// a subagent still running (a9c4d2) whose transcript shows it started root cause analysis rc-20300114-5e2d7a,
// and a subagent that ended (a2e8b0) whose analysis rc-20300113-0c9e41 the book keeps.
// On a desktop: the header's Background tab counts the three running (the cron job aside) and the command the
// page ran that runs still; that command's card shows its output, while one that ended shows its own once
// opened, and #/runs leads to the view; a press on the
// task's name in the announce thread's status opens the task in the view, showing the first and last
// lines of its output with the middle left out; the task's name in the thread's history and a code span
// holding a task's id link to it; the subagent shows its prompt and its reports; and the command that no
// thread is blocked on says so, and its output follows what it writes; the running subagent's card and its name
// as a blocker link to its analysis, and so do the ended one's card and its name in an event's text. On a phone, the bar
// at the foot of the screen leads to the view and the view opens a task.
// TASKS_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It prints
// what failed and exits 1, or prints "ok".
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.TASKS_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];
const text = (el) => el.textContent.replace(/\s+/g, " ").trim();

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${base}/s/${SESSION}#/t/announce`);
    await page.locator(".tstatus a.taskname").first().waitFor();
    const tab = await page
      .locator('.switch [data-v="tasks"]')
      .evaluate(text)
      .catch(() => "");
    if (tab !== "Background · 4")
      problems.push(`${name}: the Background tab reads ${JSON.stringify(tab)}`);
    // The history's status event, in a run of updates to open, links each task it names.
    for (const fold of await page.locator(".evfold").all()) await fold.click();
    const evLinks = await page.evaluate(() =>
      [...document.querySelectorAll(".ev a.taskname")].map((a) =>
        a.getAttribute("href"),
      ),
    );
    if (!evLinks.includes("#/tasks/b5m1") || !evLinks.includes("#/tasks/b2x9"))
      problems.push(
        `${name}: the history's status event does not link its tasks: ${JSON.stringify(evLinks)}`,
      );
    // A code span holding a task's id links to it; another code span does not.
    const code = await page.evaluate(() => [
      inline("see `b2x9`"),
      inline("see `b2x10`"),
    ]);
    if (!code[0].includes('href="#/tasks/b2x9"') || code[1].includes("href"))
      problems.push(
        `${name}: a code span with a task's id is not a link to it alone: ${JSON.stringify(code)}`,
      );
    // The graph's node for a task links to it.
    const node = await page.evaluate(() => dagNode(BOOK, "k:b5m1").link);
    if (node?.k !== "b5m1")
      problems.push(
        `${name}: the graph's node for the task links to ${JSON.stringify(node)}`,
      );
    await page.locator(".tstatus a.taskname").first().click();
    await page.waitForURL(/#\/tasks\/b5m1$/);
    await page.locator("#task-b5m1 .tgap").waitFor();
    const mon = await page.evaluate(() => {
      const card = document.querySelector("#task-b5m1");
      const pres = [...card.querySelectorAll("pre.rout")].map(
        (p) => p.textContent,
      );
      return {
        open: card.classList.contains("open"),
        head: pres[0] ?? "",
        tail: pres[1] ?? "",
        gap: card.querySelector(".tgap")?.textContent ?? "",
        kind: card.querySelector(".tkind")?.textContent,
        threads: [...card.querySelectorAll(".rmeta .tc")].length,
      };
    });
    if (!mon.open || mon.kind !== "Monitor" || mon.threads !== 3)
      problems.push(
        `${name}: the monitor's card is not drawn open with its kind and three threads: ${JSON.stringify({ ...mon, head: undefined, tail: undefined })}`,
      );
    if (
      !mon.head.startsWith("mirror check 0000:") ||
      !mon.tail.trimEnd().endsWith("mirror check 0599: v2.3 still the latest")
    )
      problems.push(
        `${name}: the monitor's output does not show its first and last lines`,
      );
    if (!/200 lines .* left out/.test(mon.gap))
      problems.push(
        `${name}: the gap does not say what it leaves out: ${mon.gap}`,
      );
    // The command no thread is blocked on says so.
    const orphan = await page.locator("#task-b8q4 .rmeta").evaluate(text);
    if (!orphan.includes("no thread is blocked on it"))
      problems.push(
        `${name}: the unwatched command does not say no thread is blocked on it: ${orphan}`,
      );
    // The running subagent's card, and its name as a status shows it, link to the analysis it started.
    const rc = "/rootcause/a/rc-20300114-5e2d7a";
    const cardRc = await page
      .locator("#task-a9c4d2 .rmeta a.rclink")
      .getAttribute("href")
      .catch(() => null);
    const blockerRc = await page.evaluate(() => blockerHtml("a9c4d2", true));
    if (cardRc !== rc || !blockerRc.includes(`href="${rc}"`))
      problems.push(
        `${name}: the subagent's analysis is not linked: card ${JSON.stringify(cardRc)}, blocker ${JSON.stringify(blockerRc)}`,
      );
    const kept = "/rootcause/a/rc-20300113-0c9e41";
    const keptCard = await page
      .locator("#task-a2e8b0 .rmeta a.rclink")
      .getAttribute("href")
      .catch(() => null);
    const keptEvent = await page.evaluate(() =>
      withTaskLinks('Running "Rootcause: import splits quoted commas"'),
    );
    if (
      keptCard !== kept ||
      !keptEvent.includes('href="#/tasks/a2e8b0"') ||
      !keptEvent.includes(`href="${kept}"`)
    )
      problems.push(
        `${name}: the ended subagent's analysis is not linked: card ${JSON.stringify(keptCard)}, event ${JSON.stringify(keptEvent)}`,
      );
    // The subagent shows its prompt and its reports.
    await page.locator("#task-a7f3e1 a.tdesc").click();
    await page.locator("#task-a7f3e1 .trows").waitFor();
    const sub = await page.locator("#task-a7f3e1 .trows").evaluate(text);
    for (const want of [
      "Its prompt",
      "quoted newlines",
      "Reading the parser first.",
      "Read · src/csv/parser.py",
      "A BOM before the header",
    ])
      if (!sub.includes(want))
        problems.push(
          `${name}: the subagent's transcript lacks ${JSON.stringify(want)}: ${sub}`,
        );
    // The open task's output follows what it writes while it runs.
    await page.locator("#task-b8q4 a.tdesc").click();
    await page.locator("#task-b8q4 pre.rout").waitFor();
    const { task } = await (
      await fetch(`${base}/api/s/${SESSION}/task/b8q4`)
    ).json();
    const stamp = Date.now();
    appendFileSync(task.output, `GET /index.html 200 (${name} ${stamp})\n`);
    await page
      .waitForFunction(
        (want) =>
          document
            .querySelector("#task-b8q4 pre.rout")
            ?.textContent.includes(want),
        `GET /index.html 200 (${name} ${stamp})`,
        { timeout: 8000 },
      )
      .catch(async () =>
        problems.push(
          `${name}: the running command's output did not update: ${JSON.stringify(await page.locator("#task-b8q4 pre.rout").textContent())}`,
        ),
      );
    // The commands the page ran, among the tasks.
    await page.goto(`${base}/s/${SESSION}#/runs`);
    await page.locator("#task-run-3 pre.rout").waitFor();
    if (await page.locator("#task-run-1 pre.rout").count())
      problems.push(`${name}: a command that ended shows its output unopened`);
    await page.locator("#task-run-1 a.tdesc").click();
    const passed = await page.locator("#task-run-1 pre.rout").textContent();
    if (!passed.includes("40 passed"))
      problems.push(
        `${name}: the opened command shows ${JSON.stringify(passed)}`,
      );
    if (!(await page.locator('#task-run-3 [data-act="runstop"]').isVisible()))
      problems.push(`${name}: the running command has no Stop button`);
    if (errors.length)
      problems.push(`${name}: page errors: ${errors.join("; ")}`);
    // On a phone, the bar at the foot leads to the view, and a task opens there.
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await phone.goto(`${base}/s/${SESSION}#/`);
    await phone.locator('.vbar [data-v="tasks"]').click();
    await phone.locator('[data-k="ph-tasks"] #task-b2x9 a.tdesc').click();
    await phone.locator("#task-b2x9 pre.rout").waitFor();
    const built = await phone
      .locator("#task-b2x9 pre.rout")
      .evaluate((el) => el.textContent);
    if (!built.includes("Wrote 214 pages"))
      problems.push(
        `${name}: on a phone the command's output is ${JSON.stringify(built)}`,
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
