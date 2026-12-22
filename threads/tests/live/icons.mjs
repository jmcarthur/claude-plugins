// Draws the web page's PNG icons from icon.svg and badge.svg in threads/web/icons, after a change to either:
//
//   NODE_PATH=<folder holding playwright> node threads/tests/live/icons.mjs
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// Through require, which reads NODE_PATH, so Playwright can be installed anywhere.
const { chromium } = createRequire(import.meta.url)("playwright");

const here = fileURLToPath(new URL("../../web/icons/", import.meta.url));
const browser = await chromium.launch();
for (const [svg, name, size] of [
  ["icon", "180", 180],
  ["icon", "192", 192],
  ["icon", "512", 512],
  ["badge", "badge", 96],
]) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
  });
  await page.setContent(
    `<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>${readFileSync(`${here}${svg}.svg`, "utf8")}`,
  );
  await page.screenshot({
    path: `${here}${name}.png`,
    omitBackground: true,
  });
}
await browser.close();
