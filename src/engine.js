// Poster engine: owns the particles, swaps in a new poster every POSTER_INTERVAL (or on
// next()), and lets tracked hands push particles around.

import { tier } from './device.js';
import { hexToRgb } from './palette.js';
import { morphParticles, stepParticles } from './particles.js';
import { renderPosterParticles } from './poster.js';
import { createRenderer } from './renderers.js';
import { makeVariation } from './variation.js';

const POSTER_INTERVAL = 12000; // ms
const BACKGROUND_FADE_STEP = 0.008; // per step: a fade takes ~2 s
const FADE_HIGHLIGHT = 0.08; // extra background brightness at the start of a fade
const CANVAS2D_MIN_SPACING = 2; // Canvas 2D fills every particle on the CPU, so it stays sparser

// The simulation is tuned per step at 60 Hz. Displays at ~60 Hz or slower step every frame,
// however jittery their timestamps. Faster displays (75–144 Hz) would run it too fast, so
// there steps are paced by accumulated time to ~60 per second and frames in between are skipped.
const STEP_INTERVAL = 1000 / 60; // ms
const FAST_DISPLAY_FRAME = 15; // ms; an average frame shorter than this means a >66 Hz display
const FRAME_SMOOTHING = 0.1; // weight of the newest frame in the running average
const MAX_FRAME_SAMPLE = 100; // ms; longer gaps (hidden tab, jank) don't count toward the average
const STEP_EARLY_SLACK = 0.5; // ms; lets a step land on a frame that arrives a hair early

// MediaPipe tracks 21 clustered landmarks per hand whose pushes add up. A single touch or
// cursor is one point, so boost its strength and slightly widen its reach to feel comparable.
const POINTER_RADIUS_SCALE = 1.15;
const POINTER_STRENGTH_SCALE = 4.5;

export function pointerRepelConfig(activeTier) {
  return {
    repelRadius: activeTier.repelRadius * POINTER_RADIUS_SCALE,
    repelStrength: activeTier.repelStrength * POINTER_STRENGTH_SCALE
  };
}

/**
 * Maps normalized hand landmarks to CSS pixels. The camera image is mirrored and cropped to
 * the screen's aspect ratio like `object-fit: cover`, so landmarks get the same crop.
 */
export function landmarksToScreen(hands, { width, height }, videoWidth, videoHeight) {
  let visibleW = 1;
  let visibleH = 1;
  let cropX = 0;
  let cropY = 0;

  if (videoWidth && videoHeight) {
    const scale = Math.max(width / videoWidth, height / videoHeight);
    visibleW = Math.min(1, width / scale / videoWidth);
    visibleH = Math.min(1, height / scale / videoHeight);
    cropX = (1 - visibleW) / 2;
    cropY = (1 - visibleH) / 2;
  }

  return hands.flat().map((landmark) => ({
    x: ((1 - landmark.x - cropX) / visibleW) * width,
    y: ((landmark.y - cropY) / visibleH) * height
  }));
}

/** Background color that cross-fades between posters. */
function createBackgroundFade() {
  let from = [0, 0, 0];
  let to = [0, 0, 0];
  let progress = 1;

  const current = () => from.map((channel, i) => Math.round(channel + (to[i] - channel) * progress));

  return {
    jumpTo(rgb) {
      from = to = rgb;
      progress = 1;
    },
    fadeTo(rgb) {
      from = current();
      to = rgb;
      progress = 0;
    },
    /** Advances one frame and returns the color dimmed towards black by `alpha`. */
    next(alpha) {
      progress = Math.min(1, progress + BACKGROUND_FADE_STEP);
      const dim = alpha + FADE_HIGHLIGHT * (1 - progress);
      return current().map((channel) => channel * dim);
    }
  };
}

/**
 * Decides, once per animation frame, whether the 60 Hz simulation should advance. On displays
 * at ~60 Hz or slower every frame steps; faster displays step on accumulated time.
 */
export function createStepClock() {
  let lastTimestamp = null;
  let averageFrame = STEP_INTERVAL; // ms, running average of the display's frame interval
  let pendingTime = 0; // ms owed to the simulation on fast displays, capped so it never bursts

  return {
    /** Makes the next frame step whatever its timing. */
    forceNext() {
      pendingTime = STEP_INTERVAL;
    },

    /** `timestamp` is the requestAnimationFrame time in ms. */
    shouldStep(timestamp) {
      const elapsed = lastTimestamp === null ? STEP_INTERVAL : Math.max(0, timestamp - lastTimestamp);
      lastTimestamp = timestamp;
      if (elapsed > 0 && elapsed < MAX_FRAME_SAMPLE) {
        averageFrame += (elapsed - averageFrame) * FRAME_SMOOTHING;
      }
      if (averageFrame >= FAST_DISPLAY_FRAME) return true;

      pendingTime = Math.min(pendingTime + elapsed, STEP_INTERVAL * 2);
      if (pendingTime < STEP_INTERVAL - STEP_EARLY_SLACK) return false;
      pendingTime -= STEP_INTERVAL;
      return true;
    }
  };
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ width: number, height: number }} size initial viewport size in CSS px
 * @param {(poster: { text: string, palette: object, borderRadius: number }) => void} onPosterChange
 * @param {{ getInsets?: () => { top: number, bottom: number } }} options bands (CSS px) posters keep clear of
 */
export function createPosterEngine(canvas, size, onPosterChange, { getInsets = () => ({ top: 0, bottom: 0 }) } = {}) {
  const renderer = createRenderer(canvas);
  const background = createBackgroundFade();
  const clock = createStepClock();

  let viewport = size;
  let variation = null;
  let particles = [];
  let repellers = [];
  let usePointerRepel = false;
  let backdrop = null;
  let timer = 0;
  let paused = false;

  function show(nextVariation, nextParticles) {
    variation = nextVariation;
    particles = nextParticles;
    backdrop?.setPoster(variation.palette);
    const { text, palette, borderRadius } = variation;
    onPosterChange({ text, palette, borderRadius });
  }

  function makePosterVariation() {
    const next = makeVariation(viewport);
    if (renderer.type === 'canvas2d') next.particleSpacing = Math.max(next.particleSpacing, CANVAS2D_MIN_SPACING);
    return next;
  }

  function restartTimer() {
    clearInterval(timer);
    if (!paused) timer = setInterval(morphToNewPoster, POSTER_INTERVAL);
  }

  /** Morphs the current particles into a fresh poster. */
  function morphToNewPoster() {
    if (document.hidden) return;
    const next = makePosterVariation();
    const center = { x: viewport.width / 2, y: viewport.height / 2 };
    background.fadeTo(hexToRgb(next.palette.canvas));
    show(next, morphParticles(particles, renderPosterParticles(viewport, next, getInsets()), center));
  }

  /** Resizes the canvas and starts over with a fresh poster. */
  function resize(nextSize) {
    viewport = nextSize;
    renderer.resize(viewport);
    backdrop?.resize(viewport);
    const next = makePosterVariation();
    background.jumpTo(hexToRgb(next.palette.canvas));
    show(next, renderPosterParticles(viewport, next, getInsets()));
    // Resizing clears the canvas backing store, so draw on the very next frame.
    clock.forceNext();
    restartTimer();
  }

  resize(size);

  return {
    resize,

    /** Shows the next poster now and restarts the countdown. */
    next() {
      if (paused) return;
      morphToNewPoster();
      restartTimer();
    },

    /** Stops (or resumes) making posters, e.g. while the error screen covers them. */
    setPaused(next) {
      paused = next;
      restartTimer();
    },

    /**
     * @param hands normalized landmarks per hand, as returned by the gesture recognizer
     * @param videoWidth, videoHeight intrinsic size of the camera frame
     */
    setHands(hands, videoWidth, videoHeight) {
      usePointerRepel = false;
      repellers = hands.length > 0 ? landmarksToScreen(hands, viewport, videoWidth, videoHeight) : [];
      // MediaPipe landmark 8 is the index fingertip. Keep all 21 for particle physics.
      backdrop?.setPointers(repellers.filter((_, i) => i % 21 === 8));
    },

    /** @param {{ x: number, y: number }[]} points active touch/pointer positions in CSS px */
    setPointers(points) {
      usePointerRepel = true;
      repellers = points.length > 0 ? points.map(({ x, y }) => ({ x, y })) : [];
      backdrop?.setPointers(repellers);
    },

    /** Paints `next`, a backdrop from backdrop.js, under the poster. */
    setBackdrop(next) {
      backdrop = next;
      backdrop.resize(viewport);
      backdrop.setPoster(variation.palette);
      clock.forceNext();
    },

    clearHands() {
      repellers = [];
      backdrop?.setPointers([]);
    },

    /**
     * Advances and draws one frame, or does nothing if it is too soon for the next step.
     * `timestamp` is the requestAnimationFrame time in ms. Returns true if a frame was drawn.
     */
    update(timestamp) {
      if (!clock.shouldStep(timestamp)) return false; // canvas keeps the last frame
      stepParticles(particles, timestamp / 1000, repellers, usePointerRepel ? pointerRepelConfig(tier) : tier);
      try {
        backdrop?.tick(timestamp, particles);
      } catch (error) {
        // The backdrop is decoration: without it the poster still runs.
        backdrop = null;
        console.warn('Backdrop stopped:', error);
      }
      return renderer.draw(particles, variation.particleRadius, background.next(variation.backgroundAlpha), backdrop);
    },

    /** Snapshot of engine state for `?debug=1` telemetry (never called in default production mode). */
    getStats() {
      return {
        rendererType: renderer.type,
        particleCount: particles.length,
        repellerCount: repellers.length,
        viewport: { width: viewport.width, height: viewport.height },
        posterText: variation?.text ?? ''
      };
    }
  };
}
