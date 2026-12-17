// Checks that notes typed on a question card keep their line breaks, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/notes_check.mjs http://127.0.0.1:7493
//
// In the first browser, it picks an option of the db-choice thread's q3, writes a note of two lines on
// another option and a note of three lines (one empty) on the question, and sends the answer. The message
// it posts must carry each note's later lines on lines of their own, indented by two spaces, and the
// card must show the option's note on two lines. Then, in each browser, the answer waiting in the thread
// and in q3's own discussion must show each note's lines as lines. It fills the two boxes with no wait
// between them, so a draft that takes a frame to see the first note loses it. NOTES_CHECK_BROWSERS lists the
// Playwright browsers to run, `chromium,firefox` by default. It sends one message to the fixture, so run
// it against a fixture no other check sends to afterwards. It prints what failed and exits 1, or prints
// "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const THREAD = "db-choice";
const QUESTION = "q3";
const browsers = (process.env.NOTES_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];
const OPTION_NOTE = "one writer\nis enough";
const NOTE = "by Friday\n\nnot later";
// The answer's lines as the message carries them: the picked option, the other option's note beside it.
const WANT = [
  "Postgres (by Friday",
  "  ",
  "  not later); not picked: SQLite [note: one writer",
  "  is enough]",
];

async function send(page, name) {
  await page.goto(`${base}/s/${SESSION}#/t/${THREAD}`);
  const pick = page
    .locator(`[data-act="pick"][data-q="${QUESTION}"][data-i="0"]`)
    .first();
  await pick.waitFor({ timeout: 10000 });
  await pick.click();
  await page
    .locator(`[data-act="onote"][data-q="${QUESTION}"][data-i="1"]`)
    .first()
    .click();
  const onote = page.locator(`[data-bind="onote:${QUESTION}:1"]`).first();
  await onote.waitFor();
  // Both boxes and the send with no wait between them, as fast as Playwright types: each note joins
  // the draft as its input event runs, not at the next frame.
  await onote.fill(OPTION_NOTE);
  await page.locator(`#note-${QUESTION}`).fill(NOTE);
  const posted = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/messages"),
  );
  await page.locator('[data-act="send"]').first().click();
  const body = (await posted).postDataJSON();
  const lines = body.text.split("\n");
  // The answer's line, after its "q3 (v3): ", and the lines under it.
  const head = new RegExp(
    `^(?:\\[\\[[^\\]]+\\]\\] )?${QUESTION}(?: \\(v\\d+\\))?: `,
  );
  const at = lines.findIndex((l) => head.test(l));
  const got =
    at < 0
      ? []
      : [lines[at].replace(head, ""), ...lines.slice(at + 1, at + WANT.length)];
  if (JSON.stringify(got) !== JSON.stringify(WANT))
    problems.push(
      `${name}: the message sent ${JSON.stringify(body.text)}, not lines ${JSON.stringify(WANT)}`,
    );
  const sent = body.answered?.find((a) => a.id === QUESTION);
  if (sent?.note !== NOTE || sent?.notes?.SQLite !== OPTION_NOTE)
    problems.push(
      `${name}: the answer records the notes ${JSON.stringify({ note: sent?.note, notes: sent?.notes })}`,
    );
  const shown = page.locator(".onsent").first();
  try {
    await shown.waitFor({ timeout: 5000 });
    const text = await shown.innerText();
    if (!text.includes("one writer\nis enough"))
      problems.push(
        `${name}: the card shows the option's note as ${JSON.stringify(text)}`,
      );
  } catch {
    problems.push(`${name}: the card shows no sent note on the option`);
  }
}

// The waiting answer's lines on the page at the address: a line for each line of the notes.
async function shows(page, name, where) {
  await page.goto(`${base}/s/${SESSION}#/${where}`);
  const ans = page.locator(".ans", { hasText: "is enough" }).first();
  try {
    await ans.waitFor({ timeout: 10000 });
  } catch {
    problems.push(`${name} ${where}: the waiting answer is not drawn`);
    return;
  }
  const text = await ans.innerText();
  for (const line of [
    "Postgres (by Friday",
    "not later); not picked",
    "is enough]",
  ])
    if (!text.split("\n").some((l) => l.trim().startsWith(line)))
      problems.push(
        `${name} ${where}: the waiting answer has no line starting ${JSON.stringify(line)}: ${JSON.stringify(text)}`,
      );
}

for (const [i, name] of browsers.entries()) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    if (i === 0) await send(page, name);
    await shows(page, name, `t/${THREAD}`);
    await shows(page, name, `t/${THREAD}/${QUESTION}`);
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
