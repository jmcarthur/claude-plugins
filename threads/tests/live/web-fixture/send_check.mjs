// Checks that the page shows a send from the press on, against the web fixture, and measures what the page
// fetches while a long session works:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 --large &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/send_check.mjs http://127.0.0.1:7493
//
// Each send's POST is held back for HOLD_MS, as a slow server or link would, and the check asserts that the
// Send button says Sending and is inert, that the box is empty, and that the message shows as Sending, all
// within FEEDBACK_MS of the press; that a second press sends nothing; that the message then waits to be
// delivered; and that a send that fails gives the text back. It does this in a thread, in the whole
// conversation and on a phone, and prints what it measured as JSON. SEND_CHECK_BROWSER names a Playwright
// channel such as `chrome`, or a Chromium executable; unset, Playwright's own Chromium runs.
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const { chromium } = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const THREAD = "parser";
const HOLD_MS = 3000;
const FEEDBACK_MS = 300;
const WATCH_MS = 10_000;

const which = process.env.SEND_CHECK_BROWSER;
const browser = await chromium.launch(
  which === undefined
    ? {}
    : which.includes("/")
      ? { executablePath: which }
      : { channel: which },
);
const results = {};
const problems = [];
const check = (ok, what) => {
  if (!ok) problems.push(what);
};

// With SEND_CHECK_SHOTS naming a folder, a screenshot of each state checked goes there.
const shot = (page, name) =>
  process.env.SEND_CHECK_SHOTS
    ? page.screenshot({
        path: `${process.env.SEND_CHECK_SHOTS}/${name.replace(/ /g, "-")}.png`,
      })
    : undefined;

// What the page fetches of the session while it sits still and the session works.
async function watch(page, label) {
  const seen = {
    session: 0,
    sessionBytes: 0,
    transcript: 0,
    transcriptBytes: 0,
  };
  const onDone = async (request) => {
    const url = request.url();
    const sizes = await request.sizes().catch(() => null);
    const bytes = sizes ? sizes.responseBodySize : 0;
    if (url.endsWith(`/api/s/${SESSION}`)) {
      seen.session++;
      seen.sessionBytes += bytes;
    } else if (url.includes(`/api/s/${SESSION}/transcript`)) {
      seen.transcript++;
      seen.transcriptBytes += bytes;
    }
  };
  page.on("requestfinished", onDone);
  await page.waitForTimeout(WATCH_MS);
  page.off("requestfinished", onDone);
  results[`fetched in ${WATCH_MS / 1000} s, ${label}`] = seen;
}

// Holds each message's POST back, counting them; `fail` makes them fail instead.
async function holdPosts(page, { fail = false } = {}) {
  const posts = { n: 0 };
  await page.unroute("**/messages");
  await page.route("**/messages", async (route) => {
    posts.n++;
    await new Promise((r) => setTimeout(r, HOLD_MS));
    if (fail) await route.fulfill({ status: 500, body: "held to fail" });
    else await route.continue();
  });
  return posts;
}

// Types into a box, presses its Send, and checks what shows from the press on.
async function send(page, label, { box, button, row, text }) {
  const posts = await holdPosts(page);
  await page.fill(box, text);
  const start = Date.now();
  await page.click(button);
  const shown = await page
    .waitForFunction(
      ({ box, button, row }) => {
        const b = document.querySelector(button);
        const r = [...document.querySelectorAll(row)].find((x) =>
          x.textContent.includes("Sending…"),
        );
        return (
          b?.getAttribute("aria-disabled") === "true" &&
          b.textContent.includes("Sending") &&
          document.querySelector(box)?.value === "" &&
          !!r
        );
      },
      { box, button, row },
      { timeout: HOLD_MS - 500 },
    )
    .then(() => Date.now() - start)
    .catch(() => null);
  check(shown !== null, `${label}: no Sending state while the POST was held`);
  await shot(page, `${label}-sending`);
  check(
    shown === null || shown <= FEEDBACK_MS,
    `${label}: Sending showed after ${shown} ms`,
  );
  // A second press while it sends does nothing.
  await page.click(button, { force: true });
  await page.waitForTimeout(HOLD_MS + 500);
  check(posts.n === 1, `${label}: ${posts.n} POSTs for one message`);
  const waiting = await page
    .locator(row, { hasText: "Waiting to be delivered" })
    .count();
  check(waiting > 0, `${label}: the message does not wait to be delivered`);
  await shot(page, `${label}-waiting`);
  results[`${label}: press to Sending, ms`] = shown;
}

// A send that fails gives its text back.
async function failing(page, label, { box, button }) {
  await holdPosts(page, { fail: true });
  await page.fill(box, "this one fails");
  await page.click(button);
  await page.waitForTimeout(HOLD_MS + 500);
  check(
    (await page.inputValue(box)) === "this one fails",
    `${label}: a failed send did not give the text back`,
  );
  check(
    (await page.locator("#toast").textContent()).includes("Could not send"),
    `${label}: a failed send said nothing`,
  );
}

const desktop = await browser.newPage({
  viewport: { width: 1280, height: 800 },
});
await desktop.goto(`${base}/s/${SESSION}#/t/${THREAD}`);
await desktop.waitForSelector("#compose");
await watch(desktop, "thread view");
await send(desktop, "thread", {
  box: "#compose",
  button: '[data-act="send"]',
  row: ".msg.pending",
  text: "Check the totals once more, please.",
});
await failing(desktop, "thread", {
  box: "#compose",
  button: '[data-act="send"]',
});
await desktop.goto(`${base}/s/${SESSION}#/conv`);
await desktop.waitForSelector("#compose-conv");
// The conversation's first load pages through every row; what is measured is the page keeping up after it.
await desktop.waitForSelector(".crow.you", { timeout: 60_000 });
await desktop.waitForTimeout(3000);
await watch(desktop, "whole conversation");
await send(desktop, "conversation", {
  box: "#compose-conv",
  button: '[data-act="sendconv"]',
  row: ".crow.pending",
  text: "And the conversation view shows it too?",
});
await shot(desktop, "conversation-waiting");

const phone = await browser.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});
await phone.goto(`${base}/s/${SESSION}#/t/${THREAD}`);
await phone.waitForSelector("#compose");
await send(phone, "phone thread", {
  box: "#compose",
  button: '[data-act="send"]',
  row: ".pm.pending",
  text: "From the phone.",
});

await browser.close();
console.log(JSON.stringify({ results, problems }, null, 2));
process.exit(problems.length ? 1 : 0);
