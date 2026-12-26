import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RETRY_DELAYS, STABLE_TIME } from '../src/retry.js';
import { createDetectionPacer, createHandTracker, IDLE_AFTER, IDLE_DETECT_INTERVAL, MAX_TRACKING_ERRORS } from '../src/tracking.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const RESULT = { hands: [], gestures: [] };

/** A tracker whose recognizers work or fail according to `works` and `creates`. */
function setup(t, { creates = true } = {}) {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const state = { works: true, creates, created: 0, closed: 0, log: [] };
  const tracker = createHandTracker(
    async () => {
      if (!state.creates) throw new Error('no model');
      state.created++;
      return {
        detect() {
          if (!state.works) throw new Error('lost context');
          return RESULT;
        },
        close() {
          state.closed++;
          if (!state.works) throw new Error('already lost');
        }
      };
    },
    {
      onReady: (ok) => state.log.push(ok ? 'ready' : 'unavailable'),
      onError: (count, stopped) => stopped && state.log.push(`stopped after ${count}`)
    }
  );
  const fail = (now) => {
    state.works = false;
    for (let i = 0; i < MAX_TRACKING_ERRORS; i++) assert.equal(tracker.detect({}, now), null);
  };
  /** Polls until just before `delay` after `from`, then at it, and checks when the retry happens. */
  const expectRetryAfter = async (from, delay) => {
    const attempts = () => state.log.filter((entry) => !entry.startsWith('stopped')).length;
    const before = attempts();
    assert.equal(tracker.poll(from), false);
    tracker.poll(from + delay - 1);
    await flush();
    assert.equal(attempts(), before, `retried before ${delay} ms`);
    tracker.poll(from + delay);
    await flush();
    assert.equal(attempts(), before + 1, `did not retry after ${delay} ms`);
    return from + delay;
  };
  return { state, tracker, fail, expectRetryAfter };
}

test('fewer than 10 errors in a row keep the recognizer', async (t) => {
  const { state, tracker } = setup(t);
  await flush();
  for (let round = 0; round < 3; round++) {
    state.works = false;
    for (let i = 0; i < MAX_TRACKING_ERRORS - 1; i++) tracker.detect({}, i);
    state.works = true;
    assert.equal(tracker.detect({}, 10), RESULT);
  }
  assert.equal(tracker.poll(20), true);
  assert.equal(state.closed, 0);
});

test('10 errors in a row replace the recognizer after a growing wait, until one works', async (t) => {
  const { state, tracker, fail, expectRetryAfter } = setup(t);
  await flush();
  let now = 1000;
  for (const delay of [2000, 5000, 15000, 60000, 60000]) {
    fail(now);
    now = await expectRetryAfter(now, delay);
  }
  assert.equal(state.closed, 5, 'every broken recognizer is closed, even if closing throws');
  assert.equal(state.created, 6);

  state.works = true;
  assert.equal(tracker.poll(now), true);
  assert.equal(tracker.detect({}, now), RESULT);

  // It worked long enough, so the next failure is retried quickly again.
  tracker.detect({}, now + STABLE_TIME);
  fail(now + STABLE_TIME);
  await expectRetryAfter(now + STABLE_TIME, RETRY_DELAYS[0]);
});

test('hand tracking that fails to load is loaded again', async (t) => {
  const { state, tracker, expectRetryAfter } = setup(t, { creates: false });
  await flush();
  assert.deepEqual(state.log, ['unavailable']);
  state.creates = true;
  await expectRetryAfter(500, RETRY_DELAYS[0]);
  assert.equal(tracker.poll(5000), true);
});

test('close() releases the recognizer, also one that is still loading, and ends retries', async (t) => {
  const first = setup(t);
  first.tracker.close();
  await flush();
  assert.equal(first.state.closed, 1);
  assert.deepEqual(first.state.log, []);
  assert.equal(first.tracker.poll(1e9), false);
  await flush();
  assert.equal(first.state.created, 1);
});

test('hand detection slows down while nobody is there and returns to full speed with the first hand', () => {
  const pacer = createDetectionPacer();
  /** Runs 60 Hz frames over [from, to) and returns how many looked for hands. */
  const count = (from, to, hasHands) => {
    let detections = 0;
    for (let now = from; now < to; now += 1000 / 60) {
      if (!pacer.due(now)) continue;
      detections++;
      pacer.detected(now, hasHands);
    }
    return detections;
  };
  assert.ok(count(0, 1000, false) >= 60, 'every frame at first');
  const idle = count(IDLE_AFTER + 1000, IDLE_AFTER + 2000, false);
  assert.ok(idle >= 5 && idle <= 1000 / IDLE_DETECT_INTERVAL, `${idle} detections in an idle second`);
  assert.ok(count(IDLE_AFTER + 2000, IDLE_AFTER + 3000, true) >= 50, 'every frame once a hand is found');
  assert.ok(count(IDLE_AFTER + 3000, IDLE_AFTER + 4000, false) >= 60, 'and for a while after it leaves');
});
