#!/usr/bin/env node
// Boots the site in headless Chrome with a fake camera and checks what unit tests can't:
// the WebGL program links (no silent 2D fallback), the poster is one draw call per frame,
// the Canvas 2D fallback works, and resizes, poster swaps and a lost WebGL context recover
// without errors. Prints a JSON report; exits 1 if any check fails.
//
//   node scripts/browser-smoke.mjs [--only webgl|canvas2d|modes] [--chrome /path/to/chrome] [--json]

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

const CHROME_CANDIDATES = [
  option('--chrome'),
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.task': 'application/octet-stream'
};

/** Static server for the repo root, like Cloudflare Pages without the headers. */
function serve() {
  const requests = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = normalize(join(root, path));
    if (!file.startsWith(root)) file = root;
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    const ok = existsSync(file) && statSync(file).isFile();
    requests.push({ path, status: ok ? 200 : 404 });
    if (!ok) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, requests, port: server.address().port })));
}

async function launchChrome() {
  const chrome = CHROME_CANDIDATES.find((path) => existsSync(path));
  if (!chrome) throw new Error('Chrome not found; pass --chrome or set CHROME_PATH');
  const profile = mkdtempSync(join(tmpdir(), 'smoke-chrome-'));
  const proc = spawn(
    chrome,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--autoplay-policy=no-user-gesture-required',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,800',
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  const wsUrl = await new Promise((done, fail) => {
    let buffer = '';
    const timer = setTimeout(() => fail(new Error('Chrome did not start')), 30000);
    proc.stderr.on('data', (chunk) => {
      buffer += chunk;
      const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        done(match[1]);
      }
    });
    proc.on('exit', (code) => fail(new Error(`Chrome exited (${code}): ${buffer.slice(-500)}`)));
  });
  return {
    wsUrl,
    async close() {
      if (proc.exitCode === null) {
        proc.kill('SIGTERM');
        await Promise.race([new Promise((done) => proc.once('exit', done)), sleep(5000)]);
        if (proc.exitCode === null) proc.kill('SIGKILL');
      }
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        // Chrome may still hold files for a moment.
      }
    }
  };
}

/** Minimal Chrome DevTools Protocol client over one flattened browser connection. */
async function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = fail;
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id && pending.has(message.id)) {
      const { done, fail } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) fail(new Error(message.error.message));
      else done(message.result);
    } else if (message.method) {
      for (const listener of listeners) listener(message);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((done, fail) => {
      const id = nextId++;
      // A page stuck in a long task never answers; don't wait forever.
      const timer = setTimeout(() => {
        pending.delete(id);
        fail(new Error(`${method} timed out`));
      }, 60000);
      pending.set(id, {
        done: (value) => (clearTimeout(timer), done(value)),
        fail: (error) => (clearTimeout(timer), fail(error))
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return { send, on: (listener) => listeners.push(listener), close: () => socket.close() };
}

// Runs in the page before any app code.
const INSTRUMENT = (forceCanvas2D) => `(() => {
  const probe = (window.__probe = { errors: [], warnings: [], frames: 0, draws: 0, glDraws: 0, contexts: [], fetches: [] });
  const fetch = window.fetch;
  window.fetch = (input, init) => {
    const url = String(input?.url ?? input);
    const result = fetch(input, init);
    result.then((r) => probe.fetches.push({ url, status: r.status }), () => probe.fetches.push({ url, status: 0 }));
    return result;
  };
  for (const level of ['error', 'warn']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      const text = args.map((a) => (a instanceof Error ? a.name + ': ' + a.message : typeof a === 'object' ? (() => { try { return JSON.stringify(a); } catch { return String(a); } })() : String(a))).join(' ');
      (level === 'error' ? probe.errors : probe.warnings).push(text.slice(0, 300));
      original(...args);
    };
  }
  addEventListener('error', (e) => probe.errors.push('UNCAUGHT ' + e.message));
  addEventListener('unhandledrejection', (e) => probe.errors.push('UNHANDLED ' + (e.reason?.message ?? e.reason)));
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    if (${forceCanvas2D} && /webgl/.test(type)) return null;
    const ctx = getContext.call(this, type, options);
    if (this.classList.contains('poster')) {
      probe.contexts.push({ type, alpha: options?.alpha, ok: Boolean(ctx) });
      if (ctx && /webgl/.test(type)) probe.gl = ctx;
    }
    return ctx;
  };
  for (const proto of [WebGLRenderingContext.prototype, window.WebGL2RenderingContext?.prototype]) {
    if (!proto) continue;
    const drawArrays = proto.drawArrays;
    proto.drawArrays = function (...a) {
      if (this.canvas?.classList?.contains('poster')) probe.glDraws++;
      return drawArrays.apply(this, a);
    };
  }
  const fill = CanvasRenderingContext2D.prototype.fill;
  CanvasRenderingContext2D.prototype.fill = function (...a) {
    if (this.canvas?.classList?.contains('poster')) probe.draws++;
    return fill.apply(this, a);
  };
  const tick = () => { probe.frames++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
})();`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Console noise that is expected in headless Chrome and not a fault of the app.
const BENIGN = [/GPU hand tracking failed/, /XNNPACK/, /^INFO:/, /^W\d{4}/, /^I\d{4}/, /Camera video did not start playing/];

async function runScenario(cdp, port, { name, forceCanvas2D }, checks) {
  const startedAt = Date.now();
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Browser.grantPermissions', { permissions: ['videoCapture'], origin: `http://127.0.0.1:${port}` }).catch(() => {});
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT(Boolean(forceCanvas2D)) });
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });

  const check = (id, pass, detail) => checks.push({ id: `${name}:${id}`, pass: Boolean(pass), detail });

  let started = false;
  const bootDeadline = Date.now() + 30000;
  while (!started && Date.now() < bootDeadline) {
    await sleep(200);
    started = await evaluate(`document.getElementById('splash')?.hidden === true && document.getElementById('camera-error')?.hidden === true`).catch(() => false);
  }
  check('boots', started, 'splash hidden, no error screen within 30 s');

  // Counts frames and draws over at least `ms`, longer (up to 15 s) until 30 frames have run.
  const measure = async (ms) => {
    const read = () => evaluate('({ f: __probe.frames, d: __probe.draws, g: __probe.glDraws })');
    const before = await read();
    const start = Date.now();
    await sleep(ms);
    let after = await read();
    while (after.f - before.f < 30 && Date.now() - start < 15000) {
      await sleep(250);
      after = await read();
    }
    return { frames: after.f - before.f, draws: after.d - before.d, glDraws: after.g - before.g };
  };

  const steady = await measure(2000);
  const contexts = await evaluate('__probe.contexts');
  const live = contexts.filter((c) => c.ok);
  check('opaque-canvas', live.length > 0 && live.every((c) => c.alpha === false), contexts);
  if (forceCanvas2D) {
    check('canvas2d-active', live.some((c) => c.type === '2d'), contexts);
    check('canvas2d-draws', steady.draws > 0, steady);
  } else {
    check('webgl-active', live.some((c) => /webgl/.test(c.type)) && !live.some((c) => c.type === '2d'), contexts);
    const perFrame = steady.frames ? steady.glDraws / steady.frames : 0;
    check('one-draw-per-frame', perFrame > 0.3 && perFrame <= 1.05, { ...steady, perFrame: Number(perFrame.toFixed(2)) });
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
  for (const [width, height] of [[390, 844], [844, 390], [1024, 1366], [320, 568], [1280, 800]]) {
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
    canvas = await evaluate(`(() => { const c = document.querySelector('canvas.poster'); return { w: c.width, h: c.height, cssW: c.style.width, cssH: c.style.height }; })()`);
    if (canvas.cssW === '1280px' && canvas.cssH === '800px') break;
    await sleep(250);
  }
  check('resized-canvas', canvas.cssW === '1280px' && canvas.cssH === '800px' && canvas.w === 2560 && canvas.h === 1600, canvas);
  const after = await measure(1500);
  check('draws-after-stress', forceCanvas2D ? after.draws > 0 : after.glDraws > 0, after);

  let model = null;
  for (let i = 0; i < 60 && !model; i++) {
    model = (await evaluate('__probe.fetches')).find((f) => /\.task(\?|$)/.test(f.url)) ?? null;
    if (!model) await sleep(250);
  }
  await sleep(2000); // give the recognizer time to finish starting or fail
  const { errors, warnings } = await evaluate('({ errors: __probe.errors, warnings: __probe.warnings })');
  const realErrors = errors.filter((text) => !BENIGN.some((pattern) => pattern.test(text)));
  check('no-console-errors', realErrors.length === 0, realErrors.slice(0, 5));
  check('no-webgl-fallback-warning', forceCanvas2D || !warnings.some((w) => /falling back to Canvas 2D/.test(w)), warnings.filter((w) => /WebGL/.test(w)));
  check('hand-tracking-loaded', model?.status === 200 && !errors.some((text) => /Hand tracking (is unavailable|stopped)/.test(text)), {
    model,
    errors: errors.filter((t) => /Hand tracking/.test(t))
  });

  await cdp.send('Target.closeTarget', { targetId });
  if (!args.includes('--json')) console.log(`${name}: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

async function runModesScenario(cdp, port, checks) {
  const startedAt = Date.now();
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Browser.grantPermissions', { permissions: ['videoCapture'], origin: `http://127.0.0.1:${port}` }).catch(() => {});
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT(false) });
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?kiosk=1&debug=1` });

  const check = (id, pass, detail) => checks.push({ id: `modes:${id}`, pass: Boolean(pass), detail });

  let ready = false;
  const deadline = Date.now() + 20000;
  while (!ready && Date.now() < deadline) {
    await sleep(200);
    ready = await evaluate(`document.getElementById('splash')?.hidden === true && Boolean(document.querySelector('.debug-status')?.textContent)`).catch(() => false);
  }

  const state = await evaluate(`(() => {
    const shell = document.querySelector('.app-shell');
    const caption = document.querySelector('.caption');
    const panel = document.querySelector('.debug-panel');
    const status = document.querySelector('.debug-status')?.textContent ?? '';
    return {
      kioskClass: shell?.classList.contains('kiosk') ?? false,
      captionDisplay: caption ? getComputedStyle(caption).display : null,
      hasDebugPanel: Boolean(panel),
      hasDebugStatus: status.includes('canvas ') && status.includes('camera '),
      errors: __probe.errors
    };
  })()`);

  check('kiosk-mode', state.kioskClass && state.captionDisplay === 'none', state);
  check('debug-panel', state.hasDebugPanel && state.hasDebugStatus, { hasDebugPanel: state.hasDebugPanel, hasDebugStatus: state.hasDebugStatus });
  const realErrors = state.errors.filter((text) => !BENIGN.some((pattern) => pattern.test(text)));
  check('no-console-errors', realErrors.length === 0, realErrors.slice(0, 5));

  await cdp.send('Target.closeTarget', { targetId });
  if (!args.includes('--json')) console.log(`modes: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

async function main() {
  const watchdog = setTimeout(() => {
    console.error('browser smoke test did not finish within 10 minutes');
    process.exit(3);
  }, 600000);
  watchdog.unref();
  const { server, requests, port } = await serve();
  let chrome = null;
  let cdp = null;
  const checks = [];
  try {
    chrome = await launchChrome();
    cdp = await connect(chrome.wsUrl);
    for (const scenario of [{ name: 'webgl' }, { name: 'canvas2d', forceCanvas2D: true }]) {
      if (option('--only') && option('--only') !== scenario.name) continue;
      try {
        await runScenario(cdp, port, scenario, checks);
      } catch (error) {
        checks.push({ id: `${scenario.name}:completes`, pass: false, detail: String(error.message ?? error) });
      }
    }
    if (!option('--only') || option('--only') === 'modes') {
      try {
        await runModesScenario(cdp, port, checks);
      } catch (error) {
        checks.push({ id: 'modes:completes', pass: false, detail: String(error.message ?? error) });
      }
    }
    const missing = [...new Set(requests.filter((r) => r.status === 404 && r.path !== '/favicon.ico').map((r) => r.path))];
    checks.push({ id: 'no-404s', pass: missing.length === 0, detail: missing });
  } finally {
    await cdp?.send('Browser.close').catch(() => {});
    cdp?.close();
    await chrome?.close();
    server.close();
  }

  const failed = checks.filter((c) => !c.pass);
  if (args.includes('--json')) {
    console.log(JSON.stringify({ pass: failed.length === 0, checks }, null, 2));
  } else {
    for (const c of checks) console.log(`${c.pass ? 'ok  ' : 'FAIL'} ${c.id}${c.pass ? '' : `  ${JSON.stringify(c.detail)}`}`);
    console.log(failed.length ? `${failed.length} of ${checks.length} checks failed` : `all ${checks.length} checks passed`);
  }
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
