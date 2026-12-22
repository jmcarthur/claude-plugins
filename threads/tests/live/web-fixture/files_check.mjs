// Checks that paths on disk a reply names open in the file browser, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/files_check.mjs http://127.0.0.1:7493
//
// A reply of the fixture's parser thread names `bench-logs/run.log:3`, `bench-logs/` and
// `bench-logs/missing.txt`. The fixture granted the folder, outside the session's folder, as the hooks
// grant a folder Claude names, and gave the reply a files entry for each of the first two, as the hooks
// do for a path that is there. On a desk and on a phone: the first two draw as links and the third as
// plain code. The log's link opens the browser on the log's text with line 3 marked; the folders above
// the granted one show as words, not links. The folder's link lists its files: run.log opens, while its
// subfolder old/ and its .env are listed but not links. The server refuses the subfolder and the .env
// when asked directly. FILES_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by
// default. It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.FILES_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];

for (const name of browsers)
  for (const [where, viewport] of [
    ["desk", { width: 1280, height: 900 }],
    ["phone", { width: 390, height: 800 }],
  ]) {
    const browser = await playwright[name].launch();
    const at = `${name} ${where}`;
    try {
      const page = await browser.newPage({ viewport });
      await page.goto(`${base}/s/${SESSION}/#/t/parser`);
      const log = page.locator(
        'a.shlink:has(code:text-is("bench-logs/run.log:3"))',
      );
      await log.first().waitFor();
      const drawn = await page.evaluate(() => {
        const codes = [...document.querySelectorAll("code")];
        const of = (t) => codes.find((c) => c.textContent === t);
        return {
          dir: of("bench-logs/")?.closest("a.shlink")?.dataset.path ?? null,
          missing: of("bench-logs/missing.txt")
            ? !!of("bench-logs/missing.txt").closest("a")
            : null,
          logPath:
            of("bench-logs/run.log:3")?.closest("a.shlink")?.dataset.path ??
            null,
        };
      });
      if (!drawn.dir?.endsWith("/disk/bench-logs"))
        problems.push(`${at}: the folder links to ${drawn.dir}`);
      if (drawn.missing !== false)
        problems.push(
          `${at}: the path that is not there draws ${drawn.missing === null ? "nowhere" : "as a link"}`,
        );
      await log.first().click();
      const pop = page.locator("#sharedpop .shpop");
      await pop.locator(".shcode tr.hit").waitFor({ timeout: 5000 });
      const opened = await pop.evaluate((el) => ({
        hit: el.querySelector(".shcode tr.hit")?.textContent,
        here: el.querySelector(".crumbs .here")?.textContent,
        links: [...el.querySelectorAll(".crumbs button")].map(
          (b) => b.textContent,
        ),
        words: [...el.querySelectorAll(".crumbs .up")].map(
          (b) => b.textContent,
        ),
      }));
      if (opened.hit !== "3run 3: 1111 rows/s")
        problems.push(`${at}: the marked line reads ${opened.hit}`);
      if (
        JSON.stringify(opened.links) !==
        JSON.stringify(["bench-logs", "run.log"])
      )
        problems.push(`${at}: the path's links are ${opened.links.join(", ")}`);
      if (!opened.words.includes("disk"))
        problems.push(
          `${at}: the folders above the granted one are ${opened.words.join(", ")}`,
        );
      await pop.locator('.crumbs button:text-is("bench-logs")').click();
      await pop.locator(".shlist").waitFor({ timeout: 5000 });
      const listed = await pop.evaluate((el) =>
        [...el.querySelectorAll(".shlist td.n")].map((td) => [
          td.textContent.replace(/^[▸·]/, ""),
          !!td.querySelector("button"),
        ]),
      );
      const want = [
        ["old/", false],
        [".env", false],
        ["run.log", true],
      ];
      if (JSON.stringify(listed) !== JSON.stringify(want))
        problems.push(`${at}: the folder lists ${JSON.stringify(listed)}`);
      const refused = await page.evaluate(
        async ([session, dir]) =>
          Promise.all(
            [`${dir}/old/first.log`, `${dir}/.env`, `${dir}/../../claude`].map(
              (p) =>
                fetch(
                  `/api/s/${session}/local${p.split("/").map(encodeURIComponent).join("/")}`,
                ).then((r) => r.status),
            ),
          ),
        [SESSION, drawn.dir],
      );
      if (refused.some((s) => s !== 403))
        problems.push(
          `${at}: the server answers ${refused.join(", ")} for paths it must refuse`,
        );
    } catch (error) {
      problems.push(`${at}: ${error.message.split("\n")[0]}`);
    } finally {
      await browser.close();
    }
  }

if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("ok");
