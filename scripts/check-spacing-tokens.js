#!/usr/bin/env node
/**
 * Abstands-Gate: Tokenwerte müssen überall greifen.
 *
 * 1. Statisch: In components/, patterns/, base/, semantic/, state/ stehen für
 *    Abstände (padding, margin, gap, inset) und Radien keine rohen px/rem-Werte,
 *    sondern --space-* / --radius-* / Dichte-Tokens. Erlaubt sind em-Werte
 *    (relativ zur Schrift, z.B. optische Ausrichtung am Text), 0 und -1px
 *    (Border-Überlappung). Weitere Ausnahmen stehen in STATIC_ALLOW mit Grund.
 * 2. Gerendert (Playwright, index.html, alle Töne x Modi x Dichten): padding,
 *    margin und gap jedes Komponentenelements liegen auf der Skala. Ausnahmen
 *    stehen in RENDER_ALLOW (Klasse:Eigenschaft) mit Grund.
 */
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const root = path.resolve(__dirname, "..");

const SPACE = [0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 56, 64, 80, 96, 128];
const RADIUS = [0, 2, 4, 6, 8, 12, 16, 20, 24];

// datei:Wert -> Grund. Wert ist die rohe Deklaration.
const STATIC_ALLOW = {
  "components/timeline.css:inset-block-start: 0.4rem": "Linienstart folgt Marker-Mitte (6.4px); Angleichen aendert VRT-Pixel, eigener Schritt",
  "components/timeline.css:margin-block-start: var(--timeline-marker-offset, 0.2rem)": "Marker-Ausrichtung an Textzeile; CONTRACT-Default",
  "components/tree.css:padding-inline-start: calc(var(--tree-item-px, var(--space-8)) + 0.6rem + var(--space-8))": "Einrueckung = Pfeil-Breite 0.6rem",
};
// Klasse:Eigenschaft -> Grund (gerendert gemessen)
const RENDER_ALLOW = new Set([
  "timeline__marker:mt", "switch:mt", "checkbox:mt", "radio:mt", // optische Ausrichtung am Text (em)
  "avatar:ml", "file-upload__input:mt", "file-upload__input:mr", "file-upload__input:mb", "file-upload__input:ml", // Ueberlappung
  "select:pr", "tree__leaf:pl", // Summe aus Token + Icon-Breite
]);
const IGNORE_CLASS = /^(demo-|scoped-demo|container|section|topbar|grid-|split|stack|cluster|prose|footer|hero|strong|code|kbd|samp)/;

const PROPS = /^\s*(padding(?:-(?:block|inline)(?:-(?:start|end))?|-top|-right|-bottom|-left)?|margin(?:-(?:block|inline)(?:-(?:start|end))?|-top|-right|-bottom|-left)?|gap|row-gap|column-gap|inset(?:-(?:block|inline)(?:-(?:start|end))?)?|border-radius)\s*:\s*([^;{}]+);/;
const failures = [];

function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".css") ? [path.join(d, e.name)] : []);
}
for (const dir of ["components", "patterns", "base", "semantic", "state"]) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) continue;
  for (const file of walk(abs)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    const lines = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).split("\n");
    lines.forEach((line, i) => {
      const m = PROPS.exec(line);
      if (!m) return;
      const val = m[2].trim();
      if (STATIC_ALLOW[`${rel}:${m[1]}: ${val}`]) return;
      // var(--x, fallback): Fallback zaehlt mit, nur Aussen-Literale pruefen wenn kein var() den Wert liefert
      const stripped = val.replace(/-1px/g, "");
      const lit = [...stripped.matchAll(/(?<![\w.#-])(\d*\.?\d+)(px|rem)\b/g)].filter((l) => parseFloat(l[1]) !== 0);
      if (lit.length) failures.push(`${rel}:${i + 1}  ${m[1]}: ${val}  -> Token verwenden`);
    });
  }
}

(async () => {
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || await require("puppeteer").executablePath(), args: ["--no-sandbox"] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(pathToFileURL(path.join(root, "index.html")).href);
  await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
  const seen = new Set();
  for (const tone of ["trust", "playful", "premium", "industrial", "modern", "minimal", "musikraum", "earth"])
    for (const mode of ["light", "dark"]) for (const dens of ["compact", "comfortable", "spacious"]) {
      const res = await page.evaluate(({ tone, mode, dens, SPACE, RADIUS }) => {
        const h = document.documentElement;
        h.dataset.tone = tone; h.dataset.mode = mode; h.dataset.density = dens;
        const out = [];
        for (const el of document.body.querySelectorAll("[class]")) {
          if (el.closest("svg")) continue;
          const cs = getComputedStyle(el);
          if (cs.display === "none") continue;
          const cls = el.classList[0];
          const p = (v) => (v === "normal" || v === "auto" ? NaN : parseFloat(v));
          const sp = { pt: cs.paddingTop, pr: cs.paddingRight, pb: cs.paddingBottom, pl: cs.paddingLeft,
            mt: cs.marginTop, mr: cs.marginRight, mb: cs.marginBottom, ml: cs.marginLeft, rg: cs.rowGap, cg: cs.columnGap };
          for (const [k, v] of Object.entries(sp)) { const n = p(v); if (!Number.isNaN(n) && !SPACE.includes(Math.abs(n))) out.push([cls, k, n]); }
          const r = parseFloat(cs.borderTopLeftRadius);
          if (r && r < 999 && !RADIUS.includes(r)) out.push([cls, "radius", r]);
        }
        return out;
      }, { tone, mode, dens, SPACE, RADIUS });
      for (const [cls, k, n] of res) {
        if (IGNORE_CLASS.test(cls) || RENDER_ALLOW.has(`${cls}:${k}`)) continue;
        seen.add(`${cls}:${k}=${+n.toFixed(2)}`);
      }
    }
  await browser.close();
  for (const s of [...seen].sort()) failures.push(`gerendert  ${s}  liegt nicht auf der Token-Skala`);
  if (failures.length) { console.error(failures.map((f) => "[FAIL] " + f).join("\n")); console.error(`\n${failures.length} Abweichung(en)`); process.exit(1); }
  console.log("check:spacing-tokens OK – statisch und gerendert (48 Kombinationen) auf der Skala");
})();
