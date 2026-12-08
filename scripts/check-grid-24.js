#!/usr/bin/env node
/**
 * check:grid-24 — prüft das 24er-Raster und die festen Zeilenhöhen.
 *  1. Statisch: jede --leading-*-Stufe ist ein Vielfaches von 8 px und heisst wie ihr Wert.
 *  2. Gerendert: vier verschachtelte .grid-24, Spaltenabstand 24/16/8/4 px,
 *     Kinder mit --grid-col/--grid-span sitzen auf Spaltenkanten ihres Rasters.
 */
const fs = require("fs");
const path = require("path");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("url");
const root = path.join(__dirname, "..");
const fails = [];

const tokens = fs.readFileSync(path.join(root, "tokens/tokens.css"), "utf8");
const leading = [...tokens.matchAll(/--leading-(\d+):\s*([\d.]+)rem/g)];
assert.ok(leading.length >= 5, "Mindestens fünf --leading-Stufen erwartet");
for (const [, name, rem] of leading) {
  const px = parseFloat(rem) * 16;
  if (px % 8) fails.push(`--leading-${name}: ${px}px ist kein Vielfaches von 8`);
  if (px !== +name) fails.push(`--leading-${name}: Wert ${px}px passt nicht zum Namen`);
}

(async () => {
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || await require("puppeteer").executablePath(), args: ["--no-sandbox"] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    await page.goto(pathToFileURL(path.join(root, "index.html")).href);
    const res = await page.evaluate(() => {
      const host = document.createElement("div");
      host.style.cssText = "position:absolute;inset-inline-start:0;inset-block-start:0;inline-size:1200px";
      // Ebene 1..4, in jeder Ebene ein Kind ab Spalte 3 über 12 Spalten, das die nächste Ebene trägt.
      let parent = host; const levels = [];
      for (let i = 0; i < 4; i++) {
        const g = document.createElement("div"); g.className = "grid-24";
        const kid = document.createElement("div"); kid.style.cssText = "--grid-col:3;--grid-span:12;block-size:8px";
        const full = document.createElement("div"); full.style.blockSize = "8px";
        g.append(kid, full); parent.append(g); levels.push({ g, kid, full }); parent = kid;
      }
      document.body.append(host);
      const out = levels.map(({ g, kid, full }) => {
        const cs = getComputedStyle(g), gr = g.getBoundingClientRect(), k = kid.getBoundingClientRect();
        const gap = parseFloat(cs.columnGap), col = (gr.width - 23 * gap) / 24;
        return {
          gap, cols: cs.gridTemplateColumns.split(" ").length,
          start: k.left - gr.left, wantStart: 2 * (col + gap),
          width: k.width, wantWidth: 12 * col + 11 * gap,
          full: full.getBoundingClientRect().width, gw: gr.width,
        };
      });
      // Ein Raster, das selbst Kind eines Rasters ist, behält seine Lage aus dem style-Wert.
      const outer = document.createElement("div"); outer.className = "grid-24";
      const inner = document.createElement("div"); inner.className = "grid-24"; inner.style.cssText = "--grid-col:13;--grid-span:12";
      inner.append(document.createElement("div")); outer.append(inner); host.append(outer);
      const o = outer.getBoundingClientRect(), n = inner.getBoundingClientRect();
      const selbst = { start: n.left - o.left, width: n.width, half: (o.width + 24) / 2 };
      host.remove(); return { levels: out, selbst };
    });
    const sb = res.selbst;
    if (Math.abs(sb.start - sb.half) > 0.5 || Math.abs(sb.width - (sb.half - 24)) > 0.5) fails.push(`Raster als Kind: beginnt bei ${sb.start.toFixed(1)}px, ${sb.width.toFixed(1)}px breit; erwartet ${sb.half.toFixed(1)}px und ${(sb.half - 24).toFixed(1)}px`);
    const want = [24, 16, 8, 4];
    res.levels.forEach((r, i) => {
      const lv = `Ebene ${i + 1}`;
      if (r.cols !== 24) fails.push(`${lv}: ${r.cols} statt 24 Spalten`);
      if (r.gap !== want[i]) fails.push(`${lv}: Spaltenabstand ${r.gap}px statt ${want[i]}px`);
      if (Math.abs(r.start - r.wantStart) > 0.5) fails.push(`${lv}: --grid-col:3 beginnt bei ${r.start.toFixed(1)}px statt ${r.wantStart.toFixed(1)}px`);
      if (Math.abs(r.width - r.wantWidth) > 0.5) fails.push(`${lv}: --grid-span:12 ist ${r.width.toFixed(1)}px statt ${r.wantWidth.toFixed(1)}px`);
      if (Math.abs(r.full - r.gw) > 0.5) fails.push(`${lv}: Kind ohne Angaben ist ${r.full.toFixed(1)}px statt ${r.gw.toFixed(1)}px breit`);
    });
  } finally { await browser.close(); }
  if (fails.length) { console.error("check:grid-24 FEHLER\n  " + fails.join("\n  ")); process.exit(1); }
  console.log(`check:grid-24 OK – ${leading.length} Zeilenhöhen auf 8 px, 4 Ebenen 24/16/8/4 px`);
})().catch((e) => { console.error(e); process.exit(1); });
