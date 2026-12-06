#!/usr/bin/env node
// Fast (< 3 s) standalone Node CPU hot-path microbenchmark for particle sampling, morphing,
// and physics stepping across device tiers, viewport resolutions, and hand counts.
//
//   node scripts/bench-core.mjs [--json]

import { performance } from 'node:perf_hooks';
import { TIERS, particleSpacing } from '../src/device.js';
import { morphParticles, stepParticles } from '../src/particles.js';
import { RASTER_SCALE, sampleParticles } from '../src/poster.js';
import { createSeededRandom, makeHandLandmarks } from '../src/replay.js';
import { landmarksToScreen } from '../src/engine.js';

const args = process.argv.slice(2);
const asJson = args.includes('--json');

const TIER_NAMES = ['default', 'apple', 'ultra'];
const RESOLUTIONS = [
  { label: '390x844', width: 390, height: 844 },
  { label: '1280x800', width: 1280, height: 800 },
  { label: '1920x1080', width: 1920, height: 1080 }
];
const HAND_COUNTS = [0, 1, 2];

const round2 = (n) => Math.round(n * 100) / 100;

/** Builds a deterministic synthetic half-resolution RGBA poster buffer (~35% word-box coverage). */
function makeSyntheticRaster(width, height, seed) {
  const rand = createSeededRandom(seed);
  const rw = Math.round(width * RASTER_SCALE);
  const rh = Math.round(height * RASTER_SCALE);
  const pixels = new Uint8ClampedArray(rw * rh * 4);
  const palette = [
    [255, 108, 47],
    [0, 120, 191],
    [255, 255, 255],
    [20, 20, 20]
  ];
  const boxCount = 12;
  const cols = 4;
  const rows = 3;
  const cellW = (rw * 0.84) / cols;
  const cellH = (rh * 0.72) / rows;
  const startX = rw * 0.08;
  const startY = rh * 0.14;

  for (let b = 0; b < boxCount; b++) {
    const col = b % cols;
    const row = Math.floor(b / cols);
    const x0 = Math.max(0, Math.floor(startX + col * cellW + rand() * cellW * 0.1));
    const y0 = Math.max(0, Math.floor(startY + row * cellH + rand() * cellH * 0.15));
    const x1 = Math.min(rw, Math.floor(x0 + cellW * (0.68 + rand() * 0.2)));
    const y1 = Math.min(rh, Math.floor(y0 + cellH * (0.48 + rand() * 0.2)));
    const [r, g, bl] = palette[b % palette.length];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * rw + x) * 4;
        pixels[idx] = r;
        pixels[idx + 1] = g;
        pixels[idx + 2] = bl;
        pixels[idx + 3] = 255;
      }
    }
  }
  return { pixels, rw, rh };
}

function makeRepellers(handCount, viewport) {
  if (handCount === 0) return [];
  const hands =
    handCount === 1
      ? [makeHandLandmarks(0.5, 0.5)]
      : [makeHandLandmarks(0.35, 0.45), makeHandLandmarks(0.65, 0.55)];
  return landmarksToScreen(hands, viewport, 1280, 720);
}

/** Runs `fn` with warmup and time-boxed sampling to keep total suite under 3 seconds. */
function measure(fn, { beforeEach = null, warmup = 2, minSamples = 5, maxSamples = 40, budgetMs = 18 } = {}) {
  for (let i = 0; i < warmup; i++) {
    const arg = beforeEach ? beforeEach(i) : i;
    fn(arg);
  }
  const samples = [];
  const deadline = performance.now() + budgetMs;
  for (let i = 0; i < maxSamples; i++) {
    const arg = beforeEach ? beforeEach(i) : i;
    const t0 = performance.now();
    fn(arg);
    const dt = performance.now() - t0;
    samples.push(dt);
    if (samples.length >= minSamples && performance.now() >= deadline) break;
  }
  samples.sort((a, b) => a - b);
  const sum = samples.reduce((acc, v) => acc + v, 0);
  const mean = sum / samples.length;
  const p50 = samples[Math.floor((samples.length - 1) * 0.5)];
  const p95 = samples[Math.floor((samples.length - 1) * 0.95)];
  return {
    samples: samples.length,
    meanMs: round2(mean),
    p50Ms: round2(p50),
    p95Ms: round2(p95),
    opsPerSec: mean > 0 ? round2(1000 / mean) : 0
  };
}

function formatTable(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const sep = widths.map((w) => '-'.repeat(w)).join(' | ');
  const line = (cols) => cols.map((c, i) => String(c).padEnd(widths[i])).join(' | ');
  return [line(headers), sep, ...rows.map(line)].join('\n');
}

function main() {
  const suiteStart = performance.now();
  // Seed Math.random once so particle properties are reproducible across benchmark runs.
  Math.random = createSeededRandom(1337);

  const rasters = new Map();
  for (const res of RESOLUTIONS) {
    rasters.set(res.label, {
      a: makeSyntheticRaster(res.width, res.height, 101),
      b: makeSyntheticRaster(res.width, res.height, 202)
    });
  }

  const sampleResults = [];
  const morphResults = [];
  const stepResults = [];

  for (const tierName of TIER_NAMES) {
    const tierCfg = TIERS[tierName];
    for (const res of RESOLUTIONS) {
      const shorter = Math.min(res.width, res.height);
      const step = particleSpacing(shorter, tierCfg);
      const { a, b } = rasters.get(res.label);

      let sampledA = [];
      const sampleStats = measure(
        () => {
          sampledA = sampleParticles(a.pixels, a.rw, a.rh, step);
        },
        { warmup: 1, minSamples: 3, maxSamples: 25, budgetMs: 12 }
      );
      sampleResults.push({
        tier: tierName,
        resolution: res.label,
        raster: `${a.rw}x${a.rh}`,
        step,
        particles: sampledA.length,
        ...sampleStats
      });

      const sampledB = sampleParticles(b.pixels, b.rw, b.rh, step);
      const center = { x: res.width / 2, y: res.height / 2 };
      const morphCurrent = sampledA.map((p) => ({ ...p }));
      const morphStats = measure(
        () => {
          morphParticles(morphCurrent, sampledB, center);
        },
        { warmup: 1, minSamples: 3, maxSamples: 25, budgetMs: 12 }
      );
      morphResults.push({
        tier: tierName,
        resolution: res.label,
        fromCount: sampledA.length,
        toCount: sampledB.length,
        ...morphStats
      });

      for (const handCount of HAND_COUNTS) {
        const repellers = makeRepellers(handCount, res);
        const particles = sampledA.map((p) => ({ ...p }));
        const stepStats = measure(
          (i) => {
            stepParticles(particles, (i + 1) * (1 / 60), repellers, tierCfg);
          },
          { warmup: 2, minSamples: 4, maxSamples: 35, budgetMs: 14 }
        );
        stepResults.push({
          tier: tierName,
          resolution: res.label,
          hands: handCount,
          repellers: repellers.length,
          particles: particles.length,
          budgetPct60Hz: round2((stepStats.p95Ms / (1000 / 60)) * 100),
          ...stepStats
        });
      }
    }
  }

  const totalDurationMs = round2(performance.now() - suiteStart);
  const report = {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    totalDurationMs,
    sampleParticles: sampleResults,
    morphParticles: morphResults,
    stepParticles: stepResults
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`# bench-core (${report.node}, ${report.platform}) — ${totalDurationMs} ms\n`);

  console.log('## sampleParticles');
  console.log(
    formatTable(
      ['tier', 'resolution', 'raster', 'step', 'particles', 'p50 ms', 'p95 ms', 'mean ms'],
      sampleResults.map((r) => [r.tier, r.resolution, r.raster, r.step, r.particles, r.p50Ms, r.p95Ms, r.meanMs])
    )
  );

  console.log('\n## morphParticles');
  console.log(
    formatTable(
      ['tier', 'resolution', 'from', 'to', 'p50 ms', 'p95 ms', 'mean ms'],
      morphResults.map((r) => [r.tier, r.resolution, r.fromCount, r.toCount, r.p50Ms, r.p95Ms, r.meanMs])
    )
  );

  console.log('\n## stepParticles');
  console.log(
    formatTable(
      ['tier', 'resolution', 'hands', 'particles', 'p50 ms', 'p95 ms', 'mean ms', 'p95 % of 16.7ms'],
      stepResults.map((r) => [r.tier, r.resolution, r.hands, r.particles, r.p50Ms, r.p95Ms, r.meanMs, `${r.budgetPct60Hz}%`])
    )
  );
}

main();
