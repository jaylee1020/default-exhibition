// Draws a poster variation off-screen (words as rotated, scattered boxes) and samples the
// opaque pixels into particles.
//
// Legibility on small screens comes from three things:
// - the type is fitted to the free area (not the whole screen: the caption band is reserved),
//   and the excerpt is shortened rather than shrinking the type below `minFontSize`;
// - scatter and tilt are only accepted when the rotated box stays clear of every other box;
// - glyphs get a particle-free halo, and light glyphs are sampled more densely than the box,
//   so a stroke reads as a clean line (or a clean gap) instead of a dotted blur.

import { createParticle } from './particles.js';
import { isDarker, readableTextColor } from './palette.js';
import { clamp, randomFrom } from './util.js';

const FONT_FAMILY = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const WORD_GAP = 0.22; // horizontal gap between boxes, as a fraction of the font size (room to tilt)
export const SAFE_MARGIN = 0.06; // fraction of the screen that boxes stay clear of
const CAPTION_GAP = 10; // px between the lowest box and the reserved bottom band
const LINE_SPREAD = 0.62; // share of the unused height spread between lines (the rest frames the block)
const MAX_GROW = 1.35; // the type may grow up to this much past the variation's size to fill the area
const BOX_CLEARANCE = 2; // px kept between rotated boxes (capped at half the word gap)
const SIDE_ROOM = 4; // px left free at each side of the widest line, so its end boxes can tilt
// [tilt scale, offset scale] tried in order: the offset gives way before the tilt does.
const PLACEMENT_TRIES = [
  [1, 1],
  [1, 0.5],
  [1, 0],
  [-1, 0],
  [0.65, 0.5],
  [0.65, 0]
];
const TILT_SEARCH_STEPS = 5; // bisection steps for the largest tilt that fits in place
export const RASTER_SCALE = 0.5; // the poster is rasterized and sampled at half resolution
export const MIN_ALPHA = 120; // pixels fainter than this don't become particles
const TEXT_DENSITY = 0.7; // densest glyph sampling step, relative to the box sampling step
const GLYPH_FULL_RES_MAX = 768; // shorter side (CSS px) up to which glyphs are rasterized at full resolution
const TEXT_STEP_PER_EM = 0.04; // glyph sampling step never needs to be finer than this share of the font size
const DARK_STROKE = 0.035; // extra stroke on dark glyphs, as a fraction of the font size

/** Uniform random number in [-1, 1). */
const randomSigned = () => (Math.random() - 0.5) * 2;

function spacedWidth(widths, letterSpacing) {
  return widths.reduce((sum, w) => sum + w, 0) + Math.max(0, widths.length - 1) * letterSpacing;
}

/** Draws `word` centred on the origin with `letterSpacing` between characters. */
function drawSpacedText(ctx, word, letterSpacing, paint) {
  const chars = [...word];
  const widths = chars.map((char) => ctx.measureText(char).width);
  let cursor = -spacedWidth(widths, letterSpacing) / 2;
  chars.forEach((char, i) => {
    paint(char, cursor + widths[i] / 2, 1);
    cursor += widths[i] + letterSpacing;
  });
}

function drawRoundRect(ctx, x, y, width, height, radius) {
  const r = clamp(radius, 0, Math.min(width, height) / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

/**
 * Size-dependent design values at `scale` times the variation's own size. Character widths
 * are measured once at the variation's font size and scaled, since text width is linear in it.
 */
function metricsAt(variation, scale) {
  const fontSize = variation.fontSize * scale;
  return {
    scale,
    fontSize,
    letterSpacing: variation.letterSpacing * scale,
    paddingX: variation.paddingX * scale,
    paddingY: variation.paddingY * scale,
    lineGap: variation.lineGap * scale,
    borderRadius: variation.borderRadius * scale,
    gap: fontSize * WORD_GAP,
    boxHeight: fontSize + variation.paddingY * scale * 2
  };
}

/** Greedy line breaking. Returns lines of `{ word, width }`, width including padding. */
function wrapWords(wordWidths, m, maxLineWidth) {
  const lines = [];
  let line = [];
  let lineWidth = 0;

  for (const { word, widths } of wordWidths) {
    const width =
      spacedWidth(
        widths.map((w) => w * m.scale),
        m.letterSpacing
      ) +
      m.paddingX * 2;
    if (line.length > 0 && lineWidth + m.gap + width > maxLineWidth) {
      lines.push(line);
      line = [];
    }
    lineWidth = line.length === 0 ? width : lineWidth + m.gap + width;
    line.push({ word, width });
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

const blockHeight = (lines, m) => lines.length * m.boxHeight + (lines.length - 1) * m.lineGap;

/** The rectangle boxes must stay inside, after the screen margin and the reserved bands. */
export function safeArea({ width, height }, insets = {}) {
  const marginX = width * SAFE_MARGIN;
  const marginY = height * SAFE_MARGIN;
  const top = Math.max(marginY, (insets.top ?? 0) + CAPTION_GAP);
  const bottom = height - Math.max(marginY, insets.bottom ? insets.bottom + CAPTION_GAP : 0);
  return { left: marginX, right: width - marginX, top, bottom: Math.max(top + 1, bottom) };
}

/**
 * Picks the largest type scale whose wrapped block fits `fill` of the safe area's height with
 * every box inside its width, dropping trailing words while the type would fall below
 * `minFontSize`. Returns `{ words, lines, metrics }`.
 */
export function fitLayout(wordWidths, variation, area) {
  const availableWidth = Math.min(variation.maxLineWidth, area.right - area.left - SIDE_ROOM * 2);
  const targetHeight = (area.bottom - area.top) * (variation.fill ?? 1);
  const maxScale = Math.min(MAX_GROW, (variation.maxFontSize ?? Infinity) / variation.fontSize);
  const minScale = (variation.minFontSize ?? 0) / variation.fontSize;

  const fits = (words, scale) => {
    const m = metricsAt(variation, scale);
    const lines = wrapWords(words, m, availableWidth);
    const ok = blockHeight(lines, m) <= targetHeight && lines.every((line) => line.length > 1 || line[0].width <= availableWidth);
    return ok ? { lines, metrics: m } : null;
  };

  let words = wordWidths;
  for (;;) {
    let lo = 0.05;
    let hi = maxScale;
    let best = fits(words, hi);
    if (!best) {
      best = fits(words, lo);
      for (let i = 0; i < 14 && best; i++) {
        const mid = (lo + hi) / 2;
        const result = fits(words, mid);
        if (result) {
          lo = mid;
          best = result;
        } else {
          hi = mid;
        }
      }
    }
    const tooSmall = !best || best.metrics.scale < minScale;
    const canDrop = words.length > (variation.minWords ?? words.length);
    if (tooSmall && canDrop) {
      words = words.slice(0, -1);
      continue;
    }
    if (!best) {
      const metrics = metricsAt(variation, lo);
      best = { metrics, lines: wrapWords(words, metrics, availableWidth) };
    }
    return { words: words.map(({ word }) => word), ...best };
  }
}

/** Corners of a box rotated by its tilt, grown by `grow` on every side. */
export function corners({ x, y, width, height, tilt }, grow = 0) {
  const angle = (tilt * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const hw = width / 2 + grow;
  const hh = height / 2 + grow;
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh]
  ].map(([dx, dy]) => [x + dx * cos - dy * sin, y + dx * sin + dy * cos]);
}

/** Separating-axis test for two convex quads. */
export function quadsOverlap(a, b) {
  for (const quad of [a, b]) {
    for (let i = 0; i < 2; i++) {
      const [x0, y0] = quad[i];
      const [x1, y1] = quad[i + 1];
      const nx = y0 - y1;
      const ny = x1 - x0;
      let minA = Infinity;
      let maxA = -Infinity;
      let minB = Infinity;
      let maxB = -Infinity;
      for (const [px, py] of a) {
        const d = px * nx + py * ny;
        minA = Math.min(minA, d);
        maxA = Math.max(maxA, d);
      }
      for (const [px, py] of b) {
        const d = px * nx + py * ny;
        minB = Math.min(minB, d);
        maxB = Math.max(maxB, d);
      }
      if (maxA <= minB || maxB <= minA) return false;
    }
  }
  return true;
}

const insideArea = (quad, area) => quad.every(([x, y]) => x >= area.left && x <= area.right && y >= area.top && y <= area.bottom);

/**
 * Fits the words to the safe area, centres the wrapped lines as a block, then gives each box a
 * random offset and tilt that keeps it inside the area and clear of every other box (falling
 * back to smaller moves, then to its flat home position). Returns
 * `{ boxes, words, fontSize, letterSpacing, borderRadius }`; boxes carry their final centre.
 */
export function layoutPoster(ctx, size, variation, insets) {
  const area = safeArea(size, insets);
  const wordWidths = variation.words.map((word) => ({ word, widths: [...word].map((char) => ctx.measureText(char).width) }));
  const { words, lines, metrics: m } = fitLayout(wordWidths, variation, area);

  const used = blockHeight(lines, m);
  const spare = Math.max(0, area.bottom - area.top - used);
  const extraGap = lines.length > 1 ? (spare * LINE_SPREAD) / (lines.length - 1) : 0;
  let top = area.top + (spare - extraGap * (lines.length - 1)) / 2;

  const homes = [];
  for (const line of lines) {
    const lineWidth = line.reduce((sum, box) => sum + box.width, 0) + (line.length - 1) * m.gap;
    let left = (size.width - lineWidth) / 2;
    for (const { word, width } of line) {
      homes.push({ word, width, height: m.boxHeight, x: left + width / 2, y: top + m.boxHeight / 2, tilt: 0 });
      left += width + m.gap;
    }
    top += m.boxHeight + m.lineGap + extraGap;
  }

  // Small type has small gaps; flat boxes at home must never count as colliding.
  const grow = Math.min(BOX_CLEARANCE, m.gap / 2, m.lineGap / 2) / 2;
  // Not-yet-placed boxes may end up at home, so every candidate must clear those too.
  const homeQuads = homes.map((home) => corners(home, grow));
  const placedQuads = [];
  const boxes = homes.map((home, index) => {
    const dx = randomSigned() * variation.scatterX;
    const dy = randomSigned() * variation.scatterY;
    const tilt = randomSigned() * variation.maxTiltDegrees;
    const at = (tiltScale, offsetScale) => ({
      ...home,
      x: home.x + dx * offsetScale,
      y: home.y + dy * offsetScale,
      tilt: tilt * tiltScale
    });
    const fits = (candidate) => {
      const quad = corners(candidate, grow);
      return (
        insideArea(corners(candidate), area) &&
        !placedQuads.some((other) => quadsOverlap(quad, other)) &&
        !homeQuads.some((other, j) => j > index && quadsOverlap(quad, other))
      );
    };

    let placed = PLACEMENT_TRIES.map(([t, o]) => at(t, o)).find(fits);
    if (!placed) {
      // In place, the largest tilt below the last try that still fits (flat always does).
      let lo = 0;
      let hi = PLACEMENT_TRIES.at(-1)[0];
      for (let i = 0; i < TILT_SEARCH_STEPS; i++) {
        const mid = (lo + hi) / 2;
        if (fits(at(mid, 0))) lo = mid;
        else hi = mid;
      }
      placed = at(lo, 0);
    }
    placedQuads.push(corners(placed, grow));
    return { ...placed, color: randomFrom(variation.palette.boxes) };
  });

  return { boxes, words, fontSize: m.fontSize, letterSpacing: m.letterSpacing, borderRadius: m.borderRadius };
}

// Glyph particles carry this flag above their 24-bit color so renderers draw them over the box
// particles (WebGL in array order, Canvas 2D by sorting on the flag).
export const TOP_LAYER = 0x1000000;

let boxRaster = null;
let haloRaster = null;
let glyphRaster = null;

function rasterContext(existing, width, height) {
  const ctx = existing ?? document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  ctx.canvas.width = width;
  ctx.canvas.height = height;
  return ctx;
}

/**
 * Samples box particles from `pixels` (half resolution) on a `step` grid, skipping points that
 * are opaque in `halo` (same size: light glyphs grown by a ring). With `glyphs` (a
 * full-resolution raster of the text alone), the glyphs are then sampled on a finer `textStep`
 * grid (CSS px) as top-layer particles in their own color. Glyphs darker than their box have no halo and keep
 * the box underneath, so they read as dark strokes drawn over it.
 */
export function sampleParticles(pixels, rasterWidth, rasterHeight, step, { glyphs = null, glyphScale = 1, textStep = 1, halo = null } = {}) {
  const particles = [];
  const glyphWidth = glyphs ? Math.round((rasterWidth / RASTER_SCALE) * glyphScale) : 0;
  const glyphHeight = glyphs ? Math.round((rasterHeight / RASTER_SCALE) * glyphScale) : 0;
  const glyphStep = textStep * glyphScale;
  // `step` may be fractional: floor only for pixel lookup, keep sub-pixel positions for spacing.
  for (let sy = 0; sy < rasterHeight; sy += step) {
    for (let sx = 0; sx < rasterWidth; sx += step) {
      const i = ((sy | 0) * rasterWidth + (sx | 0)) * 4;
      if (pixels[i + 3] < MIN_ALPHA) continue;
      if (halo && halo[i + 3] > 0) continue;
      const color = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
      particles.push(createParticle(sx / RASTER_SCALE, sy / RASTER_SCALE, color));
    }
  }
  if (!glyphs) return particles;

  for (let gy = 0; gy < glyphHeight; gy += glyphStep) {
    for (let gx = 0; gx < glyphWidth; gx += glyphStep) {
      const g = ((gy | 0) * glyphWidth + (gx | 0)) * 4;
      if (glyphs[g + 3] < 160) continue;
      const color = (glyphs[g] << 16) | (glyphs[g + 1] << 8) | glyphs[g + 2];
      particles.push(createParticle(gx / glyphScale, gy / glyphScale, color | TOP_LAYER));
    }
  }
  return particles;
}

function withBoxTransform(ctx, box, draw) {
  ctx.save();
  ctx.translate(box.x, box.y);
  ctx.rotate((box.tilt * Math.PI) / 180);
  draw();
  ctx.restore();
}

/**
 * Renders `variation` for a screen of `size` (CSS px), keeping clear of `insets` ({ top,
 * bottom } bands in CSS px), and returns its particles. The variation's `words` and `text`
 * are updated if the excerpt had to be shortened to fit.
 */
export function renderPosterParticles(size, variation, insets) {
  const rasterWidth = Math.round(size.width * RASTER_SCALE);
  const rasterHeight = Math.round(size.height * RASTER_SCALE);
  if (rasterWidth < 1 || rasterHeight < 1) return [];
  boxRaster = rasterContext(boxRaster, rasterWidth, rasterHeight);
  haloRaster = rasterContext(haloRaster, rasterWidth, rasterHeight);
  // Glyph strokes and the gaps between them are only a few px wide, so text gets full resolution.
  // Big type has wide strokes, so large screens save the cost of a full-resolution raster.
  const glyphScale = Math.min(size.width, size.height) <= GLYPH_FULL_RES_MAX ? 1 : RASTER_SCALE;
  glyphRaster = rasterContext(
    glyphRaster,
    Math.round((rasterWidth / RASTER_SCALE) * glyphScale),
    Math.round((rasterHeight / RASTER_SCALE) * glyphScale)
  );
  const boxCtx = boxRaster;
  const glyphCtx = glyphRaster;
  const haloCtx = haloRaster;

  boxCtx.font = `${variation.fontWeight} ${variation.fontSize}px ${FONT_FAMILY}`;
  const layout = layoutPoster(boxCtx, size, variation, insets);
  variation.words = layout.words;
  variation.text = layout.words.join(' ');

  const font = `${variation.fontWeight} ${layout.fontSize}px ${FONT_FAMILY}`;
  for (const ctx of [boxCtx, haloCtx]) {
    ctx.save();
    ctx.scale(RASTER_SCALE, RASTER_SCALE);
  }
  glyphCtx.save();
  glyphCtx.scale(glyphScale, glyphScale);
  for (const ctx of [glyphCtx, haloCtx]) {
    ctx.font = font;
    ctx.lineJoin = 'round';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  }
  // A light glyph gets a particle-free ring as wide as a box particle plus its idle drift.
  haloCtx.lineWidth = (variation.particleRadius + 0.75) * 2;

  for (const box of layout.boxes) {
    const textColor = readableTextColor(box.color, variation.palette.text);
    // Text darker than its box is drawn over the box particles (the canvas behind is darker
    // still); lighter text is cut out of the box with a halo so it glows against the canvas.
    const darkText = isDarker(textColor, box.color);
    withBoxTransform(boxCtx, box, () => {
      drawRoundRect(boxCtx, -box.width / 2, -box.height / 2, box.width, box.height, layout.borderRadius);
      boxCtx.fillStyle = box.color;
      boxCtx.fill();
    });
    if (!darkText) {
      withBoxTransform(haloCtx, box, () => {
        drawSpacedText(haloCtx, box.word, layout.letterSpacing, (char, x, y) => {
          haloCtx.strokeText(char, x, y);
          haloCtx.fillText(char, x, y);
        });
      });
    }
    withBoxTransform(glyphCtx, box, () => {
      // Dark strokes sit among bright box particles that bleed over their edges: thicken them.
      if (darkText) {
        glyphCtx.lineWidth = layout.fontSize * DARK_STROKE;
        glyphCtx.strokeStyle = textColor;
        drawSpacedText(glyphCtx, box.word, layout.letterSpacing, (char, x, y) => glyphCtx.strokeText(char, x, y));
      }
      glyphCtx.fillStyle = textColor;
      drawSpacedText(glyphCtx, box.word, layout.letterSpacing, (char, x, y) => glyphCtx.fillText(char, x, y));
    });
  }
  boxCtx.restore();
  haloCtx.restore();
  glyphCtx.restore();

  const pixels = boxCtx.getImageData(0, 0, rasterWidth, rasterHeight).data;
  const glyphs = glyphCtx.getImageData(0, 0, glyphCtx.canvas.width, glyphCtx.canvas.height).data;
  // Small type needs denser glyph particles to keep its strokes apart; big type doesn't.
  const boxStep = variation.particleSpacing / RASTER_SCALE;
  const textStep = Math.min(boxStep, Math.max(boxStep * TEXT_DENSITY, layout.fontSize * TEXT_STEP_PER_EM));
  const halo = haloCtx.getImageData(0, 0, rasterWidth, rasterHeight).data;
  return sampleParticles(pixels, rasterWidth, rasterHeight, variation.particleSpacing, { glyphs, glyphScale, textStep, halo });
}
