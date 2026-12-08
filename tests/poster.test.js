import assert from 'node:assert/strict';
import { test } from 'node:test';
import { corners, layoutPoster, MIN_ALPHA, quadsOverlap, RASTER_SCALE, safeArea, sampleParticles, TOP_LAYER } from '../src/poster.js';
import { makeVariation } from '../src/variation.js';

/** A raster whose every pixel is opaque and encodes its own coordinates in red and green. */
function coordinateRaster(width, height) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels.set([x, y, 7, 255], (y * width + x) * 4);
    }
  }
  return pixels;
}

for (const step of [0.75, 1, 1.15, 1.55, 2.5]) {
  test(`sampling with step ${step}: one particle per sample point, colored by the pixel it falls in`, () => {
    const width = 23;
    const height = 17;
    const particles = sampleParticles(coordinateRaster(width, height), width, height, step);

    const samplesAlong = (length) => {
      let count = 0;
      for (let s = 0; s < length; s += step) count++;
      return count;
    };
    assert.equal(particles.length, samplesAlong(width) * samplesAlong(height));

    const homes = new Set(particles.map((p) => `${p.homeX},${p.homeY}`));
    assert.equal(homes.size, particles.length, 'two particles share a home point');

    for (const p of particles) {
      const px = Math.floor(p.homeX * RASTER_SCALE);
      const py = Math.floor(p.homeY * RASTER_SCALE);
      assert.equal(p.color, (px << 16) | (py << 8) | 7, `particle at (${p.homeX}, ${p.homeY})`);
    }
  });
}

test('sampling skips faint pixels', () => {
  const pixels = coordinateRaster(4, 4);
  for (let i = 3; i < pixels.length; i += 8) pixels[i] = MIN_ALPHA - 1;
  assert.equal(sampleParticles(pixels, 4, 4, 1).length, 8);
});

test('glyphs are sampled on their own finer grid, drawn on top, and clear the box under their halo', () => {
  // 4x4 half-resolution box raster, all opaque grey.
  const pixels = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i++) pixels.set([100, 100, 100, 255], i * 4);
  // Full-resolution (8x8) glyph raster: one white pixel at (2, 2).
  const glyphs = new Uint8ClampedArray(8 * 8 * 4);
  glyphs.set([255, 255, 255, 255], (2 * 8 + 2) * 4);
  // Halo covers the box raster pixel (1, 1).
  const halo = new Uint8ClampedArray(4 * 4 * 4);
  halo[(1 * 4 + 1) * 4 + 3] = 255;

  const particles = sampleParticles(pixels, 4, 4, 1, { glyphs, textStep: 1, halo });
  const boxes = particles.filter((p) => !(p.color & TOP_LAYER));
  const text = particles.filter((p) => p.color & TOP_LAYER);
  assert.equal(boxes.length, 15, 'the haloed box point is skipped');
  assert.ok(!boxes.some((p) => p.homeX === 2 && p.homeY === 2));
  assert.equal(text.length, 1);
  assert.deepEqual([text[0].homeX, text[0].homeY, text[0].color & 0xffffff], [2, 2, 0xffffff]);
  assert.ok(particles.indexOf(text[0]) > particles.indexOf(boxes.at(-1)), 'glyphs come after boxes');
});

/** Canvas stand-in for layout: every character is 0.6em wide at the variation's font size. */
const measuringContext = (variation) => ({ measureText: () => ({ width: variation.fontSize * 0.6 }) });

const SCREENS = [
  { width: 320, height: 568 },
  { width: 390, height: 664 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 1024, height: 1366 },
  { width: 1920, height: 1080 },
  { width: 3840, height: 2160 }
];
const CAPTION = { top: 20, bottom: 60 };

function assertPosterPlaced(size, variation, insets = CAPTION) {
  const original = variation.words.slice();
  const layout = layoutPoster(measuringContext(variation), size, variation, insets);
  const label = `${size.width}x${size.height}`;

  assert.deepEqual(layout.words, original.slice(0, layout.words.length), `${label} words are a prefix`);
  assert.ok(layout.words.length >= Math.min(original.length, variation.minWords), `${label} kept ${layout.words.length}`);
  assert.equal(layout.boxes.length, layout.words.length);
  // Words are only dropped to keep the type at minFontSize, unless the excerpt hits minWords first.
  if (layout.words.length < original.length && layout.words.length > variation.minWords) {
    assert.ok(layout.fontSize >= variation.minFontSize - 1e-6, `${label} dropped words but font is ${layout.fontSize}`);
  }

  const area = safeArea(size, insets);
  assert.ok(area.bottom <= size.height - insets.bottom, `${label} safe area overlaps the caption band`);
  const quads = layout.boxes.map((box) => corners(box));
  layout.boxes.forEach((box, i) => {
    assert.ok(Math.abs(box.tilt) <= variation.maxTiltDegrees + 1e-9);
    assert.ok(variation.palette.boxes.includes(box.color));
    const fits = box.width <= area.right - area.left && box.height <= area.bottom - area.top;
    if (fits && box.tilt === 0) {
      for (const [x, y] of quads[i]) {
        assert.ok(x >= area.left - 1e-6 && x <= area.right + 1e-6 && y >= area.top - 1e-6 && y <= area.bottom + 1e-6, `${label} "${box.word}" leaves the safe area`);
      }
    }
    for (let j = 0; j < i; j++) {
      assert.ok(!quadsOverlap(quads[i], quads[j]), `${label} "${box.word}" overlaps "${layout.boxes[j].word}"`);
    }
  });
}

test('word boxes fit the safe area above the caption without overlapping', () => {
  for (const size of SCREENS) {
    for (let run = 0; run < 150; run++) assertPosterPlaced(size, makeVariation(size));
  }
});

test('phones get type at least minFontSize unless the excerpt is already at minWords', () => {
  for (let run = 0; run < 200; run++) {
    const size = { width: 390, height: 664 };
    const variation = makeVariation(size);
    const layout = layoutPoster(measuringContext(variation), size, variation, CAPTION);
    if (layout.words.length > variation.minWords) assert.ok(layout.fontSize >= variation.minFontSize - 1e-6, `${layout.fontSize}`);
  }
});

test('oversized words still produce non-overlapping boxes', () => {
  for (const size of [SCREENS[0], SCREENS[3]]) {
    for (let run = 0; run < 50; run++) {
      assertPosterPlaced(size, { ...makeVariation(size), fontSize: 360, paddingX: 40, paddingY: 30 });
    }
  }
});
