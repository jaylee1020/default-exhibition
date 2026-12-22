export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function randomFloat(min, max) {
  return min + Math.random() * (max - min);
}

/** Integer in [min, max], both inclusive. */
export function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function randomFrom(items) {
  return items[Math.floor(Math.random() * items.length)];
}

export function shuffle(items) {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * CSS-pixel size of the visible viewport (excludes the mobile URL bar where supported). The
 * visual viewport shrinks while the page is pinch-zoomed; `scale` undoes that.
 */
export function viewportSize() {
  const { visualViewport } = window;
  return {
    width: window.innerWidth,
    height: visualViewport ? Math.round(visualViewport.height * visualViewport.scale) : window.innerHeight
  };
}
