// Checks that live updates never take a question card's boxes from the person typing in them, against the
// web fixture in its live mode:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --live --port 7494 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/live_check.mjs http://127.0.0.1:7494
//
// In --live, the db-choice thread loses its oldest reply, from before q3, and gains a new one every
// LIVE_SECONDS, as a thread at its history bound does. On a desktop, the check types key by key
// into q3's discussion box, its answer note and an option's note while those updates arrive, and fails
// when a box loses the focus, a key is lost, the card moves on screen, or no update arrived meanwhile.
// LIVE_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It prints what
// failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7494";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const QUESTION = "q3";
const TEXT = "one worker for now";
const KEY_MS = 150;
const browsers = (process.env.LIVE_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

// The newest live update the page shows: the fixture numbers them.
const latest = (page) =>
  page.evaluate(() =>
    Math.max(
      0,
      ...[...document.body.textContent.matchAll(/Live update (\d+)/g)].map(
        (m) => Number(m[1]),
      ),
    ),
  );
const cardTop = (page) =>
  page
    .locator(`#card-${QUESTION}`)
    .evaluate((el) => el.getBoundingClientRect().top);

async function typeThrough(page, where, box) {
  const el = page.locator(box).first();
  await el.scrollIntoViewIfNeeded();
  await el.click();
  await el.fill("");
  await page.waitForTimeout(300);
  const top = await cardTop(page);
  const first = await latest(page);
  for (const ch of TEXT) {
    await page.keyboard.type(ch);
    await page.waitForTimeout(KEY_MS);
    if (!(await el.evaluate((e) => e === document.activeElement))) {
      const moved = (await cardTop(page)) - top;
      problems.push(
        `${where}: ${box} lost the focus after ${JSON.stringify(ch)}; the card moved ${moved.toFixed(0)} px`,
      );
      return;
    }
  }
  const value = await el.inputValue();
  if (value !== TEXT)
    problems.push(
      `${where}: ${box} holds ${JSON.stringify(value)}, not ${JSON.stringify(TEXT)}`,
    );
  const moved = (await cardTop(page)) - top;
  if (Math.abs(moved) > 2)
    problems.push(`${where}: the card moved ${moved.toFixed(0)} px`);
  const updates = (await latest(page)) - first;
  if (updates < 2)
    problems.push(
      `${where}: only ${updates} live updates arrived while typing in ${box}`,
    );
  await el.fill("");
  await page.waitForTimeout(300);
}

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/db-choice`);
    await page.locator(`#chat-${QUESTION}`).waitFor();
    await typeThrough(page, `${name}`, `#chat-${QUESTION}`);
    await typeThrough(page, `${name}`, `#note-${QUESTION}`);
    await page
      .locator(`[data-act="onote"][data-q="${QUESTION}"][data-i="1"]`)
      .first()
      .click();
    await typeThrough(page, `${name}`, `[data-bind="onote:${QUESTION}:1"]`);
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
