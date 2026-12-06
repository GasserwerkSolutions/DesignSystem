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
 *    margin, gap und alle vier Eckradien der erfassten Elemente liegen auf der Skala. Ausnahmen
 *    stehen in RENDER_ALLOW (Klasse:Eigenschaft) mit Grund.
 */
const assert = require("node:assert/strict");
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
  "components/avatar-stack.css:margin-inline-start: var(--avatar-stack-overlap, -0.625rem)": "Ueberlappung -10px liegt zwischen den Tokens; Angleichen aendert VRT-Pixel, eigener Schritt",
  "components/range.css:margin-top: calc((1.125rem - 0.375rem) / -2)": "abgeleitet aus Thumb- und Track-Hoehe (zentriert), kein freier Abstand",
  "components/tree.css:padding-inline-start: calc(var(--tree-item-px, var(--space-8)) + 0.6rem + var(--space-8))": "Einrueckung = Pfeil-Breite 0.6rem",
};
// Klasse:Eigenschaft -> Grund (gerendert gemessen)
const RENDER_ALLOW = new Set([
  "timeline__marker:mt", "switch:mt", "checkbox:mt", "radio:mt", // optische Ausrichtung am Text (em)
  "avatar:ml", "file-upload__input:mt", "file-upload__input:mr", "file-upload__input:mb", "file-upload__input:ml", // Ueberlappung
  "select:pr", "tree__leaf:pl", // Summe aus Token + Icon-Breite
]);
const IGNORE_CLASS = /^(demo-|scoped-demo|container|section|topbar|grid-|split|stack|cluster|prose|footer|hero|strong|code|kbd|samp)/;

const postcss = require("postcss");
const PROP = /^(padding(?:-(?:block|inline)(?:-(?:start|end))?|-top|-right|-bottom|-left)?|margin(?:-(?:block|inline)(?:-(?:start|end))?|-top|-right|-bottom|-left)?|gap|row-gap|column-gap|inset(?:-(?:block|inline)(?:-(?:start|end))?)?|top|right|bottom|left|border-(?:(?:top|bottom)-(?:left|right)-|(?:start|end)-(?:start|end)-)?radius)$/i;
const failures = [];

function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".css") ? [path.join(d, e.name)] : []);
}
function staticViolations(css, file) {
  const rel = path.relative(root, file).split(path.sep).join("/");
  const out = [];
  postcss.parse(css, { from: file }).walkDecls(PROP, (decl) => {
    const prop = decl.prop.toLowerCase();
    const val = decl.value.trim();
    if (STATIC_ALLOW[`${rel}:${prop}: ${val}`]) return;
    // Vorzeichenbehaftete Literale; erlaubt sind nur 0 und genau -1px (Border-Ueberlappung).
    const lit = [...val.matchAll(/(?<![\w.#-])(-?\d*\.?\d+)(px|rem)\b/gi)]
      .filter((l) => parseFloat(l[1]) !== 0 && !(l[1] === "-1" && l[2].toLowerCase() === "px"));
    if (lit.length) out.push({ line: decl.source.start.line, prop, val });
  });
  return out;
}

// Die Gegenprobe muss dieselbe Prüfung wie der Produkt-Code durchlaufen.
const fixture = `
.bad { padding: 5px; color: red; gap: 5px; BORDER-TOP-RIGHT-RADIUS: 5PX; }
.logical { border-start-end-radius: 0.5rem; }
.phys { top: 5px; RIGHT: 0.5rem; bottom: 7px; left: 3px; inset-block-start: 5px; }
.good { border-end-start-radius: var(--radius-sm); margin: -1px; inset: 0; top: var(--space-4); left: calc(var(--space-4) * -1); }
`;
assert.deepEqual(staticViolations(fixture, path.join(root, "spacing-fixture.css")), [
  { line: 2, prop: "padding", val: "5px" },
  { line: 2, prop: "gap", val: "5px" },
  { line: 2, prop: "border-top-right-radius", val: "5PX" },
  { line: 3, prop: "border-start-end-radius", val: "0.5rem" },
  { line: 4, prop: "top", val: "5px" },
  { line: 4, prop: "right", val: "0.5rem" },
  { line: 4, prop: "bottom", val: "7px" },
  { line: 4, prop: "left", val: "3px" },
  { line: 4, prop: "inset-block-start", val: "5px" },
], "Statische Gegenprobe für Abstände und Eckradien");

for (const dir of ["components", "patterns", "base", "semantic", "state"]) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) continue;
  for (const file of walk(abs)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    for (const { line, prop, val } of staticViolations(fs.readFileSync(file, "utf8"), file)) {
      failures.push(`${rel}:${line}  ${prop}: ${val}  -> Token verwenden`);
    }
  }
}

(async () => {
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || await require("puppeteer").executablePath(), args: ["--no-sandbox"] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.goto(pathToFileURL(path.join(root, "index.html")).href);
    await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
    const seen = new Set();
    const probeClass = "spacing-gate-radius-probe";
    await page.evaluate((cls) => {
      const probe = document.createElement("div");
      probe.className = cls;
      probe.style.cssText = "position: absolute; border-radius: 5px 7px 9px 4px / 5px 7px 9px 11px";
      document.body.append(probe);
    }, probeClass);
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
            const corners = { "border-top-left-radius": cs.borderTopLeftRadius, "border-top-right-radius": cs.borderTopRightRadius,
              "border-bottom-right-radius": cs.borderBottomRightRadius, "border-bottom-left-radius": cs.borderBottomLeftRadius };
            for (const [corner, value] of Object.entries(corners)) {
              for (const r of new Set(value.split(/\s+/).map((part) => parseFloat(part)))) {
                if (r && r < 999 && !RADIUS.includes(r)) out.push([cls, corner, r]);
              }
            }
          }
          return out;
        }, { tone, mode, dens, SPACE, RADIUS });
        if (tone === "trust" && mode === "light" && dens === "compact") {
          assert.deepEqual(res.filter(([cls]) => cls === probeClass), [
            [probeClass, "border-top-left-radius", 5],
            [probeClass, "border-top-right-radius", 7],
            [probeClass, "border-bottom-right-radius", 9],
            [probeClass, "border-bottom-left-radius", 11],
          ], "Gerenderte Gegenprobe für alle vier Ecken");
          await page.locator(`.${probeClass}`).evaluate((probe) => probe.remove());
        }
        for (const [cls, k, n] of res) {
          if (cls === probeClass || IGNORE_CLASS.test(cls) || RENDER_ALLOW.has(`${cls}:${k}`)) continue;
          seen.add(`${cls}:${k}=${+n.toFixed(2)}`);
        }
      }
    for (const s of [...seen].sort()) failures.push(`gerendert  ${s}  liegt nicht auf der Token-Skala`);
  } finally {
    await browser.close();
  }
  if (failures.length) { console.error(failures.map((f) => "[FAIL] " + f).join("\n")); console.error(`\n${failures.length} Abweichung(en)`); process.exit(1); }
  console.log("check:spacing-tokens OK – statisch und gerendert (48 Kombinationen) auf der Skala");
})();
