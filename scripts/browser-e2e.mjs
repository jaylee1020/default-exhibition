#!/usr/bin/env node
// Comprehensive headless Chrome E2E verification suite using raw CDP + `?replay=<fixture>`.
// Verifies replay hand/gesture/cooldown/timeout/error/reconnect timelines, camera error UI,
// hidden-tab guards, Canvas 2D fallback & WebGL link-failure recovery, WebGL invariants
// (alpha:false, mediump, fractional `| 0` sampling, context loss/restore, rapid resizes),
// unattended camera and hand-tracking recovery, 60Hz/120Hz step pacing, non-solid rendering,
// and pixel delta on repulsion & poster swaps.
//
//   node scripts/browser-e2e.mjs [--only <suite>] [--gpu metal|swiftshader] [--chrome /path] [--json]

import {
  analyzeImage,
  BENIGN_CONSOLE,
  buildProbeScript,
  compareImages,
  connectCDP,
  DEFAULT_GPU,
  launchChrome,
  openPage,
  readOptions,
  serveStatic,
  sleep
} from './cdp.mjs';

const SUITES = {
  'replay-full': suiteReplayFull,
  'victory-cooldown': suiteVictoryCooldown,
  'camera-visibility': suiteCameraAndVisibility,
  'webgl-invariants': suiteWebGLInvariants,
  'canvas2d-fallback': suiteCanvas2DFallback,
  'step-pacing': suiteStepPacing,
  'prod-default': suiteProdZeroOverhead,
  'touch-fallback': suiteTouchFallback,
  'auto-recovery': suiteAutoRecovery
};
const options = readOptions(
  { only: { type: 'string' }, gpu: { type: 'string', default: DEFAULT_GPU }, chrome: { type: 'string' }, json: { type: 'boolean' } },
  { only: Object.keys(SUITES) }
);
const asJson = options.json;

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  return last;
}

async function waitBooted(page, timeoutMs = 20000) {
  return waitFor(
    () =>
      page
        .evaluate(
          `document.getElementById('splash')?.hidden === true && document.getElementById('camera-error')?.hidden === true && (window.__debugMetrics?.draws ?? 0) > 2`
        )
        .catch(() => false),
    { timeoutMs, intervalMs: 120 }
  );
}

function filterRealErrors(errors, extraAllowed = []) {
  const patterns = [...BENIGN_CONSOLE, ...extraAllowed];
  return (errors ?? []).filter((text) => !patterns.some((p) => p.test(text)));
}

/** 1. Full choreographed `?replay=full` timeline + deterministic pixel-delta checks. */
async function suiteReplayFull(cdp, port, checks) {
  const startedAt = Date.now();
  const check = (id, pass, detail) => checks.push({ id: `replay-full:${id}`, pass: Boolean(pass), detail });

  // 1a. Visual non-solid & pixel delta verification under controlled manual replay (no screenshot timing race).
  const visPage = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=manual&debug=1&tier=default&seed=1337`,
    viewport: { width: 960, height: 600, dpr: 1 }
  });
  try {
    const booted = await waitBooted(visPage);
    check('boots', booted, 'splash hidden and drawing');
    await sleep(250);
    const baselinePng = await visPage.screenshotPng();
    const baselineAnalysis = analyzeImage(baselinePng);
    check('non-solid-poster', baselineAnalysis.isNonSolid, baselineAnalysis);

    // Inject a hand right at the center of the poster and wait for particles to scatter.
    await visPage.evaluate(`(() => {
      const hand = Array.from({ length: 21 }, (_, i) => ({
        x: 0.42 + (i % 5) * 0.04,
        y: 0.42 + Math.floor(i / 5) * 0.04,
        z: 0
      }));
      window.__replay.setOverride({ hands: [hand], gestures: ['Open_Palm'] });
    })()`);
    const repelled = await waitFor(
      () => visPage.evaluate('window.__debugMetrics.snapshot().hands.repellerCount === 21'),
      { timeoutMs: 5000, intervalMs: 60 }
    );
    check('hand-appear-repel', Boolean(repelled), { repelled });
    await sleep(350);
    const repelPng = await visPage.screenshotPng();
    const repelDelta = compareImages(baselinePng, repelPng);
    check('repel-pixel-delta', repelDelta.changedPixels > 20, repelDelta);

    // Swap poster and verify pixel delta.
    await visPage.evaluate('window.__replay.clearOverride(); window.__replay.nextPoster();');
    await sleep(350);
    const swapPng = await visPage.screenshotPng();
    const swapDelta = compareImages(baselinePng, swapPng);
    check('swap-pixel-delta', swapDelta.changedPixels > 50, swapDelta);
  } finally {
    await visPage.close();
  }

  // 1b. Run the full autonomous `?replay=full` choreographed scenario start-to-finish.
  const page = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=full&debug=1&tier=default&seed=1337`,
    viewport: { width: 1280, height: 800, dpr: 2 }
  });

  try {
    await waitBooted(page);
    const finished = await waitFor(
      () =>
        page.evaluate(
          `(() => {
            const r = window.__replay?.getState();
            const m = window.__debugMetrics?.snapshot();
            return r?.closed === true && m?.mediapipeStatus === 'stopped' ? { r, m } : null;
          })()`
        ),
      { timeoutMs: 20000, intervalMs: 150 }
    );
    const r = finished?.r;
    const m = finished?.m;

    check(
      'victory-hold-swaps-poster',
      Boolean(m) &&
        m.events.victoryTriggers === 1 &&
        m.events.posterSwaps === 1 &&
        Boolean(m.firstPosterText) &&
        m.posterText !== m.firstPosterText,
      {
        swaps: m?.events?.posterSwaps,
        victories: m?.events?.victoryTriggers,
        changed: m?.posterText !== m?.firstPosterText
      }
    );
    check(
      'cooldown-blocks-duplicate',
      Boolean(r) &&
        r.milestones.swapsBeforeCooldownBlock === 1 &&
        r.milestones.swapsAfterCooldownBlock === 1 &&
        m.events.victoryTriggers === 1,
      { milestones: r?.milestones, events: m?.events }
    );
    check(
      'hands-timeout-clears',
      Boolean(r) && r.milestones.maxRepellers === 21 && r.milestones.clearedDuringFreeze === true,
      r?.milestones ?? null
    );
    check(
      'camera-reconnect-and-rvfc',
      Boolean(r) && r.cameraOpens >= 2 && r.postReconnectDetects >= 4 && m.events.cameraReconnects >= 1,
      {
        cameraOpens: r?.cameraOpens,
        postReconnectDetects: r?.postReconnectDetects,
        cameraReconnects: m?.events?.cameraReconnects
      }
    );

    const warnTrackingCount = (m?.warnings ?? []).filter((w) => w.includes('Hand tracking error:')).length;
    const stopErrorCount = (m?.errors ?? []).filter((e) => e.includes('Hand tracking stopped:')).length;
    check(
      'tracking-errors-safe-stop',
      Boolean(r) && r.closed === true && r.errorThrows === 10 && warnTrackingCount === 1 && stopErrorCount === 1,
      {
        closed: r?.closed,
        errorThrows: r?.errorThrows,
        warnTrackingCount,
        stopErrorCount
      }
    );

    // Confirm poster animation continues smoothly after tracking stopped.
    const drawsBefore = m?.draws ?? 0;
    await sleep(500);
    const drawsAfter = await page.evaluate('window.__debugMetrics.snapshot().draws');
    check('animates-after-tracking-stop', drawsAfter - drawsBefore >= 10, { drawsBefore, drawsAfter });

    const realErrors = filterRealErrors(m?.errors, [/Hand tracking stopped:/]);
    check('no-unexpected-errors', realErrors.length === 0, realErrors);
  } finally {
    await page.close();
  }
  if (!asJson) console.log(`replay-full: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

/** 2. Victory cooldown expiry check (`?replay=victory-cooldown`). */
async function suiteVictoryCooldown(cdp, port, checks) {
  const startedAt = Date.now();
  const check = (id, pass, detail) => checks.push({ id: `victory-cooldown:${id}`, pass: Boolean(pass), detail });
  const page = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=victory-cooldown&debug=1&tier=default&seed=42`,
    viewport: { width: 1280, height: 800, dpr: 2 }
  });
  try {
    await waitBooted(page);
    const done = await waitFor(
      () =>
        page.evaluate(
          `(() => {
            const r = window.__replay?.getState();
            const m = window.__debugMetrics?.snapshot();
            return r?.done ? { r, m } : null;
          })()`
        ),
      { timeoutMs: 12000, intervalMs: 120 }
    );
    check(
      'triggers-before-and-after-cooldown',
      Boolean(done) && done.m.events.victoryTriggers === 2 && done.m.events.posterSwaps === 2,
      done?.m?.events ?? null
    );
    const realErrors = filterRealErrors(done?.m?.errors);
    check('no-errors', realErrors.length === 0, realErrors);
  } finally {
    await page.close();
  }
  if (!asJson) console.log(`victory-cooldown: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

/** 3. Camera errors (`OverconstrainedError` retry, `NotAllowedError`, `NotFoundError`) + hidden->visible guards. */
async function suiteCameraAndVisibility(cdp, port, checks) {
  const startedAt = Date.now();
  const check = (id, pass, detail) => checks.push({ id: `camera-visibility:${id}`, pass: Boolean(pass), detail });

  // 3a. OverconstrainedError fallback retry succeeds.
  const overPage = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=camera-overconstrained&debug=1&tier=default`,
    viewport: { width: 1280, height: 800, dpr: 2 }
  });
  try {
    const ok = await waitBooted(overPage);
    const state = await overPage.evaluate('({ r: window.__replay.getState(), m: window.__debugMetrics.snapshot() })');
    check(
      'overconstrained-retries-and-boots',
      ok && state.r.cameraOpens === 1 && state.r.constraintsCount === 2 && state.m.warnings.some((w) => w.includes('retrying with defaults')),
      { cameraOpens: state.r.cameraOpens, constraintsCount: state.r.constraintsCount }
    );
  } finally {
    await overPage.close();
  }

  // 3b. Fatal camera errors show `#camera-error` with expected title, raw code, and touch fallback button.
  for (const [errName, expectedTitle] of [
    ['NotAllowedError', 'CAMERA ACCESS NEEDED'],
    ['NotFoundError', 'NO CAMERA FOUND']
  ]) {
    const errPage = await openPage(cdp, port, {
      initScript: buildProbeScript(),
      url: `http://127.0.0.1:${port}/?replay=camera-error-${errName}&debug=1`,
      grantCamera: false
    });
    try {
      const shown = await waitFor(
        () =>
          errPage
            .evaluate(
              `(() => {
                const el = document.getElementById('camera-error');
                if (!el || el.hidden) return null;
                return {
                  splashHidden: document.getElementById('splash')?.hidden,
                  title: document.getElementById('error-title')?.textContent,
                  code: document.getElementById('error-code')?.textContent,
                  useTouchHidden: document.getElementById('use-touch')?.hidden
                };
              })()`
            )
            .catch(() => null),
        { timeoutMs: 8000, intervalMs: 100 }
      );
      check(
        `error-ui-${errName}`,
        Boolean(shown) &&
          shown.splashHidden === true &&
          shown.title === expectedTitle &&
          shown.code === errName &&
          shown.useTouchHidden === false,
        shown
      );
      const covered = await errPage.evaluate(`(() => {
        const caption = () => document.querySelector('.caption')?.textContent ?? '';
        const before = caption();
        window.__replay.nextPoster();
        return { same: caption() === before, swaps: window.__debugMetrics.snapshot().events.posterSwaps };
      })()`);
      check(`error-screen-pauses-posters-${errName}`, covered.same && covered.swaps === 0, covered);
    } finally {
      await errPage.close();
    }
  }

  // 3c. A backdrop that throws is dropped; the poster keeps drawing.
  const dropPage = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=manual&debug=1&tier=default&seed=5`,
    viewport: { width: 1280, height: 800, dpr: 1 }
  });
  try {
    await waitBooted(dropPage);
    await waitFor(() => dropPage.evaluate('__probe.cameraComposites > 0'), { timeoutMs: 5000 });
    const draws = await dropPage.evaluate(`(() => {
      CanvasRenderingContext2D.prototype.getImageData = () => { throw new RangeError('Simulated out of memory'); };
      return window.__debugMetrics.snapshot().draws;
    })()`);
    const kept = await waitFor(
      () =>
        dropPage.evaluate(`(() => {
          const m = window.__debugMetrics.snapshot();
          const warned = m.warnings.filter((w) => w.includes('Backdrop stopped')).length;
          return warned && m.draws > ${draws} + 20 ? { warned, errors: m.errors } : null;
        })()`),
      { timeoutMs: 5000 }
    );
    check('backdrop-failure-keeps-poster', kept?.warned === 1 && filterRealErrors(kept.errors).length === 0, kept);
  } finally {
    await dropPage.close();
  }

  // 3d. Tab hidden -> visible: poster swap paused and camera off while hidden, reconnected once visible.
  const visPage = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=manual&debug=1&tier=default&seed=99`,
    viewport: { width: 1280, height: 800, dpr: 2 }
  });
  const coverTab = await cdp.send('Target.createTarget', { url: 'about:blank' });
  try {
    // Opening the cover tab hid the app, which only opens the camera while it is visible.
    await cdp.send('Target.activateTarget', { targetId: visPage.targetId });
    await waitBooted(visPage);
    await waitFor(() => visPage.evaluate(`window.__replay.getState().trackState === 'live'`), { timeoutMs: 5000 });
    await cdp.send('Target.activateTarget', { targetId: coverTab.targetId });
    await sleep(200);
    const hiddenCheck = await visPage.evaluate(`(() => {
      const beforeText = document.querySelector('.caption')?.textContent ?? '';
      const hidden = document.hidden;
      window.__replay.nextPoster();
      const afterText = document.querySelector('.caption')?.textContent ?? '';
      const swaps = window.__debugMetrics.snapshot().events.posterSwaps;
      window.__replay.disconnectCamera();
      return { hidden, beforeText, afterText, swaps };
    })()`);
    check(
      'hidden-blocks-poster-swap',
      hiddenCheck.hidden === true && hiddenCheck.beforeText === hiddenCheck.afterText && hiddenCheck.swaps === 0,
      hiddenCheck
    );

    // Stay hidden 800ms -> camera must NOT reconnect while hidden.
    await sleep(800);
    const opensWhileHidden = await visPage.evaluate('window.__replay.getState().cameraOpens');
    check('hidden-defers-camera-reconnect', opensWhileHidden === 1, { opensWhileHidden });

    // Bring app tab back to foreground -> camera reconnects immediately (<1.5s, skipping 3s delay),
    // and poster swap now works.
    await cdp.send('Target.activateTarget', { targetId: visPage.targetId });
    const reconnected = await waitFor(
      () => visPage.evaluate('window.__replay.getState().cameraOpens >= 2 && document.hidden === false'),
      { timeoutMs: 2500, intervalMs: 100 }
    );
    check('visible-reconnects-immediately', Boolean(reconnected), { reconnected });

    const visibleSwap = await visPage.evaluate(`(() => {
      const beforeText = document.querySelector('.caption')?.textContent ?? '';
      window.__replay.nextPoster();
      const afterText = document.querySelector('.caption')?.textContent ?? '';
      const swaps = window.__debugMetrics.snapshot().events.posterSwaps;
      return { changed: beforeText !== afterText, swaps };
    })()`);
    check('visible-allows-poster-swap', visibleSwap.changed && visibleSwap.swaps === 1, visibleSwap);
  } finally {
    await cdp.send('Target.closeTarget', { targetId: coverTab.targetId }).catch(() => {});
    await visPage.close();
  }

  // 3e. A camera frame skipped while idle must not count as a new one when a hidden tab returns.
  // The test calls the animation and camera frame callbacks itself; a hidden tab gets neither.
  const idlePage = await openPage(cdp, port, {
    initScript: `(() => {
      let id = 0;
      const frames = new Map();
      let onVideoFrame = null;
      window.requestAnimationFrame = (cb) => (frames.set(++id, cb), id);
      window.cancelAnimationFrame = (handle) => frames.delete(handle);
      HTMLVideoElement.prototype.requestVideoFrameCallback = (cb) => ((onVideoFrame = cb), ++id);
      HTMLVideoElement.prototype.cancelVideoFrameCallback = () => (onVideoFrame = null);
      window.__step = (now, { cameraFrame }) => {
        if (cameraFrame) onVideoFrame();
        const due = [...frames.values()];
        frames.clear();
        for (const cb of due) cb(now);
        const { detectCalls } = window.__replay.getState();
        const { repellerCount } = window.__replay.getEngineStats();
        return { detectCalls, repellerCount, victories: window.__debugMetrics.snapshot().events.victoryTriggers };
      };
    })()`,
    url: `http://127.0.0.1:${port}/?replay=manual&debug=1&tier=default&seed=7`,
    viewport: { width: 640, height: 400, dpr: 1 }
  });
  try {
    const tracking = await waitFor(
      () => idlePage.evaluate('__step(performance.now(), { cameraFrame: true }).detectCalls > 0').catch(() => false)
    );
    const seen = await idlePage.evaluate(`(() => {
      const idle = performance.now() + 11000;
      const before = __step(idle, { cameraFrame: true });
      const hand = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
      window.__replay.setOverride({ hands: [hand], gestures: ['Victory'] });
      const skipped = __step(idle + 40, { cameraFrame: true });
      const back = idle + 5000;
      return {
        before,
        skipped,
        returned: __step(back, { cameraFrame: false }),
        fresh: __step(back + 160, { cameraFrame: true }),
        fresh40ms: __step(back + 200, { cameraFrame: true }),
        fresh200ms: __step(back + 360, { cameraFrame: true })
      };
    })()`);
    check('idle-skips-camera-frame', tracking && seen.skipped.detectCalls === seen.before.detectCalls, seen);
    check(
      'idle-skipped-frame-stays-unused',
      seen.returned.detectCalls === seen.before.detectCalls && seen.returned.repellerCount === 0,
      seen.returned
    );
    check('idle-return-needs-full-victory-hold', seen.fresh40ms.victories === 0 && seen.fresh200ms.victories === 1, seen);
  } finally {
    await idlePage.close();
  }
  if (!asJson) console.log(`camera-visibility: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

/** 4. WebGL invariants: alpha:false, mediump shaders, fractional `| 0` sampling, rapid resize, context loss/restore. */
async function suiteWebGLInvariants(cdp, port, checks) {
  const startedAt = Date.now();
  const check = (id, pass, detail) => checks.push({ id: `webgl-invariants:${id}`, pass: Boolean(pass), detail });
  // Mobile portrait viewport + ultra tier gives fractional spacing 1.15 (exercises `| 0` sampling).
  const page = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=bench-idle&debug=1&tier=ultra&seed=2025`,
    viewport: { width: 390, height: 844, dpr: 2 }
  });

  try {
    await waitBooted(page);
    await sleep(400);
    const state = await page.evaluate(`(() => ({
      contexts: window.__probe.contexts,
      shaders: window.__probe.shaders,
      metrics: window.__debugMetrics.snapshot()
    }))()`);

    const liveContexts = state.contexts.filter((c) => c.ok);
    check('alpha-false', liveContexts.length > 0 && liveContexts.every((c) => c.alpha === false), liveContexts);
    const hasMediumpFrag = state.shaders.some((s) => /precision\s+mediump\s+float\s*;/.test(s));
    const mediumpPointSizeCount = state.shaders.filter((s) => /uniform\s+mediump\s+float\s+pointSize\s*;/.test(s)).length;
    check('mediump-precision', hasMediumpFrag && mediumpPointSizeCount >= 2, { hasMediumpFrag, mediumpPointSizeCount });
    check(
      'fractional-sampling-tier-ultra',
      state.metrics.tier === 'ultra' && state.metrics.rendererType === 'webgl' && state.metrics.particleCount > 500,
      { tier: state.metrics.tier, rendererType: state.metrics.rendererType, particleCount: state.metrics.particleCount }
    );
    check(
      'webgl-draw-count-aligned',
      Math.abs(state.metrics.drawBreakdown.frameDraws - state.metrics.drawBreakdown.glDrawArrays) <= 1,
      state.metrics.drawBreakdown
    );

    const fractionalPng = await page.screenshotPng();
    const fractionalAnalysis = analyzeImage(fractionalPng);
    check('fractional-non-solid', fractionalAnalysis.isNonSolid, fractionalAnalysis);

    // Rapid resize burst.
    for (const [width, height] of [
      [844, 390],
      [1024, 768],
      [320, 568],
      [1280, 800]
    ]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
      await sleep(180);
    }
    const resized = await waitFor(
      () =>
        page.evaluate(
          `(() => {
            const c = document.querySelector('canvas.poster');
            return c && c.style.width === '1280px' && c.style.height === '800px'
              ? { w: c.width, h: c.height, cssW: c.style.width, cssH: c.style.height }
              : null;
          })()`
        ),
      { timeoutMs: 8000, intervalMs: 120 }
    );
    check('rapid-resize-settles', Boolean(resized) && resized.w === 2560 && resized.h === 1600, resized);

    // Context loss -> draws pause -> context restore -> draws resume.
    const lossInfo = await page.evaluate(`(async () => {
      const ext = window.__probe.gl?.getExtension('WEBGL_lose_context');
      if (!ext) return { supported: false };
      ext.loseContext();
      await new Promise((r) => setTimeout(r, 150));
      const drawsDuringLossStart = window.__debugMetrics.snapshot().draws;
      await new Promise((r) => setTimeout(r, 250));
      const drawsDuringLossEnd = window.__debugMetrics.snapshot().draws;
      ext.restoreContext();
      await new Promise((r) => setTimeout(r, 350));
      const snap = window.__debugMetrics.snapshot();
      return {
        supported: true,
        pausedDuringLoss: drawsDuringLossEnd === drawsDuringLossStart,
        resumedAfterRestore: snap.draws > drawsDuringLossEnd,
        losses: snap.events.contextLosses,
        restores: snap.events.contextRestores,
        errors: snap.errors
      };
    })()`);
    check(
      'context-loss-and-restore',
      lossInfo.supported &&
        lossInfo.pausedDuringLoss &&
        lossInfo.resumedAfterRestore &&
        lossInfo.losses === 1 &&
        lossInfo.restores === 1,
      lossInfo
    );
    const postRestorePng = await page.screenshotPng();
    check('post-restore-non-solid', analyzeImage(postRestorePng).isNonSolid, analyzeImage(postRestorePng));
    const realErrors = filterRealErrors(lossInfo.errors);
    check('no-errors', realErrors.length === 0, realErrors);
  } finally {
    await page.close();
  }
  if (!asJson) console.log(`webgl-invariants: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

/** 5. Canvas 2D fallback (both unavailable WebGL and WebGL link failure) + unified draw count check. */
async function suiteCanvas2DFallback(cdp, port, checks) {
  const startedAt = Date.now();
  const check = (id, pass, detail) => checks.push({ id: `canvas2d-fallback:${id}`, pass: Boolean(pass), detail });

  // 5a. WebGL unavailable -> direct Canvas 2D fallback.
  const p1 = await openPage(cdp, port, {
    initScript: buildProbeScript({ forceCanvas2D: true }),
    url: `http://127.0.0.1:${port}/?replay=manual&debug=1&tier=default&seed=777`,
    viewport: { width: 480, height: 320, dpr: 1 }
  });
  try {
    await waitBooted(p1);
    await sleep(500);
    const snap = await p1.evaluate('({ contexts: window.__probe.contexts, metrics: window.__debugMetrics.snapshot() })');
    const live = snap.contexts.filter((c) => c.ok);
    check('active-and-opaque', snap.metrics.rendererType === 'canvas2d' && live.every((c) => c.alpha === false), {
      rendererType: snap.metrics.rendererType,
      live
    });
    check(
      '2d-draw-count-aligned',
      snap.metrics.drawBreakdown.frameDraws > 0 &&
        Math.abs(snap.metrics.drawBreakdown.frameDraws - snap.metrics.drawBreakdown.canvas2dClears) <= 1 &&
        snap.metrics.drawBreakdown.canvas2dFills >= snap.metrics.drawBreakdown.frameDraws,
      snap.metrics.drawBreakdown
    );
    const pngBefore = await p1.screenshotPng();
    check('2d-non-solid', analyzeImage(pngBefore).isNonSolid, analyzeImage(pngBefore));
    await p1.evaluate('window.__replay.nextPoster()');
    await sleep(400);
    const pngAfter = await p1.screenshotPng();
    const delta = compareImages(pngBefore, pngAfter);
    check('2d-swap-pixel-delta', delta.changedPixels > 50, delta);
  } finally {
    await p1.close();
  }

  // 5b. WebGL program link failure -> canvas cloned & replaced -> Canvas 2D fallback draws.
  const p2 = await openPage(cdp, port, {
    initScript: buildProbeScript({ forceWebGLLinkFail: true }),
    url: `http://127.0.0.1:${port}/?replay=bench-idle&debug=1&tier=default&seed=888`,
    viewport: { width: 480, height: 320, dpr: 1 }
  });
  try {
    await waitBooted(p2);
    await sleep(400);
    const snap = await p2.evaluate('window.__debugMetrics.snapshot()');
    check(
      'link-fail-falls-back-to-2d',
      snap.rendererType === 'canvas2d' &&
        snap.draws > 3 &&
        snap.warnings.some((w) => w.includes('falling back to Canvas 2D')),
      { rendererType: snap.rendererType, draws: snap.draws, warnings: snap.warnings.filter((w) => /WebGL/.test(w)) }
    );
    const png = await p2.screenshotPng();
    check('link-fail-2d-non-solid', analyzeImage(png).isNonSolid, analyzeImage(png));
  } finally {
    await p2.close();
  }
  if (!asJson) console.log(`canvas2d-fallback: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

/** 6. 60Hz vs 120Hz step pacing (`draws/rAF`). */
async function suiteStepPacing(cdp, port, checks) {
  const startedAt = Date.now();
  const check = (id, pass, detail) => checks.push({ id: `step-pacing:${id}`, pass: Boolean(pass), detail });

  for (const [hz, minRatio, maxRatio] of [
    [60, 0.85, 1.05],
    [120, 0.4, 0.62]
  ]) {
    const page = await openPage(cdp, port, {
      initScript: buildProbeScript({ rafHz: hz }),
      url: `http://127.0.0.1:${port}/?replay=bench-idle&debug=1&tier=default&seed=555`,
      viewport: { width: 800, height: 600, dpr: 1 }
    });
    try {
      await waitBooted(page);
      await sleep(700); // let StepClock's running average frame interval settle
      await page.evaluate('window.__debugMetrics.resetWindow()');
      await sleep(1100);
      const snap = await page.evaluate('window.__debugMetrics.snapshot()');
      check(
        `pacing-${hz}hz`,
        snap.windowFrames >= 30 && snap.drawsPerRaf >= minRatio && snap.drawsPerRaf <= maxRatio,
        { hz, windowFrames: snap.windowFrames, windowDraws: snap.windowDraws, drawsPerRaf: snap.drawsPerRaf }
      );
    } finally {
      await page.close();
    }
  }
  if (!asJson) console.log(`step-pacing: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

/** 7. Production default path has zero replay/debug module requests. */
async function suiteProdZeroOverhead(cdp, port, checks, requests) {
  const startedAt = Date.now();
  const check = (id, pass, detail) => checks.push({ id: `prod-default:${id}`, pass: Boolean(pass), detail });
  const beforeIdx = requests.length;
  const page = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/`,
    viewport: { width: 1280, height: 800, dpr: 2 }
  });
  try {
    const booted = await waitFor(
      () => page.evaluate(`document.getElementById('splash')?.hidden === true`).catch(() => false),
      { timeoutMs: 20000, intervalMs: 150 }
    );
    await sleep(400);
    const fetchedPaths = requests.slice(beforeIdx).map((r) => r.path);
    const hasReplayOrDebug = fetchedPaths.some((p) => p.includes('/src/replay.js') || p.includes('/src/debug.js'));
    const globals = await page.evaluate('({ hasDebug: "__debugMetrics" in window, hasReplay: "__replay" in window })');
    check('no-replay-or-debug-loaded', booted && !hasReplayOrDebug && !globals.hasDebug && !globals.hasReplay, {
      booted,
      hasReplayOrDebug,
      globals
    });
  } finally {
    await page.close();
  }
  if (!asJson) console.log(`prod-default: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

/** 8. Camera-free touch/pointer fallback mode (session-only, explicit opt-in from #camera-error). */
async function suiteTouchFallback(cdp, port, checks) {
  const startedAt = Date.now();
  const check = (id, pass, detail) => checks.push({ id: `touch-fallback:${id}`, pass: Boolean(pass), detail });

  // 8a. Mobile touch flow from OverconstrainedError -> #use-touch -> multi-touch repel -> timeout persistence.
  const mPage = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=camera-error-OverconstrainedError&debug=1&tier=default&seed=1337`,
    viewport: { width: 390, height: 844, dpr: 2, mobile: true },
    grantCamera: false
  });
  try {
    await mPage.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const errUi = await waitFor(
      () =>
        mPage
          .evaluate(
            `(() => {
              const screen = document.getElementById('camera-error');
              const btn = document.getElementById('use-touch');
              const code = document.getElementById('error-code');
              if (!screen || screen.hidden || !btn || btn.hidden) return null;
              const btnRect = btn.getBoundingClientRect();
              const codeRect = code.getBoundingClientRect();
              return {
                title: document.getElementById('error-title')?.textContent,
                code: code?.textContent,
                width: btnRect.width,
                height: btnRect.height,
                belowCode: btnRect.top >= codeRect.bottom - 1
              };
            })()`
          )
          .catch(() => null),
      { timeoutMs: 10000, intervalMs: 100 }
    );
    check(
      'mobile-error-shows-button',
      Boolean(errUi) &&
        errUi.title === 'NO CAMERA AVAILABLE' &&
        errUi.code === 'OverconstrainedError' &&
        errUi.width >= 44 &&
        errUi.height >= 44 &&
        errUi.belowCode,
      errUi
    );

    await mPage.evaluate(`document.getElementById('use-touch').click()`);
    const entered = await waitFor(
      () =>
        mPage
          .evaluate(
            `(() => {
              const m = window.__debugMetrics?.snapshot();
              const errHidden = document.getElementById('camera-error')?.hidden === true;
              const hasClass = document.querySelector('.app-shell')?.classList.contains('touch-mode') === true;
              return errHidden && hasClass && m?.inputMode === 'touch' && m?.draws > 10 ? m : null;
            })()`
          )
          .catch(() => null),
      { timeoutMs: 10000, intervalMs: 100 }
    );
    check(
      'touch-mode-entered',
      Boolean(entered) &&
        entered.inputMode === 'touch' &&
        entered.mediapipeStatus === 'disabled' &&
        entered.hands.trackingActive === false,
      entered ? { inputMode: entered.inputMode, mediapipeStatus: entered.mediapipeStatus, trackingActive: entered.hands.trackingActive } : null
    );

    await sleep(300);
    const baselinePng = await mPage.screenshotPng();
    const baselineAnalysis = analyzeImage(baselinePng);
    check('touch-baseline-non-solid', baselineAnalysis.isNonSolid, baselineAnalysis);

    await mPage.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 195, y: 422, id: 1 }]
    });
    await sleep(80);
    await mPage.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 195, y: 400, id: 1 }]
    });
    const singleTouch = await waitFor(
      () => mPage.evaluate('window.__debugMetrics.snapshot().hands.repellerCount === 1'),
      { timeoutMs: 4000, intervalMs: 50 }
    );
    // Hold longer than HANDS_TIMEOUT (500 ms) to confirm active touch is never cleared by camera timeout.
    await sleep(650);
    const persistedRepellers = await mPage.evaluate('window.__debugMetrics.snapshot().hands.repellerCount');
    check('touch-persists-past-timeout', Boolean(singleTouch) && persistedRepellers === 1, {
      singleTouch,
      persistedRepellers
    });

    const touchPng = await mPage.screenshotPng();
    const touchDelta = compareImages(baselinePng, touchPng);
    check('touch-repel-pixel-delta', touchDelta.changedPixels > 20, touchDelta);

    await mPage.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { x: 195, y: 400, id: 1 },
        { x: 120, y: 300, id: 2 }
      ]
    });
    const multiTouch = await waitFor(
      () => mPage.evaluate('window.__debugMetrics.snapshot().hands.repellerCount === 2'),
      { timeoutMs: 4000, intervalMs: 50 }
    );
    check('multi-touch-tracks-two-pointers', Boolean(multiTouch), { multiTouch });

    await mPage.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const clearedTouch = await waitFor(
      () => mPage.evaluate('window.__debugMetrics.snapshot().hands.repellerCount === 0'),
      { timeoutMs: 4000, intervalMs: 50 }
    );
    check('touch-end-clears-repellers', Boolean(clearedTouch), { clearedTouch });

    const mobileErrors = filterRealErrors(await mPage.evaluate('window.__debugMetrics.snapshot().errors'), [
      /Simulated OverconstrainedError/,
      /OverconstrainedError/
    ]);
    check('no-mobile-errors', mobileErrors.length === 0, mobileErrors);
  } finally {
    await mPage.close();
  }

  // 8b. Desktop mouse hover/drag, Space poster swap, no click-fullscreen, and reload resets to camera-first.
  const dPage = await openPage(cdp, port, {
    initScript: buildProbeScript(),
    url: `http://127.0.0.1:${port}/?replay=camera-error-NotAllowedError&debug=1&tier=default&seed=1337`,
    viewport: { width: 960, height: 600, dpr: 1 },
    grantCamera: false
  });
  try {
    const readyErr = await waitFor(
      () => dPage.evaluate(`document.getElementById('camera-error')?.hidden === false && document.getElementById('use-touch')?.hidden === false`),
      { timeoutMs: 8000, intervalMs: 100 }
    );
    check('desktop-error-ready', Boolean(readyErr), { readyErr });

    await dPage.evaluate(`document.getElementById('use-touch').click()`);
    await waitFor(
      () => dPage.evaluate(`window.__debugMetrics?.snapshot().inputMode === 'touch' && window.__debugMetrics?.draws > 10`),
      { timeoutMs: 10000, intervalMs: 100 }
    );
    await sleep(300);
    const baselinePng = await dPage.screenshotPng();

    await dPage.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 480, y: 300 });
    const hovered = await waitFor(
      () => dPage.evaluate('window.__debugMetrics.snapshot().hands.repellerCount === 1'),
      { timeoutMs: 4000, intervalMs: 50 }
    );
    await sleep(350);
    const hoverPng = await dPage.screenshotPng();
    const hoverDelta = compareImages(baselinePng, hoverPng);
    check('desktop-hover-repels', Boolean(hovered) && hoverDelta.changedPixels > 20, { hovered, ...hoverDelta });

    await dPage.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 480, y: 300, button: 'left', clickCount: 1 });
    await dPage.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 520, y: 320, button: 'left', buttons: 1 });
    const dragged = await waitFor(
      () => dPage.evaluate('window.__debugMetrics.snapshot().hands.repellerCount === 1'),
      { timeoutMs: 4000, intervalMs: 50 }
    );
    await dPage.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 520, y: 320, button: 'left', clickCount: 1 });
    const released = await waitFor(
      () => dPage.evaluate('window.__debugMetrics.snapshot().hands.repellerCount === 0'),
      { timeoutMs: 4000, intervalMs: 50 }
    );
    const isFullscreen = await dPage.evaluate('Boolean(document.fullscreenElement ?? document.webkitFullscreenElement)');
    check('desktop-drag-and-no-fullscreen', Boolean(dragged) && Boolean(released) && isFullscreen === false, {
      dragged,
      released,
      isFullscreen
    });

    const captionBefore = await dPage.evaluate(`document.querySelector('.caption')?.textContent ?? ''`);
    await dPage.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await dPage.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await sleep(250);
    const afterKey = await dPage.evaluate(`({
      caption: document.querySelector('.caption')?.textContent ?? '',
      swaps: window.__debugMetrics.snapshot().events.posterSwaps,
      errors: window.__debugMetrics.snapshot().errors
    })`);
    check(
      'keyboard-swap-in-touch-mode',
      afterKey.swaps >= 1 && Boolean(afterKey.caption) && afterKey.caption !== captionBefore,
      { swaps: afterKey.swaps, changed: afterKey.caption !== captionBefore }
    );

    const desktopErrors = filterRealErrors(afterKey.errors, [/Simulated NotAllowedError/, /NotAllowedError/]);
    check('no-desktop-errors', desktopErrors.length === 0, desktopErrors);

    await dPage.send('Page.reload');
    const reloadedErr = await waitFor(
      () =>
        dPage
          .evaluate(
            `(() => {
              const el = document.getElementById('camera-error');
              if (!el || el.hidden) return null;
              return {
                code: document.getElementById('error-code')?.textContent,
                useTouchHidden: document.getElementById('use-touch')?.hidden
              };
            })()`
          )
          .catch(() => null),
      { timeoutMs: 10000, intervalMs: 100 }
    );
    check(
      'reload-stays-camera-first',
      Boolean(reloadedErr) && reloadedErr.code === 'NotAllowedError' && reloadedErr.useTouchHidden === false,
      reloadedErr
    );
  } finally {
    await dPage.close();
  }

  if (!asJson) console.log(`touch-fallback: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

/** 9. Unattended recovery: a failed, lost, refused or hidden camera and broken hand tracking all come back. */
async function suiteAutoRecovery(cdp, port, checks) {
  const startedAt = Date.now();
  const check = (id, pass, detail) => checks.push({ id: `auto-recovery:${id}`, pass: Boolean(pass), detail });
  const open = (query, options = {}) =>
    openPage(cdp, port, {
      initScript: buildProbeScript() + (options.initScript ?? ''),
      url: `http://127.0.0.1:${port}/?debug=1&tier=default&seed=7&${query}`,
      viewport: options.viewport ?? { width: 1280, height: 800, dpr: 1 }
    });
  const read = (page) =>
    page.evaluate(`(() => {
      const r = window.__replay.getState();
      const m = window.__debugMetrics.snapshot();
      const shown = (id) => document.getElementById(id)?.hidden === false;
      return {
        error: shown('camera-error') ? document.getElementById('error-code').textContent : null,
        reconnecting: shown('error-status'),
        caption: document.querySelector('.caption').textContent,
        asked: r.constraintsCount, opens: r.cameraOpens, track: r.trackState,
        detects: r.detectCalls, recognizers: r.recognizersCreated,
        draws: m.draws, composites: window.__probe.cameraComposites, status: m.mediapipeStatus,
        swaps: m.events.posterSwaps, errors: m.errors
      };
    })()`);
  /** Waits until `test(state)` holds, and returns that state with the ms it took, or null. */
  const until = async (page, test, timeoutMs) => {
    const from = Date.now();
    return waitFor(
      async () => {
        const state = await read(page).catch(() => null);
        return state && test(state) ? { ...state, ms: Date.now() - from } : null;
      },
      { timeoutMs, intervalMs: 60 }
    );
  };
  /** Nothing is drawn, sampled or swapped while the error screen covers the poster. */
  const isIdle = async (page) => {
    const before = await read(page);
    await sleep(900);
    const after = await read(page);
    const idle = after.draws === before.draws && after.composites === before.composites && after.caption === before.caption;
    return { idle, before: before.draws, after: after.draws };
  };
  const isRunning = (from) => (s) => s.error === null && s.draws > from.draws + 10 && s.detects > from.detects + 3 && s.composites > from.composites;

  // 9a. No camera at start (desktop and phone width): the error screen says it is reconnecting, the
  // loops behind it stop, and the same poster comes back once the camera works.
  for (const [label, viewport] of [
    ['desktop', { width: 1280, height: 800, dpr: 1 }],
    ['phone', { width: 390, height: 844, dpr: 2, mobile: true }]
  ]) {
    const page = await open('replay=camera-error-NotReadableError', { viewport });
    try {
      const failed = await until(page, (s) => s.error, 10000);
      check(`${label}-start-failure-shown`, failed?.error === 'NotReadableError' && failed.reconnecting, failed);
      const idle = await isIdle(page);
      check(`${label}-idle-while-retrying`, idle.idle, idle);
      const retried = await until(page, (s) => s.asked >= 2, 4000);
      check(`${label}-retries-by-itself`, retried?.error === 'NotReadableError', retried);
      await page.evaluate('window.__replay.setCameraError(null)');
      const back = await until(page, isRunning(retried ?? failed), 8000);
      check(`${label}-returns-to-poster`, back?.caption === failed?.caption && back.opens === 1, back);
      const realErrors = filterRealErrors(back?.errors, [/Simulated NotReadableError/]);
      check(`${label}-no-unexpected-errors`, back && realErrors.length === 0, realErrors);
    } finally {
      await page.close();
    }
  }

  // 9b. Disconnect while running. A camera back within the first retry never shows the error
  // screen; one that stays away does, until it is back.
  const lostPage = await open('replay=manual');
  try {
    await waitBooted(lostPage);
    const start = await until(lostPage, (s) => s.detects > 3 && s.composites > 0, 8000);
    let sawError = false;
    await lostPage.evaluate('window.__replay.disconnectCamera()');
    const blip = await until(lostPage, (s) => ((sawError ||= s.error !== null), s.opens === 2 && isRunning(start)(s)), 6000);
    check('short-disconnect-keeps-poster', blip && !sawError && blip.ms >= 1500, { sawError, ms: blip?.ms });

    await lostPage.evaluate(`window.__replay.setCameraError('NotFoundError'); window.__replay.disconnectCamera()`);
    const lost = await until(lostPage, (s) => s.error, 9000);
    check('long-disconnect-shows-error', lost?.error === 'NotFoundError' && lost.reconnecting, lost);
    const idle = await isIdle(lostPage);
    check('long-disconnect-idle', idle.idle, idle);
    await lostPage.evaluate('window.__replay.setCameraError(null)');
    const back = await until(lostPage, isRunning(await read(lostPage)), 20000);
    check('long-disconnect-recovers', back?.opens === 3 && back.caption === lost?.caption, back);
  } finally {
    await lostPage.close();
  }

  // 9c. A refused camera keeps its screen as it was, isn't asked for again while it is refused, and
  // comes back after it is allowed. The few-minute wait runs 100 times faster here.
  const refusedPage = await open('replay=camera-error-NotAllowedError', {
    initScript: `
      window.__permission = 'denied';
      navigator.permissions.query = async () => ({ state: window.__permission });
      const realTimeout = window.setTimeout;
      window.setTimeout = (fn, ms, ...rest) => realTimeout(fn, ms >= 100000 ? ms / 100 : ms, ...rest);`
  });
  try {
    const shown = await until(refusedPage, (s) => s.error, 10000);
    check('refused-screen-unchanged', shown?.error === 'NotAllowedError' && !shown.reconnecting, shown);
    await sleep(4200); // two checks
    const later = await read(refusedPage);
    check('refused-is-not-asked-again', later.asked === 1 && later.error === 'NotAllowedError' && later.draws === shown?.draws, later);
    await refusedPage.evaluate(`window.__permission = 'granted'; window.__replay.setCameraError(null)`);
    const back = await until(refusedPage, isRunning(later), 6000);
    check('allowed-later-recovers', back, back);
  } finally {
    await refusedPage.close();
  }

  // 9d. The camera is off while the tab is hidden and back on when it is shown.
  const hiddenPage = await open('replay=manual');
  const coverTab = await cdp.send('Target.createTarget', { url: 'about:blank' });
  try {
    await cdp.send('Target.activateTarget', { targetId: hiddenPage.targetId });
    await waitBooted(hiddenPage);
    const running = await until(hiddenPage, (s) => s.track === 'live' && s.detects > 3, 8000);
    await cdp.send('Target.activateTarget', { targetId: coverTab.targetId });
    const off = await until(hiddenPage, (s) => s.track === 'ended', 3000);
    await sleep(2500);
    const stillOff = await read(hiddenPage);
    check('hidden-turns-camera-off', running && off && stillOff.track === 'ended' && stillOff.opens === running.opens, stillOff);
    await cdp.send('Target.activateTarget', { targetId: hiddenPage.targetId });
    const back = await until(hiddenPage, (s) => s.track === 'live' && isRunning(stillOff)(s), 4000);
    check('shown-turns-camera-on', back?.opens === running?.opens + 1, back);
  } finally {
    await cdp.send('Target.closeTarget', { targetId: coverTab.targetId }).catch(() => {});
    await hiddenPage.close();
  }

  // 9e. Ten tracking errors in a row: the poster keeps running and a new recognizer takes over.
  const trackPage = await open('replay=manual');
  try {
    await waitBooted(trackPage);
    await until(trackPage, (s) => s.detects > 3, 8000);
    await trackPage.evaluate('window.__replay.setOverride({ throwError: true })');
    const stopped = await until(trackPage, (s) => s.status === 'stopped', 5000);
    await trackPage.evaluate('window.__replay.clearOverride()');
    await sleep(900);
    const meanwhile = await read(trackPage);
    check('tracking-failure-keeps-poster', stopped && meanwhile.error === null && meanwhile.draws > stopped.draws + 10, meanwhile);
    const back = await until(trackPage, (s) => s.recognizers === 2 && s.detects > meanwhile.detects + 5, 5000);
    check('tracking-recovers', back?.status === 'replay', back);
  } finally {
    await trackPage.close();
  }

  // 9f. Choosing touch mode ends the retries: the camera must not come on afterwards.
  const touchPage = await open('replay=camera-error-NotReadableError');
  try {
    await until(touchPage, (s) => s.error, 10000);
    await touchPage.evaluate(`document.getElementById('use-touch').click(); window.__replay.setCameraError(null)`);
    await sleep(3000);
    const state = await read(touchPage);
    check('touch-mode-ends-retries', state.opens === 0 && state.asked === 1 && state.error === null && state.status === 'disabled', state);
  } finally {
    await touchPage.close();
  }
  if (!asJson) console.log(`auto-recovery: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

async function main() {
  const { requests, port, close: closeServer } = await serveStatic();
  const { gpu } = options;
  let chrome = null;
  let cdp = null;
  const checks = [];

  try {
    chrome = await launchChrome({ chromePath: options.chrome, gpu });
    cdp = await connectCDP(chrome.wsUrl);
    for (const [name, suite] of Object.entries(SUITES)) {
      if (options.only && options.only !== name) continue;
      try {
        await suite(cdp, port, checks, requests);
      } catch (error) {
        checks.push({ id: `${name}:completes`, pass: false, detail: String(error.message ?? error) });
      }
    }
    const missing = [...new Set(requests.filter((r) => r.status === 404 && r.path !== '/favicon.ico').map((r) => r.path))];
    checks.push({ id: 'no-404s', pass: missing.length === 0, detail: missing });
  } finally {
    await cdp?.close();
    await chrome?.close();
    closeServer();
  }

  const failed = checks.filter((c) => !c.pass);
  if (asJson) {
    console.log(JSON.stringify({ gpu, pass: failed.length === 0, checks }, null, 2));
  } else {
    for (const c of failed) console.log(`FAIL ${c.id}  ${JSON.stringify(c.detail)}`);
    console.log(failed.length ? `${failed.length} of ${checks.length} checks failed` : `all ${checks.length} checks passed`);
  }
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
