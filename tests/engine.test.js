import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TIERS } from '../src/device.js';
import { createStepClock, landmarksToScreen, pointerRepelConfig } from '../src/engine.js';
import { createParticle, stepParticles } from '../src/particles.js';

const close = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: ${actual} != ${expected}`);

test('landmarks are mirrored and cropped like object-fit: cover', () => {
  const screen = { width: 1000, height: 500 }; // wider than the 16:9 camera: top and bottom are cropped
  const visibleH = 500 / (1000 / 1280) / 720;
  const cropY = (1 - visibleH) / 2;
  const [center, topRight, bottomLeft] = landmarksToScreen(
    [[{ x: 0.5, y: 0.5 }, { x: 0, y: cropY }], [{ x: 1, y: 1 - cropY }]],
    screen,
    1280,
    720
  );
  close(center.x, 500, 'centre x');
  close(center.y, 250, 'centre y');
  close(topRight.x, 1000, 'camera left edge is the screen right edge');
  close(topRight.y, 0, 'top of the visible band');
  close(bottomLeft.x, 0, 'camera right edge is the screen left edge');
  close(bottomLeft.y, 500, 'bottom of the visible band');
});

test('a taller screen crops the camera sides instead', () => {
  const screen = { width: 390, height: 844 };
  const visibleW = 390 / (844 / 720) / 1280;
  const [left] = landmarksToScreen([[{ x: 1 - (1 - visibleW) / 2, y: 0 }]], screen, 1280, 720);
  close(left.x, 0, 'left edge of the visible band');
  close(left.y, 0, 'top');
});

test('without a camera size the landmarks are only mirrored', () => {
  const [point] = landmarksToScreen([[{ x: 0.2, y: 0.3 }]], { width: 100, height: 100 }, 0, 0);
  close(point.x, 80, 'x');
  close(point.y, 30, 'y');
});

/** Runs the clock over `frames` animation frames of `interval` ms (plus optional jitter). */
function countSteps(clock, { start = 0, interval, frames, jitter = 0 }) {
  let time = start;
  let steps = 0;
  for (let i = 0; i < frames; i++) {
    time += interval + (i % 2 === 0 ? jitter : -jitter);
    if (clock.shouldStep(time)) steps++;
  }
  return { steps, time };
}

test('60 Hz and slower displays step on every frame, however jittery', () => {
  for (const [interval, jitter] of [
    [1000 / 60, 4],
    [1000 / 50, 0],
    [1000 / 30, 6]
  ]) {
    const { steps } = countSteps(createStepClock(), { interval, frames: 600, jitter });
    assert.equal(steps, 600, `${(1000 / interval).toFixed(0)} Hz`);
  }
});

test('fast displays are paced to about 60 steps per second', () => {
  for (const hz of [75, 90, 120, 144, 240]) {
    const clock = createStepClock();
    countSteps(clock, { interval: 1000 / hz, frames: hz }); // let the frame average settle
    const { steps } = countSteps(clock, { start: 1000, interval: 1000 / hz, frames: hz * 5 });
    assert.ok(steps >= 295 && steps <= 305, `${hz} Hz: ${steps} steps in 5 s`);
  }
});

test('a long pause on a fast display does not cause a burst of catch-up steps', () => {
  const clock = createStepClock();
  const { time } = countSteps(clock, { interval: 1000 / 120, frames: 240 });
  const { steps } = countSteps(clock, { start: time + 5000, interval: 1000 / 120, frames: 120 });
  assert.ok(steps <= 62, `${steps} steps in the second after a pause`);
});

test('forceNext makes the next frame step even when it is early', () => {
  const clock = createStepClock();
  const { time } = countSteps(clock, { interval: 1000 / 144, frames: 300 });
  clock.forceNext();
  assert.equal(clock.shouldStep(time + 0.1), true);
});

test('pointerRepelConfig boosts single-point repulsion across tiers and keeps simulation finite and recoverable', () => {
  for (const tierName of ['default', 'apple', 'ultra']) {
    const base = TIERS[tierName];
    const boosted = pointerRepelConfig(base);
    assert.ok(boosted.repelRadius > base.repelRadius, `${tierName} radius should widen`);
    assert.ok(boosted.repelStrength > base.repelStrength * 3, `${tierName} strength should boost`);
  }

  const pointerCfg = pointerRepelConfig(TIERS.default);
  const setupParticle = () =>
    Object.assign(createParticle(130, 100, 0xffffff), {
      phase: 0,
      invMass: 1,
      spring: 0.1,
      damping: 0.8
    });

  const pPointer = setupParticle();
  const pLandmark = setupParticle();
  const repeller = [{ x: 100, y: 100 }];

  stepParticles([pPointer], 0, repeller, pointerCfg);
  stepParticles([pLandmark], 0, repeller, TIERS.default);

  assert.ok(pPointer.x - 130 > (pLandmark.x - 130) * 3, 'single pointer should push noticeably further than 1 raw landmark');
  assert.ok(Number.isFinite(pPointer.x) && Number.isFinite(pPointer.y));

  for (let i = 1; i <= 150; i++) {
    stepParticles([pPointer], i / 60, [], pointerCfg);
  }
  assert.ok(Math.hypot(pPointer.x - pPointer.homeX, pPointer.y - pPointer.homeY) < 3, 'particle returns home after pointer lifts');
});
