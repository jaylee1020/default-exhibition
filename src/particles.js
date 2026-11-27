// Particle data and physics. Each particle springs back to a home point (its pixel in the
// poster) and is pushed away from nearby hand landmarks. Positions are in CSS pixels; `color`
// is packed as 0xRRGGBB.

const WAVE_SPEED_X = 1.45; // rad/s of the 1px drift around each home point
const WAVE_SPEED_Y = 1.15;
const WAVE_SPATIAL_FREQUENCY = 0.01; // rad/px, so neighbours drift slightly out of phase
const SPAWN_SPREAD = 80; // px; particles without a predecessor appear in this square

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

/**
 * Advances every particle by one frame.
 * @param {number} time seconds, drives the idle drift
 * @param {{x: number, y: number}[]} repellers hand landmarks in CSS pixels
 * @param {{repelRadius: number, repelStrength: number}} repel
 */
export function stepParticles(particles, time, repellers, { repelRadius, repelStrength }) {
  const radiusSq = repelRadius * repelRadius;
  // Particles outside this box can't be reached by any landmark, so they skip the inner loop.
  const { minX, maxX, minY, maxY } = boundsAround(repellers, repelRadius);
  const waveX = time * WAVE_SPEED_X;
  const waveY = time * WAVE_SPEED_Y;

  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    let fx = 0;
    let fy = 0;

    if (p.x > minX && p.x < maxX && p.y > minY && p.y < maxY) {
      for (let j = 0; j < repellers.length; j++) {
        const dx = p.x - repellers[j].x;
        if (dx > repelRadius || dx < -repelRadius) continue;
        const dy = p.y - repellers[j].y;
        if (dy > repelRadius || dy < -repelRadius) continue;
        const distSq = dx * dx + dy * dy;
        if (distSq >= radiusSq || distSq < 1) continue;

        const dist = Math.sqrt(distSq);
        const strength = ((repelRadius - dist) / repelRadius) ** 2 * repelStrength;
        fx += (dx / dist) * strength;
        fy += (dy / dist) * strength;
      }
    }

    const homeX = p.homeX + Math.sin(waveX + p.phase + p.homeY * WAVE_SPATIAL_FREQUENCY);
    const homeY = p.homeY + Math.cos(waveY + p.phase + p.homeX * WAVE_SPATIAL_FREQUENCY);
    fx += (homeX - p.x) * p.spring;
    fy += (homeY - p.y) * p.spring;

    p.vx = (p.vx + fx * p.invMass) * p.damping;
    p.vy = (p.vy + fy * p.invMass) * p.damping;
    p.x += p.vx;
    p.y += p.vy;
  }
}
