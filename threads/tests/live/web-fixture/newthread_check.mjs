// Checks the New thread button against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/newthread_check.mjs http://127.0.0.1:7493
//
// At desktop width, New thread sits in the foot of the inbox, apart from the search box, and opens a box for
// the thread's first message, with the box focused. Escape and Cancel close it, and drop its files. A file
// picked with the box's attach button or pasted into it shows as a chip. Enter sends what it holds, with a
// link to each file below the words, as a message marked newThread, closes the box and shows a placeholder thread: a row in the list and a
// pane with the message, waiting for Claude. A placeholder whose message Claude filed under a thread (the
// fixture's outbox id 77, in flaky-ci) shows that thread instead. At phone width, the inbox's foot has
// the button too, and it opens the same box. The list has no row for main. NEWTHREAD_CHECK_BROWSERS
// lists the Playwright browsers to run, `chromium` by default. It sends one message per browser to the
// fixture, so run it against a fixture no other check reads the conversation of afterwards. It prints what
// failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.NEWTHREAD_CHECK_BROWSERS ?? "chromium")
  .split(",")
  .filter(Boolean);
const problems = [];

// A one-pixel PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC",
  "base64",
);

const box = (page) => page.locator('[role="dialog"][aria-label="New thread"]');

async function opens(page, where) {
  await page.locator('[data-act="newthread"]').first().click();
  try {
    await box(page).waitFor({ timeout: 5000 });
  } catch {
    problems.push(`${where}: New thread opened no box`);
    return false;
  }
  await page
    .waitForFunction(() => document.activeElement?.id === "newtext", null, {
      timeout: 5000,
    })
    .catch(() => problems.push(`${where}: the box is not focused`));
  return true;
}

async function pick(page, where, file) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    box(page).locator('[data-act="attach"]').click(),
  ]);
  await chooser.setFiles(file);
  await box(page)
    .locator(".file:not(.up)", { hasText: file.name })
    .waitFor({ timeout: 5000 })
    .catch(() => problems.push(`${where}: ${file.name} never uploaded`));
}

async function closes(page, where) {
  await box(page)
    .waitFor({ state: "detached", timeout: 5000 })
    .catch(() => problems.push(`${where}: the box stayed open`));
}

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const desk = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await desk.goto(`${base}/s/${SESSION}#/t/parser`);
    await desk.waitForSelector(".list .row");
    if (await desk.locator('[data-k="row-main"]').count())
      problems.push(`${name}: the list has a row for main`);
    if (!(await desk.locator('.list .lfoot [data-act="newthread"]').count()))
      problems.push(`${name}: New thread is not in the inbox's foot`);
    if (await desk.locator('header.hdr [data-act="newthread"]').count())
      problems.push(`${name}: New thread is in the header`);
    if (await desk.locator('.search [data-act="newthread"]').count())
      problems.push(`${name}: New thread is in the search row`);

    // Escape and Cancel close the box and send nothing.
    const posts = [];
    desk.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/messages"))
        posts.push(r.postDataJSON());
    });
    if (await opens(desk, `${name}: desktop`)) {
      await desk.keyboard.type("Never sent");
      await pick(desk, `${name}: Escape`, {
        name: "dropped.png",
        mimeType: "image/png",
        buffer: PNG,
      });
      await desk.keyboard.press("Escape");
      await closes(desk, `${name}: Escape`);
    }
    if (await opens(desk, `${name}: desktop`)) {
      if (await box(desk).locator(".file").count())
        problems.push(`${name}: the files stayed after Escape`);
      await box(desk).locator('[data-act="newcancel"]').first().click();
      await closes(desk, `${name}: Cancel`);
    }

    // Enter sends it, marked as starting a thread.
    const text = `Sort the photos by date (${name})`;
    if (await opens(desk, `${name}: desktop`)) {
      await desk.locator("#newtext").fill("");
      await desk.keyboard.type(text);
      await pick(desk, `${name}: desktop`, {
        name: "photos.png",
        mimeType: "image/png",
        buffer: PNG,
      });
      await desk.locator("#newtext").evaluate((ta) => {
        const dt = new DataTransfer();
        dt.items.add(new File(["a list"], "dates.txt", { type: "text/plain" }));
        ta.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: dt,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await box(desk)
        .locator(".file:not(.up)", { hasText: "dates.txt" })
        .waitFor({ timeout: 5000 })
        .catch(() => problems.push(`${name}: the pasted file never uploaded`));
      await desk.locator("#newtext").focus();
      await desk.keyboard.press("Enter");
      await closes(desk, `${name}: after sending`);
      await desk
        .waitForFunction(() => /^#\/new\/\d+$/.test(location.hash), null, {
          timeout: 5000,
        })
        .catch(() =>
          problems.push(`${name}: sending did not show the placeholder thread`),
        );
      await desk
        .locator(".pane .msg.mine", { hasText: text })
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() =>
          problems.push(`${name}: the placeholder's pane lacks the message`),
        );
      if (
        !(await desk
          .locator('.list .row[data-k^="newrow-"]', { hasText: text })
          .count())
      )
        problems.push(`${name}: the list has no placeholder row`);
      const sent = posts.filter((p) => p?.newThread === true);
      const want = new RegExp(
        `^${text.replace(/[()]/g, "\\$&")}\n\n!\\[photos\\.png\\]\\(shared:uploads/[^)]+\\)\n\\[dates\\.txt\\]\\(shared:uploads/[^)]+\\)$`,
      );
      if (sent.length !== 1 || !want.test(sent[0].text))
        problems.push(
          `${name}: the page posted ${JSON.stringify(posts)}, not one message marked newThread`,
        );
    }
    // A placeholder whose message Claude filed shows the thread it is in.
    await desk.goto(`${base}/s/${SESSION}#/new/77`);
    await desk
      .waitForFunction(() => location.hash === "#/t/flaky-ci", null, {
        timeout: 5000,
      })
      .catch(() =>
        problems.push(`${name}: a filed placeholder did not show its thread`),
      );
    await desk.close();

    // At phone width.
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await phone.goto(`${base}/s/${SESSION}#/`);
    await phone.waitForSelector(".ph.inbox");
    if (await opens(phone, `${name}: phone`)) {
      await box(phone).locator('[data-act="newcancel"]').first().click();
      await closes(phone, `${name}: phone Cancel`);
    }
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
