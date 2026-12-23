// Checks how a session's page is laid out, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/layout_check.mjs http://127.0.0.1:7493
//
// On a desktop: the header is one row, with the views in it; the session's name opens the box about the
// session; the button to the next unread entry is in the thread's header; a thread that waits on the person lists its questions' text in the inbox, each a link to its card;
// two or more updates in a row in a thread's history draw as one line, which opens and closes; and nothing
// scrolls inside a question's card, whose shorter column stays in view, to its end, while the longer one
// scrolls by, and whose boxes for a note and a message stay at the foot of the view, flush with the card's
// bottom where that shows. On a phone: the bar at the foot of the screen leads from each view to the others, and is on no
// thread's page; and a line of the history that wraps keeps its bullet beside it. LAYOUT_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It
// prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.LAYOUT_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  const want = (ok, words) => {
    if (!ok) problems.push(`${name}: ${words}`);
  };
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => problems.push(`${name}: ${e.message}`));
    await page.goto(`${base}/s/${SESSION}#/t/db-choice`);
    await page.locator("#card-q3").waitFor();
    const height = await page
      .locator(".hdr")
      .evaluate((el) => el.getBoundingClientRect().height);
    want(height < 70, `the header is ${height}px tall, more than one row`);
    await page.locator(".hdr .sname").click();
    const about = await page.locator("#updbox .about").textContent();
    want(about.includes("/work/acme-api"), `the box says ${about}`);
    await page.keyboard.press("Escape");
    want(
      (await page.locator("#updbox .askpop").count()) === 0,
      "Escape leaves the box about the session open",
    );

    const asks = await page
      .locator('.row[data-k="row-db-choice"] .asks a')
      .evaluateAll((els) =>
        els.map((a) => [a.textContent, a.getAttribute("href")]),
      );
    want(
      JSON.stringify(asks) ===
        JSON.stringify([
          ["Which database should back the job queue?", "#/t/db-choice/q3"],
          ["What should the new jobs table be called?", "#/t/db-choice/q6"],
        ]),
      `the inbox lists the thread's questions as ${JSON.stringify(asks)}`,
    );

    // The button to the next unread entry is in the thread's header, over none of its words.
    await page.locator("#nextun").waitFor();
    const over = await page.evaluate(() => {
      const b = document.querySelector("#nextun").getBoundingClientRect();
      const head = document.querySelector(".thead");
      const h = head.getBoundingClientRect();
      const words = document.createRange();
      const covers = [...head.children].filter((el) => {
        words.selectNodeContents(el);
        return [...words.getClientRects()].some(
          (r) =>
            r.right > b.left &&
            r.left < b.right &&
            r.bottom > b.top &&
            r.top < b.bottom &&
            r.width < h.width - 80,
        );
      }).length;
      return { inside: b.top >= h.top && b.bottom <= h.bottom, covers };
    });
    want(
      over.inside && over.covers === 0,
      `the next-unread button is not clear in the thread's header: ${JSON.stringify(over)}`,
    );

    const fold = page.locator(".evfold").first();
    const words = await fold.textContent();
    const events = () => page.locator('.evs [data-k^="ev-"]').count();
    const before = await events();
    await fold.click();
    const n = Number.parseInt(words, 10);
    want(
      /^\d+ updates$/.test(words) && (await events()) === before + n,
      `"${words}" opens ${(await events()) - before} entries`,
    );
    await fold.click();
    want((await events()) === before, "the run of updates does not close");

    // A discussion longer than its question, in a card longer than the view.
    const card = await page.evaluate(async () => {
      const card = document.querySelector("#card-q3");
      const inner = [...card.querySelectorAll(".cleft, .cright, .disc")].filter(
        (el) => el.scrollHeight > el.clientHeight + 1,
      ).length;
      const disc = card.querySelector(".disc");
      const entry = disc.lastElementChild;
      for (let i = 0; i < 40; i++) disc.append(entry.cloneNode(true));
      const frame = () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        );
      await frame();
      const flow = document.querySelector("#flow");
      const left = card.querySelector(".cleft .cstick");
      flow.scrollTop +=
        card.getBoundingClientRect().top -
        flow.getBoundingClientRect().top +
        left.offsetHeight;
      await frame();
      const v = flow.getBoundingClientRect();
      const l = left.getBoundingClientRect();
      // How far each box to type in is above the foot of the view, or of the card where that ends above it.
      const gaps = () =>
        [...card.querySelectorAll(".pin")].map((el) =>
          Math.round(
            Math.min(
              v.bottom,
              card.querySelector(".cbody").getBoundingClientRect().bottom,
            ) - el.getBoundingClientRect().bottom,
          ),
        );
      const boxes = gaps();
      const bottom = Math.round(
        l.bottom -
          card.querySelector(".cleft .pin").getBoundingClientRect().top,
      );
      // With the end of the card in view, the shorter column has room between its contents and its box.
      flow.scrollTop += card.getBoundingClientRect().bottom - v.bottom + 40;
      await frame();
      const ends = [
        ...gaps(),
        ...[...card.querySelectorAll(".pin")].map((el) =>
          Math.max(
            0,
            Math.round(
              el.previousElementSibling
                .querySelector(".cstick")
                .getBoundingClientRect().bottom -
                el.getBoundingClientRect().top,
            ),
          ),
        ),
      ];
      return {
        inner,
        taller:
          l.height + left.closest(".cleft").querySelector(".pin").offsetHeight >
          v.height,
        top: Math.round(l.top - v.top),
        bottom,
        boxes,
        ends,
      };
    });
    want(
      card.inner === 0,
      `${card.inner} parts of the card scroll on their own`,
    );
    want(
      Math.abs(card.taller ? card.bottom : card.top) <= 1,
      `the question does not stay in view beside its discussion: ${JSON.stringify(card)}`,
    );

    want(
      card.boxes.length === 2 && card.boxes.every((gap) => Math.abs(gap) <= 1),
      `the note and the message box are not pinned in view: ${JSON.stringify(card.boxes)}`,
    );

    want(
      card.ends.every((gap) => Math.abs(gap) <= 1),
      `at the card's end its boxes are not flush with it, or cover their columns: ${JSON.stringify(card.ends)}`,
    );

    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    phone.setDefaultTimeout(8000);
    await phone.goto(`${base}/s/${SESSION}#/`);
    for (const [view, shows] of [
      ["conv", ".conv"],
      ["tasks", ".runs"],
      ["inbox", ".ph.inbox"],
    ]) {
      await phone.locator(`.vbar [data-v="${view}"]`).click();
      await phone.locator(shows).waitFor();
      const pressed = await phone
        .locator('.vbar [aria-pressed="true"]')
        .getAttribute("data-v");
      want(pressed === view, `the phone's bar marks ${pressed}, not ${view}`);
      const foot = await phone
        .locator(".vbar")
        .evaluate((el) => innerHeight - el.getBoundingClientRect().bottom);
      want(
        foot === 0,
        `the phone's bar ends ${foot}px above the screen's foot`,
      );
    }
    await phone.goto(`${base}/s/${SESSION}#/t/db-choice`);
    await phone.locator("#compose").waitFor();
    want(
      (await phone.locator(".vbar").count()) === 0,
      "the phone's bar shows on a thread's page",
    );
    // Narrow enough that some lines of the history wrap.
    await phone.setViewportSize({ width: 240, height: 844 });
    const lines = await phone.locator(".ev .evb").evaluateAll((els) =>
      els.map((el) => {
        const [bullet, text] = [...el.children].map((c) =>
          c.getBoundingClientRect(),
        );
        return {
          wraps: text.height > 30,
          beside: bullet.top >= text.top && bullet.bottom <= text.bottom,
        };
      }),
    );
    want(
      lines.some((l) => l.wraps) && lines.every((l) => l.beside),
      `a bullet of the history is not beside its line: ${JSON.stringify(lines)}`,
    );
  } catch (error) {
    problems.push(`${name}: ${error.message.split("\n")[0]}`);
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
