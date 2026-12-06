import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createParticle, morphParticles, stepParticles } from '../src/particles.js';

test('morphParticles returns a new array, reuses existing positions/velocities, spawns extra near spawnAt, and drops surplus', () => {
  const current = [createParticle(10, 20, 0x111111), createParticle(30, 40, 0x222222)];
  current[0].vx = 3.5;
  current[0].vy = -2.25;

  const target = [
    createParticle(100, 200, 0xaaaaaa),
    createParticle(300, 400, 0xbbbbbb),
    createParticle(500, 600, 0xcccccc)
  ];
  const spawnAt = { x: 250, y: 150 };
  const morphed = morphParticles(current, target, spawnAt);

  // Renderers rely on array identity (`particles !== colorsUploadedFor`) to detect poster swaps.
  assert.notEqual(morphed, current);
  assert.notEqual(morphed, target);
  assert.equal(morphed.length, 3);

  assert.equal(morphed[0], current[0]);
  assert.equal(morphed[0].x, 10);
  assert.equal(morphed[0].y, 20);
  assert.equal(morphed[0].vx, 3.5);
  assert.equal(morphed[0].vy, -2.25);
  assert.equal(morphed[0].homeX, 100);
  assert.equal(morphed[0].homeY, 200);
  assert.equal(morphed[0].color, 0xaaaaaa);

  assert.ok(Math.abs(morphed[2].x - spawnAt.x) <= 40);
  assert.ok(Math.abs(morphed[2].y - spawnAt.y) <= 40);
  assert.equal(morphed[2].homeX, 500);
  assert.equal(morphed[2].homeY, 600);

  const shrunk = morphParticles(morphed, [createParticle(1, 2, 0x123456)], spawnAt);
  assert.equal(shrunk.length, 1);
  assert.notEqual(shrunk, morphed);
});

test('stepParticles repels nearby particles, ignores distant ones, and stays finite at distSq < 1', () => {
  const near = createParticle(100, 100, 0xffffff);
  const far = createParticle(500, 500, 0xffffff);
  const exact = createParticle(90, 100, 0xffffff);
  for (const p of [near, far, exact]) {
    p.phase = 0;
    p.invMass = 1;
    p.spring = 0.1;
    p.damping = 0.8;
  }

  const repeller = { x: 90, y: 100 };
  stepParticles([near, far, exact], 0, [repeller], { repelRadius: 50, repelStrength: 10 });

  assert.ok(near.x > 103, `near particle should be pushed right (+x), got x=${near.x}`);
  assert.ok(Math.abs(far.x - 500) < 1, `far particle should not be repelled, got x=${far.x}`);
  assert.ok(Number.isFinite(exact.x) && Number.isFinite(exact.y), 'coincident repeller must not produce NaN');
});

test('stepParticles pulls displaced particles back toward their home position', () => {
  const p = createParticle(200, 150, 0xffffff);
  p.x = 320;
  p.y = 40;
  for (let i = 0; i < 120; i++) {
    stepParticles([p], i / 60, [], { repelRadius: 100, repelStrength: 10 });
  }
  assert.ok(Math.hypot(p.x - p.homeX, p.y - p.homeY) < 3, `particle did not return home: (${p.x}, ${p.y})`);
});

test('stepParticles force field stays within 5% of the exact per-landmark repulsion', () => {
  const repellers = [{ x: 400, y: 300 }, { x: 470, y: 330 }];
  const repel = { repelRadius: 140, repelStrength: 7.5 };
  for (let x = 250; x <= 620; x += 7.3) {
    for (let y = 150; y <= 480; y += 6.1) {
      // Within a couple of field cells of a landmark the field is smoothed on purpose.
      if (repellers.some((r) => Math.hypot(x - r.x, y - r.y) < 24)) continue;
      const p = Object.assign(createParticle(x, y, 0), { spring: 0, damping: 1, invMass: 1 });
      stepParticles([p], 0, repellers, repel);
      let fx = 0;
      let fy = 0;
      for (const r of repellers) {
        const dist = Math.hypot(x - r.x, y - r.y);
        if (dist >= repel.repelRadius) continue;
        const strength = ((repel.repelRadius - dist) / repel.repelRadius) ** 2 * repel.repelStrength;
        fx += ((x - r.x) / dist) * strength;
        fy += ((y - r.y) / dist) * strength;
      }
      assert.ok(Math.hypot(p.vx - fx, p.vy - fy) < 0.05 * repel.repelStrength, `field off at (${x}, ${y})`);
    }
  }
});
