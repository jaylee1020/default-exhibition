import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_EXCERPT_WORDS, MIN_EXCERPT_WORDS, pickExcerpt } from '../src/content.js';
import { particleSpacing, tier } from '../src/device.js';
import { makeVariation } from '../src/variation.js';

test('particleSpacing is positive, finite, and monotonically non-increasing across screen sizes', () => {
  const sizes = [240, 320, 375, 480, 768, 1024, 1440, 2160];
  const steps = sizes.map((s) => particleSpacing(s));
  for (let i = 0; i < steps.length; i++) {
    assert.ok(Number.isFinite(steps[i]) && steps[i] > 0, `invalid spacing at ${sizes[i]}: ${steps[i]}`);
    if (i > 0) {
      assert.ok(steps[i] <= steps[i - 1], `spacing increased from ${sizes[i - 1]} (${steps[i - 1]}) to ${sizes[i]} (${steps[i]})`);
    }
  }
  assert.ok(tier.repelRadius > 0 && tier.repelStrength > 0);
  assert.ok(tier.particleRadius[0] > 0 && tier.particleRadius[0] < tier.particleRadius[1]);
});

test('pickExcerpt returns MIN_EXCERPT_WORDS..MAX_EXCERPT_WORDS non-empty words', () => {
  for (let i = 0; i < 200; i++) {
    const words = pickExcerpt();
    assert.ok(words.length >= MIN_EXCERPT_WORDS && words.length <= MAX_EXCERPT_WORDS, `length ${words.length}`);
    assert.ok(words.every((w) => typeof w === 'string' && w.length > 0));
  }
});

test('makeVariation produces finite valid parameters across extreme viewports', () => {
  for (const size of [
    { width: 240, height: 320 },
    { width: 390, height: 844 },
    { width: 1280, height: 800 },
    { width: 3840, height: 2160 }
  ]) {
    for (let i = 0; i < 40; i++) {
      const v = makeVariation(size);
      assert.ok(v.fontSize >= 16 && Number.isFinite(v.fontSize));
      assert.ok(v.particleSpacing > 0 && Number.isFinite(v.particleSpacing));
      assert.ok(v.particleRadius >= tier.particleRadius[0] && v.particleRadius <= tier.particleRadius[1]);
      assert.ok(v.backgroundAlpha > 0 && v.backgroundAlpha < 1);
      assert.equal(v.text, v.words.join(' '));
    }
  }
});
