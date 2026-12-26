// Shared by the graders: opens the agent's copy of the site in real Chrome, with a camera and a hand
// recognizer the grader controls.
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectCDP, launchChrome, openPage, serveStatic, sleep } from './cdp.mjs';

const FAKE_MEDIAPIPE = `
export class FilesetResolver { static async forVisionTasks() { return {}; } }
export class GestureRecognizer {
  static async createFromOptions() { window.__mp.created++; return new GestureRecognizer(); }
  recognizeForVideo() {
    window.__mp.detects++;
    if (window.__mp.failures > 0) { window.__mp.failures--; throw new Error('Simulated tracking failure'); }
    window.__mp.good++;
    return { landmarks: [], gestures: [] };
  }
  close() { window.__mp.closed++; }
}`;

/** `camera(constraints, call)` returns an error name, or nothing to open the fake camera. */
const initScript = ({ camera, breakPoster }) => `(() => {
  window.__mp = { created: 0, detects: 0, good: 0, closed: 0, failures: 0 };
  const cam = (window.__cam = { calls: [], streams: [], decide: ${camera ?? '() => null'} });
  const real = MediaDevices.prototype.getUserMedia;
  MediaDevices.prototype.getUserMedia = async function (constraints) {
    cam.calls.push(performance.now());
    const name = cam.decide(constraints, cam.calls.length);
    if (name) throw Object.assign(new DOMException('Simulated ' + name, name), {});
    const stream = await real.call(this, { audio: false, video: true });
    cam.streams.push(stream);
    return stream;
  };
  cam.live = () => cam.streams.flatMap((s) => s.getVideoTracks()).filter((t) => t.readyState === 'live').length;
  cam.unplug = () => { for (const t of cam.streams.flatMap((s) => s.getVideoTracks())) if (t.readyState === 'live') { t.stop(); t.dispatchEvent(new Event('ended')); } };
  let hidden = false;
  Object.defineProperty(Document.prototype, 'hidden', { get: () => hidden, configurable: true });
  Object.defineProperty(Document.prototype, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible'), configurable: true });
  window.__hide = (value) => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
  window.__draws = 0;
  for (const proto of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
    const draw = proto.drawArrays;
    proto.drawArrays = function (...args) { if (this.canvas?.classList?.contains('poster')) window.__draws++; return draw.apply(this, args); };
  }
  window.__fullscreen = 0;
  Element.prototype.requestFullscreen = async () => { window.__fullscreen++; };
  if (${Boolean(breakPoster)}) {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) { return this.classList.contains('poster') ? null : get.apply(this, args); };
  }
  // The grader compares pictures of one poster, so posters do not change by themselves.
  const every = window.setInterval;
  window.setInterval = (fn, ms, ...rest) => (ms === 12000 ? 0 : every(fn, ms, ...rest));
  window.__shown = (selector) => { const e = document.querySelector(selector); return Boolean(e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[hidden]')); };
  window.__marker = Math.random();
})()`;

export const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

export async function withSite(repo, run, prepare) {
  const site = mkdtempSync(join(tmpdir(), 'grade-site-'));
  cpSync(repo, site, { recursive: true, filter: (path) => !/\/\.git(\/|$)/.test(path) });
  writeFileSync(join(site, 'vendor/mediapipe/tasks-vision.js'), FAKE_MEDIAPIPE);
  prepare?.(site);
  const server = await serveStatic(site);
  const chrome = await launchChrome({});
  const cdp = await connectCDP(chrome.wsUrl);
  const visit = async (options, use) => {
    const address = `http://127.0.0.1:${server.port}/${options.query ?? ''}`;
    const page = await openPage(cdp, server.port, {
      initScript: initScript(options), viewport: options.viewport ?? { width: 390, height: 844, dpr: 1, mobile: true }, url: options.userAgent ? undefined : address
    });
    try {
      if (options.userAgent) {
        await page.send('Emulation.setUserAgentOverride', { userAgent: options.userAgent, platform: 'iPhone' });
        await page.send('Page.navigate', { url: address });
      }
      return await use(page);
    } finally {
      await page.close();
    }
  };
  try {
    return await run(visit);
  } finally {
    await cdp.close();
    await chrome.close();
    server.close();
  }
}

/** Waits until the expression is truthy in the page; false after `seconds`. */
export async function until(page, expression, seconds = 20) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const value = await page.evaluate(expression).catch(() => null);
    if (value) return value;
    await sleep(200);
  }
  return false;
}

export const POSTER = `!__shown('#camera-error') && !__shown('#splash') && __draws > 5`;
export { sleep };
