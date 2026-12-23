// Checks the graph of the threads and what they wait on, against the web fixture:
//
//   python3 -I threads/tests/live/web-fixture/serve.py --port 7493 &
//   NODE_PATH=<folder holding playwright> node threads/tests/live/web-fixture/dag_check.mjs http://127.0.0.1:7493
//
// At desktop and phone widths, in light and dark themes, it opens the graph from the button at the inbox's foot.
// It shows the open threads only: arrows from announce to publish, q4 and the running task, from
// mirror and docs-links (active, but still waiting) to that task, from rollout to the session infra-oncall and the scheduled job, from
// changelog-page to announce (a chain of three with publish), and from docs-banner to publish and q4,
// so that publish and q4 each have two arrows in; none goes to the task that ended. The open threads
// with no arrow sit apart, below. The graph is as wide as the window, or as Mermaid drew it if that is
// narrower, but never under 60% of Mermaid's width (80% at phone width); at desktop width the graph with closed threads is
// wider than the window, so it shrinks. The unlinked threads are drawn at the graph's scale. On a
// desk, a pointer resting on announce, and the focus on publish, pick out that node's arrows and the
// nodes at their other ends and dim the rest, until the pointer or the focus leaves; on a touch
// screen, a first tap on announce picks it out and a second opens it. Closed threads turned on, with
// the slider at 1 day, staging-db (closed a little over two hours ago) shows, with dashed arrows to
// db-choice, q3 and the task its last Blocked on event names, which the book no longer lists; logo
// (closed a day ago and more) does not. At 1 hour staging-db goes, at 3 days logo comes. Opened again,
// the graph shows open threads only and the slider is back at 1 day. A press on a thread's node (a
// second tap on a touch screen), or Enter on it, closes the graph and opens the thread. Then, at
// desktop width with the focus on publish, the page loads the session again by its own path
// (loadSession) with the fixture's answer changed so that mirror closes and parser waits on
// publish: parser, from the unlinked threads, and each other node drawn elsewhere keep their keys
// and slide there by a translate over several frames, with none left at the end; mirror fades out
// and is gone at the end; the arrow from announce to publish runs through other courses and ends
// on its own; publish keeps the focus and stays picked out; and a redraw of the page during a motion
// changes nothing of what it shows. With reduced motion, nothing slides or
// fades. DAG_CHECK_BROWSERS lists the Playwright browsers to run, `chromium,firefox` by default. It prints what failed and exits 1, or prints "ok".
import { createRequire } from "node:module";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const playwright = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:7493";
const SESSION = "a1b2c3d4-e5f6-4000-8000-000000000001";
const browsers = (process.env.DAG_CHECK_BROWSERS ?? "chromium,firefox")
  .split(",")
  .filter(Boolean);
const problems = [];
const LAYOUTS = [
  {
    name: "desk",
    viewport: { width: 1280, height: 900 },
    theme: "light",
    least: 0.6,
  },
  {
    name: "phone",
    viewport: { width: 390, height: 800 },
    theme: "dark",
    touch: true,
    least: 0.8,
  },
];

// Each part's node labels, one line each; its arrows as drawn: how many, how many dashed, and each
// as the labels of the nodes it joins; and its width as shown, as Mermaid drew it, and of the room
// it has.
const look = () => {
  // A node's label, its lines joined by spaces: its line breaks hold no text.
  const label = (g) =>
    [...g.querySelectorAll(".nodeLabel p, .nodeLabel")]
      .slice(-1)
      .flatMap((p) => [...p.childNodes])
      .map((n) => (n.nodeName === "BR" ? " " : n.textContent))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
  const part = (which) => {
    const svg = document.querySelector(`.dagpop .dag-${which} svg`);
    if (!svg) return null;
    const nodes = [...svg.querySelectorAll("g.node")];
    // A node by the id the page gave it in Mermaid's text (n3), which Mermaid's element id holds.
    const node = (id) =>
      nodes.find((g) => g.id.split("-flowchart-")[1]?.startsWith(`${id}-`));
    return {
      nodes: nodes.map(label),
      arrows: svg.querySelectorAll("path.flowchart-link").length,
      edges: [...svg.querySelectorAll("path.flowchart-link")].map((e) =>
        /^L_([nl]\d+)_([nl]\d+)_\d+$/
          .exec(e.dataset.id ?? "")
          ?.slice(1)
          .map((id) => label(node(id))),
      ),
      width: svg.getBoundingClientRect().width,
      drawnAt: svg.viewBox.baseVal.width,
      room: svg.parentElement.clientWidth,
      dashed: svg.querySelectorAll(
        "path.flowchart-link.edge-pattern-dotted, path.flowchart-link.edge-pattern-dashed",
      ).length,
    };
  };
  return { graph: part("graph"), lone: part("lone") };
};
const drawn = (page) => page.evaluate(look);
// Waits until the graph's drawing names `has` and not `lacks`, and returns what that same look at it
// read: a later one could meet the page at another moment of its motion.
async function until(where, page, has, lacks = []) {
  const args = JSON.stringify([has, lacks]);
  try {
    const seen = await page.waitForFunction(
      `(([has, lacks]) => {
        const text = document.querySelector(".dagpop .dag-graph")?.textContent;
        return (
          text !== undefined &&
          has.every((x) => text.includes(x)) &&
          lacks.every((x) => !text.includes(x)) &&
          (${look})()
        );
      })(${args})`,
      undefined,
      { timeout: 10000 },
    );
    return await seen.jsonValue();
  } catch (e) {
    problems.push(
      `${where}: the graph did not come to name [${has}] and not [${lacks}]: ${e.message.split("\n")[0]}`,
    );
    return drawn(page);
  }
}

// The graph shrinks to its room, down to `least` of the width Mermaid drew it at (60% on a desk, 80%
// on a phone); the unlinked threads take its scale, so that both show text at one size.
function fits(where, what, d, least) {
  const g = d.graph;
  least *= g.drawnAt;
  const want = Math.max(least, Math.min(g.drawnAt, g.room));
  if (Math.abs(g.width - want) > 2)
    problems.push(
      `${where}: with ${what}, the graph is ${Math.round(g.width)} pixels wide, not ${Math.round(want)} (drawn at ${Math.round(g.drawnAt)}, room for ${g.room})`,
    );
  const scale = g.width / g.drawnAt;
  const lone = d.lone && d.lone.width / d.lone.drawnAt;
  if (lone !== undefined && Math.abs(lone - scale) > 0.01)
    problems.push(
      `${where}: with ${what}, the unlinked threads are drawn at ${lone.toFixed(2)} of their size, the graph at ${scale.toFixed(2)}`,
    );
}
// What the graph picks out: whether anything is, the labels of the nodes it keeps, how many arrows it
// keeps, and whether every other node and arrow is dimmed.
const picked = (page) =>
  page.evaluate(() => {
    const wrap = document.querySelector(".dagpop .dag-graph");
    const all = [...wrap.querySelectorAll("g.node, path.flowchart-link")];
    const on = all.filter((x) => x.classList.contains("on"));
    return {
      hl: wrap.classList.contains("hl"),
      nodes: on
        .filter((x) => x.matches("g.node"))
        .map((g) => g.textContent.replace(/\s+/g, " ").trim()),
      arrows: on.filter((x) => x.matches("path")).length,
      dimmed: all
        .filter((x) => !x.classList.contains("on"))
        .every((x) => Number(getComputedStyle(x).opacity) < 0.5),
      lit: on.every((x) => Number(getComputedStyle(x).opacity) === 1),
    };
  });
// Checks that the graph picks out `want` nodes, each named by words of its label, and `arrows` arrows.
function pickedOut(where, how, x, want, arrows) {
  const missing = want.filter((w) => !x.nodes.some((n) => n.includes(w)));
  if (
    !x.hl ||
    missing.length ||
    x.nodes.length !== want.length ||
    x.arrows !== arrows ||
    !x.dimmed ||
    !x.lit
  )
    problems.push(
      `${where}: ${how} picks out ${JSON.stringify(x)}, not ${want.join(", ")} and ${arrows} arrows with the rest dimmed`,
    );
}

for (const name of browsers) {
  const browser = await playwright[name].launch();
  try {
    for (const layout of LAYOUTS) {
      const where = `${name} ${layout.name} ${layout.theme}`;
      const page = await browser.newPage({
        viewport: layout.viewport,
        colorScheme: layout.theme,
        hasTouch: !!layout.touch,
      });
      await page.goto(`${base}/s/${SESSION}`);
      await page.locator('[data-act="dag"]').click();
      await page.locator(".dagpop .dag-graph svg").waitFor();
      await page.locator(".dagpop .dag-lone svg").waitFor();
      // Open threads only.
      let d = await until(where, page, ["announce", "rollout"]);
      const graph = d.graph?.nodes.join(" | ") ?? "";
      for (const want of [
        "announce",
        "publish",
        "mirror",
        "rollout",
        "Question q4",
        "Watch the registry mirror until it has v2.4",
        "Claude session infra-oncall",
        "Scheduled job Check the canary error rate",
      ])
        if (!graph.includes(want))
          problems.push(`${where}: the graph lacks ${want}: ${graph}`);
      for (const not of ["Build the docs", "staging-db", "closed"])
        if (graph.includes(not))
          problems.push(`${where}: the graph shows ${not}: ${graph}`);
      if (d.graph?.arrows !== 10 || d.graph?.dashed !== 0)
        problems.push(
          `${where}: the graph has ${d.graph?.arrows} arrows, ${d.graph?.dashed} dashed, not 10 and none`,
        );
      // Arrows that share their ends: publish and q4 each have two in, and a chain of three.
      const from = (to) =>
        (d.graph?.edges ?? [])
          .filter((e) => e?.[1]?.includes(to))
          .map((e) => e[0].split(" ")[0])
          .sort()
          .join(",");
      for (const [to, want] of [
        ["publish", "announce,docs-banner"],
        ["Question q4", "announce,docs-banner"],
        ["announce", "changelog-page"],
        ["Watch the registry", "announce,docs-links,mirror"],
      ])
        if (from(to) !== want)
          problems.push(
            `${where}: the arrows into ${to} come from ${from(to)}, not ${want}`,
          );
      fits(where, "open threads", d, layout.least);
      const lone = d.lone?.nodes.join(" | ") ?? "";
      for (const want of ["parser", "flaky-ci", "dev-server", "db-choice"])
        if (!lone.includes(want))
          problems.push(`${where}: the unlinked threads lack ${want}: ${lone}`);
      if (await page.locator('.dagpop [data-bind="dagage"]').count())
        problems.push(`${where}: the slider shows with closed threads off`);
      // Picking out a node: announce has an arrow in and three out.
      const announce = page.locator(".dagpop .dag-graph g.node", {
        hasText: "Announce v2.4",
      });
      const ANNOUNCED = [
        "announce",
        "changelog-page",
        "publish",
        "Question q4",
        "Watch the registry mirror",
      ];
      if (!layout.touch) {
        await announce.hover();
        await page.waitForTimeout(300);
        pickedOut(
          where,
          "a pointer on announce",
          await picked(page),
          ANNOUNCED,
          4,
        );
        await page.locator(".dagpop .daglegend").hover();
        await page.waitForTimeout(300);
        if ((await picked(page)).hl)
          problems.push(
            `${where}: announce stays picked out after the pointer left`,
          );
        const publish = page.locator(".dagpop .dag-graph g.node", {
          hasText: "Publish v2.4 to npm",
        });
        // Tab from the toggle to publish: focus that a press gives a node is left to the press.
        await page.locator('.dagpop [data-act="dagclosed"]').focus();
        for (let i = 0; i < 30; i++) {
          await page.keyboard.press("Tab");
          if (await publish.evaluate((g) => g === document.activeElement))
            break;
        }
        await page.waitForTimeout(300);
        pickedOut(
          where,
          "the focus on publish",
          await picked(page),
          ["publish", "announce", "docs-banner"],
          2,
        );
        await publish.evaluate((g) => g.blur());
        await page.waitForTimeout(300);
        if ((await picked(page)).hl)
          problems.push(
            `${where}: publish stays picked out after the focus left`,
          );
      }
      // The graph fits the window's width, or scrolls inside it: the page never scrolls sideways.
      const wide = await page.evaluate(() => {
        const pop = document.querySelector(".dagpop").getBoundingClientRect();
        return pop.right > innerWidth + 1 || pop.left < -1;
      });
      if (wide)
        problems.push(`${where}: the graph's window is wider than the page`);

      // Closed threads, from the last day: staging-db with its dashed arrows; logo is older.
      await page.locator('.dagpop [data-act="dagclosed"]').click();
      const slider = page.locator('.dagpop [data-bind="dagage"]');
      await slider.waitFor();
      if ((await slider.inputValue()) !== "2")
        problems.push(
          `${where}: the slider starts at ${await slider.inputValue()}, not 1 day`,
        );
      if (!(await page.locator(".dagage").textContent()).includes("1 day"))
        problems.push(`${where}: the slider's label does not say 1 day`);
      // The unlinked threads are drawn after the graph: until then, their last drawing stays.
      await page.waitForFunction(() =>
        document
          .querySelector(".dagpop .dag-lone")
          ?.textContent.includes("thumbnails"),
      );
      d = await until(where, page, ["staging-db"]);
      const closed = d.graph?.nodes.join(" | ") ?? "";
      for (const want of [
        "staging-db · closed",
        "db-choice",
        "Question q3",
        "Background work Copy the nightly dump to staging",
      ])
        if (!closed.includes(want))
          problems.push(
            `${where}: with closed threads, the graph lacks ${want}: ${closed}`,
          );
      fits(where, "closed threads", d, layout.least);
      if (layout.name === "desk" && !(d.graph?.drawnAt > d.graph?.room))
        problems.push(
          `${where}: with closed threads, the graph is no wider than the window, so its shrinking goes unchecked`,
        );
      if (d.graph?.dashed !== 3)
        problems.push(
          `${where}: staging-db has ${d.graph?.dashed} dashed arrows, not 3`,
        );
      if (!(d.lone?.nodes.join(" | ") ?? "").includes("thumbnails · closed"))
        problems.push(`${where}: the unlinked threads lack thumbnails`);
      if ([...d.graph.nodes, ...d.lone.nodes].some((x) => x.includes("logo")))
        problems.push(`${where}: logo shows, though it closed over a day ago`);
      // Within the last hour: staging-db goes. Within 3 days: logo comes.
      await slider.fill("0");
      d = await until(where, page, [], ["staging-db"]);
      if (d.graph?.nodes.some((x) => x.includes("staging-db")))
        problems.push(`${where}: staging-db still shows at 1 hour`);
      await slider.fill("3");
      await page.waitForFunction(() =>
        document
          .querySelector(".dagpop .dag-lone")
          ?.textContent.includes("logo"),
      );
      if (!(await page.locator(".dagage").textContent()).includes("3 days"))
        problems.push(`${where}: the slider's label does not say 3 days`);

      // Closed and opened again: open threads only, and the slider back at its start.
      await page.keyboard.press("Escape");
      await page.locator(".dagpop").waitFor({ state: "detached" });
      await page.locator('[data-act="dag"]').click();
      await page.locator(".dagpop .dag-graph svg").waitFor();
      if (
        (await page
          .locator('.dagpop [data-act="dagclosed"]')
          .getAttribute("aria-pressed")) !== "false"
      )
        problems.push(
          `${where}: closed threads are still on when the graph opens again`,
        );
      await page.locator('.dagpop [data-act="dagclosed"]').click();
      if ((await slider.inputValue()) !== "2")
        problems.push(
          `${where}: the slider is at ${await slider.inputValue()} when the graph opens again`,
        );
      await page.locator('.dagpop [data-act="dagclosed"]').click();
      await until(where, page, ["announce"], ["staging-db"]);

      // A press on a thread's node opens the thread and closes the graph. A first tap only picks it
      // out.
      if (layout.touch) {
        await announce.tap();
        await page.waitForTimeout(300);
        if (!(await page.locator(".dagpop").count()))
          problems.push(`${where}: a first tap on announce closes the graph`);
        else
          pickedOut(
            where,
            "a first tap on announce",
            await picked(page),
            ANNOUNCED,
            4,
          );
        await announce.tap();
      } else await announce.click();
      await page.locator(".dagpop").waitFor({ state: "detached" });
      await page.waitForFunction(() => location.hash === "#/t/announce");
      await page.waitForTimeout(300);
      if (!(await page.locator("h1", { hasText: "Announce v2.4" }).isVisible()))
        problems.push(
          `${where}: the announce thread does not show after its node's press`,
        );
      // Back returns to where the graph was opened from, not into the graph.
      await page.goBack();
      await page.waitForTimeout(300);
      if (await page.locator(".dagpop").count())
        problems.push(
          `${where}: Back after a node's press opens the graph again`,
        );

      // Enter on a focused node opens it too.
      await page.locator('[data-act="dag"]').click();
      await page.locator(".dagpop .dag-lone svg").waitFor();
      await page
        .locator(".dagpop .dag-lone g.node", { hasText: "dev-server" })
        .focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => location.hash === "#/t/dev-server");
      if (await page.locator(".dagpop").count())
        problems.push(`${where}: Enter on a node leaves the graph open`);
      await page.close();
    }
    // A change to the book while the graph is open, at desk width: the page loads the session
    // again by its own path (loadSession), with the fixture's answer changed so that mirror closes
    // and parser waits on publish.
    for (const still of [false, true]) {
      const where = `${name} ${still ? "reduced motion" : "motion"}`;
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
        reducedMotion: still ? "reduce" : "no-preference",
      });
      await page.goto(`${base}/s/${SESSION}`);
      await page.locator('[data-act="dag"]').click();
      await page.locator(".dagpop .dag-lone svg").waitFor();
      await until(where, page, ["announce", "rollout"]);
      await page.waitForTimeout(300);
      // The focus on publish, by Tab, so that it picks publish out.
      const publish = page.locator(".dagpop .dag-graph g.node", {
        hasText: "Publish v2.4 to npm",
      });
      await page.locator('.dagpop [data-act="dagclosed"]').focus();
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press("Tab");
        if (await publish.evaluate((g) => g === document.activeElement)) break;
      }
      await page.route(`**/api/s/${SESSION}`, async (route) => {
        const response = await route.fetch();
        const d = await response.json();
        d.book.threads.find((t) => t.id === "mirror").status = "closed";
        d.book.threads.find((t) => t.id === "parser").blockedBy = ["publish"];
        await route.fulfill({ response, json: d });
      });
      // At each frame from the change until 700 ms after the graph is drawn again: the keys of the
      // nodes that a translate moves, how many copies of left-out nodes and arrows fade, and the
      // course of the arrow from announce to publish.
      const seen = await page.evaluate(
        () =>
          new Promise((done) => {
            const graph = () =>
              document.querySelector(".dagpop .dag-graph svg");
            // Each node's key and the middle of its box on the screen.
            const places = () =>
              Object.fromEntries(
                [...document.querySelectorAll(".dagpop g.node[data-key]")].map(
                  (g) => {
                    const r = g.getBoundingClientRect();
                    return [
                      g.dataset.key,
                      [r.x + r.width / 2, r.y + r.height / 2],
                    ];
                  },
                ),
              );
            const arrow = (svg) => {
              const keys = new Map(
                [...svg.querySelectorAll("g.node[data-key]")].map((g) => [
                  /-flowchart-([nl]\d+)-\d+$/.exec(g.id)?.[1],
                  g.dataset.key,
                ]),
              );
              return [...svg.querySelectorAll("path.flowchart-link")]
                .find((p) => {
                  const ends = /^L_(\w+)_(\w+)_\d+$/.exec(p.dataset.id ?? "");
                  return (
                    ends &&
                    keys.get(ends[1]) === "t:announce" &&
                    keys.get(ends[2]) === "t:publish"
                  );
                })
                ?.getAttribute("d");
            };
            const old = graph();
            const before = places();
            const picked =
              document.querySelector(".dagpop g.node.me")?.dataset.key;
            const frames = [];
            const t0 = performance.now();
            let drawnAt;
            loadSession();
            const tick = () => {
              const svg = graph();
              const now = performance.now();
              if (svg !== old) {
                drawnAt ??= now;
                frames.push({
                  moving: [
                    ...document.querySelectorAll(".dagpop g.node[data-key]"),
                  ]
                    .filter((g) => getComputedStyle(g).translate !== "none")
                    .map((g) => g.dataset.key),
                  gone: document.querySelectorAll(".dagpop .daggone").length,
                  d: arrow(svg),
                });
              }
              if (
                drawnAt === undefined ? now - t0 > 10000 : now - drawnAt > 700
              )
                return done({
                  drawn: drawnAt !== undefined,
                  frames,
                  before,
                  after: places(),
                  picked,
                  still:
                    document.querySelector(".dagpop g.node.me")?.dataset.key,
                  focus: document.activeElement?.dataset?.key,
                  d: svg === old ? undefined : arrow(svg),
                });
              requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          }),
      );
      if (!seen.drawn) {
        problems.push(
          `${where}: the graph is not drawn again after the change`,
        );
        await page.close();
        continue;
      }
      const last = seen.frames.at(-1);
      const keys = Object.keys(seen.after);
      if (keys.includes("t:mirror") || last.gone)
        problems.push(
          `${where}: after the change, mirror or ${last.gone} faded copies still show: ${keys.join(", ")}`,
        );
      if (!keys.includes("t:parser") || !seen.after["t:publish"])
        problems.push(
          `${where}: after the change, the graph lacks parser or publish`,
        );
      if (seen.focus !== "t:publish")
        problems.push(
          `${where}: the focus is on ${seen.focus} after the change, not publish`,
        );
      if (seen.picked !== seen.still)
        problems.push(
          `${where}: ${seen.picked} was picked out before the change, ${seen.still} after`,
        );
      // The nodes in both drawings that are drawn elsewhere after the change.
      const moved = keys.filter(
        (k) =>
          seen.before[k] &&
          Math.hypot(
            seen.after[k][0] - seen.before[k][0],
            seen.after[k][1] - seen.before[k][1],
          ) > 5,
      );
      // A motion over several frames, not a jump: the nodes moved by a translate in at least FRAMES
      // frames, which the motion's 350 ms holds about 20 of.
      const FRAMES = 5;
      const count = (pick) => seen.frames.filter(pick).length;
      const slid = new Set(
        seen.frames
          .flatMap((f) => f.moving)
          .filter((k) => count((f) => f.moving.includes(k)) >= FRAMES),
      );
      if (still) {
        if (
          seen.frames.some((f) => f.moving.length) ||
          seen.frames.some((f) => f.gone)
        )
          problems.push(
            `${where}: with reduced motion, ${[...new Set(seen.frames.flatMap((f) => f.moving))].join(", ")} slide and ${Math.max(...seen.frames.map((f) => f.gone))} copies fade`,
          );
      } else {
        if (!moved.includes("t:parser") || !slid.has("t:parser"))
          problems.push(
            `${where}: parser, from the unlinked threads into the graph, does not slide: moved ${moved.join(", ")}, slid ${[...slid].join(", ")}`,
          );
        const unmoved = moved.filter((k) => !slid.has(k));
        if (unmoved.length)
          problems.push(`${where}: ${unmoved.join(", ")} move without sliding`);
        if (last.moving.length)
          problems.push(
            `${where}: ${last.moving.join(", ")} still have a translate at the end`,
          );
        if (count((f) => f.gone) < FRAMES)
          problems.push(`${where}: nothing fades out where mirror was`);
        // The arrow from announce to publish runs through other courses on the way to its own.
        if (
          !seen.d ||
          seen.d !== last.d ||
          count((f) => f.d && f.d !== seen.d) < FRAMES
        )
          problems.push(
            `${where}: the arrow from announce to publish does not change course over frames, or ends off its own path`,
          );
        // A redraw of the page during a motion leaves what moves and what fades as the motion set it.
        const closed = page.locator('.dagpop [data-act="dagclosed"]');
        await closed.click();
        await until(where, page, ["staging-db"]);
        await page.waitForTimeout(500);
        const redrawn = await page.evaluate(async () => {
          const now = () =>
            JSON.stringify({
              fading: [...document.querySelectorAll(".dagpop .daggone")].map(
                (g) => g.style.opacity,
              ),
              slides: [
                ...document.querySelectorAll(".dagpop g.node[data-key]"),
              ].map((g) => g.style.translate),
              courses: [
                ...document.querySelectorAll(".dagpop path.flowchart-link"),
              ].map((x) => x.getAttribute("d")),
            });
          const frame = () =>
            new Promise((done) => requestAnimationFrame(done));
          document.querySelector('.dagpop [data-act="dagclosed"]').click();
          const until = performance.now() + 5000;
          const out = { looks: 0, changed: 0 };
          while (performance.now() < until) {
            await frame();
            if (!document.querySelector(".dagpop .daggone")) {
              if (out.looks) break;
              continue;
            }
            const before = now();
            render();
            out.looks++;
            if (now() !== before) out.changed++;
          }
          return out;
        });
        if (redrawn.looks < 3 || redrawn.changed)
          problems.push(
            `${where}: ${redrawn.changed} of ${redrawn.looks} redraws during a motion change what it shows`,
          );
      }
      await page.close();
    }
  } catch (error) {
    problems.push(`${name}: ${error.message.split("\n")[0]}`);
  } finally {
    await browser.close();
  }
}

if (problems.length > 0) {
  console.log(problems.join("\n"));
  process.exit(1);
}
console.log("ok");
