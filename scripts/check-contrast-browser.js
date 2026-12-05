#!/usr/bin/env node
/**
 * Browser-basierter Contrast-Check
 * =================================
 *
 * Lädt die echte index.html in headless Chromium, klickt sich durch alle
 * Theme-Buttons + Dark-Toggle, misst computed styles auf realen DOM-Elementen.
 *
 * Nutzt die DEMO als "Fixture" — bricht wenn die Demo selbst kaputt ist
 * (z.B. data-tone-Setter springt aufs falsche Element). Das ist gewünscht.
 *
 * Mit --compare: zusätzlich gegen static checker abgleichen.
 */

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");

let puppeteer;
try { puppeteer = require("puppeteer"); }
catch (e) {
  console.error("Puppeteer nicht installiert. Run: npm install --save-dev puppeteer");
  process.exit(2);
}

const { TONES } = require("./_tones");
const MODES = ["light", "dark"];

const PAIRS = [
  {
    label: "body-text on body-bg",
    selector: "body",
    fgProp: "color",
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "card-h3 on card-bg",
    selector: ".grid-3 .card:first-child",
    fgPath: ["h3", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "nested premium card on outer bg",
    selector: ".scoped-demo[data-tone~=premium]",
    fgPath: ["h3", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "callout--info title on bg",
    selector: ".callout--info",
    fgPath: [".callout__title", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "callout--success title on bg",
    selector: ".callout--success",
    fgPath: [".callout__title", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "callout--warning title on bg",
    selector: ".callout--warning",
    fgPath: [".callout__title", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "callout--danger title on bg",
    selector: ".callout--danger",
    fgPath: [".callout__title", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "badge--success on its bg",
    selector: ".badge--success",
    fgProp: "color",
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "badge--warning on its bg",
    selector: ".badge--warning",
    fgProp: "color",
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "badge--danger on its bg",
    selector: ".badge--danger",
    fgProp: "color",
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "badge--info on its bg",
    selector: ".badge--info",
    fgProp: "color",
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "alert--success title on bg",
    selector: ".alert--success",
    fgPath: [".alert__title", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "alert--warning title on bg",
    selector: ".alert--warning",
    fgPath: [".alert__title", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "alert--danger title on bg",
    selector: ".alert--danger",
    fgPath: [".alert__title", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "alert--info title on bg",
    selector: ".alert--info",
    fgPath: [".alert__title", "color"],
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  // Naked Elemente im Dark-Mode: Links, Primärknopf und Fokusring wurden
  // bisher nicht gemessen. premium/industrial setzten hier feste Dunkelgrau-
  // Werte und waren im Dark-Mode praktisch unsichtbar (2.9 : 1 bzw. 1.1 : 1).
  {
    label: "link on body-bg",
    selector: "main p a[href]:not(.btn)",
    fgProp: "color",
    bgFrom: "body",
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "primary button text on its bg",
    selector: ".btn:not(.btn--secondary):not(.btn--ghost):not([disabled])",
    fgProp: "color",
    bgProp: "backgroundColor",
    threshold: 4.5,
  },
  {
    label: "primary button on body-bg (non-text 3:1)",
    selector: ".btn:not(.btn--secondary):not(.btn--ghost):not([disabled])",
    fgProp: "backgroundColor",
    bgFrom: "body",
    bgProp: "backgroundColor",
    threshold: 3,
  },
  {
    label: "focus ring on body-bg (non-text 3:1)",
    selector: "body",
    fgVar: "--color-focus",
    bgProp: "backgroundColor",
    threshold: 3,
  },
  {
    // Der Knopf zeichnet outline: var(--focus-ring), also --color-focus-ring
    // und nicht --color-focus. Gemessen wird der aufgelöste Outline-Wert.
    label: "button focus outline on body-bg (non-text 3:1)",
    selector: "body",
    fgOutline: "var(--focus-ring)",
    bgProp: "backgroundColor",
    threshold: 3,
  },
  {
    label: "secondary button hover text on hover bg",
    selector: ".btn--secondary:not([disabled])",
    fgProp: "color",
    bgHoverVar: "--_btn-bg-hover",
    bgBase: "body",
    threshold: 4.5,
  },
  {
    label: "secondary button active text on active bg",
    selector: ".btn--secondary:not([disabled])",
    fgProp: "color",
    bgHoverVar: "--_btn-bg-active",
    bgBase: "body",
    threshold: 4.5,
  },
  {
    label: "ghost button hover text on hover bg",
    selector: ".btn--ghost:not([disabled])",
    fgProp: "color",
    bgHoverVar: "--_btn-bg-hover",
    bgBase: "body",
    threshold: 4.5,
  },
  {
    label: "ghost button active text on active bg",
    selector: ".btn--ghost:not([disabled])",
    fgProp: "color",
    bgHoverVar: "--_btn-bg-active",
    bgBase: "body",
    threshold: 4.5,
  },
];

// Bekannte, bewusst offene Befunde (Markenfarben der Tones, Entscheidung beim
// Inhaber). Der Check meldet sie als [known] und schlägt nur bei NEUEN
// Verletzungen fehl. Wird ein Eintrag behoben, meldet der Check [fixed]:
// dann den Eintrag hier löschen, damit die Liste nur schrumpft.
const KNOWN = new Set([
  // Ghost-Text in Markenfarbe ist schon auf der Seitenfläche unter 4.5:1; der Tint verschärft nur.
  "trust/light/ghost button hover text on hover bg",
  "trust/light/ghost button active text on active bg",
  "playful/light/ghost button hover text on hover bg",
  "playful/light/ghost button active text on active bg",
  "modern/light/ghost button hover text on hover bg",
  "modern/light/ghost button active text on active bg",
  "musikraum/light/ghost button hover text on hover bg",
  "musikraum/light/ghost button active text on active bg",
  "trust/light/link on body-bg",
  "trust/light/primary button text on its bg",
  "trust/dark/primary button text on its bg",
  "playful/light/link on body-bg",
  "playful/light/primary button text on its bg",
  "playful/light/primary button on body-bg (non-text 3:1)",
  "playful/light/focus ring on body-bg (non-text 3:1)",
  "playful/light/button focus outline on body-bg (non-text 3:1)",
  "playful/dark/primary button text on its bg",
  "modern/light/link on body-bg",
  "modern/light/primary button text on its bg",
  "modern/dark/primary button text on its bg",
  "musikraum/light/link on body-bg",
]);

function rgbToHex([r,g,b]) {
  const h = (n) => Math.round(n).toString(16).padStart(2, "0");
  return "#" + h(r) + h(g) + h(b);
}
function relLum([r,g,b]) {
  const l = [r,g,b].map(v => { const s=v/255; return s<=0.03928?s/12.92:Math.pow((s+0.055)/1.055,2.4); });
  return 0.2126*l[0] + 0.7152*l[1] + 0.0722*l[2];
}
function contrast(a, b) {
  const l1 = relLum(a), l2 = relLum(b);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

async function main() {
  const wantCompare = process.argv.includes("--compare");

  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  let results = [];
  const usedKnown = new Set();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto("file://" + path.resolve(ROOT, "index.html"));
    await new Promise((r) => setTimeout(r, 1000));
    // Übergänge abschalten: sonst misst der Check Zwischenwerte nach dem Tone-/Mode-Wechsel.
    await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });

    for (const tone of TONES) {
      for (const mode of MODES) {
        // Tone programmatisch setzen (wie check-visual): Marken-Tones wie
        // `musikraum` haben keinen Topbar-Button in der Demo.
        await page.evaluate((t) => {
          document.documentElement.setAttribute("data-tone", t);
        }, tone);
        const cur = await page.evaluate(() =>
          document.documentElement.getAttribute("data-mode")
        );
        if (cur !== mode) await page.click("[data-toggle-mode]");
        await new Promise((r) => setTimeout(r, 80));

        for (const pair of PAIRS) {
          // Canvas im Browser-Context konvertiert beliebige CSS-Farben
          // (rgb, oklch, oklab, hsl, color-mix) zuverlässig zu sRGB-Triples.
          const measure = await page.evaluate(({ sel, fgProp, fgPath, fgVar, fgOutline, bgHoverVar, bgBase, bgFrom, bgProp }) => {
            const canvas = document.createElement("canvas");
            canvas.width = 1; canvas.height = 1;
            const ctx = canvas.getContext("2d");
            function toRgb(color) {
              if (!color) return null;
              ctx.clearRect(0, 0, 1, 1);
              ctx.fillStyle = "#000";
              ctx.fillStyle = color;
              ctx.fillRect(0, 0, 1, 1);
              const d = ctx.getImageData(0, 0, 1, 1).data;
              return [d[0], d[1], d[2]];
            }
            const el = document.querySelector(sel);
            if (!el) return null;
            const cs = getComputedStyle(el);
            const bgEl = bgFrom ? document.querySelector(bgFrom) : el;
            let bgStr = bgProp && bgEl ? getComputedStyle(bgEl)[bgProp] : null;
            if (bgHoverVar) {
              // Hover-Hintergrund (halbtransparent) über die Seitenfläche legen: Probe in
              // Seitenfarbe, darüber der Hover-Wert; das Canvas mischt beides zu einem Farbwert.
              // Über einen Probe-Knoten auflösen: der Rohwert enthält light-dark() und var(),
              // die das Canvas nicht lesen kann (es würde stillschweigend die Seitenfarbe behalten).
              const probe = document.createElement("span");
              probe.style.background = `var(${bgHoverVar})`;
              el.appendChild(probe);
              const hv = getComputedStyle(probe).backgroundColor;
              probe.remove();
              const base = getComputedStyle(document.querySelector(bgBase)).backgroundColor;
              const c = document.createElement("canvas"); c.width = c.height = 1;
              const x = c.getContext("2d");
              x.fillStyle = base; x.fillRect(0, 0, 1, 1);
              x.fillStyle = hv; x.fillRect(0, 0, 1, 1);
              const d = x.getImageData(0, 0, 1, 1).data;
              bgStr = `rgb(${d[0]}, ${d[1]}, ${d[2]})`;
            }
            let fgStr;
            if (fgOutline) {
              const probe = document.createElement("span");
              probe.style.outline = fgOutline;
              el.appendChild(probe);
              fgStr = getComputedStyle(probe).outlineColor;
              probe.remove();
            } else if (fgVar) {
              // Variable wird über einen Probe-Knoten aufgelöst (light-dark, var()).
              const probe = document.createElement("span");
              probe.style.color = `var(${fgVar})`;
              el.appendChild(probe);
              fgStr = getComputedStyle(probe).color;
              probe.remove();
            } else if (fgPath) {
              const child = el.querySelector(fgPath[0]);
              if (!child) return null;
              fgStr = getComputedStyle(child)[fgPath[1]];
            } else {
              fgStr = cs[fgProp];
            }
            return { fg: toRgb(fgStr), bg: toRgb(bgStr) };
          }, { sel: pair.selector, fgProp: pair.fgProp, fgPath: pair.fgPath, fgVar: pair.fgVar, fgOutline: pair.fgOutline, bgHoverVar: pair.bgHoverVar, bgBase: pair.bgBase, bgFrom: pair.bgFrom, bgProp: pair.bgProp });

          if (!measure) {
            results.push({ tone, mode, pair: pair.label, status: "missing" });
            continue;
          }
          const { fg, bg } = measure;
          if (!fg || !bg) {
            results.push({ tone, mode, pair: pair.label, status: "skip" });
            continue;
          }
          const ratio = contrast(fg, bg);
          results.push({
            tone, mode, pair: pair.label,
            ratio, fg, bg, threshold: pair.threshold,
            pass: ratio >= pair.threshold,
          });
        }
      }
    }
  } finally {
    await browser.close();
  }

  let failures = 0;
  let lastSection = "";
  for (const r of results) {
    const sec = `${r.tone} / ${r.mode}`;
    if (sec !== lastSection) {
      console.log(`\n=== ${sec} ===`);
      lastSection = sec;
    }
    if (r.status === "missing") {
      console.log(`  [skip] ${r.pair}: element not found`);
      continue;
    }
    if (r.status === "skip") {
      console.log(`  [skip] ${r.pair}: rgb parse failed`);
      continue;
    }
    const key = `${r.tone}/${r.mode}/${r.pair}`;
    const known = KNOWN.has(key);
    if (known) usedKnown.add(key);
    const mark = r.pass ? (known ? "[fixed]" : "[ok]  ") : known ? "[known]" : "[FAIL]";
    console.log(
      `  ${mark} ${r.pair}: ${r.ratio.toFixed(2)}:1  ` +
      `(threshold ${r.threshold}:1)  ${rgbToHex(r.fg)} / ${rgbToHex(r.bg)}`
    );
    if (!r.pass && !known) failures++;
  }
  const stale = [...KNOWN].filter((k) => results.some((r) => `${r.tone}/${r.mode}/${r.pair}` === k && r.pass));
  if (stale.length) console.log(`\nBehoben, bitte aus KNOWN streichen:\n  ${stale.join("\n  ")}`);
  const knownOpen = results.filter((r) => !r.pass && KNOWN.has(`${r.tone}/${r.mode}/${r.pair}`)).length;
  if (knownOpen) console.log(`\n${knownOpen} bekannte Befunde offen (KNOWN).`);

  console.log("");
  if (failures > 0) {
    console.error(`${failures} Verletzung(en) im Browser-Render.`);
    process.exit(1);
  }
  console.log(`Browser-Check: keine neuen Verletzungen (${results.filter(r => r.pass).length} Paare passen WCAG AA).`);

  if (!wantCompare) return;

  // ===== Compare against static checker =====
  console.log("\n--- Cross-Check gegen static resolver ---");
  let staticOut;
  try {
    staticOut = execSync("node " + path.join(__dirname, "check-contrast.js"), {
      cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
    }).toString();
  } catch (e) { staticOut = e.stdout?.toString() || ""; }

  // Parse: section "tone / mode" plus body-text on body-bg ratio
  // Wir vergleichen nur Root-Scope-Pairs (light+dark) wo Browser sie auch hat
  const staticResults = new Map();
  let curTone = null, curMode = null;
  for (const line of staticOut.split("\n")) {
    const sec = /^=== ([\w-]+) \/ ([\w-]+) ===/.exec(line);
    if (sec) { curTone = sec[1]; curMode = sec[2]; continue; }
    const res = /^\s+\[(ok|FAIL)\]\s+body-text on body-bg:\s+([\d.]+):1/.exec(line);
    if (res && curTone && (curMode === "light" || curMode === "dark")) {
      staticResults.set(`${curTone}/${curMode}`, parseFloat(res[2]));
    }
  }

  let diffs = 0;
  for (const r of results) {
    if (!r.pass || r.pair !== "body-text on body-bg") continue;
    const key = `${r.tone}/${r.mode}`;
    const stat = staticResults.get(key);
    if (stat === undefined) continue;
    const delta = Math.abs(r.ratio - stat);
    if (delta > 0.1) {
      console.log(`  [DIFF] ${key}: browser=${r.ratio.toFixed(2)} static=${stat.toFixed(2)} Δ=${delta.toFixed(2)}`);
      diffs++;
    }
  }
  if (diffs > 0) {
    console.error(`\n${diffs} Divergenz(en) zwischen Browser und static.`);
    process.exit(2);
  }
  console.log("Browser und static stimmen überein.");
}

main().catch(e => { console.error(e); process.exit(2); });
