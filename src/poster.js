// Draws a poster variation off-screen (words as rotated, scattered boxes) and samples the
// opaque pixels into particles.

import { createParticle } from './particles.js';
import { readableTextColor } from './palette.js';
import { clamp, randomFrom } from './util.js';

const FONT_FAMILY = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const WORD_GAP = 0.16; // horizontal gap between boxes, as a fraction of the font size
const SAFE_MARGIN = 0.06; // fraction of the screen that boxes stay clear of
const EXTRA_LINE_SPACING = 0.08; // share of spare vertical room added between lines
const RASTER_SCALE = 0.5; // the poster is rasterized and sampled at half resolution
const MIN_ALPHA = 120; // pixels fainter than this don't become particles

/** Uniform random number in [-1, 1). */
const randomSigned = () => (Math.random() - 0.5) * 2;

function charWidths(ctx, word) {
  return [...word].map((char) => ctx.measureText(char).width);
}

function spacedWidth(widths, letterSpacing) {
  return widths.reduce((sum, w) => sum + w, 0) + Math.max(0, widths.length - 1) * letterSpacing;
}

/** Draws `word` centred on the origin with `letterSpacing` between characters. */
function drawSpacedText(ctx, word, letterSpacing) {
  const chars = [...word];
  const widths = chars.map((char) => ctx.measureText(char).width);
  let cursor = -spacedWidth(widths, letterSpacing) / 2;
  chars.forEach((char, i) => {
    ctx.fillText(char, cursor + widths[i] / 2, 1);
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

/** Greedy line breaking. Returns lines of `{ word, width }`, width including padding. */
function wrapWords(ctx, variation, gap) {
  const lines = [];
  let line = [];
  let lineWidth = 0;

  for (const word of variation.words) {
    const width = spacedWidth(charWidths(ctx, word), variation.letterSpacing) + variation.paddingX * 2;
    if (line.length > 0 && lineWidth + gap + width > variation.maxLineWidth) {
      lines.push(line);
      line = [];
    }
    lineWidth = line.length === 0 ? width : lineWidth + gap + width;
    line.push({ word, width });
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

/**
 * Centres the wrapped lines as a block, then gives each box a random offset (kept inside the
 * safe margin) and tilt. Returns boxes with their final centre point.
 */
function layoutBoxes(ctx, { width, height }, variation) {
  const gap = variation.fontSize * WORD_GAP;
  const boxHeight = variation.fontSize + variation.paddingY * 2;
  const marginX = width * SAFE_MARGIN;
  const marginY = height * SAFE_MARGIN;

  const lines = wrapWords(ctx, variation, gap);
  const gaps = lines.length - 1;
  const blockHeight = lines.length * boxHeight + gaps * variation.lineGap;
  const availableHeight = height - marginY * 2;
  const extraGap = gaps > 0 ? (Math.max(0, availableHeight - blockHeight) / gaps) * EXTRA_LINE_SPACING : 0;

  const boxes = [];
  let top = marginY + (availableHeight - blockHeight - extraGap * gaps) / 2;

  for (const line of lines) {
    const lineWidth = line.reduce((sum, box) => sum + box.width, 0) + (line.length - 1) * gap;
    const baseY = top + boxHeight / 2;
    let left = (width - lineWidth) / 2;

    for (const { word, width: boxWidth } of line) {
      const baseX = left + boxWidth / 2;
      const offsetX = clamp(
        randomSigned() * variation.scatterX,
        marginX + boxWidth / 2 - baseX,
        width - marginX - boxWidth / 2 - baseX
      );
      const offsetY = clamp(
        randomSigned() * variation.scatterY,
        marginY + boxHeight / 2 - baseY,
        height - marginY - boxHeight / 2 - baseY
      );
      boxes.push({
        word,
        width: boxWidth,
        height: boxHeight,
        x: baseX + offsetX,
        y: baseY + offsetY,
        tilt: randomSigned() * variation.maxTiltDegrees,
        color: randomFrom(variation.palette.boxes)
      });
      left += boxWidth + gap;
    }
    top += boxHeight + variation.lineGap + extraGap;
  }
  return boxes;
}

function drawBox(ctx, box, variation, { dx = 0, dy = 0, alpha = 1 } = {}) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(box.x + dx, box.y + dy);
  ctx.rotate((box.tilt * Math.PI) / 180);
  drawRoundRect(ctx, -box.width / 2, -box.height / 2, box.width, box.height, variation.borderRadius);
  ctx.fillStyle = box.color;
  ctx.fill();
  ctx.fillStyle = readableTextColor(box.color, variation.palette.text);
  drawSpacedText(ctx, box.word, variation.letterSpacing);
  ctx.restore();
}

/** Faint, jittered copies drawn behind a box. */
function drawEchoes(ctx, box, variation) {
  for (let i = variation.echoCount; i >= 1; i--) {
    const spread = variation.echoSpread * i;
    drawBox(ctx, box, variation, {
      dx: (Math.random() - 0.5) * spread,
      dy: (Math.random() - 0.5) * spread,
      alpha: variation.echoAlpha / i
    });
  }
}

let raster = null;

function getRasterContext(width, height) {
  if (!raster) {
    raster = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  }
  raster.canvas.width = width;
  raster.canvas.height = height;
  return raster;
}

function sampleParticles(pixels, rasterWidth, rasterHeight, step) {
  const particles = [];
  // `step` may be fractional: sample positions are floored to whole pixels.
  for (let sy = 0; sy < rasterHeight; sy += step) {
    for (let sx = 0; sx < rasterWidth; sx += step) {
      const px = sx | 0;
      const py = sy | 0;
      const i = (py * rasterWidth + px) * 4;
      if (pixels[i + 3] < MIN_ALPHA) continue;
      const color = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
      particles.push(createParticle(px / RASTER_SCALE, py / RASTER_SCALE, color));
    }
  }
  return particles;
}

/** Renders `variation` for a screen of `size` (CSS px) and returns its particles. */
export function renderPosterParticles(size, variation) {
  const rasterWidth = Math.round(size.width * RASTER_SCALE);
  const rasterHeight = Math.round(size.height * RASTER_SCALE);
  if (rasterWidth < 1 || rasterHeight < 1) return [];
  const ctx = getRasterContext(rasterWidth, rasterHeight);

  ctx.save();
  ctx.scale(RASTER_SCALE, RASTER_SCALE);
  ctx.font = `${variation.fontWeight} ${variation.fontSize}px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const box of layoutBoxes(ctx, size, variation)) {
    if (variation.showEcho) drawEchoes(ctx, box, variation);
    drawBox(ctx, box, variation);
  }
  ctx.restore();

  const { data } = ctx.getImageData(0, 0, rasterWidth, rasterHeight);
  return sampleParticles(data, rasterWidth, rasterHeight, variation.particleSpacing);
}
