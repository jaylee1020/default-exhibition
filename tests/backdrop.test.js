import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backdropKeywords } from '../src/content.js';
import { buildWordCycle, cameraCover, createHangulBackdrop, fieldAt, particleMask, updateTrail } from '../src/backdrop.js';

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

test('skipping far ripples and touches does not visibly change the field', () => {
  // fieldAt before the cutoff, for one ripple and one touch on top of the idle pattern.
  const full = (x, y, time, ripple, pointer) => {
    const age = time - ripple.time;
    const offset = (Math.hypot(x - ripple.x, y - ripple.y) - age * 260) / 34;
    const d = Math.hypot(x - pointer.x, y - pointer.y) / 90;
    const value = fieldAt(x, y, time) + Math.exp(-age * 1.1 - offset * offset) * 0.9 + Math.exp(-d * d) * 0.85;
    return Math.min(1, value);
  };
  const ripple = { x: 400, y: 300, time: 0 };
  const pointer = { x: 120, y: 500 };
  for (let x = 0; x < 1000; x += 23) {
    for (let y = 0; y < 800; y += 29) {
      for (const time of [0.1, 0.9, 2.5]) {
        assert.ok(Math.abs(fieldAt(x, y, time, [ripple], [pointer]) - full(x, y, time, ripple, pointer)) < 1e-6, `${x},${y},${time}`);
      }
    }
  }
});

test('the camera covers the screen like landmarksToScreen crops it', () => {
  const video = { videoWidth: 1280, videoHeight: 720 };
  assert.deepEqual(cameraCover(video, 1280, 720), { x: 0, y: 0, w: 1280, h: 720 });
  assert.deepEqual(cameraCover(video, 360, 720), { x: -460, y: 0, w: 1280, h: 720 });
  assert.deepEqual(cameraCover(video, 1280, 360), { x: 0, y: -180, w: 1280, h: 720 });
});

test('the background repeats intact preface keywords according to their counts', () => {
  const cycle = buildWordCycle(backdropKeywords);
  assert.equal(cycle.filter((word) => word === '알고리즘').length, 4);
  assert.equal(cycle.filter((word) => word === '디버깅').length, 3);
  for (const { word, count } of backdropKeywords) {
    assert.match(word, /^[가-힣]+$/);
    assert.ok(count >= 2);
    assert.equal(cycle.filter((item) => item === word).length, count);
  }
  assert.equal(cycle.length, backdropKeywords.reduce((sum, item) => sum + item.count, 0));
});

test('particle coverage changes continuously and never wraps across screen edges', () => {
  const density = new Float32Array(4);
  const rgba = new Uint8ClampedArray(16);
  const alpha = (points) => {
    particleMask(points, 2, 2, density, rgba);
    return [...rgba.filter((_, i) => i % 4 === 3)];
  };
  assert.deepEqual(alpha([{ x: 4, y: 4 }]), [48, 48, 48, 48]);
  assert.deepEqual(alpha([{ x: 3, y: 2 }]), [142, 48, 0, 0]);
  assert.deepEqual(alpha([{ x: 8, y: 2 }]), [0, 95, 0, 0]);
  assert.deepEqual(alpha([{ x: 2, y: 2 }, { x: 2, y: 2 }]), [255, 0, 0, 0]);
  assert.deepEqual(alpha([]), [0, 0, 0, 0]);
});

test('fingertips leave independent local highlights that fade with elapsed time', () => {
  const trail = new Float32Array(40);
  updateTrail(trail, 40, 1, [{ x: 4, y: 4 }, { x: 316, y: 4 }], 0);
  assert.equal(trail[0], 1);
  assert.equal(trail[20], 0);
  assert.equal(trail[39], 1);
  updateTrail(trail, 40, 1, [{ x: 4, y: 4 }], 300);
  assert.equal(trail[0], 1);
  assert.ok(Math.abs(trail[39] - Math.exp(-1)) < 1e-6);
  updateTrail(trail, 40, 1, [], 1500);
  assert.ok(trail.every((v) => v < 0.01));
});

test('the camera picture is held briefly while the camera reopens, then the pattern takes over', (t) => {
  const context = new Proxy(
    { getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(200) }), createLinearGradient: () => ({ addColorStop() {} }) },
    { get: (target, key) => target[key] ?? (() => {}), set: () => true }
  );
  const canvas = { getContext: () => context };
  Object.defineProperty(context, 'canvas', { value: canvas });
  const saved = { document: globalThis.document, ImageData: globalThis.ImageData };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.document = { createElement: () => canvas };
  globalThis.ImageData = class {
    constructor(width, height) {
      Object.assign(this, { width, height, data: new Uint8ClampedArray(width * height * 4) });
    }
  };

  const video = { readyState: 4, videoWidth: 640, videoHeight: 360 };
  const backdrop = createHangulBackdrop(video);
  backdrop.resize({ width: 80, height: 40 });
  backdrop.tick(1000);
  const { version } = backdrop;
  const cells = [...backdrop.cells];
  assert.equal(backdrop.camera, video);

  video.readyState = 0;
  for (const now of [1100, 1600, 2099]) backdrop.tick(now);
  assert.equal(backdrop.version, version);
  assert.deepEqual([...backdrop.cells], cells);

  backdrop.tick(2200);
  assert.equal(backdrop.camera, null);
  assert.ok(backdrop.version > version);

  video.readyState = 4;
  backdrop.tick(2300);
  assert.equal(backdrop.camera, video);
});
