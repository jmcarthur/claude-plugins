// Checks that the page shows where the conversation was compacted, and the text each compaction left in
// Claude's context, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/compaction_check.mjs http://127.0.0.1:7493
//
// The fixture's transcript holds two compactions: Claude Code's summary, and a handoff in its place. The
// whole conversation draws each as a rule, never as a message of the person's, and so does [[main]],
// placed by time among its messages; another thread draws none. Show the text opens a compaction's whole
// text, drawn as Markdown, and Hide the text closes it, at desktop and at phone width.
// COMPACTION_CHECK_BROWSERS lists the Playwright browsers to run, `chromium` by default. It prints what
// failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.COMPACTION_CHECK_BROWSERS ?? "chromium")
  .split(",")
  .filter(Boolean);
const problems = [];

// Opens the compaction whose rule says `words`, checks that its text shows with `shown` in it as the
// element `tag`, then closes it again.
async function openAndClose(page, where, words, tag, shown) {
  const rule = page.locator(".cmp", { hasText: words }).first();
  const button = rule.locator('[data-act="compaction"]');
  await button.click();
  const body = rule.locator(".cmpbody.prose");
  try {
    await body.locator(tag, { hasText: shown }).first().waitFor({
      timeout: 5000,
    });
  } catch (e) {
    problems.push(
      `${where}: opening "${words}" did not show ${tag} "${shown}"`,
    );
    return;
  }
  if ((await button.getAttribute("aria-expanded")) !== "true")
    problems.push(`${where}: "${words}" is open but not marked expanded`);
  await button.click();
  await body.waitFor({ state: "detached", timeout: 5000 }).catch(() => {
    problems.push(`${where}: Hide the text left "${words}" open`);
  });
}

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const desk = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    // The whole conversation.
    await desk.goto(`${base}/s/${SESSION}#/conv`);
    await desk.waitForSelector(".crow.you");
    await desk.locator(".cmp").nth(1).waitFor();
    const rules = await desk.locator(".cmp .cmpl").allTextContents();
    if (
      rules.length !== 2 ||
      !rules[0].startsWith("Compacted · auto") ||
      !rules[1].startsWith("Compacted · manual")
    )
      problems.push(
        `${name}: conversation: the rules say ${JSON.stringify(rules)}`,
      );
    const asPrompt = await desk
      .locator(".crow.you", { hasText: /being continued|\[handoff\]/ })
      .count();
    if (asPrompt)
      problems.push(
        `${name}: conversation: ${asPrompt} compaction texts are drawn as messages of yours`,
      );
    await openAndClose(
      desk,
      `${name}: conversation`,
      "being continued",
      "li",
      "At-least-once delivery",
    );

    // [[main]]: the rules among its messages, by time.
    await desk.goto(`${base}/s/${SESSION}#/t/main`);
    await desk.locator(".flow .cmp").nth(1).waitFor();
    const order = await desk.evaluate(() =>
      [...document.querySelectorAll(".flow .cmp, .flow .msg")].map((el) =>
        el.classList.contains("cmp")
          ? `rule ${el.querySelector(".cmpl").textContent.split(" · ")[1]}`
          : el.textContent.includes("survive a restart")
            ? "restart"
            : "message",
      ),
    );
    const at = (x) => order.indexOf(x);
    if (
      at("rule auto") < 0 ||
      at("rule manual") < 0 ||
      !(at("rule auto") < at("restart") && at("restart") < at("rule manual"))
    )
      problems.push(
        `${name}: main: the rules and the message about a restart come in the order ${JSON.stringify(order)}`,
      );
    await openAndClose(desk, `${name}: main`, "[handoff]", "code", "jobs");

    // Another thread draws no compaction.
    await desk.goto(`${base}/s/${SESSION}#/t/db-choice`);
    await desk.waitForSelector(".flow .msg");
    if (await desk.locator(".cmp").count())
      problems.push(`${name}: db-choice draws a compaction`);
    await desk.close();

    // At phone width.
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await phone.goto(`${base}/s/${SESSION}#/t/main`);
    await phone.locator(".pflow .cmp").nth(1).waitFor();
    await openAndClose(
      phone,
      `${name}: phone main`,
      "[handoff]",
      "h2",
      "Next steps",
    );
    await phone.close();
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
