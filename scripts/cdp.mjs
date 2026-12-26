// Shared zero-dependency Chrome DevTools Protocol (CDP), static server, instrumentation,
// and PNG pixel-analysis helpers used by browser-smoke, browser-e2e, and browser-bench.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect as connectSocket, createServer as createSocketServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inflateSync } from 'node:zlib';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** A Mac has a real GPU (four times faster here); CI and other machines render in software. */
export const DEFAULT_GPU = process.platform === 'darwin' && !process.env.CI ? 'metal' : 'swiftshader';

/**
 * Parses `--name value` and `--name=value`. A misspelt option or value ends the run instead of being ignored.
 * `choices` maps an option to its allowed values.
 */
export function readOptions(options, choices = {}) {
  try {
    const { values } = parseArgs({ options });
    for (const [name, allowed] of Object.entries({ gpu: ['metal', 'swiftshader'], ...choices })) {
      if (values[name] !== undefined && !allowed.includes(values[name])) throw new Error(`--${name} must be one of: ${allowed.join(', ')}`);
    }
    return values;
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}

// Console noise that is expected in headless Chrome and not a fault of the app.
export const BENIGN_CONSOLE = [
  /GPU hand tracking failed/,
  /XNNPACK/,
  /^INFO:/,
  /^W\d{4}/,
  /^I\d{4}/,
  /Camera video did not start playing/
];

const DEFAULT_CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
];

const MIME_TYPES = {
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

export function findChrome(explicitPath) {
  const candidates = [explicitPath, process.env.CHROME_PATH, ...DEFAULT_CHROME_CANDIDATES].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('Chrome not found; pass --chrome or set CHROME_PATH');
  return found;
}

/** Static HTTP server for the repo root, like Cloudflare Pages without custom headers. */
export function serveStatic(root = ROOT) {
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
    res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((done) =>
    server.listen(0, '127.0.0.1', () =>
      done({
        server,
        requests,
        port: server.address().port,
        close: () => server.close()
      })
    )
  );
}

const LOCK_PORT = 47815;
// A healthy Chrome answers within a second, even on a busy computer.
const ANSWER_MS = 10000;

/**
 * Lets one process on this computer test in a browser at a time: runs that share the CPU take several times
 * longer and time out. Listening on a port is the lock, so it is released however the holder ends.
 */
export async function acquireBrowserLock({ port = LOCK_PORT, log = console.error, pollMs = 500 } = {}) {
  const greeting = `browser test in ${process.cwd()} (pid ${process.pid})`;
  const tryListen = () =>
    new Promise((done, fail) => {
      const server = createSocketServer((socket) => socket.on('error', () => {}).end(greeting));
      server.once('error', (error) => (error.code === 'EADDRINUSE' ? done(null) : fail(error)));
      server.listen({ port, host: '127.0.0.1', exclusive: true }, () => done(server.unref()));
    });
  const askHolder = () =>
    new Promise((done) => {
      let text = '';
      const socket = connectSocket(port, '127.0.0.1');
      socket.setTimeout(2000, () => socket.destroy());
      socket.on('data', (chunk) => (text += chunk)).on('error', () => {}).on('close', () => done(text));
    });

  const startedAt = Date.now();
  let nextNotice = 0;
  let strangers = 0;
  for (;;) {
    const server = await tryListen();
    if (server) return server;
    const waited = Math.round((Date.now() - startedAt) / 1000);
    if (waited >= nextNotice) {
      const holder = await askHolder();
      if (holder.startsWith('browser test')) {
        log(`Waiting for another ${holder} to finish; ${waited} s so far. This run starts by itself, do not start a second one.`);
        nextNotice = waited + 30;
      } else if (++strangers === 3) {
        log(`Port ${port} belongs to another program, so browser tests cannot take turns; starting anyway.`);
        return null;
      }
    }
    await sleep(pollMs);
  }
}

let turn;

/** Waits for this computer's browser lock, then allows the whole run `seconds`: more than any healthy run needs. */
export function takeBrowserTurn(seconds = 600) {
  turn ??= acquireBrowserLock().then(() => {
    setTimeout(() => {
      console.error(`Stopped after ${seconds} s: the browser is stuck or this computer is overloaded. This says nothing about the site.`);
      process.exit(3);
    }, seconds * 1000).unref();
  });
  return turn;
}

/** Launches headless Chrome with fake media device and chosen ANGLE GPU backend (`swiftshader` or `metal`). */
export async function launchChrome(options) {
  await takeBrowserTurn();
  return startChrome(options);
}

/** `launchChrome` without waiting for a turn. */
export async function startChrome({ chromePath, gpu = DEFAULT_GPU, windowSize = '1280,800', extraFlags = [], profileRoot = tmpdir(), startLimitMs = 30000 } = {}) {
  const chrome = findChrome(chromePath);
  const profile = mkdtempSync(join(profileRoot, 'exhibition-chrome-'));
  const gpuFlags =
    gpu === 'metal'
      ? ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist']
      : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

  const proc = spawn(
    chrome,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      ...gpuFlags,
      '--autoplay-policy=no-user-gesture-required',
      '--no-first-run',
      '--no-default-browser-check',
      `--window-size=${windowSize}`,
      ...extraFlags,
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  // Chrome must not outlive this process, however it ends.
  process.once('exit', () => proc.kill('SIGTERM'));

  const isRunning = () => proc.exitCode === null && proc.signalCode === null;
  const close = async () => {
    if (isRunning()) {
      proc.kill('SIGTERM');
      await new Promise((done) => {
        proc.once('exit', done);
        // Unreferenced, or it would keep this process and its browser lock for 5 s after Chrome has gone.
        setTimeout(done, 5000).unref();
      });
      if (isRunning()) proc.kill('SIGKILL');
    }
    // Google's updater, started by a Chrome that runs for 15 s or more, holds this pipe open after Chrome has gone.
    proc.stderr.destroy();
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // Chrome may still hold profile files briefly.
    }
  };

  const wsUrl = await new Promise((done, fail) => {
    let buffer = '';
    const timer = setTimeout(() => fail(new Error('Chrome did not start')), startLimitMs);
    proc.stderr.on('data', (chunk) => {
      buffer += chunk;
      const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        done(match[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      fail(new Error(`Chrome exited (${code}): ${buffer.slice(-500)}`));
    });
  }).catch(async (error) => {
    await close();
    throw error;
  });

  return {
    wsUrl,
    gpu,
    chromePath: chrome,
    close
  };
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(130));

/** Minimal Chrome DevTools Protocol client over one flattened browser WebSocket connection. */
export async function connectCDP(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const stuck = new Error('Chrome started but does not answer, so nothing was tested. The cause is this computer, not the code; running this again right away gives the same result.');
  stuck.stack = stuck.message; // Our own stack trace would point readers at the wrong place.
  await new Promise((done, fail) => {
    setTimeout(() => fail(stuck), ANSWER_MS).unref();
    socket.onopen = done;
    socket.onerror = () => fail(stuck);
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
  const send = (method, params = {}, sessionId, timeoutMs = 60000) =>
    new Promise((done, fail) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        fail(new Error(`${method} timed out`));
      }, timeoutMs);
      pending.set(id, {
        done: (value) => (clearTimeout(timer), done(value)),
        fail: (error) => (clearTimeout(timer), fail(error))
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  await send('Browser.getVersion', {}, undefined, ANSWER_MS).catch(() => {
    socket.close();
    throw stuck;
  });
  const close = async () => {
    await send('Browser.close', {}, undefined, 5000).catch(() => {});
    socket.close();
  };
  return { send, on: (listener) => listeners.push(listener), close };
}

/** Opens a new page target with optional pre-load init script and viewport settings. */
export async function openPage(cdp, port, { url, initScript, viewport, grantCamera = true } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => cdp.send(method, params, sessionId);
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  if (grantCamera) {
    await send('Browser.grantPermissions', {
      permissions: ['videoCapture'],
      origin: `http://127.0.0.1:${port}`
    }).catch(() => {});
  }
  if (viewport) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.dpr ?? 2,
      mobile: Boolean(viewport.mobile)
    });
  }
  if (initScript) {
    await send('Page.addScriptToEvaluateOnNewDocument', { source: initScript });
  }
  if (url) {
    await send('Page.navigate', { url });
  }

  return {
    targetId,
    sessionId,
    send,
    evaluate,
    async screenshotPng(clip) {
      const params = { format: 'png' };
      if (clip) params.clip = { ...clip, scale: 1 };
      const { data } = await send('Page.captureScreenshot', params);
      return decodePng(Buffer.from(data, 'base64'));
    },
    async close() {
      await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  };
}

/**
 * Generates an init script injected before any app code runs.
 * Tracks console output, context creation, draw calls, fetches, shader sources, and optional overrides.
 */
export function buildProbeScript({ forceCanvas2D = false, forceWebGLLinkFail = false, rafHz = null } = {}) {
  return `(() => {
    const probe = (window.__probe = {
      errors: [],
      warnings: [],
      frames: 0,
      draws: 0,
      glDraws: 0,
      cameraComposites: 0,
      canvas2dClears: 0,
      contexts: [],
      fetches: [],
      shaders: [],
      gpuRenderer: ''
    });

    if (${JSON.stringify(rafHz)} !== null) {
      const stepMs = 1000 / ${Number(rafHz) || 60};
      let nextId = 1;
      let queue = new Map();
      let simTime = performance.now();
      window.requestAnimationFrame = (cb) => {
        const id = nextId++;
        queue.set(id, cb);
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        queue.delete(id);
      };
      setInterval(() => {
        simTime += stepMs;
        const batch = Array.from(queue.values());
        queue.clear();
        for (const cb of batch) {
          try { cb(simTime); } catch (e) { setTimeout(() => { throw e; }, 0); }
        }
      }, Math.max(1, Math.round(stepMs)));
    }

    const origFetch = window.fetch;
    window.fetch = (input, init) => {
      const url = String(input?.url ?? input);
      const result = origFetch(input, init);
      result.then(
        (r) => probe.fetches.push({ url, status: r.status, at: performance.now() }),
        () => probe.fetches.push({ url, status: 0, at: performance.now() })
      );
      return result;
    };

    for (const level of ['error', 'warn']) {
      const original = console[level].bind(console);
      console[level] = (...args) => {
        const text = args
          .map((a) =>
            a instanceof Error
              ? a.name + ': ' + a.message
              : typeof a === 'object'
                ? (() => { try { return JSON.stringify(a); } catch { return String(a); } })()
                : String(a)
          )
          .join(' ');
        (level === 'error' ? probe.errors : probe.warnings).push(text.slice(0, 300));
        original(...args);
      };
    }
    addEventListener('error', (e) => probe.errors.push('UNCAUGHT ' + e.message));
    addEventListener('unhandledrejection', (e) => probe.errors.push('UNHANDLED ' + (e.reason?.message ?? e.reason)));

    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) {
      if (${Boolean(forceCanvas2D)} && /webgl/.test(type)) return null;
      const ctx = getContext.call(this, type, options);
      if (this.classList.contains('poster')) {
        probe.contexts.push({ type, alpha: options?.alpha, ok: Boolean(ctx) });
        if (ctx && /webgl/.test(type)) {
          probe.gl = ctx;
          try {
            const info = ctx.getExtension('WEBGL_debug_renderer_info');
            if (info) probe.gpuRenderer = ctx.getParameter(info.UNMASKED_RENDERER_WEBGL) || '';
          } catch {}
        }
      }
      return ctx;
    };

    // Canvas 2D: only count a composite if the same source canvas contains video and Hangul.
    const cameraLayers = new WeakSet();
    const glyphSheets = new WeakSet();
    const glyphLayers = new WeakSet();
    const ctx2d = CanvasRenderingContext2D.prototype;
    const drawImage = ctx2d.drawImage;
    ctx2d.drawImage = function (source, ...args) {
      const result = drawImage.call(this, source, ...args);
      if (source instanceof HTMLVideoElement) cameraLayers.add(this.canvas);
      if (glyphSheets.has(source)) {
        // Require tiles in the caption band, all the way to the bottom of the viewport.
        if (args[5] + args[7] >= innerHeight) glyphLayers.add(this.canvas);
      }
      if (glyphLayers.has(source) && cameraLayers.has(source) && this.canvas.classList.contains('poster')) probe.cameraComposites++;
      return result;
    };
    const fillText = ctx2d.fillText;
    ctx2d.fillText = function (text, ...args) {
      if (text.length === 1 && /[ㄱ-ㅎㅏ-ㅣ가-힣]/.test(text)) glyphSheets.add(this.canvas);
      return fillText.call(this, text, ...args);
    };

    for (const proto of [WebGLRenderingContext.prototype, window.WebGL2RenderingContext?.prototype]) {
      if (!proto) continue;
      // WebGL: count a camera upload only while the glyph grid is painted down to the bottom edge.
      let gridReachesBottom = false;
      const texImage2D = proto.texImage2D;
      proto.texImage2D = function (...args) {
        const result = texImage2D.apply(this, args);
        if (!this.canvas?.classList?.contains('poster')) return result;
        const source = args.at(-1);
        if (source instanceof Uint8Array && args[3] > 1) {
          gridReachesBottom = args[4] * 8 >= innerHeight && source.subarray(-args[3] * 4).some((v, i) => i % 4 === 2 && v > 0);
        }
        if (source instanceof HTMLVideoElement && gridReachesBottom) probe.cameraComposites++;
        return result;
      };
      const drawArrays = proto.drawArrays;
      proto.drawArrays = function (...a) {
        if (this.canvas?.classList?.contains('poster') && a[0] === this.POINTS) probe.glDraws++;
        return drawArrays.apply(this, a);
      };
      const shaderSource = proto.shaderSource;
      proto.shaderSource = function (shader, source) {
        if (this.canvas?.classList?.contains('poster')) probe.shaders.push(String(source));
        return shaderSource.call(this, shader, source);
      };
      if (${Boolean(forceWebGLLinkFail)}) {
        const getProgramParameter = proto.getProgramParameter;
        proto.getProgramParameter = function (program, pname) {
          if (this.canvas?.classList?.contains('poster') && pname === this.LINK_STATUS) return false;
          return getProgramParameter.call(this, program, pname);
        };
      }
    }

    const fill = CanvasRenderingContext2D.prototype.fill;
    CanvasRenderingContext2D.prototype.fill = function (...a) {
      if (this.canvas?.classList?.contains('poster')) probe.draws++;
      return fill.apply(this, a);
    };
    const fillRect = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (...a) {
      if (this.canvas?.classList?.contains('poster')) probe.canvas2dClears++;
      return fillRect.apply(this, a);
    };

    const tick = () => {
      probe.frames++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })();`;
}

// ---------------------------------------------------------------------------
// Zero-dependency PNG decoder (8-bit RGB / RGBA) and pixel-delta analysis
// ---------------------------------------------------------------------------

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decodes a standard 8-bit non-interlaced RGB or RGBA PNG buffer into raw pixel bytes. */
export function decodePng(buffer) {
  if (buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47 || buffer.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('Not a valid PNG buffer');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (type === 'IHDR') {
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4; // skip CRC
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const pixels = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[rowStart + x];
      const a = x >= channels ? pixels[outStart + x - channels] : 0;
      const b = y > 0 ? pixels[prevStart + x] : 0;
      const c = x >= channels && y > 0 ? pixels[prevStart + x - channels] : 0;
      let val;
      if (filter === 0) val = byte;
      else if (filter === 1) val = (byte + a) & 255;
      else if (filter === 2) val = (byte + b) & 255;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 255;
      else if (filter === 4) val = (byte + paethPredictor(a, b, c)) & 255;
      else throw new Error(`Unsupported PNG filter: ${filter}`);
      pixels[outStart + x] = val;
    }
  }

  return { width, height, channels, pixels };
}

/** Analyzes decoded PNG pixels to verify the rendered canvas is non-solid and has visible content. */
export function analyzeImage(png, { step = 4 } = {}) {
  const { width, height, channels, pixels } = png;
  const colorCounts = new Map();
  let sampledPixels = 0;
  let lumaSum = 0;
  let lumaSqSum = 0;

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const idx = (y * width + x) * channels;
      const r = pixels[idx];
      const g = pixels[idx + 1];
      const b = pixels[idx + 2];
      // Quantize to 5-bit per channel so tiny dithering still groups background cleanly.
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      colorCounts.set(key, (colorCounts.get(key) ?? 0) + 1);
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      lumaSum += luma;
      lumaSqSum += luma * luma;
      sampledPixels++;
    }
  }

  let dominantCount = 0;
  for (const count of colorCounts.values()) {
    if (count > dominantCount) dominantCount = count;
  }
  const meanLuma = sampledPixels ? lumaSum / sampledPixels : 0;
  const variance = sampledPixels ? Math.max(0, lumaSqSum / sampledPixels - meanLuma * meanLuma) : 0;
  const lumaStdDev = Math.sqrt(variance);
  const nonBackgroundRatio = sampledPixels ? 1 - dominantCount / sampledPixels : 0;

  return {
    width,
    height,
    sampledPixels,
    distinctColors: colorCounts.size,
    lumaStdDev: Math.round(lumaStdDev * 100) / 100,
    nonBackgroundRatio: Math.round(nonBackgroundRatio * 10000) / 10000,
    isNonSolid: colorCounts.size >= 3 && nonBackgroundRatio >= 0.01 && lumaStdDev >= 2
  };
}

/** Compares two same-sized decoded PNG images and computes pixel delta statistics. */
export function compareImages(a, b, { step = 4, threshold = 10 } = {}) {
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  let sampledPixels = 0;
  let changedPixels = 0;
  let totalDiff = 0;

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const ia = (y * a.width + x) * a.channels;
      const ib = (y * b.width + x) * b.channels;
      const diff =
        (Math.abs(a.pixels[ia] - b.pixels[ib]) +
          Math.abs(a.pixels[ia + 1] - b.pixels[ib + 1]) +
          Math.abs(a.pixels[ia + 2] - b.pixels[ib + 2])) /
        3;
      totalDiff += diff;
      if (diff >= threshold) changedPixels++;
      sampledPixels++;
    }
  }

  return {
    sampledPixels,
    changedPixels,
    changedRatio: sampledPixels ? Math.round((changedPixels / sampledPixels) * 10000) / 10000 : 0,
    meanAbsDiff: sampledPixels ? Math.round((totalDiff / sampledPixels) * 100) / 100 : 0
  };
}
