import { MAX_EXCERPT_WORDS, MIN_EXCERPT_WORDS, pickExcerpt } from './content.js';
import { particleSpacing, tier } from './device.js';
import { generatePalette } from './palette.js';
import { clamp, lerp, randomFloat, randomFrom, randomInt } from './util.js';

/**
 * Random design parameters for one poster at the given CSS-pixel size. Most ranges scale
 * from a 320px phone (t = 0) up to a 1200px+ screen (t = 1), measured on the shorter side.
 */
export function makeVariation({ width, height }) {
  const shorter = Math.min(width, height);
  const t = clamp((shorter - 320) / 880, 0, 1);
  const scaled = (atSmall, atLarge) => Math.round(lerp(atSmall, atLarge, t));

  const words = pickExcerpt();
  // Longer excerpts get smaller type so they still fit.
  const lengthBias = (words.length - MIN_EXCERPT_WORDS) / (MAX_EXCERPT_WORDS - MIN_EXCERPT_WORDS);
  const fontMin = Math.round(scaled(24, 36) + lengthBias * lerp(2, 4, t));
  const fontMax = Math.round(scaled(36, 72) - lengthBias * lerp(6, 18, t));

  const scatter = randomFloat(0.05, 0.6);
  const tilt = randomFloat(0.25, 0.5);
  const [minRadius, maxRadius] = tier.particleRadius;

  return {
    words,
    text: words.join(' '),
    palette: generatePalette(),

    fontSize: randomInt(Math.max(16, fontMin), Math.max(22, fontMax)),
    fontWeight: randomFrom([800, 900, 900, 900]),
    letterSpacing: randomInt(scaled(-1, -2), scaled(8, 14)),
    lineGap: randomInt(scaled(4, 6), scaled(8, 12)),
    maxLineWidth: width * lerp(0.92, 0.96, t),

    paddingX: randomInt(scaled(10, 18), scaled(36, 64)),
    paddingY: randomInt(scaled(6, 12), scaled(24, 42)),
    borderRadius: randomInt(0, scaled(24, 36)),
    scatterX: width * lerp(0.06, 0.12, t) * scatter,
    scatterY: height * lerp(0.04, 0.1, t) * scatter,
    maxTiltDegrees: lerp(15, 30, t) * tilt,

    showEcho: Math.random() > 0.65,
    echoCount: randomInt(1, 2),
    echoSpread: randomFloat(3, lerp(6, 10, t)),
    echoAlpha: randomFloat(0.06, 0.15),

    particleSpacing: particleSpacing(shorter),
    particleRadius: clamp(lerp(1, 2, t) + randomFloat(-0.1, 0.1), minRadius, maxRadius),
    // How much of the palette's canvas color shows through; the rest is black.
    backgroundAlpha: randomFloat(0.08, 0.18)
  };
}
