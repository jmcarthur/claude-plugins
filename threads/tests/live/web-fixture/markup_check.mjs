// Checks that a paragraph draws its markup on every line, not only its first, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/markup_check.mjs http://127.0.0.1:7493
//
// The fixture's last reply in the parser thread holds, on the second line of one paragraph, a shared
// image, a link to a shared file and a question's id; each must draw as an image that loads, a link and
// a chip. A root cause analysis's id draws as a link to its page. A bare URL draws as a link to itself, without the punctuation after it or a ) it did not
// open; a URL in code, in a markdown link or in a button's flat text draws no link of its own. A markdown
// link's address, shared or not, may hold balanced parentheses.
// MARKUP_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It
// prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.MARKUP_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/parser`);
    const para = page
      .locator("p", { hasText: "for the notes beside it" })
      .first();
    await para.waitFor();
    const img = para.locator("img");
    if (!(await img.count()))
      problems.push(`${name}: no image on the second line`);
    else {
      await img.first().scrollIntoViewIfNeeded();
      await page.waitForFunction(
        (el) => el.complete,
        await img.first().elementHandle(),
        { timeout: 5000 },
      );
      if (!(await img.first().evaluate((el) => el.naturalWidth > 0)))
        problems.push(`${name}: the image on the second line did not load`);
    }
    if (!(await para.locator("a.shlink").count()))
      problems.push(`${name}: no link on the second line`);
    if (!(await para.locator("button.qc").count()))
      problems.push(`${name}: no question chip on the second line`);
    // Each text, and the links it draws: [href, text] of each.
    const links = [
      [
        "See https://example.com/a_b.",
        [["https://example.com/a_b", "https://example.com/a_b"]],
      ],
      [
        "(docs at https://example.com/x)",
        [["https://example.com/x", "https://example.com/x"]],
      ],
      [
        "https://en.example.org/wiki/Foo_(bar), then",
        [
          [
            "https://en.example.org/wiki/Foo_(bar)",
            "https://en.example.org/wiki/Foo_(bar)",
          ],
        ],
      ],
      [
        "<https://example.com/?q=1&r=2>",
        [["https://example.com/?q=1&r=2", "https://example.com/?q=1&r=2"]],
      ],
      [
        "[the docs](https://example.com/d)",
        [["https://example.com/d", "the docs"]],
      ],
      // A link's address may hold balanced parentheses, as in CommonMark.
      [
        "[a wiki page](https://en.example.org/wiki/Foo_(bar)), then",
        [["https://en.example.org/wiki/Foo_(bar)", "a wiki page"]],
      ],
      [
        "[the dark take](shared:clips/take%201%20(dark).mp4).",
        [["clips/take 1 (dark).mp4", "the dark take"]],
      ],
      ["`https://example.com/code`", []],
      ["ftp://example.com and javascript:alert(1)", []],
      // A root cause analysis's id, bare or in code, opens its page under /rootcause/; one inside a word
      // or a URL does not.
      [
        "See rc-20260301-0a0b0c, then `rc-20260302-0d0e0f`.",
        [
          ["/rootcause/a/rc-20260301-0a0b0c", "rc-20260301-0a0b0c"],
          ["/rootcause/a/rc-20260302-0d0e0f", "rc-20260302-0d0e0f"],
        ],
      ],
      ["xrc-20260301-0a0b0c and rc-20260301-0a0b0c9", []],
    ];
    for (const [text, want] of links) {
      const got = await page.evaluate((t) => {
        const d = document.createElement("div");
        d.innerHTML = inline(t);
        // A shared link's own address is its data-path.
        return [...d.querySelectorAll("a")].map((a) => [
          a.dataset.path ?? a.getAttribute("href"),
          a.textContent,
        ]);
      }, text);
      if (JSON.stringify(got) !== JSON.stringify(want))
        problems.push(
          `${name}: ${JSON.stringify(text)} draws links ${JSON.stringify(got)}, not ${JSON.stringify(want)}`,
        );
    }
    if (
      await page.evaluate(() =>
        /<a /.test(inlineFlat("see https://example.com")),
      )
    )
      problems.push(`${name}: flat text draws a link`);
  } finally {
    await browser.close();
  }
}

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
