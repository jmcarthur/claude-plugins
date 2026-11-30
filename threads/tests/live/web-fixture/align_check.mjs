// Checks that your messages line up with Claude's in every view, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/align_check.mjs http://127.0.0.1:7493
//
// In the fixture's db-choice thread, at desktop width, the text of every message starts level with
// its time; at phone width, the text of each of your messages starts as far below its header as
// Claude's does; and in the whole conversation, each of your bordered boxes has as much room above
// its text as below. ALIGN_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox`
// by default. It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.ALIGN_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];
const near = (a, b) => Math.abs(a - b) <= 1;

// Where a message's text starts and ends in the page: the blocks inside the element, read through
// any div.prose, leaving out the chips and the line under the text.
const TEXT = `window.__alignTextBox = (el) => {
  let kids = [...el.children].filter((k) => !k.matches(".also, .chips, .hd"));
  while (kids.length === 1 && kids[0].matches(".prose")) kids = [...kids[0].children];
  const rs = kids.map((k) => k.getBoundingClientRect());
  return rs.length ? { top: rs[0].top, bottom: rs[rs.length - 1].bottom } : null;
};`;

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const desk = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await desk.addInitScript(TEXT);
    await desk.goto(`${base}/s/${SESSION}#/t/db-choice`);
    await desk.locator(".msg.mine").first().waitFor();
    for (const m of await desk.evaluate(() =>
      [...document.querySelectorAll(".msg")].map((el) => ({
        mine: el.classList.contains("mine"),
        when: el.querySelector(".when").getBoundingClientRect().top,
        text: __alignTextBox(el.querySelector(".body")).top,
        what: el.querySelector(".body").textContent.trim().slice(0, 40),
      })),
    ))
      if (!near(m.when, m.text))
        problems.push(
          `${name}: desktop: "${m.what}" starts ${Math.round(m.text - m.when)}px below its time`,
        );

    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await phone.addInitScript(TEXT);
    await phone.goto(`${base}/s/${SESSION}#/t/db-choice`);
    await phone.locator(".pm.mine").first().waitFor();
    const gaps = await phone.evaluate(() =>
      [...document.querySelectorAll(".pm")].map((el) => ({
        mine: el.classList.contains("mine"),
        gap:
          __alignTextBox(el).top -
          el.querySelector(".hd").getBoundingClientRect().bottom,
        what: el.textContent.trim().slice(0, 40),
      })),
    );
    const claude = gaps.find((g) => !g.mine);
    if (!claude) problems.push(`${name}: phone: no message of Claude's`);
    else
      for (const g of gaps.filter((g) => g.mine))
        if (!near(g.gap, claude.gap))
          problems.push(
            `${name}: phone: "${g.what}" starts ${Math.round(g.gap)}px below its header, Claude's ${Math.round(claude.gap)}px`,
          );

    await desk.goto(`${base}/s/${SESSION}#/conv`);
    // Your sent boxes can draw after the view opens, so this waits for one before measuring.
    await desk
      .waitForFunction(
        () => document.querySelector(".crow.you:not(.pending)"),
        null,
        { timeout: 10000 },
      )
      .catch(() => {});
    const boxes = await desk.evaluate(() =>
      [...document.querySelectorAll(".crow.you:not(.pending) .cb")]
        .filter((cb) => !cb.querySelector(".chips") && __alignTextBox(cb))
        .map((cb) => {
          const b = cb.getBoundingClientRect();
          const t = __alignTextBox(cb);
          return {
            above: t.top - b.top,
            below: b.bottom - t.bottom,
            what: cb.textContent.trim().slice(0, 40),
          };
        }),
    );
    if (!boxes.length)
      problems.push(`${name}: conversation: no box of yours with only text`);
    for (const b of boxes)
      if (!near(b.above, b.below))
        problems.push(
          `${name}: conversation: "${b.what}" has ${Math.round(b.above)}px above its text and ${Math.round(b.below)}px below`,
        );
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
