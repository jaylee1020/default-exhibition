import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fieldAt } from '../src/backdrop.js';

test('the field stays within 0..1 everywhere', () => {
  const ripples = [{ x: 100, y: 100, time: 0 }];
  const pointers = [{ x: 50, y: 50 }];
  for (let x = 0; x < 800; x += 37) {
    for (let y = 0; y < 800; y += 41) {
      for (const time of [0, 0.4, 3, 100]) {
        const value = fieldAt(x, y, time, ripples, pointers);
        assert.ok(value >= 0 && value <= 1, `${x},${y},${time}: ${value}`);
      }
    }
  }
});

test('a touch brightens the field under it, and its ripple travels outwards', () => {
  const at = (x, y, time, ripples = [], pointers = []) => fieldAt(x, y, time, ripples, pointers);
  assert.ok(at(200, 200, 1, [], [{ x: 200, y: 200 }]) > at(200, 200, 1) + 0.3);
  const ripple = [{ x: 0, y: 300, time: 0 }];
  // After 1 s the ring is ~260 px out: stronger there than at its centre.
  assert.ok(at(260, 300, 1, ripple) - at(260, 300, 1) > at(0, 300, 1, ripple) - at(0, 300, 1));
});
