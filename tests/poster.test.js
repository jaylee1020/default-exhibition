import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutBoxes, MIN_ALPHA, RASTER_SCALE, SAFE_MARGIN, sampleParticles } from '../src/poster.js';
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

/** Canvas stand-in for layout: every character is 0.6em wide. */
const measuringContext = (variation) => ({ measureText: () => ({ width: variation.fontSize * 0.6 }) });

const SCREENS = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 1024, height: 1366 },
  { width: 1920, height: 1080 },
  { width: 3840, height: 2160 }
];

function assertBoxesPlaced(size, variation) {
  const boxes = layoutBoxes(measuringContext(variation), size, variation);
  assert.equal(boxes.length, variation.words.length);

  const marginX = size.width * SAFE_MARGIN;
  const marginY = size.height * SAFE_MARGIN;
  for (const box of boxes) {
    const [minX, maxX] = [marginX + box.width / 2, size.width - marginX - box.width / 2];
    const [minY, maxY] = [marginY + box.height / 2, size.height - marginY - box.height / 2];
    const label = `${size.width}x${size.height} "${box.word}"`;
    if (minX <= maxX) assert.ok(box.x >= minX - 1e-6 && box.x <= maxX + 1e-6, `${label} x=${box.x}`);
    else assert.ok(Math.abs(box.x - size.width / 2) < 1e-6, `${label} oversized box not centred`);
    if (minY <= maxY) assert.ok(box.y >= minY - 1e-6 && box.y <= maxY + 1e-6, `${label} y=${box.y}`);
    else assert.ok(Math.abs(box.y - size.height / 2) < 1e-6, `${label} oversized box not centred`);
    assert.ok(Number.isFinite(box.tilt) && Math.abs(box.tilt) <= variation.maxTiltDegrees);
    assert.ok(variation.palette.boxes.includes(box.color));
  }
}

test('word boxes stay inside the safe margin', () => {
  for (const size of SCREENS) {
    for (let run = 0; run < 150; run++) assertBoxesPlaced(size, makeVariation(size));
  }
});

test('word boxes larger than the safe area are centred instead', () => {
  for (const size of [SCREENS[0], SCREENS[2]]) {
    for (let run = 0; run < 50; run++) {
      assertBoxesPlaced(size, { ...makeVariation(size), fontSize: 360, paddingX: 40, paddingY: 30 });
    }
  }
});
