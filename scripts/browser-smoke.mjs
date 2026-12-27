#!/usr/bin/env node
// Boots the site in headless Chrome with a fake camera and checks what unit tests can't:
// the WebGL program links (no silent 2D fallback), the poster is one draw call per frame,
// the Canvas 2D fallback works, and resizes, poster swaps and a lost WebGL context recover
// without errors. Prints a JSON report; exits 1 if any check fails.
//
//   node scripts/browser-smoke.mjs [--only webgl|canvas2d|modes] [--gpu metal|swiftshader] [--chrome /path/to/chrome] [--json]
//
// A Mac uses its GPU and runs the three scenarios together (about 16 s); CI renders in software, one by one.

import { BENIGN_CONSOLE, buildProbeScript, connectCDP, DEFAULT_GPU, launchChrome, openPage, readOptions, serveStatic, sleep, takeBrowserTurn } from './cdp.mjs';

const options = readOptions(
  { only: { type: 'string' }, gpu: { type: 'string', default: DEFAULT_GPU }, chrome: { type: 'string' }, json: { type: 'boolean' } },
  { only: ['webgl', 'canvas2d', 'modes'] }
);

async function runScenario(cdp, port, checks, { name, forceCanvas2D }) {
  const startedAt = Date.now();
  const page = await openPage(cdp, port, {
    initScript: buildProbeScript({ forceCanvas2D: Boolean(forceCanvas2D) }),
    url: `http://127.0.0.1:${port}/`
  });
  const { send, evaluate } = page;
  const check = (id, pass, detail) => checks.push({ id: `${name}:${id}`, pass: Boolean(pass), detail });

  try {
    let started = false;
    const bootDeadline = Date.now() + 30000;
    while (!started && Date.now() < bootDeadline) {
      await sleep(200);
      started = await evaluate(
        `document.getElementById('splash')?.hidden === true && document.getElementById('camera-error')?.hidden === true`
      ).catch(() => false);
    }
    check('boots', started, 'splash hidden, no error screen within 30 s');

    // Counts frames and draws over at least `ms`, longer (up to 15 s) until the counts are `enough`.
    // Software rendering manages 3 to 8 frames a second, so every frame waited for costs CI time.
    const measure = async (ms, enough) => {
      const read = () => evaluate('({ f: __probe.frames, d: __probe.draws, c: __probe.canvas2dClears, g: __probe.glDraws, m: __probe.cameraComposites })');
      const before = await read();
      const start = Date.now();
      for (;;) {
        await sleep(Date.now() - start < ms ? ms : 250);
        const after = await read();
        const counts = {
          frames: after.f - before.f,
          draws: after.d - before.d,
          clears: after.c - before.c,
          glDraws: after.g - before.g,
          composites: after.m - before.m
        };
        if (enough(counts) || Date.now() - start >= 15000) return counts;
      }
    };

    const steady = await measure(2000, (counts) => counts.frames >= 20);
    const contexts = await evaluate('__probe.contexts');
    const live = contexts.filter((c) => c.ok);
    check('opaque-canvas', live.length > 0 && live.every((c) => c.alpha === false), contexts);
    if (forceCanvas2D) {
      check('canvas2d-active', live.some((c) => c.type === '2d'), contexts);
      check('canvas2d-draws', steady.draws > 0 && steady.clears > 0, steady);
    } else {
      check('webgl-active', live.some((c) => /webgl/.test(c.type)) && !live.some((c) => c.type === '2d'), contexts);
      const perFrame = steady.frames ? steady.glDraws / steady.frames : 0;
      check('one-particle-draw-per-frame', perFrame > 0.3 && perFrame <= 1.05, { ...steady, perFrame: Number(perFrame.toFixed(2)) });
    }

    // Stress: rapid poster swaps (Space, Enter, ArrowRight), a burst of resizes, and (WebGL) a lost and restored context.
    const swapKeys = [
      { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 },
      { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
      { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }
    ];
    const captionBefore = await evaluate(`document.querySelector('.caption')?.textContent ?? ''`);
    for (let i = 0; i < 8; i++) {
      const k = swapKeys[i % swapKeys.length];
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
      await sleep(60);
    }
    const captionAfter = await evaluate(`document.querySelector('.caption')?.textContent ?? ''`);
    check('keyboard-poster-swaps', Boolean(captionBefore) && Boolean(captionAfter) && captionAfter !== captionBefore, {
      changed: captionAfter !== captionBefore
    });
    for (const [width, height] of [
      [390, 844],
      [844, 390],
      [1024, 1366],
      [320, 568],
      [1280, 800]
    ]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
      await sleep(250);
    }
    if (!forceCanvas2D) {
      await evaluate(`(async () => {
        const ext = __probe.gl?.getExtension('WEBGL_lose_context');
        if (!ext) return;
        ext.loseContext();
        await new Promise((r) => setTimeout(r, 300));
        ext.restoreContext();
        await new Promise((r) => setTimeout(r, 300));
      })()`);
    }
    // The resize is debounced, and the 2D renderer can keep the main thread busy for a while.
    let canvas;
    for (let i = 0; i < 40; i++) {
      canvas = await evaluate(
        `(() => { const c = document.querySelector('canvas.poster'); return { w: c.width, h: c.height, cssW: c.style.width, cssH: c.style.height }; })()`
      );
      if (canvas.cssW === '1280px' && canvas.cssH === '800px') break;
      await sleep(250);
    }
    check('resized-canvas', canvas.cssW === '1280px' && canvas.cssH === '800px' && canvas.w === 2560 && canvas.h === 1600, canvas);
    const redrawn = (counts) => (forceCanvas2D ? counts.draws : counts.glDraws) > 0;
    // Hand tracking reports an error only after 10 failed detections in a row, at most one per frame and camera picture.
    const after = await measure(1500, (counts) => redrawn(counts) && counts.composites > 1 && counts.frames >= 12);
    check('live-camera-and-hangul-after-stress', after.composites > 1, after);
    check('draws-after-stress', redrawn(after), after);

    let model = null;
    for (let i = 0; i < 60 && !model; i++) {
      model = (await evaluate('__probe.fetches')).find((f) => /\.task(\?|$)/.test(f.url)) ?? null;
      if (!model) await sleep(250);
    }
    // Give the recognizer time to finish starting or fail; the checks above have usually taken that long.
    const modelAge = model ? (await evaluate('performance.now()')) - model.at : 0;
    await sleep(Math.max(0, 5000 - modelAge));
    const { errors, warnings } = await evaluate('({ errors: __probe.errors, warnings: __probe.warnings })');
    const realErrors = errors.filter((text) => !BENIGN_CONSOLE.some((pattern) => pattern.test(text)));
    check('no-console-errors', realErrors.length === 0, realErrors.slice(0, 5));
    check(
      'no-webgl-fallback-warning',
      forceCanvas2D || !warnings.some((w) => /falling back to Canvas 2D/.test(w)),
      warnings.filter((w) => /WebGL/.test(w))
    );
    check('hand-tracking-loaded', model?.status === 200 && !errors.some((text) => /Hand tracking (is unavailable|stopped)/.test(text)), {
      model,
      errors: errors.filter((t) => /Hand tracking/.test(t))
    });
  } finally {
    await page.close();
  }
  if (!options.json) console.log(`${name}: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

async function runModesScenario(cdp, port, checks) {
  const startedAt = Date.now();
  const page = await openPage(cdp, port, {
    initScript: buildProbeScript({ forceCanvas2D: false }),
    url: `http://127.0.0.1:${port}/?kiosk=1&debug=1`
  });
  const { evaluate } = page;
  const check = (id, pass, detail) => checks.push({ id: `modes:${id}`, pass: Boolean(pass), detail });

  try {
    let ready = false;
    const deadline = Date.now() + 20000;
    while (!ready && Date.now() < deadline) {
      await sleep(200);
      ready = await evaluate(
        `document.getElementById('splash')?.hidden === true && Boolean(document.querySelector('.debug-status')?.textContent)`
      ).catch(() => false);
    }

    const state = await evaluate(`(() => {
      const shell = document.querySelector('.app-shell');
      const caption = document.querySelector('.caption');
      const panel = document.querySelector('.debug-panel');
      const status = document.querySelector('.debug-status')?.textContent ?? '';
      const metrics = window.__debugMetrics?.snapshot?.() ?? null;
      return {
        kioskClass: shell?.classList.contains('kiosk') ?? false,
        captionDisplay: caption ? getComputedStyle(caption).display : null,
        hasDebugPanel: Boolean(panel),
        hasDebugStatus: status.includes('canvas ') && status.includes('camera '),
        hasDebugMetrics: Boolean(metrics && typeof metrics.particleCount === 'number' && metrics.tier),
        errors: __probe.errors
      };
    })()`);

    check('kiosk-mode', state.kioskClass && state.captionDisplay === 'none', state);
    check('debug-panel', state.hasDebugPanel && state.hasDebugStatus && state.hasDebugMetrics, {
      hasDebugPanel: state.hasDebugPanel,
      hasDebugStatus: state.hasDebugStatus,
      hasDebugMetrics: state.hasDebugMetrics
    });
    const realErrors = state.errors.filter((text) => !BENIGN_CONSOLE.some((pattern) => pattern.test(text)));
    check('no-console-errors', realErrors.length === 0, realErrors.slice(0, 5));
  } finally {
    await page.close();
  }

  // Hand tracking is megabytes: nothing of it may load while the camera prompt is still unanswered.
  const waiting = await openPage(cdp, port, {
    initScript: buildProbeScript({ forceCanvas2D: false }) + ';navigator.mediaDevices.getUserMedia = () => new Promise(() => {});'
  });
  // Every request as it is sent, so a download still running counts too.
  const asked = [];
  cdp.on(({ method, params, sessionId }) => {
    if (method === 'Network.requestWillBeSent' && sessionId === waiting.sessionId) asked.push(new URL(params.request.url).pathname);
  });
  try {
    await waiting.send('Network.enable');
    await waiting.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    let drawn = false;
    const deadline = Date.now() + 20000;
    while (!drawn && Date.now() < deadline) {
      await sleep(200);
      drawn = await waiting.evaluate(`document.getElementById('splash')?.hidden === true && __probe.glDraws > 3`).catch(() => false);
    }
    await sleep(500);
    const early = asked.filter((path) => /^\/(models|vendor)\/|gesture\.js$/.test(path));
    check('no-hand-tracking-before-camera', drawn && asked.includes('/src/main.js') && early.length === 0, { drawn, requests: asked.length, early });
  } finally {
    await waiting.close();
  }
  if (!options.json) console.log(`modes: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

const SCENARIOS = {
  webgl: (...run) => runScenario(...run, { name: 'webgl' }),
  canvas2d: (...run) => runScenario(...run, { name: 'canvas2d', forceCanvas2D: true }),
  modes: runModesScenario
};

async function main() {
  const { requests, port, close: closeServer } = await serveStatic();
  const names = options.only ? [options.only] : Object.keys(SCENARIOS);

  /** Runs one scenario in its own Chrome and returns its checks. */
  const run = async (name) => {
    const checks = [];
    // Without a real GPU, Chrome draws Canvas 2D through the emulated one, about five times slower than on the CPU directly.
    const extraFlags = name === 'canvas2d' && options.gpu === 'swiftshader' ? ['--disable-accelerated-2d-canvas'] : [];
    const chrome = await launchChrome({ chromePath: options.chrome, gpu: options.gpu, extraFlags });
    let cdp = null;
    try {
      cdp = await connectCDP(chrome.wsUrl);
      await SCENARIOS[name](cdp, port, checks).catch((error) => {
        checks.push({ id: `${name}:completes`, pass: false, detail: String(error.message ?? error) });
      });
    } finally {
      await cdp?.close();
      await chrome.close();
    }
    return checks;
  };

  const checks = [];
  try {
    await takeBrowserTurn(options.gpu === 'metal' ? 120 : 300);
    if (options.gpu === 'metal') checks.push(...(await Promise.all(names.map(run))).flat());
    else for (const name of names) checks.push(...(await run(name)));
    const missing = [...new Set(requests.filter((r) => r.status === 404 && r.path !== '/favicon.ico').map((r) => r.path))];
    checks.push({ id: 'no-404s', pass: missing.length === 0, detail: missing });
  } finally {
    closeServer();
  }

  const failed = checks.filter((c) => !c.pass);
  if (options.json) {
    console.log(JSON.stringify({ pass: failed.length === 0, checks }, null, 2));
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
