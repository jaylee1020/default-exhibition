// Particle data and physics. Each particle springs back to a home point (its pixel in the
// poster) and is pushed away from nearby hand landmarks. Positions are in CSS pixels; `color`
// is packed as 0xRRGGBB.

const WAVE_SPEED_X = 1.45; // rad/s of the 1px drift around each home point
const WAVE_SPEED_Y = 1.15;
const WAVE_SPATIAL_FREQUENCY = 0.01; // rad/px, so neighbours drift slightly out of phase
const SPAWN_SPREAD = 80; // px; particles without a predecessor appear in this square

// The drift reads sines from a table indexed in 1/4096 turns: it is off by < 0.002 px and
// skips two Math.sin/cos calls per particle per frame. cos(a) is sin(a + a quarter turn).
const LUT_SIZE = 4096;
const LUT_MASK = LUT_SIZE - 1;
const RAD_TO_LUT = LUT_SIZE / (Math.PI * 2);
const SIN_LUT = Float32Array.from({ length: LUT_SIZE }, (_, i) => Math.sin(i / RAD_TO_LUT));

// Hand repulsion is summed once per field cell and read back with bilinear interpolation, so a
// frame costs O(cells × landmarks + particles) instead of O(particles near a hand × landmarks).
const FIELD_STEP = 12; // px between field samples; grows if the field would exceed MAX_FIELD_CELLS
const MAX_FIELD_CELLS = 65536;
let fieldX = new Float32Array(0);
let fieldY = new Float32Array(0);
const NO_FIELD = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, cols: 0, invStep: 0 };

export function createParticle(x, y, color) {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    homeX: x,
    homeY: y,
    color,
    phase: Math.random() * Math.PI * 2,
    invMass: 1 / (0.7 + Math.random() * 0.8),
    spring: 0.08 + Math.random() * 0.05,
    damping: 0.78 + Math.random() * 0.06
  };
}

// V8 gives integer-valued fields a small-integer representation, then migrates every particle
// object on its first fractional write, which cost ~40 ms in the first frame. Writing fractions
// into one throwaway particle generalizes the shared shape before any real particle exists.
Object.assign(createParticle(0, 0, 0), { x: 0.5, y: 0.5, vx: 0.5, vy: 0.5, homeX: 0.5, homeY: 0.5 });

/**
 * Turns `current` into `target` by reusing particles index by index: reused particles keep
 * their position and velocity and fly to their new home. Extra targets spawn around
 * `spawnAt`, surplus current particles are dropped. Returns a new array.
 */
export function morphParticles(current, target, spawnAt) {
  return target.map((fresh, i) => {
    const existing = current[i];
    if (!existing) {
      fresh.x = spawnAt.x + (Math.random() - 0.5) * SPAWN_SPREAD;
      fresh.y = spawnAt.y + (Math.random() - 0.5) * SPAWN_SPREAD;
      return fresh;
    }
    existing.homeX = fresh.homeX;
    existing.homeY = fresh.homeY;
    existing.color = fresh.color;
    existing.phase = fresh.phase;
    existing.invMass = fresh.invMass;
    existing.spring = fresh.spring;
    existing.damping = fresh.damping;
    return existing;
  });
}

/** Bounding box of `points`, grown by `margin` on every side. */
function boundsAround(points, margin) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const { x, y } of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX: minX - margin, maxX: maxX + margin, minY: minY - margin, maxY: maxY + margin };
}

/** Fills fieldX/fieldY with the summed push of every repeller over the box they can reach. */
function buildForceField(repellers, repelRadius, repelStrength) {
  const { minX, maxX, minY, maxY } = boundsAround(repellers, repelRadius);
  const area = (maxX - minX) * (maxY - minY);
  const step = Math.max(FIELD_STEP, Math.sqrt(area / MAX_FIELD_CELLS) + 1);
  const cols = Math.ceil((maxX - minX) / step) + 2;
  const rows = Math.ceil((maxY - minY) / step) + 2;
  if (fieldX.length < cols * rows) {
    fieldX = new Float32Array(cols * rows);
    fieldY = new Float32Array(cols * rows);
  } else {
    fieldX.fill(0, 0, cols * rows);
    fieldY.fill(0, 0, cols * rows);
  }

  const radiusSq = repelRadius * repelRadius;
  for (const { x, y } of repellers) {
    const c0 = Math.max(0, Math.floor((x - repelRadius - minX) / step));
    const c1 = Math.min(cols - 1, Math.ceil((x + repelRadius - minX) / step));
    const r0 = Math.max(0, Math.floor((y - repelRadius - minY) / step));
    const r1 = Math.min(rows - 1, Math.ceil((y + repelRadius - minY) / step));
    for (let r = r0; r <= r1; r++) {
      const dy = minY + r * step - y;
      if (dy * dy >= radiusSq) continue;
      for (let c = c0; c <= c1; c++) {
        const dx = minX + c * step - x;
        const distSq = dx * dx + dy * dy;
        if (distSq >= radiusSq || distSq < 1) continue;
        const dist = Math.sqrt(distSq);
        const falloff = 1 - dist / repelRadius;
        const scale = (falloff * falloff * repelStrength) / dist;
        fieldX[r * cols + c] += dx * scale;
        fieldY[r * cols + c] += dy * scale;
      }
    }
  }
  return { minX, maxX, minY, maxY, cols, invStep: 1 / step };
}

/**
 * Advances every particle by one frame.
 * @param {number} time seconds, drives the idle drift
 * @param {{x: number, y: number}[]} repellers hand landmarks in CSS pixels
 * @param {{repelRadius: number, repelStrength: number}} repel
 */
export function stepParticles(particles, time, repellers, { repelRadius, repelStrength }) {
  // Particles outside the field's box can't be reached by any landmark, so they skip the lookup.
  const { minX, maxX, minY, maxY, cols, invStep } =
    repellers.length > 0 ? buildForceField(repellers, repelRadius, repelStrength) : NO_FIELD;
  const waveX = time * WAVE_SPEED_X * RAD_TO_LUT;
  const waveY = time * WAVE_SPEED_Y * RAD_TO_LUT + LUT_SIZE / 4;
  const spatial = WAVE_SPATIAL_FREQUENCY * RAD_TO_LUT;
  const pushX = fieldX; // locals: module-level `let`s are slower to read in the hot loop
  const pushY = fieldY;

  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    const { x, y } = p;
    let fx = 0;
    let fy = 0;

    if (x > minX && x < maxX && y > minY && y < maxY) {
      const gx = (x - minX) * invStep;
      const gy = (y - minY) * invStep;
      const tx = gx - (gx | 0);
      const ty = gy - (gy | 0);
      const i00 = (gy | 0) * cols + (gx | 0);
      const i10 = i00 + cols;
      const topX = pushX[i00] + (pushX[i00 + 1] - pushX[i00]) * tx;
      const topY = pushY[i00] + (pushY[i00 + 1] - pushY[i00]) * tx;
      fx = topX + (pushX[i10] + (pushX[i10 + 1] - pushX[i10]) * tx - topX) * ty;
      fy = topY + (pushY[i10] + (pushY[i10 + 1] - pushY[i10]) * tx - topY) * ty;
    }

    const phase = p.phase * RAD_TO_LUT;
    const homeX = p.homeX + SIN_LUT[(waveX + phase + p.homeY * spatial) & LUT_MASK];
    const homeY = p.homeY + SIN_LUT[(waveY + phase + p.homeX * spatial) & LUT_MASK];
    fx += (homeX - x) * p.spring;
    fy += (homeY - y) * p.spring;

    p.vx = (p.vx + fx * p.invMass) * p.damping;
    p.vy = (p.vy + fy * p.invMass) * p.damping;
    p.x = x + p.vx;
    p.y = y + p.vy;
  }
}
