import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVictoryDetector, DETECTION_GAP, VICTORY_COOLDOWN, VICTORY_HOLD } from '../src/victory.js';

function detector() {
  const fired = [];
  let now = 0;
  const detect = createVictoryDetector(() => fired.push(now));
  /** Feeds detections every `every` ms until `until`. */
  const feed = (gestures, until, every = 33) => {
    for (; now <= until; now += every) detect(gestures, now);
  };
  return { fired, feed, at: () => now, skipTo: (t) => (now = t) };
}

test('a held ✌️ fires once after the hold time', () => {
  const d = detector();
  d.feed(['Victory'], VICTORY_HOLD - 40);
  assert.equal(d.fired.length, 0);
  d.feed(['Victory'], VICTORY_HOLD + 40);
  assert.equal(d.fired.length, 1);
});

test('either hand can show it', () => {
  const d = detector();
  d.feed(['None', 'Victory'], VICTORY_HOLD + 40);
  assert.equal(d.fired.length, 1);
});

test('holding through the cooldown does not fire again; after it, it does', () => {
  const d = detector();
  d.feed(['Victory'], VICTORY_COOLDOWN);
  assert.equal(d.fired.length, 1);
  d.feed(['Victory'], VICTORY_COOLDOWN + VICTORY_HOLD * 3);
  assert.equal(d.fired.length, 2);
  assert.ok(d.fired[1] - d.fired[0] > VICTORY_COOLDOWN);
});

test('any other gesture restarts the hold', () => {
  const d = detector();
  d.feed(['Victory'], VICTORY_HOLD - 40);
  d.feed(['Open_Palm'], VICTORY_HOLD);
  d.feed(['Victory'], VICTORY_HOLD * 2 - 20);
  assert.equal(d.fired.length, 0);
});

test('a gap in detections restarts the hold', () => {
  const d = detector();
  d.feed(['Victory'], VICTORY_HOLD - 40);
  d.skipTo(d.at() + DETECTION_GAP + 1);
  d.feed(['Victory'], d.at() + VICTORY_HOLD - 40);
  assert.equal(d.fired.length, 0);
});
