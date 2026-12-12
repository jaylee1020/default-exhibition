// Camera mode uses mirrored video luminance to choose each Hangul glyph. Touch mode uses
// a slow interference pattern with ripples. Skip glyphs under the moving poster particles.
//
// The field is drawn into a transparent 2D canvas a few times a second; the renderer paints it
// under the particles (`draw(..., backdrop)`), re-uploading only when `version` changes.

const RAMP = ['·', 'ㆍ', 'ㅡ', 'ㄱ', 'ㄴ', 'ㅅ', 'ㅇ', 'ㅁ', '이', '가', '한', '글', '빛', '뷁'];
const FONT = '600 {size}px system-ui, -apple-system, "Apple SD Gothic Neo", sans-serif';
const CELL_WIDTH = 15; // CSS px; Hangul is square, so cells are close to square too
const CELL_HEIGHT = 17;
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
  let firstRow = 0;
  let blocked = new Uint8Array(0);
  let ink = '#ffffff';
  let accent = '#ffffff';
  let ripples = [];
  let pointers = [];
  let lastRippleAt = new Map(); // pointer index → where it last sent a ripple
  let lastDraw = -Infinity;
  let clock = 0; // seconds, from the latest tick

  const backdrop = {
    canvas,
    version: 0,

    /** `insets` ({ top, bottom } CSS px) are bands, such as the caption's, left empty. */
    resize(nextSize, insets = { top: 0, bottom: 0 }) {
      size = nextSize;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO);
      canvas.width = Math.round(size.width * dpr);
      canvas.height = Math.round(size.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(size.width / CELL_WIDTH);
      firstRow = Math.ceil(insets.top / CELL_HEIGHT);
      rows = Math.floor((size.height - insets.bottom) / CELL_HEIGHT);
      if (sampler) {
        sampler.canvas.width = cols;
        sampler.canvas.height = Math.max(0, rows);
      }
      blocked = new Uint8Array(cols * Math.max(0, rows));
      lastDraw = -Infinity;
      backdrop.version++; // resizing cleared the canvas; renderers must not keep the old image
    },

    /** Takes the poster's colors. */
    setPoster(particles, palette) {
      ink = palette.text === '#000000' ? '#ffffff' : palette.text;
      accent = palette.boxes.find((color) => color !== ink) ?? ink;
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
        const c = Math.floor(particles[i].x / CELL_WIDTH);
        const r = Math.floor(particles[i].y / CELL_HEIGHT);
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
            sampler.setTransform(1 / CELL_WIDTH, 0, 0, 1 / CELL_HEIGHT, 0, 0);
            drawCamera(sampler, video, size.width, size.height);
            pixels = sampler.getImageData(0, 0, cols, rows).data;
          }
        } catch (error) {
          // A stream can disconnect between the readiness check and drawImage.
          if (error.name !== 'InvalidStateError') throw error;
        } finally {
          ctx.globalAlpha = 1;
        }
      }
      ctx.font = FONT.replace('{size}', String(CELL_WIDTH - 3));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let r = firstRow; r < rows; r++) {
        const y = (r + 0.5) * CELL_HEIGHT;
        for (let c = 0; c < cols; c++) {
          if (blocked[r * cols + c]) continue;
          const x = (c + 0.5) * CELL_WIDTH;
          const i = (r * cols + c) * 4;
          const value = pixels
            ? (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255
            : fieldAt(x, y, clock, ripples, pointers);
          if (value < 0.04) continue;
          const index = Math.min(RAMP.length - 1, Math.floor(value * RAMP.length));
          ctx.globalAlpha = 0.16 + value * 0.6;
          ctx.fillStyle = value > 0.62 ? accent : ink;
          ctx.fillText(RAMP[index], x, y);
        }
      }
      ctx.globalAlpha = 1;
      backdrop.version++;
    }
  };
  return backdrop;
}
