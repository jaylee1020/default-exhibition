import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startCamera } from '../src/camera.js';

class Emitter {
  #listeners = [];
  addEventListener(type, listener, options) {
    this.#listeners.push({ type, listener, once: Boolean(options?.once) });
  }
  removeEventListener(type, listener) {
    this.#listeners = this.#listeners.filter((entry) => entry.type !== type || entry.listener !== listener);
  }
  dispatch(type) {
    for (const entry of this.#listeners.filter((e) => e.type === type)) {
      if (entry.once) this.removeEventListener(type, entry.listener);
      entry.listener({ type });
    }
  }
  listenerCount(type) {
    return this.#listeners.filter((entry) => entry.type === type).length;
  }
}

/** Fake browser: `errors` are thrown by successive getUserMedia calls before any succeeds. */
function fakeBrowser({ errors = [], mediaDevices = true } = {}) {
  const doc = new Emitter();
  doc.hidden = false;
  Object.defineProperty(doc, 'visibilityState', { get: () => (doc.hidden ? 'hidden' : 'visible') });
  globalThis.document = doc;

  const calls = [];
  const streams = [];
  const getUserMedia = async (constraints) => {
    calls.push(constraints);
    const error = errors.shift();
    if (error) throw error;
    const track = new Emitter();
    track.readyState = 'live';
    track.stop = () => (track.readyState = 'ended');
    track.end = () => {
      track.readyState = 'ended';
      track.dispatch('ended');
    };
    const stream = { track, getTracks: () => [track], getVideoTracks: () => [track] };
    streams.push(stream);
    return stream;
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: mediaDevices ? { getUserMedia } : undefined },
    configurable: true,
    writable: true
  });

  const video = new Emitter();
  let source = null;
  Object.defineProperty(video, 'srcObject', {
    get: () => source,
    set: (stream) => {
      source = stream;
      if (stream) queueMicrotask(() => video.dispatch('loadedmetadata'));
    }
  });
  video.paused = true;
  video.play = async () => {
    video.paused = false;
  };

  const setHidden = (hidden) => {
    doc.hidden = hidden;
    doc.dispatch('visibilitychange');
  };
  return { doc, calls, streams, video, setHidden };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('asks for the front camera, and retries with any camera on OverconstrainedError', async () => {
  const browser = fakeBrowser({ errors: [new DOMException('Invalid constraint', 'OverconstrainedError')] });
  const stop = await startCamera(browser.video);
  assert.equal(browser.calls.length, 2);
  assert.equal(browser.calls[0].video.facingMode, 'user');
  assert.equal(browser.calls[1].video, true);
  assert.equal(browser.video.srcObject, browser.streams[0]);
  assert.equal(browser.video.paused, false);
  stop();
});

test('other getUserMedia errors are reported, not retried', async () => {
  const browser = fakeBrowser({ errors: [new DOMException('denied', 'NotAllowedError')] });
  await assert.rejects(startCamera(browser.video), { name: 'NotAllowedError' });
  assert.equal(browser.calls.length, 1);
});

test('a browser without getUserMedia fails with NotSupportedError', async () => {
  const browser = fakeBrowser({ mediaDevices: false });
  await assert.rejects(startCamera(browser.video), { name: 'NotSupportedError' });
});

test('a camera lost while visible is reopened after a delay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const browser = fakeBrowser();
  const stop = await startCamera(browser.video);
  browser.streams[0].track.end();
  await flush();
  assert.equal(browser.calls.length, 1, 'reconnected without waiting');

  t.mock.timers.tick(3000);
  await flush();
  assert.equal(browser.calls.length, 2);
  assert.equal(browser.video.srcObject, browser.streams[1]);
  stop();
});

test('a camera lost while hidden is not retried until the tab is visible, then at once', async () => {
  const browser = fakeBrowser();
  const stop = await startCamera(browser.video);
  browser.doc.hidden = true;
  browser.streams[0].track.end();
  await flush();
  assert.equal(browser.calls.length, 1, 'getUserMedia was called while hidden');

  browser.setHidden(false);
  await flush();
  assert.equal(browser.calls.length, 2);
  assert.equal(browser.video.srcObject, browser.streams[1]);
  stop();
});

test('a video paused while hidden resumes when the tab is visible again', async () => {
  const browser = fakeBrowser();
  const stop = await startCamera(browser.video);
  browser.setHidden(true);
  browser.video.paused = true;
  browser.setHidden(false);
  await flush();
  assert.equal(browser.video.paused, false);
  assert.equal(browser.calls.length, 1);
  stop();
});

test('stop() releases the camera and ends all reconnection', async () => {
  const browser = fakeBrowser();
  const stop = await startCamera(browser.video);
  const { track } = browser.streams[0];
  stop();
  assert.equal(track.readyState, 'ended');
  assert.equal(browser.video.srcObject, null);
  assert.equal(browser.doc.listenerCount('visibilitychange'), 0);

  track.dispatch('ended');
  browser.setHidden(false);
  await flush();
  assert.equal(browser.calls.length, 1);
});
