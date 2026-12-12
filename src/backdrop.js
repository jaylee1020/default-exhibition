import { backdropKeywords } from './content.js';

// Camera mode uses mirrored video luminance to shade each Hangul glyph. Touch mode uses
// a slow interference pattern with ripples. Skip glyphs under the moving poster particles.
//
// The field is drawn into a transparent 2D canvas a few times a second; the renderer paints it
// under the particles (`draw(..., backdrop)`), re-uploading only when `version` changes.

// Space each word's occurrences evenly through a cycle. A camera change affects
// the tone only, so neighboring syllables stay in reading order.
export function buildWordCycle(keywords) {
  return keywords
    .flatMap(({ word, count }, rank) =>
      Array.from({ length: count }, (_, i) => ({ word, position: (i + rank / keywords.length) / count }))
    )
    .sort((a, b) => a.position - b.position)
    .map(({ word }) => word);
}

const words = buildWordCycle(backdropKeywords);
const glyphs = [...new Set(words.join(''))];
const columns = words.flatMap((word) => [...word].map((letter) => glyphs.indexOf(letter)));
const starts = [];
let start = 0;
for (const word of words) {
  starts.push(start);
  start += word.length;
}

const TONE_COUNT = 12;
const INVERSE = 8;
const CELL = 10; // CSS px
const TILE = CELL * 2; // rasterize once at Retina resolution
const DITHER = [-0.75, 0.25, 0.75, -0.25];

function createTiles(ink, accent) {
  const sheet = document.createElement('canvas');
  sheet.width = TILE * glyphs.length;
  sheet.height = TILE * 6; // ink, accent, then four inverse shades
  const ctx = sheet.getContext('2d');
  ctx.font = '600 18px system-ui, -apple-system, "Apple SD Gothic Neo", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let row = 0; row < 6; row++) {
    const y = row * TILE;
    ctx.fillStyle = row === 0 ? ink : accent;
    for (let v = 0; v < glyphs.length; v++) {
      const x = v * TILE;
      if (row >= 2) {
        ctx.fillRect(x + 1, y + 1, TILE - 2, TILE - 2);
        ctx.globalCompositeOperation = 'destination-out';
      }
      ctx.fillText(glyphs[v], x + TILE / 2, y + TILE / 2);
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  // Lift darker poster inks toward white without filling in the cutouts.
  const lift = ctx.createLinearGradient(0, TILE, 0, sheet.height);
  lift.addColorStop(0, 'rgba(255,255,255,0.12)');
  lift.addColorStop(1, 'rgba(255,255,255,0.52)');
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = lift;
  ctx.fillRect(0, TILE, sheet.width, sheet.height - TILE);
  return sheet;
}

const FRAME_INTERVAL = 66; // ms between redraws (~15 fps keeps the upload cost low)
const MAX_DEVICE_PIXEL_RATIO = 2;
const RIPPLE_SPEED = 260; // px/s
const RIPPLE_WIDTH = 34; // px
const RIPPLE_DECAY = 1.1; // 1/s
const RIPPLE_SPACING = 48; // px a finger moves before it sends out another ripple
const MAX_RIPPLES = 16;
const GLOW_RADIUS = 90; // px around an active touch

/** Field strength 0–1 at (x, y) CSS px and `time` seconds. Exported for tests. */
export function fieldAt(x, y, time, ripples = [], pointers = []) {
  const swirl = Math.sin(x * 0.011 + time * 0.31) * 2.2;
  const a = Math.sin(x * 0.019 + y * 0.004 + time * 0.55);
  const b = Math.sin(y * 0.024 - time * 0.42 + swirl);
  let value = ((a + b) / 4 + 0.5) ** 1.5 * 0.72;
  for (const ripple of ripples) {
    const age = time - ripple.time;
    const distance = Math.hypot(x - ripple.x, y - ripple.y);
    const offset = (distance - age * RIPPLE_SPEED) / RIPPLE_WIDTH;
    value += Math.exp(-age * RIPPLE_DECAY - offset * offset) * 0.9;
  }
  for (const pointer of pointers) {
    const d = Math.hypot(x - pointer.x, y - pointer.y) / GLOW_RADIUS;
    value += Math.exp(-d * d) * 0.85;
  }
  return Math.min(1, Math.max(0, value));
}

// Match landmarksToScreen: center-crop to cover, then mirror horizontally.
function drawCamera(ctx, video, width, height) {
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
  const w = video.videoWidth * scale;
  const h = video.videoHeight * scale;
  ctx.save();
  try {
    ctx.translate(width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, (width - w) / 2, (height - h) / 2, w, h);
  } finally {
    ctx.restore();
  }
}

export function createHangulBackdrop(video = null) {
  const sampler = video && document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  let size = { width: 0, height: 0 };
  let cols = 0;
  let rows = 0;
  let tiles;
  let luma;
  let blocked = new Uint8Array(0);
  let ripples = [];
  let pointers = [];
  let lastRippleAt = new Map(); // pointer index → where it last sent a ripple
  let lastDraw = -Infinity;
  let clock = 0; // seconds, from the latest tick

  const backdrop = {
    canvas,
    version: 0,

    // Only poster layout reserves space for the caption. The pattern is full bleed.
    resize(nextSize) {
      size = nextSize;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO);
      canvas.width = Math.round(size.width * dpr);
      canvas.height = Math.round(size.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(size.width / CELL);
      rows = Math.ceil(size.height / CELL);
      if (sampler) {
        luma = new Float32Array(cols * rows);
        sampler.canvas.width = cols;
        sampler.canvas.height = Math.max(0, rows);
      }
      blocked = new Uint8Array(cols * Math.max(0, rows));
      lastDraw = -Infinity;
      backdrop.version++; // resizing cleared the canvas; renderers must not keep the old image
    },

    /** Takes the poster's colors. */
    setPoster(particles, palette) {
      const ink = palette.text === '#000000' ? '#ffffff' : palette.text;
      const accent = palette.boxes.find((color) => color !== ink) ?? ink;
      tiles = createTiles(ink, accent);
      lastDraw = -Infinity;
    },

    /** @param {{ x: number, y: number }[]} points active touches in CSS px */
    setPointers(points) {
      pointers = points;
      const next = new Map();
      points.forEach((point, i) => {
        const last = lastRippleAt.get(i);
        if (!last || Math.hypot(point.x - last.x, point.y - last.y) > RIPPLE_SPACING) {
          ripples.push({ x: point.x, y: point.y, time: clock });
          next.set(i, point);
        } else {
          next.set(i, last);
        }
      });
      lastRippleAt = next;
      if (ripples.length > MAX_RIPPLES) ripples = ripples.slice(-MAX_RIPPLES);
    },

    /** Redraws when due. `timestamp` is the requestAnimationFrame time in ms. */
    tick(timestamp, particles = []) {
      clock = timestamp / 1000;
      if (timestamp - lastDraw < FRAME_INTERVAL || cols === 0 || rows <= 0) return;
      lastDraw = timestamp;
      blocked.fill(0);
      for (let i = 0; i < particles.length; i++) {
        const c = Math.floor(particles[i].x / CELL);
        const r = Math.floor(particles[i].y / CELL);
        if (c >= 0 && c < cols && r >= 0 && r < rows) blocked[r * cols + c] = 1;
      }
      ripples = ripples.filter((ripple) => clock - ripple.time < 3);

      ctx.clearRect(0, 0, size.width, size.height);
      let pixels;
      if (video && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        try {
          ctx.globalAlpha = 0.24;
          drawCamera(ctx, video, size.width, size.height);
          // Read one pixel per glyph, independent of the display's device pixel ratio.
          if (sampler) {
            sampler.setTransform(1 / CELL, 0, 0, 1 / CELL, 0, 0);
            drawCamera(sampler, video, size.width, size.height);
            pixels = sampler.getImageData(0, 0, cols, rows).data;
            for (let j = 0; j < luma.length; j++) {
              const i = j * 4;
              luma[j] = (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255;
            }
          }
        } catch (error) {
          // A stream can disconnect between the readiness check and drawImage.
          if (error.name !== 'InvalidStateError') throw error;
        } finally {
          ctx.globalAlpha = 1;
        }
      }
      for (let r = 0; r < rows; r++) {
        const y = r * CELL;
        const rowStart = starts[(r * 17) % starts.length];
        for (let c = 0; c < cols; c++) {
          const cell = r * cols + c;
          if (blocked[cell]) continue;
          const x = c * CELL;
          let value;
          if (pixels) {
            // Bring out silhouettes even when the room is too dark for solid tiles.
            const here = luma[cell];
            const edge = Math.max(c ? Math.abs(here - luma[cell - 1]) : 0, r ? Math.abs(here - luma[cell - cols]) : 0);
            value = here + Math.min(0.48, edge * 1.6);
          } else {
            value = fieldAt(x + CELL / 2, y + CELL / 2, clock, ripples, pointers);
          }
          // Spatial dithering softens tone boundaries without random flicker between frames.
          const offset = DITHER[(r & 1) * 2 + (c & 1)];
          const tone = Math.max(0, Math.min(TONE_COUNT - 1, Math.floor(value * TONE_COUNT + offset)));
          const glyph = columns[(rowStart + c) % columns.length];
          ctx.globalAlpha = tone >= INVERSE ? 0.18 + (tone - INVERSE) * 0.045 : 0.21 + value * 0.35;
          const tileRow = tone < 5 ? 0 : tone < INVERSE ? 1 : 2 + tone - INVERSE;
          ctx.drawImage(tiles, glyph * TILE, tileRow * TILE, TILE, TILE, x, y, CELL, CELL);
        }
      }
      ctx.globalAlpha = 1;
      backdrop.version++;
    }
  };
  return backdrop;
}
