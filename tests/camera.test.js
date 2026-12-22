import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startCamera } from '../src/camera.js';
import { RETRY_DELAYS, STABLE_TIME } from '../src/retry.js';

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

const RECHECK = 180000;

/**
 * Fake browser: `errors` are thrown by successive getUserMedia calls before any succeeds.
 * `permission` is what navigator.permissions reports; undefined means it can't tell.
 */
function fakeBrowser({ errors = [], mediaDevices = true, permission } = {}) {
  const doc = new Emitter();
  doc.hidden = false;
  Object.defineProperty(doc, 'visibilityState', { get: () => (doc.hidden ? 'hidden' : 'visible') });
  globalThis.document = doc;

  const calls = [];
  const streams = [];
  const browser = { doc, calls, streams, errors, permission, metadata: true, prompt: null, log: [] };
  const devices = new Emitter();
  devices.getUserMedia = async (constraints) => {
    calls.push(constraints);
    await browser.prompt;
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
  const permissions = {
    query: async () => {
      if (!browser.permission) throw new TypeError('camera is not a permission here');
      return { state: browser.permission };
    }
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: mediaDevices ? devices : undefined, permissions },
    configurable: true,
    writable: true
  });

  const video = new Emitter();
  let source = null;
  Object.defineProperty(video, 'srcObject', {
    get: () => source,
    set: (stream) => {
      source = stream;
      if (stream && browser.metadata) queueMicrotask(() => video.dispatch('loadedmetadata'));
    }
  });
  video.paused = true;
  video.play = async () => {
    video.paused = false;
  };

  return Object.assign(browser, {
    video,
    devices,
    setHidden(hidden) {
      doc.hidden = hidden;
      doc.dispatch('visibilitychange');
    },
    /** Starts the camera, logging 'live' and each error to `log`. */
    start() {
      browser.stop = startCamera(video, {
        onLive: () => browser.log.push('live'),
        onError: (error, { retrying }) => browser.log.push(`${error.name}${retrying ? ' retrying' : ''}`)
      });
      return flush();
    },
    liveTracks: () => streams.filter(({ track }) => track.readyState === 'live').length
  });
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

const failure = (name) => new DOMException(name, name);
const failures = (count, name = 'NotReadableError') => Array.from({ length: count }, () => failure(name));

/** Fakes timers and the clock; `advance(ms)` moves both and lets promises settle. */
function fakeTime(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(console, 'warn', () => {});
  return async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
}

test('asks for the front camera, and retries with any camera on OverconstrainedError', async () => {
  const browser = fakeBrowser({ errors: failures(1, 'OverconstrainedError') });
  await browser.start();
  assert.equal(browser.calls.length, 2);
  assert.equal(browser.calls[0].video.facingMode, 'user');
  assert.equal(browser.calls[1].video, true);
  assert.equal(browser.video.srcObject, browser.streams[0]);
  assert.equal(browser.video.paused, false);
  assert.deepEqual(browser.log, ['live']);
  browser.stop();
});

test('a camera that fails to start is retried after 2, 5, 15 and then every 60 s until it works', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser({ errors: failures(6) });
  await browser.start();
  assert.deepEqual(browser.log, ['NotReadableError retrying']);

  for (const [i, delay] of [2000, 5000, 15000, 60000, 60000, 60000].entries()) {
    await advance(delay - 1);
    assert.equal(browser.calls.length, i + 1, `attempt ${i + 2} came before ${delay} ms`);
    await advance(1);
    assert.equal(browser.calls.length, i + 2, `attempt ${i + 2} did not come after ${delay} ms`);
  }
  assert.equal(browser.log.at(-1), 'live');
  assert.equal(browser.video.srcObject, browser.streams[0]);

  await advance(600000);
  assert.equal(browser.calls.length, 7, 'kept asking for a camera that works');
  browser.stop();
});

test('a browser without getUserMedia fails with NotSupportedError and is not retried', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser({ mediaDevices: false });
  await browser.start();
  await advance(600000);
  browser.setHidden(true);
  browser.setHidden(false);
  await flush();
  assert.deepEqual(browser.log, ['NotSupportedError']);
});

test('a refused camera is only checked every few minutes, and never with a prompt', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser({ errors: failures(1, 'NotAllowedError'), permission: 'denied' });
  await browser.start();
  assert.deepEqual(browser.log, ['NotAllowedError'], 'a refusal is not reported as retrying');

  await advance(RECHECK);
  browser.permission = 'prompt'; // the visitor dismissed the prompt instead of answering
  await advance(RECHECK);
  browser.setHidden(true);
  browser.setHidden(false);
  await flush();
  assert.equal(browser.calls.length, 1, 'asked again without permission');

  browser.permission = 'granted';
  await advance(RECHECK - 1);
  assert.equal(browser.calls.length, 1, 'checked too soon');
  await advance(1);
  assert.deepEqual(browser.log, ['NotAllowedError', 'live']);
  browser.stop();
});

test('a camera blocked by the system although the site is allowed stays on the slow check', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser({ errors: failures(2, 'NotAllowedError'), permission: 'granted' });
  await browser.start();
  await advance(RECHECK - 1);
  assert.equal(browser.calls.length, 1);
  await advance(1);
  assert.equal(browser.calls.length, 2);
  await advance(RECHECK);
  assert.deepEqual(browser.log, ['NotAllowedError', 'NotAllowedError', 'live']);
  browser.stop();
});

test('a browser that cannot report the permission is asked at the slow pace', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser({ errors: failures(1, 'NotAllowedError') });
  await browser.start();
  await advance(RECHECK);
  assert.deepEqual(browser.log, ['NotAllowedError', 'live']);
  browser.stop();
});

test('a camera lost while visible is reopened after a delay', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser();
  await browser.start();
  browser.streams[0].track.end();
  await flush();
  assert.equal(browser.calls.length, 1, 'reconnected without waiting');

  await advance(RETRY_DELAYS[0]);
  assert.equal(browser.calls.length, 2);
  assert.equal(browser.video.srcObject, browser.streams[1]);
  assert.deepEqual(browser.log, ['live', 'live']);
  browser.stop();
});

test('a camera that keeps dropping out backs off; one that worked for a while starts over', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser();
  await browser.start();
  browser.streams[0].track.end();
  await advance(RETRY_DELAYS[0]);
  browser.streams[1].track.end();
  await advance(RETRY_DELAYS[0]);
  assert.equal(browser.calls.length, 2, 'a flapping camera was retried at the first delay again');
  await advance(RETRY_DELAYS[1] - RETRY_DELAYS[0]);
  assert.equal(browser.calls.length, 3);

  await advance(STABLE_TIME);
  browser.streams[2].track.end();
  await advance(RETRY_DELAYS[0]);
  assert.equal(browser.calls.length, 4);
  browser.stop();
});

test('plugging in a device cuts a long wait short, but not a refusal', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser({ errors: failures(4, 'NotFoundError') });
  await browser.start();
  for (const delay of RETRY_DELAYS.slice(0, 3)) await advance(delay);
  assert.equal(browser.calls.length, 4);

  browser.devices.dispatch('devicechange');
  await advance(RETRY_DELAYS[0] - 1);
  browser.devices.dispatch('devicechange'); // a burst must not postpone the attempt
  await advance(1);
  assert.equal(browser.log.at(-1), 'live');
  browser.stop();

  const refused = fakeBrowser({ errors: failures(1, 'NotAllowedError'), permission: 'granted' });
  await refused.start();
  refused.devices.dispatch('devicechange');
  await advance(RETRY_DELAYS[0]);
  assert.equal(refused.calls.length, 1);
  refused.stop();
});

test('hiding the tab turns the camera off; showing it turns it back on at once', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser();
  await browser.start();
  browser.setHidden(true);
  assert.equal(browser.liveTracks(), 0);
  await advance(600000);
  assert.equal(browser.calls.length, 1, 'getUserMedia was called while hidden');

  browser.setHidden(false);
  await flush();
  assert.equal(browser.calls.length, 2);
  assert.equal(browser.video.srcObject, browser.streams[1]);
  assert.equal(browser.video.paused, false);
  assert.equal(browser.liveTracks(), 1);
  assert.deepEqual(browser.log, ['live', 'live']);
  browser.stop();
});

test('retries wait while the tab is hidden and resume at once when it is shown', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser({ errors: failures(1) });
  await browser.start();
  browser.setHidden(true);
  await advance(600000);
  assert.equal(browser.calls.length, 1);
  browser.setHidden(false);
  await flush();
  assert.deepEqual(browser.log, ['NotReadableError retrying', 'live']);
  browser.stop();
});

test('a tab opened in the background asks for the camera only once it is shown', async () => {
  const browser = fakeBrowser();
  browser.doc.hidden = true;
  await browser.start();
  assert.equal(browser.calls.length, 0);
  browser.setHidden(false);
  await flush();
  assert.deepEqual(browser.log, ['live']);
  browser.stop();
});

test('switching tabs while the permission prompt is up asks only once', async () => {
  const browser = fakeBrowser();
  let answer;
  browser.prompt = new Promise((resolve) => (answer = resolve));
  await browser.start();
  browser.setHidden(true);
  browser.setHidden(false);
  await flush();
  answer();
  await flush();
  assert.equal(browser.calls.length, 1);
  assert.deepEqual(browser.log, ['live']);
  browser.stop();
});

test('a camera that opens after the tab was hidden is turned off, silently', async () => {
  for (const stage of ['prompt', 'metadata']) {
    const browser = fakeBrowser();
    let answer;
    browser.prompt = stage === 'prompt' ? new Promise((resolve) => (answer = resolve)) : null;
    browser.metadata = stage === 'prompt';
    await browser.start();
    browser.setHidden(true);
    answer?.();
    await flush();
    assert.equal(browser.streams.length, 1);
    assert.equal(browser.liveTracks(), 0, `camera left on (${stage})`);
    assert.deepEqual(browser.log, []);

    browser.metadata = true;
    browser.setHidden(false);
    await flush();
    assert.deepEqual(browser.log, ['live']);
    browser.stop();
  }
});

test('a camera without a picture is turned off and retried', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser();
  browser.metadata = false;
  await browser.start();
  await advance(10000);
  assert.deepEqual(browser.log, ['NotReadableError retrying']);
  assert.equal(browser.liveTracks(), 0);
  assert.equal(browser.video.srcObject, null);

  browser.metadata = true;
  await advance(RETRY_DELAYS[0]);
  assert.equal(browser.log.at(-1), 'live');
  browser.stop();
});

test('stop() releases the camera and ends all reconnection', async (t) => {
  const advance = fakeTime(t);
  const browser = fakeBrowser();
  await browser.start();
  const { track } = browser.streams[0];
  browser.stop();
  assert.equal(track.readyState, 'ended');
  assert.equal(browser.video.srcObject, null);
  assert.equal(browser.doc.listenerCount('visibilitychange'), 0);
  assert.equal(browser.devices.listenerCount('devicechange'), 0);

  track.dispatch('ended');
  browser.setHidden(false);
  await advance(600000);
  assert.equal(browser.calls.length, 1);
});

test('stop() during an attempt or a wait leaves no camera on', async (t) => {
  const advance = fakeTime(t);
  const waiting = fakeBrowser({ errors: failures(1) });
  await waiting.start();
  waiting.stop();
  await advance(600000);
  assert.equal(waiting.calls.length, 1);

  const asking = fakeBrowser();
  let answer;
  asking.prompt = new Promise((resolve) => (answer = resolve));
  await asking.start();
  asking.stop();
  answer();
  await flush();
  assert.equal(asking.liveTracks(), 0);
  assert.deepEqual(asking.log, []);
});
