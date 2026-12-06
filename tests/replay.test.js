import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { detectTierName, particleSpacing, TIERS } from '../src/device.js';
import { createSeededRandom, evaluateFixture, FIXTURE_NAMES, makeHandLandmarks } from '../src/replay.js';
import { analyzeImage, compareImages, decodePng } from '../scripts/cdp.mjs';

test('detectTierName honors ?tier= override and ignores unknown values', () => {
  assert.equal(detectTierName('?tier=ultra'), 'ultra');
  assert.equal(detectTierName('?debug=1&tier=apple'), 'apple');
  assert.equal(detectTierName('?tier=default'), 'default');
  assert.ok(Object.hasOwn(TIERS, detectTierName('?tier=bogus')));
  assert.equal(particleSpacing(390, TIERS.ultra), 1.15);
  assert.equal(particleSpacing(390, TIERS.default), 2.1);
});

test('createSeededRandom produces deterministic sequences in [0, 1)', () => {
  const a = createSeededRandom(1337);
  const b = createSeededRandom(1337);
  const c = createSeededRandom(42);
  const seqA = Array.from({ length: 20 }, () => a());
  const seqB = Array.from({ length: 20 }, () => b());
  const seqC = Array.from({ length: 20 }, () => c());
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  assert.ok(seqA.every((v) => v >= 0 && v < 1));
});

test('makeHandLandmarks returns 21 valid normalized points', () => {
  const pts = makeHandLandmarks(0.5, 0.5);
  assert.equal(pts.length, 21);
  for (const pt of pts) {
    assert.ok(pt.x > 0 && pt.x < 1 && pt.y > 0 && pt.y < 1);
  }
});

test('evaluateFixture covers full lifecycle phases deterministically', () => {
  assert.ok(FIXTURE_NAMES.includes('full'));
  assert.equal(evaluateFixture('full', 100).phase, 'baseline');
  assert.equal(evaluateFixture('full', 500).phase, 'hand-repel');
  assert.deepEqual(evaluateFixture('full', 1000).gestures, ['Victory']);
  assert.deepEqual(evaluateFixture('full', 1800).gestures, ['Victory']);
  assert.equal(evaluateFixture('full', 2300, { frozeOnce: false }).pauseFrames, true);
  assert.equal(evaluateFixture('full', 3400, { frozeOnce: true, disconnectedOnce: false }).triggerDisconnect, true);
  assert.equal(
    evaluateFixture('full', 6500, { frozeOnce: true, disconnectedOnce: true, postReconnectDetects: 5 }).throwError,
    true
  );
  assert.equal(evaluateFixture('bench-hands', 1000).hands.length, 2);
});

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 4, 'ascii');
  const body = Buffer.concat([head.subarray(4), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, data, crc]);
}

function encodeRgbaPng(width, height, pixels) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rows = [];
  for (let y = 0; y < height; y++) {
    rows.push(Buffer.from([0])); // filter None
    rows.push(Buffer.from(pixels.subarray(y * width * 4, (y + 1) * width * 4)));
  }
  const idat = deflateSync(Buffer.concat(rows));
  return Buffer.concat([sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', idat), makeChunk('IEND', Buffer.alloc(0))]);
}

test('decodePng, analyzeImage, and compareImages detect solid vs varied images and pixel deltas', () => {
  const w = 16;
  const h = 16;
  const solid = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    solid[i * 4] = 10;
    solid[i * 4 + 1] = 10;
    solid[i * 4 + 2] = 10;
    solid[i * 4 + 3] = 255;
  }
  const varied = new Uint8Array(solid);
  for (let y = 2; y < 14; y++) {
    for (let x = 2; x < 14; x++) {
      const idx = (y * w + x) * 4;
      varied[idx] = x < 8 ? 255 : 0;
      varied[idx + 1] = y < 8 ? 108 : 200;
      varied[idx + 2] = x >= 8 ? 240 : 47;
    }
  }
  const pngSolid = decodePng(encodeRgbaPng(w, h, solid));
  const pngVaried = decodePng(encodeRgbaPng(w, h, varied));
  assert.equal(analyzeImage(pngSolid, { step: 1 }).isNonSolid, false);
  assert.equal(analyzeImage(pngVaried, { step: 1 }).isNonSolid, true);
  assert.equal(compareImages(pngSolid, pngSolid, { step: 1 }).changedPixels, 0);
  assert.ok(compareImages(pngSolid, pngVaried, { step: 1 }).changedPixels > 100);
});
