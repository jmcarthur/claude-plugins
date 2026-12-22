// Checks the bell and its box, the service worker's notifications, the count in the tab's title and the color
// of a phone's status bar over the page, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/push_check.mjs http://127.0.0.1:7493
//
// Playwright's Chromium has no push service, so the check gives the page and the service worker a
// subscription of its own, at a name that never resolves: the box then says that the push service was not
// reached. It calls the worker's own functions as a push and a press on a notification would, first with
// what the server gives, then with invented notices. It turns notifications off again. It runs in Chromium
// alone, prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const { chromium } = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const A = "a1b2c3d4-e5f6-4000-8000-000000000001";
const problems = [];
const check = (what, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want))
    problems.push(
      `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`,
    );
};

// The whole Chromium, headless: Playwright's smaller headless build refuses every notification.
const browser = await chromium.launch({ channel: "chromium" });
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  await context.grantPermissions(["notifications"], { origin: base });
  const stub = () => {
    let sub = null;
    const made = {
      endpoint: "https://push.invalid/check",
      options: {},
      unsubscribe: async () => {
        sub = null;
        return true;
      },
    };
    PushManager.prototype.getSubscription = async () => sub;
    PushManager.prototype.subscribe = async () => (sub = made);
  };
  await context.addInitScript(stub);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  const bell = page.locator('[data-act="bell"]');
  const box = page.locator("#bellbox");

  await page.goto(`${base}/s/${A}`);
  await page.waitForFunction(() => S.data);
  const waiting = await page.evaluate(() => S.data.waiting);
  check(
    "the title's count",
    (await page.title()).split(" ")[0],
    `(${waiting})`,
  );

  check(
    "the bell at first",
    await bell.getAttribute("aria-label"),
    "Notifications are off in this browser",
  );
  await bell.click();
  await box.locator('[data-v="finished"]').uncheck();
  await box.locator('[data-act="bellon"]').click();
  await box.locator('[data-act="belltest"]').waitFor();
  const state = () =>
    page.evaluate(() =>
      post("/api/push/state", { endpoint: "https://push.invalid/check" }),
    );
  check("the kinds asked for", (await state())?.kinds, ["question"]);
  await box.locator('[data-v="finished"]').check();
  await page.waitForFunction(() => S.bell.kinds.length === 2);
  check("the kinds changed", (await state())?.kinds, ["question", "finished"]);
  await box.locator('[data-act="belltest"]').click();
  await box.getByText("The push service was not reached").waitFor();
  await box.locator('[data-act="bellclose"]').last().click();
  check(
    "the bell once on",
    await bell.getAttribute("aria-label"),
    "Notifications are on in this browser",
  );

  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  const shown = () =>
    worker.evaluate(async () =>
      (await self.registration.getNotifications())
        .map((n) => `${n.title}: ${n.body}`)
        .sort(),
    );
  const clear = () =>
    worker.evaluate(async () => {
      for (const n of await self.registration.getNotifications()) n.close();
    });
  await worker.evaluate(() => {
    PushManager.prototype.getSubscription = async () => ({
      endpoint: "https://push.invalid/check",
    });
    self.realFetch = self.fetch;
  });
  await worker.evaluate(() => onPush());
  check("the test's notification", await shown(), [
    "threads: Notifications work in this browser.",
  ]);
  await clear();
  await worker.evaluate(() => onPush());
  check("a push with nothing left to tell", await shown(), [
    "threads: What this was about is dealt with.",
  ]);
  await clear();

  const given = (notices) =>
    worker.evaluate(async (notices) => {
      self.fetch = async () => {
        if (!notices) throw new TypeError("not reached");
        return new Response(JSON.stringify({ notices }));
      };
      await onPush();
      self.fetch = self.realFetch;
    }, notices);
  await given(null);
  check(
    "a push while the server is out of reach",
    (await shown()).map((x) => x.split(".")[0]),
    ["threads: Something changed in a session"],
  );
  await clear();

  // The page shows A, in front: what happens in A needs no notification, what happens elsewhere does.
  const notice = (session, kind, more = {}) => ({
    kind,
    session,
    title: session === A ? "this one" : "another",
    body: kind,
    tag: `${session}:${kind}`,
    url: `/s/${session}`,
    ...more,
  });
  await page.bringToFront();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await given([notice(A, "finished"), notice("other", "finished")]);
  check("while the page shows the session", await shown(), [
    "another: finished",
  ]);
  await clear();

  // With another page in front, both show; back on A's page, what is old news there goes.
  const other = await context.newPage();
  await other.goto(`${base}/`);
  await other.bringToFront();
  await other.waitForFunction(() => S.list);
  const running = await other.evaluate(() =>
    S.list.reduce((n, s) => n + (s.running ? s.waiting : 0), 0),
  );
  check("the list's count", await other.title(), `(${running}) threads`);
  const open = await page.evaluate(
    () =>
      S.data.book.questions.find((q) => q.status === "open" && q.sent == null)
        .id,
  );
  await given([
    notice(A, "finished"),
    notice(A, "question", { question: open, tag: "open", body: "waits" }),
    notice(A, "question", { question: "q999", tag: "gone", body: "answered" }),
  ]);
  check("while another page is in front", await shown(), [
    "this one: answered",
    "this one: finished",
    "this one: waits",
  ]);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { get: () => false });
    return clearNotices();
  });
  check("once the page shows the session", await shown(), ["this one: waits"]);

  // A press leads to the question, in the window that shows its session.
  const thread = await page.evaluate(
    (id) => S.data.book.questions.find((q) => q.id === id).thread,
    open,
  );
  const hash = `#/t/${thread}/${open}`;
  await worker.evaluate((url) => open(url).catch(() => {}), `/s/${A}${hash}`);
  await page
    .waitForFunction((h) => location.hash === h, hash, { timeout: 5000 })
    .catch(() => problems.push(`a press did not lead to ${hash}`));
  await clear();

  await page.bringToFront();
  await bell.click();
  await box.locator('[data-act="belloff"]').click();
  await page.waitForFunction(() => S.bell === null && !S.bellBox);
  check("the server after Turn off", await state(), null);

  // The status bar over the page takes the color of the header, in the system's theme and in a picked one.
  const bar = () =>
    page.evaluate(() => {
      const meta = $$('meta[name="theme-color"]').find(
        (m) => matchMedia(m.media).matches,
      );
      const n = parseInt(meta.content.slice(1), 16);
      const rgb = `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
      const header = getComputedStyle($(".hdr")).backgroundColor;
      return rgb === header ? "as the header" : `${rgb}, header ${header}`;
    });
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const theme of ["auto", "light", "dark"]) {
      await page.evaluate((t) => setTheme(t), theme);
      check(
        `the status bar, ${theme} on a ${colorScheme} system`,
        await bar(),
        "as the header",
      );
    }
  }

  // An iPhone's browser without the page on its Home Screen says how to add it.
  const iphone = await browser.newContext({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
    viewport: { width: 390, height: 800 },
  });
  await iphone.addInitScript(() => delete window.PushManager);
  const phone = await iphone.newPage();
  await phone.goto(`${base}/`);
  await phone.locator('[data-act="bell"]').click();
  await phone
    .getByText("Add to Home Screen")
    .waitFor({ timeout: 5000 })
    .catch(() => problems.push("an iPhone is not told of the Home Screen"));
} finally {
  await browser.close();
}
if (problems.length) {
  console.log(problems.join("\n"));
  process.exit(1);
}
console.log("ok");
