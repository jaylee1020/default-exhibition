#!/usr/bin/env node
// Headless Chrome performance benchmark harness using raw CDP + `?debug=1` + `?replay=` + `?tier=`.
// Supports `--gpu metal` and `--gpu swiftshader`, measuring:
//   1. Cold-start timing (camera ready, first poster, first draw, MediaPipe cold start)
//   2. Per-tier (`default`, `apple`, `ultra`) particle count, sustained FPS, frame time (p50/p95/p99),
//      updateMs (p95), and draws/rAF under active 2-hand interaction (`?replay=bench-hands`)
//
//   node scripts/browser-bench.mjs [--gpu metal|swiftshader] [--tiers default,apple,ultra] [--viewport 1280x800] [--duration 3000] [--chrome /path] [--json]

import { BENIGN_CONSOLE, buildProbeScript, connectCDP, launchChrome, openPage, serveStatic, sleep } from './cdp.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const asJson = args.includes('--json');

const gpu = option('--gpu', 'swiftshader');
const tiers = option('--tiers', 'default,apple,ultra')
  .split(',')
  .map((t) => t.trim())
  .filter(Boolean);
const [vpW, vpH] = option('--viewport', '1280x800').split('x').map(Number);
const durationMs = Number(option('--duration', '3000')) || 3000;
const round2 = (n) => Math.round(n * 100) / 100;

function formatTable(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const sep = widths.map((w) => '-'.repeat(w)).join(' | ');
  const line = (cols) => cols.map((c, i) => String(c).padEnd(widths[i])).join(' | ');
  return [line(headers), sep, ...rows.map(line)].join('\n');
}

async function waitUntil(fn, timeoutMs = 30000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await sleep(intervalMs);
  }
  return null;
}

/** Measures real cold-start timings (camera + first poster + real MediaPipe WASM/model init). */
async function benchColdStart(cdp, port) {
  const page = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?debug=1`,
    viewport: { width: vpW, height: vpH, dpr: 2 }
  });
  try {
    const ready = await waitUntil(
      () =>
        page
          .evaluate(
            `(() => {
              const m = window.__debugMetrics?.snapshot();
              if (!m) return null;
              if (m.timings.firstDrawMs !== null && m.timings.cameraReadyMs !== null && m.mediapipeStatus !== 'loading') {
                return { metrics: m, gpuRenderer: window.__probe?.gpuRenderer || '' };
              }
              return null;
            })()`
          )
          .catch(() => null),
      45000,
      150
    );
    if (!ready) throw new Error('Cold-start benchmark timed out waiting for first draw & MediaPipe');
    const { metrics, gpuRenderer } = ready;
    const realErrors = metrics.errors.filter((t) => !BENIGN_CONSOLE.some((p) => p.test(t)));
    return {
      gpuRenderer,
      rendererType: metrics.rendererType,
      detectedTier: metrics.tier,
      mediapipeStatus: metrics.mediapipeStatus,
      cameraReadyMs: metrics.timings.cameraReadyMs,
      firstPosterMs: metrics.timings.firstPosterMs,
      firstDrawMs: metrics.timings.firstDrawMs,
      mediapipeReadyMs: metrics.timings.mediapipeReadyMs,
      realErrors: realErrors.length
    };
  } finally {
    await page.close();
  }
}

/** Measures steady-state rendering & physics for a single tier under deterministic replay. */
async function benchTier(cdp, port, tierName, fixture = 'bench-hands') {
  const page = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=${fixture}&debug=1&tier=${tierName}&seed=1337`,
    viewport: { width: vpW, height: vpH, dpr: 2 }
  });
  try {
    const booted = await waitUntil(
      () =>
        page
          .evaluate(
            `document.getElementById('splash')?.hidden === true && (window.__debugMetrics?.draws ?? 0) >= 5`
          )
          .catch(() => false),
      25000,
      100
    );
    if (!booted) throw new Error(`Tier ${tierName} did not boot within 25 s`);

    // Warm up GPU pipeline and JS JIT before resetting the measurement window.
    await sleep(600);
    const t0 = Date.now();
    await page.evaluate('window.__debugMetrics.resetWindow()');
    await sleep(durationMs);
    const elapsedSec = (Date.now() - t0) / 1000;
    const { metrics, gpuRenderer } = await page.evaluate(
      '({ metrics: window.__debugMetrics.snapshot(), gpuRenderer: window.__probe?.gpuRenderer || "" })'
    );
    const realErrors = metrics.errors.filter((t) => !BENIGN_CONSOLE.some((p) => p.test(t)));
    const sustainedFps = round2(metrics.windowFrames / elapsedSec);
    const p95Fps = metrics.frameTimeMs.p95 > 0 ? round2(1000 / metrics.frameTimeMs.p95) : 0;

    return {
      tier: tierName,
      fixture,
      viewport: `${vpW}x${vpH}`,
      rendererType: metrics.rendererType,
      gpuRenderer,
      particleCount: metrics.particleCount,
      sustainedFps,
      p95Fps,
      frameP50Ms: metrics.frameTimeMs.p50,
      frameP95Ms: metrics.frameTimeMs.p95,
      frameP99Ms: metrics.frameTimeMs.p99,
      updateP95Ms: metrics.updateMs.p95,
      drawsPerRaf: metrics.drawsPerRaf,
      windowFrames: metrics.windowFrames,
      windowDraws: metrics.windowDraws,
      realErrors: realErrors.length
    };
  } finally {
    await page.close();
  }
}

async function main() {
  const watchdog = setTimeout(() => {
    console.error('browser-bench did not finish within 5 minutes');
    process.exit(3);
  }, 300000);
  watchdog.unref();

  const { port, close: closeServer } = await serveStatic();
  let chrome = null;
  let cdp = null;
  try {
    chrome = await launchChrome({ chromePath: option('--chrome'), gpu, windowSize: `${vpW},${vpH}` });
    cdp = await connectCDP(chrome.wsUrl);

    const coldStart = await benchColdStart(cdp, port);
    const tierResults = [];
    for (const tierName of tiers) {
      tierResults.push(await benchTier(cdp, port, tierName, 'bench-hands'));
    }

    const report = {
      gpu,
      viewport: `${vpW}x${vpH}`,
      durationMs,
      coldStart,
      tiers: tierResults
    };

    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log(`# browser-bench (--gpu ${gpu}, viewport ${vpW}x${vpH}, window ${durationMs} ms)\n`);
    console.log(`GPU renderer: ${coldStart.gpuRenderer || '(unavailable)'}\n`);

    console.log('## Cold Start');
    console.log(
      formatTable(
        ['renderer', 'tier', 'camera ms', 'firstPoster ms', 'firstDraw ms', 'mediapipe ms', 'status', 'errors'],
        [
          [
            coldStart.rendererType,
            coldStart.detectedTier,
            coldStart.cameraReadyMs,
            coldStart.firstPosterMs,
            coldStart.firstDrawMs,
            coldStart.mediapipeReadyMs,
            coldStart.mediapipeStatus,
            coldStart.realErrors
          ]
        ]
      )
    );

    console.log('\n## Per-Tier Steady State (bench-hands, 2 hands)');
    console.log(
      formatTable(
        ['tier', 'renderer', 'particles', 'FPS', 'p95 FPS', 'frame p50', 'frame p95', 'frame p99', 'update p95', 'draws/rAF', 'errors'],
        tierResults.map((r) => [
          r.tier,
          r.rendererType,
          r.particleCount,
          r.sustainedFps,
          r.p95Fps,
          `${r.frameP50Ms}ms`,
          `${r.frameP95Ms}ms`,
          `${r.frameP99Ms}ms`,
          `${r.updateP95Ms}ms`,
          r.drawsPerRaf,
          r.realErrors
        ])
      )
    );
  } finally {
    await cdp?.send('Browser.close').catch(() => {});
    cdp?.close();
    await chrome?.close();
    closeServer();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
