// Checks that each message box shows its whole focus ring, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/focus_check.mjs http://127.0.0.1:7493
//
// At desktop width it focuses the thread's message box, the whole conversation's and a question
// discussion's, and looks at the pixels across the middle of each edge, from a few pixels outside the
// box to a few inside: the ring's color must show on all four sides, not covered by what sits next to
// the box. FOCUS_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default.
// It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const BOXES = [
  ["#/t/parser", "#compose"],
  ["#/conv", "#compose-conv"],
  ["#/t/db-choice", "#chat-q3"],
];
const REACH = 5;
const browsers = (process.env.FOCUS_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

// The pixels of a PNG as RGBA, read by drawing it on a canvas in a blank page.
async function pixels(page, png) {
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    return {
      w: img.width,
      data: Array.from(g.getImageData(0, 0, img.width, img.height).data),
    };
  }, png.toString("base64"));
}

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    const blank = await browser.newPage();
    for (const [route, box] of BOXES) {
      const where = `${name} ${route} ${box}`;
      await page.goto(`${base}/s/${SESSION}${route}`);
      const el = page.locator(box);
      await el.waitFor();
      await el.scrollIntoViewIfNeeded();
      await el.click();
      const ring = await el.evaluate((e) => {
        const c = document.createElement("canvas").getContext("2d");
        c.fillStyle = getComputedStyle(e).outlineColor;
        c.fillRect(0, 0, 1, 1);
        return Array.from(c.getImageData(0, 0, 1, 1).data.slice(0, 3));
      });
      const r = await el.boundingBox();
      const clip = {
        x: r.x - REACH,
        y: r.y - REACH,
        width: r.width + 2 * REACH,
        height: r.height + 2 * REACH,
      };
      const { w, data } = await pixels(blank, await page.screenshot({ clip }));
      const isRing = (x, y) => {
        const i = (Math.round(y) * w + Math.round(x)) * 4;
        return ring.every((v, k) => Math.abs(data[i + k] - v) <= 8);
      };
      const mx = clip.width / 2;
      const my = clip.height / 2;
      const across = (from, to, at) => {
        for (let t = from; t <= to; t++) if (at(t)) return true;
        return false;
      };
      const edges = {
        top: across(0, 2 * REACH, (y) => isRing(mx, y)),
        bottom: across(clip.height - 1 - 2 * REACH, clip.height - 1, (y) =>
          isRing(mx, y),
        ),
        left: across(0, 2 * REACH, (x) => isRing(x, my)),
        right: across(clip.width - 1 - 2 * REACH, clip.width - 1, (x) =>
          isRing(x, my),
        ),
      };
      const missing = Object.keys(edges).filter((k) => !edges[k]);
      if (missing.length)
        problems.push(
          `${where}: no focus ring on its ${missing.join(", ")} edge`,
        );
    }
  } catch (e) {
    problems.push(`${name}: ${e}`);
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  console.log(problems.join("\n"));
  process.exit(1);
}
console.log("ok");
