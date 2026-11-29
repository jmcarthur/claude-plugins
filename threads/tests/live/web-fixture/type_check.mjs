// Checks that the page's text boxes take what is typed into them, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/type_check.mjs http://127.0.0.1:7493
//
// In each message box, on a desktop and on a phone, Shift-Enter between two words leaves a new line, and
// Enter at the start of the text keeps the new line there. In a question's note, with an option picked, a
// note typed past many lines keeps the caret's line inside the column that scrolls it after every key.
// TYPE_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default; Firefox needs
// `npx playwright install firefox` once. It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const THREAD = "db-choice";
const QUESTION = "q3";
const browsers = (process.env.TYPE_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

// Shift-Enter between two words, then Enter at the start of the text: the box holds both new lines.
async function newLines(page, where, box) {
  const el = page.locator(box);
  await el.click();
  await el.fill("");
  await el.pressSequentially("first");
  await el.press("Shift+Enter");
  await el.pressSequentially("second");
  await el.press(
    process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home",
  );
  await el.press("Shift+Enter");
  // Let a drawing pass, which may hand the box its text again.
  await page.waitForTimeout(300);
  const value = await el.inputValue();
  if (value !== "\nfirst\nsecond")
    problems.push(
      `${where}: ${box} holds ${JSON.stringify(value)}, not "\\nfirst\\nsecond"`,
    );
  await el.fill("");
  await page.waitForTimeout(100);
}

// Whether the caret's line, the box's bottom while typing at the end, is inside every scroller that holds
// the box.
const caretShown = (page, box) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const r = el.getBoundingClientRect();
    const line = parseFloat(getComputedStyle(el).lineHeight) || 18;
    const bottom = Math.min(r.bottom, r.top + el.scrollHeight - el.scrollTop);
    for (let a = el.parentElement; a; a = a.parentElement) {
      if (a.scrollHeight <= a.clientHeight) continue;
      const s =
        a === document.documentElement
          ? { top: 0, bottom: innerHeight }
          : a.getBoundingClientRect();
      if (bottom - line < s.top - 1 || bottom > s.bottom + 1) return false;
    }
    return bottom <= innerHeight + 1;
  }, box);

async function longNote(page, where) {
  await page
    .locator(`[data-act="pick"][data-q="${QUESTION}"][data-i="0"]`)
    .click();
  const box = `#note-${QUESTION}`;
  await page.locator(box).click();
  const words = "a note that runs on past the width of its box ".repeat(14);
  let hidden = 0;
  let keys = 0;
  for (const ch of words) {
    await page.keyboard.type(ch);
    keys++;
    if (!(await caretShown(page, box))) hidden++;
  }
  await page.waitForTimeout(300);
  if (!(await caretShown(page, box)))
    problems.push(
      `${where}: the caret is out of view after typing a long note`,
    );
  // A key at a line's wrap may leave the new line out of view until the next key; more is the bounce.
  if (hidden > keys / 40)
    problems.push(
      `${where}: the caret was out of view after ${hidden} of ${keys} keys in a long note`,
    );
}

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const desktop = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await desktop.goto(`${base}/s/${SESSION}#/t/${THREAD}`);
    await desktop.locator(`#note-${QUESTION}`).waitFor();
    await newLines(desktop, `${name} desktop`, `#note-${QUESTION}`);
    await newLines(desktop, `${name} desktop`, `#chat-${QUESTION}`);
    await newLines(desktop, `${name} desktop`, "#compose");
    await longNote(desktop, `${name} desktop`);
    await desktop.goto(`${base}/s/${SESSION}#/conv`);
    await desktop.locator("#compose-conv").waitFor();
    await newLines(desktop, `${name} desktop`, "#compose-conv");
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: name !== "firefox",
      hasTouch: true,
    });
    await phone.goto(`${base}/s/${SESSION}#/t/${THREAD}`);
    await phone.locator("#compose").waitFor();
    await newLines(phone, `${name} phone`, "#compose");
    await phone.goto(`${base}/s/${SESSION}#/t/${THREAD}/${QUESTION}`);
    await phone.locator(`#note-${QUESTION}-p`).waitFor();
    await newLines(phone, `${name} phone`, `#note-${QUESTION}-p`);
    await phone.locator('[data-act="tab"][data-v="d"]').click();
    await phone.locator(`#chat-${QUESTION}-p`).waitFor();
    await newLines(phone, `${name} phone`, `#chat-${QUESTION}-p`);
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
