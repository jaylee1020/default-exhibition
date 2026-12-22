// On-screen diagnostics and structured telemetry, loaded only with `?debug=1`. Shows console
// errors and warnings, uncaught errors, a live status line, and exposes `window.__debugMetrics`
// for automated tests and benchmarks.

import { tier, tierName } from './device.js';

const MAX_LINES = 40;
const SAMPLE_WINDOW = 300;

function createRingStats(capacity = SAMPLE_WINDOW) {
  const values = new Float64Array(capacity);
  let count = 0;
  let index = 0;
  let last = 0;

  return {
    push(value) {
      if (!Number.isFinite(value) || value < 0) return;
      values[index] = value;
      index = (index + 1) % capacity;
      if (count < capacity) count++;
      last = value;
    },
    reset() {
      count = 0;
      index = 0;
      last = 0;
    },
    summary() {
      if (count === 0) return { last: 0, p50: 0, p95: 0, p99: 0, mean: 0, max: 0, samples: 0 };
      const sorted = Array.from(values.subarray(0, count)).sort((a, b) => a - b);
      let sum = 0;
      for (let i = 0; i < count; i++) sum += sorted[i];
      const at = (q) => sorted[Math.min(count - 1, Math.floor((count - 1) * q))];
      return {
        last: round2(last),
        p50: round2(at(0.5)),
        p95: round2(at(0.95)),
        p99: round2(at(0.99)),
        mean: round2(sum / count),
        max: round2(sorted[count - 1]),
        samples: count
      };
    }
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

const panel = document.createElement('aside');
panel.className = 'debug-panel';

const head = document.createElement('div');
head.className = 'debug-head';
const title = document.createElement('span');
title.textContent = 'DEBUG';
const rate = document.createElement('span');
rate.className = 'debug-rate';
head.append(title, rate);

const status = document.createElement('div');
status.className = 'debug-status';
const log = document.createElement('div');
log.className = 'debug-log';
panel.append(head, status, log);

const errors = [];
const warnings = [];
const frameTimes = createRingStats();
const updateTimes = createRingStats();
const detectTimes = createRingStats();

const drawBreakdown = {
  frameDraws: 0,
  glDrawArrays: 0,
  canvas2dClears: 0,
  canvas2dFills: 0
};

const timings = {
  bootStartMs: null,
  cameraReadyMs: null,
  firstPosterMs: null,
  firstDrawMs: null,
  mediapipeReadyMs: null
};

const hands = {
  count: 0,
  repellerCount: 0,
  lastGestures: [],
  lastDetectionMs: null,
  consecutiveErrors: 0,
  trackingActive: false
};

const events = {
  posterCount: 0,
  posterSwaps: 0,
  victoryTriggers: 0,
  resizes: 0,
  contextLosses: 0,
  contextRestores: 0,
  cameraDisconnects: 0,
  cameraReconnects: 0
};

let totalFrames = 0;
let intervalFrames = 0;
let intervalDraws = 0;
let windowFrames = 0;
let windowDraws = 0;
let lastRafTimestamp = null;
let lastFps = 0;
let lastDrawsPerSec = 0;

let rendererType = 'unknown';
let particleCount = 0;
let firstPosterText = '';
let posterText = '';
let mediapipeStatus = 'loading';
let cameraMetadataEvents = 0;
let inputMode = 'camera';
let pointerCount = 0;

function describe(value) {
  if (value instanceof Error || value instanceof DOMException || value?.name === 'OverconstrainedError') {
    const constraint = value.constraint ? ` [constraint: ${value.constraint}]` : '';
    return `${value.name}: ${value.message}${constraint}`;
  }
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function addLine(text, strong = false) {
  const line = document.createElement('div');
  line.className = strong ? 'prompt debug-line-strong' : 'prompt';
  const time = document.createElement('span');
  time.className = 'debug-time';
  time.textContent = `${(performance.now() / 1000).toFixed(1)}s`;
  line.append(time, text);
  log.append(line);
  while (log.childElementCount > MAX_LINES) log.firstChild.remove();
}

for (const level of ['error', 'warn']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    const text = args.map(describe).join(' ');
    if (level === 'error') {
      errors.push(text.slice(0, 300));
    } else {
      warnings.push(text.slice(0, 300));
      if (text.includes('Camera disconnected')) events.cameraDisconnects++;
    }
    addLine(`${level.toUpperCase()} ${text}`, level === 'error');
    original(...args);
  };
}
window.addEventListener('error', (event) => {
  const text = `UNCAUGHT ${event.message} (${event.filename}:${event.lineno})`;
  errors.push(text.slice(0, 300));
  addLine(text, true);
});
window.addEventListener('unhandledrejection', (event) => {
  const text = `UNHANDLED ${describe(event.reason)}`;
  errors.push(text.slice(0, 300));
  addLine(text, true);
});
window.addEventListener(
  'webglcontextlost',
  () => {
    events.contextLosses++;
    addLine('WebGL context lost');
  },
  true
);
window.addEventListener(
  'webglcontextrestored',
  () => {
    events.contextRestores++;
    addLine('WebGL context restored');
  },
  true
);

// Track low-level draw API calls separately from unified per-frame draws so WebGL (1 drawArrays
// per frame) and Canvas 2D (1 fillRect + N batched fill() calls per frame) are never conflated.
for (const proto of [WebGLRenderingContext.prototype, window.WebGL2RenderingContext?.prototype]) {
  if (!proto) continue;
  const drawArrays = proto.drawArrays;
  proto.drawArrays = function (...args) {
    // The backdrop's quad is a second, constant-cost draw; count only the particles'.
    if (this.canvas?.classList?.contains('poster') && args[0] === this.POINTS) drawBreakdown.glDrawArrays++;
    return drawArrays.apply(this, args);
  };
}
const fillRect = CanvasRenderingContext2D.prototype.fillRect;
CanvasRenderingContext2D.prototype.fillRect = function (...args) {
  if (this.canvas?.classList?.contains('poster')) drawBreakdown.canvas2dClears++;
  return fillRect.apply(this, args);
};
const fill = CanvasRenderingContext2D.prototype.fill;
CanvasRenderingContext2D.prototype.fill = function (...args) {
  if (this.canvas?.classList?.contains('poster')) drawBreakdown.canvas2dFills++;
  return fill.apply(this, args);
};

const videoElement = document.querySelector('.camera');
videoElement?.addEventListener('loadedmetadata', () => {
  cameraMetadataEvents++;
  if (cameraMetadataEvents > 1) events.cameraReconnects++;
});

function syncEngineStats(stats) {
  if (!stats) return;
  if (stats.rendererType) rendererType = stats.rendererType;
  if (typeof stats.particleCount === 'number') particleCount = stats.particleCount;
  if (typeof stats.repellerCount === 'number') hands.repellerCount = stats.repellerCount;
  if (typeof stats.posterText === 'string') posterText = stats.posterText;
}

function buildMetrics() {
  const frameSummary = frameTimes.summary();
  const drawsPerRaf = windowFrames > 0 ? round2(windowDraws / windowFrames) : 0;
  const effectiveFps = lastFps > 0 ? lastFps : frameSummary.mean > 0 ? round2(1000 / frameSummary.mean) : 0;
  const canvas = document.querySelector('canvas.poster');
  return {
    fps: effectiveFps,
    totalFrames,
    windowFrames,
    windowDraws,
    frameTimeMs: frameSummary,
    draws: drawBreakdown.frameDraws,
    drawsPerSec: lastDrawsPerSec,
    drawsPerRaf,
    drawBreakdown: { ...drawBreakdown },
    particleCount,
    rendererType,
    tier: tierName,
    tierConfig: tier,
    viewport: {
      width: innerWidth,
      height: Math.round(visualViewport?.height ?? innerHeight),
      dpr: devicePixelRatio,
      canvasWidth: canvas?.width ?? 0,
      canvasHeight: canvas?.height ?? 0
    },
    firstPosterText,
    posterText,
    updateMs: updateTimes.summary(),
    detectMs: detectTimes.summary(),
    timings: { ...timings },
    inputMode,
    pointerCount,
    mediapipeStatus,
    hands: { ...hands, lastGestures: [...hands.lastGestures] },
    events: { ...events },
    errors: [...errors],
    warnings: [...warnings]
  };
}

const debugMetrics = Object.assign(buildMetrics(), {
  snapshot() {
    const snap = buildMetrics();
    Object.assign(debugMetrics, snap);
    return snap;
  },
  resetWindow() {
    frameTimes.reset();
    updateTimes.reset();
    detectTimes.reset();
    windowFrames = 0;
    windowDraws = 0;
    lastRafTimestamp = null;
    Object.assign(debugMetrics, buildMetrics());
  }
});

window.__debugMetrics = debugMetrics;

window.__debugHook = {
  onBootStart(now) {
    timings.bootStartMs = round2(now);
  },
  onCameraReady(now) {
    timings.cameraReadyMs = round2(now);
  },
  onFirstPoster(now, stats) {
    timings.firstPosterMs = round2(now);
    if (!firstPosterText && stats?.posterText) firstPosterText = stats.posterText;
    syncEngineStats(stats);
    Object.assign(debugMetrics, buildMetrics());
  },
  onMediaPipeReady(now, state) {
    timings.mediapipeReadyMs ??= round2(now); // later calls are recoveries, not start-up
    mediapipeStatus = state;
    hands.trackingActive = state === 'ready' || state === 'replay';
    Object.assign(debugMetrics, buildMetrics());
  },
  onPosterChange(poster, stats) {
    events.posterCount++;
    if (events.posterCount > 1) events.posterSwaps++;
    if (poster?.text) posterText = poster.text;
    syncEngineStats(stats);
  },
  onVictory() {
    events.victoryTriggers++;
  },
  onResize(_size, stats) {
    events.resizes++;
    syncEngineStats(stats);
  },
  onUpdate(_now, drew, elapsedMs, stats) {
    if (drew) {
      drawBreakdown.frameDraws++;
      intervalDraws++;
      windowDraws++;
      updateTimes.push(elapsedMs);
      if (timings.firstDrawMs === null) timings.firstDrawMs = round2(performance.now());
    }
    syncEngineStats(stats);
  },
  onDetect(elapsedMs, handCount, gestures, now, stats) {
    detectTimes.push(elapsedMs);
    hands.count = handCount;
    hands.lastGestures = gestures;
    hands.lastDetectionMs = round2(now);
    hands.consecutiveErrors = 0;
    syncEngineStats(stats);
  },
  onDetectError(consecutiveErrors, stopped, stats) {
    hands.count = 0;
    hands.lastGestures = [];
    hands.consecutiveErrors = consecutiveErrors;
    if (stopped) {
      hands.trackingActive = false;
      mediapipeStatus = 'stopped';
    }
    syncEngineStats(stats);
  },
  onHandsCleared(stats) {
    hands.count = 0;
    hands.lastGestures = [];
    syncEngineStats(stats);
  },
  onTouchMode(_now, stats) {
    inputMode = 'touch';
    mediapipeStatus = 'disabled';
    hands.trackingActive = false;
    hands.count = 0;
    hands.lastGestures = [];
    syncEngineStats(stats);
    addLine('touch mode active (camera bypassed)');
    Object.assign(debugMetrics, buildMetrics());
  },
  onPointers(count, stats) {
    pointerCount = count;
    syncEngineStats(stats);
  }
};

const countFrame = (now) => {
  totalFrames++;
  intervalFrames++;
  windowFrames++;
  if (lastRafTimestamp !== null) {
    const dt = now - lastRafTimestamp;
    if (dt > 0) frameTimes.push(dt);
  }
  lastRafTimestamp = now;
  requestAnimationFrame(countFrame);
};
requestAnimationFrame(countFrame);

setInterval(() => {
  const video = document.querySelector('.camera');
  const canvas = document.querySelector('canvas.poster');
  const visible = (id) => (document.getElementById(id)?.hidden ? 'hidden' : 'shown');
  lastFps = intervalFrames;
  lastDrawsPerSec = intervalDraws;
  const snap = debugMetrics.snapshot();
  rate.textContent = `${lastFps} fps · ${lastDrawsPerSec} draws/s`;
  status.textContent = [
    `canvas ${canvas?.width}x${canvas?.height} (${canvas?.style.width} x ${canvas?.style.height}) ${rendererType} ${particleCount}p`,
    `viewport ${innerWidth}x${innerHeight} vv ${Math.round(visualViewport?.height ?? 0)} dpr ${devicePixelRatio} tier ${tierName}`,
    `frame p50 ${snap.frameTimeMs.p50}ms p95 ${snap.frameTimeMs.p95}ms · update ${snap.updateMs.p95}ms · detect ${snap.detectMs.p95}ms`,
    `camera ${video?.videoWidth}x${video?.videoHeight} ready ${video?.readyState} paused ${video?.paused} mode ${inputMode}`,
    `splash ${visible('splash')}  error ${visible('camera-error')}  visibility ${document.visibilityState}`,
    navigator.userAgent
  ].join('\n');
  intervalFrames = 0;
  intervalDraws = 0;
}, 1000);

// Which capture devices the browser exposes (labels stay empty until camera access is granted).
async function logDevices(reason) {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const summary = devices.map((device) => `${device.kind}${device.label ? `(${device.label})` : ''}`).join(', ');
    addLine(`devices ${reason}: ${summary || 'none'}`);
  } catch (error) {
    addLine(`devices ${reason}: ${describe(error)}`);
  }
}

document.body.append(panel);
addLine(`debug panel on, device tier: ${tierName} ${JSON.stringify(tier)}`);
if (navigator.mediaDevices?.enumerateDevices) {
  logDevices('at load');
  setTimeout(() => logDevices('after 5s'), 5000);
  navigator.mediaDevices.addEventListener?.('devicechange', () => logDevices('changed'));
} else {
  addLine('navigator.mediaDevices is not available');
}
