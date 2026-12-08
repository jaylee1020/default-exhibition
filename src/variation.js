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

  // Phones get short excerpts so the type can stay large enough to survive particle sampling;
  // the layout may drop trailing words (down to `minWords`) to keep it above `minFontSize`.
  const words = pickExcerpt(scaled(7, MIN_EXCERPT_WORDS), scaled(13, MAX_EXCERPT_WORDS));

  const fontSize = randomInt(scaled(36, 40), scaled(50, 72));
  const scatter = randomFloat(0.05, 0.6);
  const tilt = randomFloat(0.25, 0.5);
  const [minRadius, maxRadius] = tier.particleRadius;

  return {
    words,
    text: words.join(' '),
    palette: generatePalette(),

    // Design size; the layout scales it (and every size below) to fill `fill` of the free height.
    fontSize,
    minFontSize: scaled(30, 30),
    // Phones may grow the type to fill the screen; big screens keep the design size.
    maxFontSize: Math.min(scaled(64, 72), fontSize * lerp(1.35, 1, t)),
    minWords: scaled(5, 12),
    // Share of the free height the poster fills: generous on phones, airier on big screens.
    fill: randomFloat(lerp(0.6, 0.5, t), lerp(0.78, 0.66, t)),
    fontWeight: randomFrom([800, 900, 900, 900]),
    letterSpacing: randomInt(scaled(1, -2), scaled(6, 14)),
    lineGap: randomInt(scaled(4, 6), scaled(8, 12)),
    maxLineWidth: width * lerp(0.92, 0.96, t),

    paddingX: randomInt(scaled(10, 18), scaled(36, 64)),
    paddingY: randomInt(scaled(6, 12), scaled(24, 42)),
    borderRadius: randomInt(0, scaled(24, 36)),
    scatterX: width * lerp(0.06, 0.12, t) * scatter,
    scatterY: height * lerp(0.04, 0.1, t) * scatter,
    maxTiltDegrees: lerp(15, 30, t) * tilt,

    particleSpacing: particleSpacing(shorter),
    particleRadius: clamp(lerp(1, 2, t) + randomFloat(-0.1, 0.1), minRadius, maxRadius),
    // How much of the palette's canvas color shows through; the rest is black.
    backgroundAlpha: randomFloat(0.08, 0.18)
  };
}
