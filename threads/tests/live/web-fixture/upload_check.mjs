// Checks that files attach to messages, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/upload_check.mjs http://127.0.0.1:7493
//
// A file picked with the thread box's attach button uploads and shows as a chip; Send queues the words with
// an image link to it below them, and the queued message draws the image. A file pasted into a question's
// discussion box attaches to that box and leaves the focus in it; one dropped on the whole conversation goes
// to its box, and × takes it off. UPLOAD_CHECK_BROWSERS lists the Playwright browsers to run, `chromium` by
// default. It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.UPLOAD_CHECK_BROWSERS ?? "chromium")
  .split(",")
  .filter(Boolean);
const problems = [];

// A one-pixel PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC",
  "base64",
);

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/parser`);
    await page.locator("#compose").waitFor();
    await page.fill("#compose", "The plot");
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click('.compose [data-act="attach"]'),
    ]);
    await chooser.setFiles({
      name: "Run plot (2).png",
      mimeType: "image/png",
      buffer: PNG,
    });
    await page
      .locator(".compose .file:not(.up)")
      .waitFor({ timeout: 5000 })
      .catch(() => problems.push(`${name}: the picked file never uploaded`));
    await page.click('[data-act="send"]');
    // The server's answer puts the message in the queue, however long it takes on a busy computer.
    await page
      .waitForFunction(() => S.data.outbox.length > 0, null, { timeout: 10000 })
      .catch(() => {});
    const sent = await page.evaluate(() => S.data.outbox.map((m) => m.text));
    const want =
      "[[parser]] The plot\n\n![Run plot (2).png](shared:uploads/Run-plot-2.png)";
    if (!sent.includes(want))
      problems.push(
        `${name}: queued ${JSON.stringify(sent)}, not ${JSON.stringify(want)}`,
      );
    const img = page.locator(".msg.mine.pending img.inimg").last();
    await img.scrollIntoViewIfNeeded().catch(() => {});
    if (
      !(await img
        .evaluate(
          (el) =>
            new Promise((ok) =>
              el.complete
                ? ok(el.naturalWidth > 0)
                : ((el.onload = () => ok(true)),
                  (el.onerror = () => ok(false))),
            ),
        )
        .catch(() => false))
    )
      problems.push(`${name}: the queued message does not draw the image`);
    if (await page.locator(".compose .file").count())
      problems.push(`${name}: the chips stayed after Send`);

    const chat = page.locator(".card .chat textarea").first();
    await chat.click();
    await chat.evaluate((ta) => {
      const dt = new DataTransfer();
      dt.items.add(new File(["a log"], "pasted.log", { type: "text/plain" }));
      ta.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await page.waitForTimeout(600);
    if ((await page.locator(".card .chat .file").count()) !== 1)
      problems.push(
        `${name}: a pasted file did not attach to the discussion box`,
      );
    if (!(await chat.evaluate((el) => el === document.activeElement)))
      problems.push(
        `${name}: the discussion box lost the focus when a file attached`,
      );

    await page.goto(`${base}/s/${SESSION}#/conv`);
    await page.locator("#compose-conv").waitFor();
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["x"], "dropped.txt"));
      const at = document.querySelector("#flow");
      for (const type of ["dragover", "drop"])
        at.dispatchEvent(
          new DragEvent(type, {
            dataTransfer: dt,
            bubbles: true,
            cancelable: true,
          }),
        );
    });
    await page.waitForTimeout(600);
    if ((await page.locator(".compose .file").count()) !== 1)
      problems.push(
        `${name}: a file dropped on the conversation did not attach to its box`,
      );
    await page.click('.compose [data-act="unattach"]');
    if (await page.locator(".compose .file").count())
      problems.push(`${name}: × left the file on the message`);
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
