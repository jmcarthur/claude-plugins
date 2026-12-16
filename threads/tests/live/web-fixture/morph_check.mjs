// Checks the page's morph, which merges each redraw into the live tree, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/morph_check.mjs http://127.0.0.1:7493
//
// In a scratch element of the page, it morphs lists of unkeyed nodes around a keyed node whose input holds
// the focus: unkeyed nodes before it dropped, added, and changed, and after it the same. In each case the
// keyed node must never be moved (no insertBefore of it), and its input, drawn with its text as the page
// draws a box with what was typed, must stay the same element and keep the focus and the text.
// MORPH_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It prints
// what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.MORPH_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

// Each case: the unkeyed nodes before and after the keyed one, as they were and as they are drawn now.
const CASES = [
  {
    name: "the oldest before it goes, one comes after",
    was: [["a", "b", "c"], ["d"]],
    now: [
      ["b", "c"],
      ["d", "e"],
    ],
  },
  { name: "all before it go", was: [["a", "b"], ["c"]], now: [[], ["c"]] },
  {
    name: "more come before it",
    was: [["a"], ["b"]],
    now: [["x", "y", "a"], ["b"]],
  },
  {
    name: "those before it change text",
    was: [["a", "b"], ["c"]],
    now: [["p", "q"], ["c"]],
  },
  {
    name: "those after it go",
    was: [["a"], ["b", "c", "d"]],
    now: [["a"], []],
  },
  {
    name: "a span replaces a div before it",
    was: [["a", "b"], []],
    now: [["<span>a</span>", "b"], []],
  },
];

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    await page.goto(`${base}/s/${SESSION}#/t/db-choice`);
    await page.locator("#chat-q3").waitFor();
    const failed = await page.evaluate((cases) => {
      const out = [];
      const html = ([before, after]) =>
        [
          ...before.map((t) => (t.startsWith("<") ? t : `<div>${t}</div>`)),
          '<div data-k="card"><input id="morph-box" value="typed"></div>',
          ...after.map((t) => `<div>${t}</div>`),
        ].join("");
      const insert = Node.prototype.insertBefore;
      for (const c of cases) {
        const from = document.createElement("div");
        document.body.append(from);
        from.innerHTML = html(c.was);
        const box = from.querySelector("#morph-box");
        box.value = "typed";
        box.focus();
        const to = document.createElement("div");
        to.innerHTML = html(c.now);
        const card = from.querySelector('[data-k="card"]');
        let moved = false;
        Node.prototype.insertBefore = function (n, ref) {
          if (n === card) moved = true;
          return insert.call(this, n, ref);
        };
        try {
          morphChildren(from, to);
        } finally {
          Node.prototype.insertBefore = insert;
        }
        const texts = [...from.childNodes].map((n) =>
          n.nodeType === 1 && n.getAttribute("data-k")
            ? "[card]"
            : n.textContent,
        );
        const want = [
          ...c.now[0].map((t) => t.replace(/<[^>]*>/g, "")),
          "[card]",
          ...c.now[1],
        ];
        if (moved) out.push(`${c.name}: the keyed node was moved`);
        if (document.activeElement !== box)
          out.push(`${c.name}: the input lost the focus`);
        if (from.querySelector("#morph-box") !== box || box.value !== "typed")
          out.push(`${c.name}: the input was replaced or lost its text`);
        if (JSON.stringify(texts) !== JSON.stringify(want))
          out.push(
            `${c.name}: drew ${JSON.stringify(texts)}, not ${JSON.stringify(want)}`,
          );
        from.remove();
      }
      return out;
    }, CASES);
    for (const f of failed) problems.push(`${name}: ${f}`);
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
