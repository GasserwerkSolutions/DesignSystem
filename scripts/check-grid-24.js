#!/usr/bin/env node
/**
 * check:grid-24 — prüft das 24er-Raster und die festen Zeilenhöhen.
 *  1. Statisch: jede --leading-*-Stufe ist ein Vielfaches von 8 px und heisst wie ihr Wert.
 *  2. Gerendert: vier verschachtelte .grid-24, Spaltenabstand 24/16/8/4 px
 *     (höchstens 2 % der Rasterbreite), Kinder mit --grid-col/--grid-span sitzen
 *     auf Spaltenkanten; Kinder eines selbst platzierten Rasters erben dessen Lage
 *     nicht; ein schmales Raster (320 px) hält volle Kinder in seiner Breite.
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
      host.style.cssText = "position:absolute;inset-inline-start:0;inset-block-start:0;inline-size:4000px";
      // Ebene 1..4, in jeder Ebene ein Kind ab Spalte 3 über 12 Spalten, das die nächste Ebene trägt.
      let parent = host; const levels = [];
      for (let i = 0; i < 4; i++) {
        const g = document.createElement("div"); g.className = "grid-24";
        const kid = document.createElement("div"); kid.style.cssText = "--grid-col:3;--grid-span:12;block-size:8px";
        const full = document.createElement("div"); full.style.blockSize = "8px";
        g.append(kid, full); parent.append(g); levels.push({ g, kid, full }); parent = kid;
      }
      document.body.append(host);
      // Abstand und Spaltenbreite aus der Geometrie messen: getComputedStyle liefert
      // für column-gap je nach Engine den Ausdruck min(…, 2%) statt Pixeln.
      const measure = (g) => {
        const a = document.createElement("div"), b = document.createElement("div");
        a.style.cssText = "--grid-col:1;--grid-span:1;block-size:1px"; b.style.cssText = "--grid-col:2;--grid-span:1;block-size:1px";
        g.append(a, b);
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        a.remove(); b.remove();
        return { gap: rb.left - ra.right, col: ra.width };
      };
      const out = levels.map(({ g, kid, full }) => {
        const cs = getComputedStyle(g), gr = g.getBoundingClientRect(), k = kid.getBoundingClientRect();
        const { gap, col } = measure(g);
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
      const innerKid = document.createElement("div"); innerKid.style.blockSize = "8px";
      inner.append(innerKid); outer.append(inner); host.append(outer);
      const o = outer.getBoundingClientRect(), n = inner.getBoundingClientRect(), ik = innerKid.getBoundingClientRect();
      const selbst = { start: n.left - o.left, width: n.width, half: (o.width + 24) / 2, kidStart: ik.left - n.left, kidWidth: ik.width };
      // Schmales Raster: 320 px, volles Kind und Kind über 12 Spalten bleiben innerhalb.
      const narrow = document.createElement("div"); narrow.className = "grid-24"; narrow.style.inlineSize = "320px";
      const nf = document.createElement("div"), nh = document.createElement("div"); nh.style.cssText = "--grid-col:13;--grid-span:12";
      narrow.append(nf, nh); document.body.append(narrow);
      const nr = narrow.getBoundingClientRect();
      const schmal = { full: nf.getBoundingClientRect().width, end: nh.getBoundingClientRect().right - nr.left, w: nr.width, gap: measure(narrow).gap };
      narrow.remove();
      host.remove(); return { levels: out, selbst, schmal };
    });
    // Jede Zahl muss endlich sein, sonst bestünde eine NaN-Prüfung still.
    const nums = [...res.levels.flatMap(Object.values), ...Object.values(res.selbst), ...Object.values(res.schmal)];
    if (!nums.every((v) => typeof v !== "number" || Number.isFinite(v))) fails.push("Messwerte enthalten NaN oder Unendlich");
    const sb = res.selbst;
    if (Math.abs(sb.start - sb.half) > 0.5 || Math.abs(sb.width - (sb.half - 24)) > 0.5) fails.push(`Raster als Kind: beginnt bei ${sb.start.toFixed(1)}px, ${sb.width.toFixed(1)}px breit; erwartet ${sb.half.toFixed(1)}px und ${(sb.half - 24).toFixed(1)}px`);
    if (Math.abs(sb.kidStart) > 0.5 || Math.abs(sb.kidWidth - sb.width) > 0.5) fails.push(`Kind eines platzierten Rasters erbt dessen Lage: beginnt bei ${sb.kidStart.toFixed(1)}px, ${sb.kidWidth.toFixed(1)}px statt ${sb.width.toFixed(1)}px breit`);
    const sm = res.schmal;
    if (sm.full > sm.w + 0.5 || sm.end > sm.w + 0.5) fails.push(`Schmales Raster ${sm.w}px: volles Kind ${sm.full.toFixed(1)}px, Kind 13–24 endet bei ${sm.end.toFixed(1)}px`);
    if (Math.abs(sm.gap - sm.w * 0.02) > 0.05) fails.push(`Schmales Raster ${sm.w}px: Spaltenabstand ${sm.gap}px statt 2 % (${(sm.w * 0.02).toFixed(2)}px)`);
    const want = [24, 16, 8, 4];
    res.levels.forEach((r, i) => {
      const lv = `Ebene ${i + 1}`;
      if (r.cols !== 24) fails.push(`${lv}: ${r.cols} statt 24 Spalten`);
      // Bei 4000 px Hostbreite liegt jede Ebene über der 2-%-Grenze: erwartet ist der Nennwert.
      if (r.gw * 0.02 < want[i]) fails.push(`${lv}: Prüfaufbau zu schmal (${r.gw}px), Nennabstand nicht prüfbar`);
      const expGap = want[i];
      if (Math.abs(r.gap - expGap) > 0.05) fails.push(`${lv}: Spaltenabstand ${r.gap}px statt ${expGap}px (Hostbreite ${r.gw}px)`);
      if (Math.abs(r.start - r.wantStart) > 0.5) fails.push(`${lv}: --grid-col:3 beginnt bei ${r.start.toFixed(1)}px statt ${r.wantStart.toFixed(1)}px`);
      if (Math.abs(r.width - r.wantWidth) > 0.5) fails.push(`${lv}: --grid-span:12 ist ${r.width.toFixed(1)}px statt ${r.wantWidth.toFixed(1)}px`);
      if (Math.abs(r.full - r.gw) > 0.5) fails.push(`${lv}: Kind ohne Angaben ist ${r.full.toFixed(1)}px statt ${r.gw.toFixed(1)}px breit`);
    });
  } finally { await browser.close(); }
  if (fails.length) { console.error("check:grid-24 FEHLER\n  " + fails.join("\n  ")); process.exit(1); }
  console.log(`check:grid-24 OK – ${leading.length} Zeilenhöhen auf 8 px, 4 Ebenen 24/16/8/4 px (höchstens 2 %), Vererbung und 320 px geprüft`);
})().catch((e) => { console.error(e); process.exit(1); });
