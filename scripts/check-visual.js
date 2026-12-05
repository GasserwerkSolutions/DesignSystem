#!/usr/bin/env node
/**
 * Visual-Regression-Check via pixelmatch
 * ========================================
 *
 * Lädt die Demo in headless Chromium, durchläuft alle Tone × Mode-
 * Kombinationen, macht pro Kombi einen full-page-Screenshot, vergleicht
 * mit der Baseline in tests/visual/. Diff-Pixel über Threshold → fail.
 *
 * Pipeline-Stellung: ergänzt Lint (Source-Level), Contrast (Numerische
 * Cascade-Simulation), A11Y (ARIA-Vertrag) um die letzte Ebene:
 * "Sieht das gerendert noch aus wie erwartet?"
 *
 * Strategie:
 *   - Pro Tone × Mode 1 Baseline plus gezielte Pattern-/Beispiel-Cases
 *   - Sub-Pixel-Anti-Aliasing toleriert via pixelmatch threshold 0.1
 *   - maxDiffPixelRatio: 0.005 (= 0.5% des Bildes darf abweichen,
 *     z.B. für Animations-Mid-State oder Font-Hinting-Drift)
 *   - Fonts via document.fonts.ready abgewartet vor Screenshot
 *   - Animations via prefers-reduced-motion-Emulation gestoppt
 *
 * Output:
 *   tests/visual/<tone>-<mode>.png            Baseline (committed)
 *   tests/visual/_diff/<tone>-<mode>.png      Diff-Image (gitignored)
 *
 * Usage:
 *   node scripts/check-visual.js              vergleichen
 *   node scripts/check-visual.js --update     Baselines überschreiben
 *   node scripts/check-visual.js --create     nur fehlende Baselines anlegen
 */

const fs = require("fs");
const path = require("path");
const { PNG } = require("pngjs");

const ROOT = path.resolve(__dirname, "..");
const VISUAL_DIR = path.join(ROOT, "tests", "visual");
const DIFF_DIR   = path.join(VISUAL_DIR, "_diff");

const UPDATE = process.argv.includes("--update");
const CREATE = process.argv.includes("--create");
const SELF_TEST = process.argv.includes("--self-test");
const FORCE_CROSS_HOST = process.argv.includes("--force-cross-host");
const REQUIRE_HOST_MATCH = process.argv.includes("--require-host-match") || process.env.CI === "true";
const ONLY_ARG = process.argv.find((arg) => arg.startsWith("--only="));
const ONLY_LABELS = ONLY_ARG
  ? new Set(ONLY_ARG.slice("--only=".length).split(",").filter(Boolean))
  : null;

const { TONES } = require("./_tones");
const MODES = ["light", "dark"];
const VISUAL_CASES = [
  ...TONES.flatMap((tone) => MODES.map((mode) => ({
    label: `${tone}-${mode}`,
    tone,
    mode,
    entry: "index.html",
  }))),
  ...MODES.map((mode) => ({
    label: `earth-grain-${mode}`,
    tone: "earth",
    mode,
    entry: "examples/holzbau-projekt.html",
    capture: "viewport",
  })),
];

const VIEWPORT = { width: 1280, height: 900 };
const METADATA_FILE = path.join(ROOT, "tests", "visual", ".metadata.json");
// Anti-Aliasing-Toleranz pro Pixel; pixelmatch-default ist 0.1 (mild).
const PIXEL_THRESHOLD = 0.1;
// Absolute Pixel-Toleranz (catches AA-drift + Font-Hinting, fängt aber
// echte Änderungen wie 1px Radius-Shift pro Button). Empirisch kalibriert:
// 16px Radius-Change in trust-Theme produziert ~2500 px diff, sub-pixel-
// AA-noise typisch < 200 px. 500 ist der sweet spot.
const MAX_DIFF_PIXELS = 500;

let puppeteer;
let pixelmatch;
try {
  puppeteer = require("puppeteer");
  // pixelmatch v7 ist ESM-only → dynamic import.
} catch {
  console.error("Puppeteer fehlt. Run: npm install --save-dev puppeteer");
  process.exit(1);
}

async function loadPixelmatch() {
  if (pixelmatch) return pixelmatch;
  const mod = await import("pixelmatch");
  pixelmatch = mod.default || mod;
  return pixelmatch;
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function pngFromBuffer(buf) {
  return PNG.sync.read(buf);
}

function readBaselineFile(filePath) {
  return PNG.sync.read(fs.readFileSync(filePath));
}

function writePng(filePath, png) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

async function setupPage(page) {
  await page.setViewport(VIEWPORT);
  // Reduced-motion-Emulation: stoppt Transitions, eliminiert mid-flight
  // Animation-Frames als Snapshot-Quelle für Drift.
  await page.emulateMediaFeatures([
    { name: "prefers-reduced-motion", value: "reduce" },
  ]);
}

/**
 * Host-Info: Browser-Version + Platform. Wird in tests/visual/.metadata.json
 * geschrieben beim --update + bei normalen Runs verglichen. Drift macht
 * Pixel-Diffs wahrscheinlicher → Konsumenten sehen die Ursache vor dem
 * Run statt nach dem Debug.
 */
async function getHostInfo(browser) {
  return {
    chromiumVersion: await browser.version(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    viewport: VIEWPORT,
  };
}

function compareHostInfo(baseline, current) {
  const drifts = [];
  if (baseline.chromiumVersion !== current.chromiumVersion) {
    drifts.push(`chromium: baseline=${baseline.chromiumVersion}, current=${current.chromiumVersion}`);
  }
  if (baseline.platform !== current.platform) {
    drifts.push(`platform: baseline=${baseline.platform}, current=${current.platform}`);
  }
  if (baseline.arch !== current.arch) {
    drifts.push(`arch: baseline=${baseline.arch}, current=${current.arch}`);
  }
  if (baseline.viewport.width !== current.viewport.width || baseline.viewport.height !== current.viewport.height) {
    drifts.push(`viewport: baseline=${baseline.viewport.width}x${baseline.viewport.height}, current=${current.viewport.width}x${current.viewport.height}`);
  }
  return drifts;
}

async function captureCombination(page, { label, tone, mode, entry, capture = "full" }) {
  // networkidle0 ist notwendig: domcontentloaded führt zu Dimension-Drift
  // (Page noch nicht voll gerendert wenn screenshot läuft, Font-Fallback-
  // Layout-Shifts produzieren unterschiedliche Höhen zwischen Runs).
  // Verifiziert in v0.6.6-Experimenten — Trade-off Zeit vs Determinismus.
  await page.goto("file://" + path.resolve(ROOT, entry), {
    waitUntil: "networkidle0",
  });
  // Persistente Demo-Auswahl aus früheren Iterationen löschen.
  await page.evaluate(() => {
    try { localStorage.clear(); } catch {}
  });

  // Tone + Mode programmatisch setzen (statt durch die Topbar-Buttons,
  // weil die einen Page-Reload-State-Cycle haben würden).
  await page.evaluate(({ tone, mode }) => {
    const html = document.documentElement;
    html.setAttribute("data-tone", tone);
    html.setAttribute("data-mode", mode);
  }, { tone, mode });

  // Animations + Transitions DEFINITIV stoppen — prefers-reduced-motion
  // verlangsamt nur (z.B. Spinner-CSS dreht weiter mit 2.5s/Umdrehung),
  // hier braucht's harten Stop für deterministische Snapshots.
  // Plus: animation-Frames warten, damit final-state gerendert ist.
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        animation-duration: 0.001ms !important;
        animation-delay: 0s !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.001ms !important;
        transition-delay: 0s !important;
      }
      /* Keine Scrollbar und kein reservierter Gutter: sonst hängt vw davon
         ab, ob Chrome die Scrollbar-Breite gerade abzieht (1265 oder 1280),
         und Überschriften mit clamp(… vw …) kippen um Zehntelpixel. */
      html {
        scrollbar-width: none !important;
        scrollbar-gutter: auto !important;
      }
    `,
  });

  // Lazy-Load-Bilder werden bei einer CDP-Aufnahme ausserhalb des sichtbaren
  // Viewports nicht zwingend vor dem ersten Screenshot dekodiert. Wenn ein
  // Bild zwischen zwei Stabilitätsaufnahmen fertig wird, unterscheiden sich
  // die Pixel trotz identischem DOM. Für VRT alle Bilder bewusst laden und
  // dekodieren, bevor Fonts und Layout final settled werden.
  await page.evaluate(async () => {
    const images = Array.from(document.images);
    images.forEach((image) => { image.loading = "eager"; });
    await Promise.all(images.map(async (image) => {
      if (!image.complete) {
        await new Promise((resolve) => {
          image.addEventListener("load", resolve, { once: true });
          image.addEventListener("error", resolve, { once: true });
        });
      }
      try { await image.decode(); } catch {}
    }));
  });

  // Auf Font-Loading warten — `document.fonts.ready` resolved wenn alle
  // @font-face geladen sind (oder mit Fallbacks gefüllt). Determinismus.
  await page.evaluate(() => document.fonts.ready);
  // Härter Settle: 4 rAFs + 100ms setTimeout. Bei light-dark() Mode-Switches
  // braucht der Renderer manchmal mehrere Frames bis alle nested-Scopes
  // resolved sind. Beobachtet bei v0.27: sand-gefilterte Status-Colors
  // erzeugten in 1-2 zufälligen Dark-Themes nondeterministische 5-9% Diffs
  // ohne diesen längeren Settle.
  await page.evaluate(() => new Promise((r) =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(r, 100))
        )
      )
    )
  ));

  // Full-page CDP capture temporarily applies a 1x1 emulated viewport.
  // A compositor frame with a different layout can reach the screenshot
  // even when two captures match. Check the visible part against a screenshot
  // taken without the full-page resize before accepting the full image.
  const client = await page.createCDPSession();
  try {
    const fullPage = capture === "full";
    const metrics = fullPage ? await client.send("Page.getLayoutMetrics") : null;
    const width = metrics ? Math.ceil(metrics.cssContentSize.width) : VIEWPORT.width;
    const height = metrics ? Math.ceil(metrics.cssContentSize.height) : VIEWPORT.height;
    const viewport = fullPage ? await client.send("Page.captureScreenshot", { format: "png" }) : null;
    const reference = viewport ? pngFromBuffer(Buffer.from(viewport.data, "base64")) : null;
    let previous = null;

    for (let attempt = 1; attempt <= 8; attempt++) {
      const shot = await client.send("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: fullPage,
        clip: { x: 0, y: 0, width, height, scale: 1 },
      });
      if (previous === shot.data) {
        return pngFromBuffer(Buffer.from(shot.data, "base64"));
      }
      if (reference) {
        const actual = pngFromBuffer(Buffer.from(shot.data, "base64"));
        const visible = new PNG({ width: reference.width, height: reference.height });
        if (actual.width >= visible.width && actual.height >= visible.height) {
          PNG.bitblt(actual, visible, 0, 0, visible.width, visible.height, 0, 0);
          const { diffPixels } = diffImages(reference, visible);
          if (diffPixels <= MAX_DIFF_PIXELS) {
            previous = shot.data;
            continue;
          }
          console.log(`  [instabil] ${label}: Aufnahme ${attempt} hat ${diffPixels} abweichende Pixel im sichtbaren Ausschnitt`);
        } else {
          console.log(`  [instabil] ${label}: Aufnahme ${attempt} ist kleiner als der sichtbare Ausschnitt`);
        }
        previous = null;
      } else {
        previous = shot.data;
      }
    }
    throw new Error(`Instabile Aufnahme (nicht als Baseline brauchbar): ${label}`);
  } finally {
    await client.detach();
  }
}

function diffImages(baselinePng, actualPng) {
  if (
    baselinePng.width !== actualPng.width ||
    baselinePng.height !== actualPng.height
  ) {
    return {
      dimensionsMismatch: true,
      baseline: { w: baselinePng.width, h: baselinePng.height },
      actual:   { w: actualPng.width,   h: actualPng.height },
    };
  }
  const { width, height } = baselinePng;
  const diff = new PNG({ width, height });
  const diffPixels = pixelmatch(
    baselinePng.data,
    actualPng.data,
    diff.data,
    width,
    height,
    { threshold: PIXEL_THRESHOLD }
  );
  return {
    dimensionsMismatch: false,
    diffPixels,
    totalPixels: width * height,
    diff,
  };
}

/**
 * Self-Test: beweist dass VRT realistische Visual-Changes erkennt.
 * Mutiert je ein bekanntes Token in einer Theme-Datei, ruft den VRT in
 * einem Subprocess auf (damit keine Rekursion), parsed Output gegen
 * erwartete Fail-Labels + Pixel-Ranges, restored die Datei.
 *
 * Threshold-Kalibrierung: wenn eine echte Mutation NICHT mehr in den
 * erwarteten Range fällt, muss MAX_DIFF_PIXELS oder die Mutation
 * angepasst werden. Sensitivitäts-Drift wird so sichtbar.
 */
/* Calibration v0.26: page-heights wurden um 24% kürzer durch removal von
   content-visibility: auto auf .section. Pixel-Diff-Ranges entsprechend
   neu vermessen. */
const MUTATIONS = [
  {
    name: "trust --btn-radius 8 → 24 (corner-shift pro Button)",
    file: path.join(ROOT, "themes/trust.css"),
    find: "--btn-radius:       var(--radius-8);",
    replace: "--btn-radius: var(--radius-24);",
    expectedFails: ["trust-light", "trust-dark"],
    minPixels: 1000,
    maxPixels: 2_000_000,
  },
  {
    name: "premium --space-section 96 → 32 (extreme layout-shift)",
    file: path.join(ROOT, "themes/premium.css"),
    find: "--space-section: var(--space-96);",
    replace: "--space-section: var(--space-32);",
    expectedFails: ["premium-light", "premium-dark"],
    minPixels: 100_000,
    maxPixels: 10_000_000,
  },
  {
    /* --btn-radius war flaky (5k pixels — knapp über VRT-Threshold 500).
       --btn-bg-Wechsel zu Magenta produziert verlässlich 30k+ Diff-Pixels
       weil JEDER Button auf der Page seine Fläche neu eingefärbt bekommt. */
    name: "modern --btn-bg → magenta (button-flood)",
    file: path.join(ROOT, "themes/modern.css"),
    find: "--btn-bg:           var(--modern-600);",
    replace: "--btn-bg: #ff00ff;",
    expectedFails: ["modern-light", "modern-dark"],
    minPixels: 5000,
    maxPixels: 2_000_000,
  },
];

async function selfTest() {
  const { spawnSync } = require("child_process");
  console.log("VRT Self-Test (Sensitivity-Suite):");
  console.log("");

  let allPassed = true;

  /* Crash-Safe Restore: bei SIGINT/SIGTERM/uncaught restoreAll() ausführen.
     Sonst hinterlässt ein interrupted Self-Test mutated Theme-Files (siehe
     v0.12.0 Kontrollrunde: trust+modern hatten radius-24 hardcoded weil
     ein voriger Run aborted wurde). */
  const pendingRestores = new Map();
  const restoreAll = () => {
    for (const [file, content] of pendingRestores) {
      try { fs.writeFileSync(file, content); } catch {}
    }
    pendingRestores.clear();
  };
  const onSignal = (sig) => {
    console.error(`\n[selfTest] ${sig} — restoring mutated files...`);
    restoreAll();
    process.exit(130);
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("uncaughtException", (e) => {
    console.error(`\n[selfTest] uncaughtException — restoring:`, e.message);
    restoreAll();
    process.exit(1);
  });

  for (const m of MUTATIONS) {
    const original = fs.readFileSync(m.file, "utf8");
    if (!original.includes(m.find)) {
      console.error(`  [SKIP] ${m.name}`);
      console.error(`         target not found in ${path.relative(ROOT, m.file)}`);
      allPassed = false;
      continue;
    }

    try {
      pendingRestores.set(m.file, original);
      fs.writeFileSync(m.file, original.replace(m.find, m.replace));

      // Subprocess-Call ohne --self-test → normaler VRT-Run gegen Baselines.
      // Wir erwarten exit=1 (= Mutation gefangen).
      const res = spawnSync("node", [
        __filename,
        "--force-cross-host",
        `--only=${m.expectedFails.join(",")}`,
      ], {
        encoding: "utf8",
        cwd: ROOT,
        timeout: 120_000,
      });
      const output = res.stdout + res.stderr;

      // 1) Wurden die erwarteten Tone×Mode-Kombis als [fail] gemeldet?
      // Pixel-Diff-Fail ODER dimension-Mismatch-Fail zählen beide als "caught".
      // Dimension-Fails bekommen den Sentinel-Wert -1 (skip Range-Check).
      const seen = new Map();
      const pxRegex  = /\[fail\]\s+([\w-]+)\s+(\d+)\s+px diff/g;
      const dimRegex = /\[fail\]\s+([\w-]+)\s+dimensions:/g;
      let match;
      while ((match = pxRegex.exec(output)) !== null) {
        seen.set(match[1], parseInt(match[2], 10));
      }
      while ((match = dimRegex.exec(output)) !== null) {
        if (!seen.has(match[1])) seen.set(match[1], -1);
      }

      const missingFails = m.expectedFails.filter((l) => !seen.has(l));
      if (missingFails.length > 0) {
        console.error(`  [FAIL] ${m.name}`);
        console.error(`         Erwartete Fail-Labels NICHT gemeldet: ${missingFails.join(", ")}`);
        const auszug = output.split("\n").filter((l) =>
          m.expectedFails.some((label) => l.includes(label))
        );
        if (auszug.length > 0) {
          console.error(`         Output-Auszug:\n${auszug.slice(0, 6).map((l) => "         " + l).join("\n")}`);
        }
        allPassed = false;
        continue;
      }

      // 2) Liegen die Pixel-Counts in den erwarteten Ranges?
      // Bei dimension-fails (px === -1) wird kein Range gechecked — die
      // Mutation hat layout-shift produziert, was auch eine valide
      // Catch-Form ist.
      let inRange = true;
      for (const label of m.expectedFails) {
        const px = seen.get(label);
        if (px === -1) continue; // dimension-mismatch: valid catch
        if (px < m.minPixels || px > m.maxPixels) {
          console.error(`  [FAIL] ${m.name}`);
          console.error(`         ${label} = ${px} px außerhalb [${m.minPixels}, ${m.maxPixels}]`);
          console.error(`         → MAX_DIFF_PIXELS oder Mutation neu kalibrieren.`);
          allPassed = false;
          inRange = false;
        }
      }

      if (inRange) {
        const pxs = m.expectedFails.map((l) => {
          const v = seen.get(l);
          return v === -1 ? `${l}=DIM` : `${l}=${v}`;
        }).join(", ");
        console.log(`  [ok]   ${m.name}`);
        console.log(`         caught: ${pxs}`);
      }
    } finally {
      fs.writeFileSync(m.file, original);
      pendingRestores.delete(m.file);
    }
  }

  console.log("");
  if (!allPassed) {
    console.error("VRT Self-Test FAILED — Pipeline würde echte Bugs durchlassen.");
    process.exit(1);
  }
  console.log("VRT Self-Test passed — VRT erkennt alle kalibrierten Mutationen.");
}

async function main() {
  if (SELF_TEST) {
    await selfTest();
    return;
  }

  await loadPixelmatch();
  ensureDir(VISUAL_DIR);
  // Stale Diff-Files aus früheren fails löschen — sonst Confusion.
  if (fs.existsSync(DIFF_DIR)) {
    for (const f of fs.readdirSync(DIFF_DIR)) {
      fs.unlinkSync(path.join(DIFF_DIR, f));
    }
  } else {
    ensureDir(DIFF_DIR);
  }

  const browser = await puppeteer.launch({
    headless: "new",
    // Auf eine neu gezeichnete Oberfläche warten, damit Chrome nach dem
    // temporären Viewport-Wechsel keinen älteren Frame aufnimmt.
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--enable-features=CDPScreenshotNewSurface"],
  });

  const currentHost = await getHostInfo(browser);

  let hostMismatch = false;

  // Host-Drift gegen Baseline-Metadata prüfen — sichtbar machen, dass
  // Pixel-Diffs auf Browser/Platform-Drift zurückgehen könnten.
  if (fs.existsSync(METADATA_FILE)) {
    const baselineMeta = JSON.parse(fs.readFileSync(METADATA_FILE, "utf8"));
    const drifts = compareHostInfo(baselineMeta, currentHost);
    if (drifts.length > 0) {
      hostMismatch = true;
      console.warn("  [warn] Host-Drift gegenüber Baseline-Metadata:");
      drifts.forEach((d) => console.warn(`         → ${d}`));
      console.warn("         Pixel-Diffs könnten auf Browser/Platform-Drift zurückgehen.");
      console.warn("         Baseline auf aktuellem Host regenerieren: npm run check:visual:update");
      if (REQUIRE_HOST_MATCH && !FORCE_CROSS_HOST) {
        console.error("         CI verlangt exakt den kanonischen Baseline-Host.");
      } else if (!FORCE_CROSS_HOST) {
        console.warn("         Lokaler Pixelvergleich wird übersprungen; CI auf Linux bleibt verbindlich.");
      }
      console.warn("");
    }
  } else if (!UPDATE && !CREATE) {
    console.warn("  [warn] Keine Baseline-Metadata gefunden — VRT kann Cross-Host-Drift nicht erkennen.");
    console.warn("         Initialisieren mit: npm run check:visual:update");
    console.warn("");
  }

  let createdCount = 0;
  let failCount = 0;
  let okCount = 0;
  let skippedCount = 0;

  try {
    const page = await browser.newPage();
    await setupPage(page);

    for (const visualCase of VISUAL_CASES) {
      const { label } = visualCase;
      if (ONLY_LABELS && !ONLY_LABELS.has(label)) continue;
      const baselineFile = path.join(VISUAL_DIR, `${label}.png`);
      const baselineExists = fs.existsSync(baselineFile);

      const actual = await captureCombination(page, visualCase);

      if (!baselineExists || UPDATE || CREATE && !baselineExists) {
        writePng(baselineFile, actual);
        console.log(`  [new]   ${label}  (${actual.width}×${actual.height})`);
        createdCount++;
        continue;
      }

      if (CREATE) {
        // Baseline existiert + nur --create → skip Vergleich
        console.log(`  [skip]  ${label}  (baseline existiert, --create only)`);
        continue;
      }

      if (hostMismatch && !FORCE_CROSS_HOST) {
        console.log(`  [skip]  ${label}  (anderer Baseline-Host)`);
        skippedCount++;
        continue;
      }

      const baseline = readBaselineFile(baselineFile);
      const result = diffImages(baseline, actual);

      if (result.dimensionsMismatch) {
        const { baseline: b, actual: a } = result;
        console.error(
          `  [fail]  ${label}  dimensions: baseline ${b.w}×${b.h} ≠ actual ${a.w}×${a.h}`
        );
        // Diff-Image kann nicht erzeugt werden — schreibe actual als
        // "actual.png" daneben, damit ein Vergleich möglich bleibt.
        writePng(path.join(DIFF_DIR, `${label}.actual.png`), actual);
        failCount++;
        continue;
      }

      const ratio = result.diffPixels / result.totalPixels;
      if (result.diffPixels > MAX_DIFF_PIXELS) {
        writePng(path.join(DIFF_DIR, `${label}.diff.png`), result.diff);
        writePng(path.join(DIFF_DIR, `${label}.actual.png`), actual);
        console.error(
          `  [fail]  ${label}  ${result.diffPixels} px diff ` +
          `(${(ratio * 100).toFixed(3)}%, > ${MAX_DIFF_PIXELS} max)`
        );
        failCount++;
      } else if (result.diffPixels > 0) {
        console.log(
          `  [ok]    ${label}  ${result.diffPixels} px diff within ${MAX_DIFF_PIXELS} max`
        );
        okCount++;
      } else {
        console.log(`  [ok]    ${label}  pixel-identical`);
        okCount++;
      }
    }

    // Metadata bei Update/Create-Run mit aktuellem Host schreiben —
    // serves as Vertrag: "diese Baselines wurden auf DIESEM Browser erstellt".
    if (UPDATE || (CREATE && createdCount > 0)) {
      fs.writeFileSync(METADATA_FILE, JSON.stringify(currentHost, null, 2));
      console.log(`  [meta]  baseline-metadata aktualisiert: ${currentHost.chromiumVersion} auf ${currentHost.platform}/${currentHost.arch}`);
    }
  } finally {
    await browser.close();
  }

  console.log("");
  console.log(
    `Visual-Check: ${okCount} ok · ${createdCount} created · ${skippedCount} host-skipped · ${failCount} fail`
  );
  // Ein Update schreibt Baselines und Metadaten für DIESEN Host neu; der
  // alte Host-Vermerk ist dann kein Fehler mehr.
  if (hostMismatch && REQUIRE_HOST_MATCH && !FORCE_CROSS_HOST && !UPDATE) process.exit(1);
  // In der CI ist eine fehlende Baseline ein Fehler: sonst wird ein neuer
  // Tone bei jedem Lauf neu angelegt und nie verglichen.
  if (createdCount > 0 && process.env.CI && !UPDATE) {
    console.error(`${createdCount} Baseline(s) fehlen. Kandidaten liegen als Artefakt am Lauf; sichten und committen.`);
    process.exit(1);
  }
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Visual-Check crashed:", err);
  process.exit(2);
});
