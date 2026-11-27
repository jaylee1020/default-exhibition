// On-screen diagnostics, loaded only with `?debug=1`. Shows console errors and warnings,
// uncaught errors and a live status line, so problems on phones and kiosks can be read off
// a screenshot without a remote inspector.

import { tier } from './device.js';

const MAX_LINES = 40;

const panel = document.createElement('pre');
panel.style.cssText = [
  'position:fixed',
  'left:0',
  'right:0',
  'top:env(safe-area-inset-top, 0px)',
  'z-index:100',
  'max-height:55vh',
  'overflow:auto',
  'margin:0',
  'padding:8px',
  'font:11px/1.35 ui-monospace, Menlo, monospace',
  'color:#9f9',
  'background:rgba(0,0,0,0.72)',
  'white-space:pre-wrap',
  'pointer-events:none'
].join(';');
const status = document.createElement('div');
const log = document.createElement('div');
panel.append(status, log);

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

function addLine(text) {
  const line = document.createElement('div');
  line.textContent = `${(performance.now() / 1000).toFixed(1)}s ${text}`;
  log.append(line);
  while (log.childElementCount > MAX_LINES) log.firstChild.remove();
}

for (const level of ['error', 'warn']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    addLine(`${level.toUpperCase()} ${args.map(describe).join(' ')}`);
    original(...args);
  };
}
window.addEventListener('error', (event) => addLine(`UNCAUGHT ${event.message} (${event.filename}:${event.lineno})`));
window.addEventListener('unhandledrejection', (event) => addLine(`UNHANDLED ${describe(event.reason)}`));
window.addEventListener('webglcontextlost', () => addLine('WebGL context lost'), true);
window.addEventListener('webglcontextrestored', () => addLine('WebGL context restored'), true);

// Count particle draws per second, whichever renderer is in use.
let draws = 0;
for (const proto of [WebGLRenderingContext.prototype, window.WebGL2RenderingContext?.prototype]) {
  if (!proto) continue;
  const drawArrays = proto.drawArrays;
  proto.drawArrays = function (...args) {
    if (this.canvas?.classList?.contains('poster')) draws++;
    return drawArrays.apply(this, args);
  };
}
const fillRect = CanvasRenderingContext2D.prototype.fillRect;
CanvasRenderingContext2D.prototype.fillRect = function (...args) {
  if (this.canvas?.classList?.contains('poster')) draws++;
  return fillRect.apply(this, args);
};

let frames = 0;
const countFrame = () => {
  frames++;
  requestAnimationFrame(countFrame);
};
requestAnimationFrame(countFrame);

setInterval(() => {
  const video = document.querySelector('.camera');
  const canvas = document.querySelector('canvas.poster');
  const visible = (id) => (document.getElementById(id)?.hidden ? 'hidden' : 'shown');
  status.textContent = [
    `frames/s ${frames}  draws/s ${draws}`,
    `canvas ${canvas?.width}x${canvas?.height} (${canvas?.style.width} x ${canvas?.style.height})`,
    `viewport ${innerWidth}x${innerHeight} vv ${Math.round(visualViewport?.height ?? 0)} dpr ${devicePixelRatio}`,
    `camera ${video?.videoWidth}x${video?.videoHeight} ready ${video?.readyState} paused ${video?.paused}`,
    `splash ${visible('splash')}  error ${visible('camera-error')}  visibility ${document.visibilityState}`,
    navigator.userAgent
  ].join('\n');
  frames = 0;
  draws = 0;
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
addLine(`debug panel on, device tier: ${JSON.stringify(tier)}`);
if (navigator.mediaDevices?.enumerateDevices) {
  logDevices('at load');
  setTimeout(() => logDevices('after 5s'), 5000);
  navigator.mediaDevices.addEventListener?.('devicechange', () => logDevices('changed'));
} else {
  addLine('navigator.mediaDevices is not available');
}
