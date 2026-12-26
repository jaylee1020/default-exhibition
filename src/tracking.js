import { createBackoff } from './retry.js';

export const MAX_TRACKING_ERRORS = 10; // consecutive detect errors before the recognizer is replaced
export const IDLE_AFTER = 10000; // ms without a hand before tracking slows down
export const IDLE_DETECT_INTERVAL = 100; // ms between detections while nobody is there

/**
 * Looking for hands costs the same whether or not someone is there. With no hand for IDLE_AFTER,
 * look only every IDLE_DETECT_INTERVAL; the first hand found brings back every camera frame.
 */
export function createDetectionPacer() {
  let lastHands = null;
  let lastDetection = -Infinity;
  return {
    /** Whether to look for hands at `now` (ms). */
    due(now) {
      lastHands ??= now;
      return now - lastHands < IDLE_AFTER || now - lastDetection >= IDLE_DETECT_INTERVAL;
    },
    detected(now, hasHands) {
      lastDetection = now;
      if (hasHands) lastHands = now;
    }
  };
}

/**
 * Owns the hand recognizer. It is created with `create()` (async) and, when creating it fails or
 * it fails MAX_TRACKING_ERRORS times in a row, closed and created again after a growing wait.
 * Everything is driven by `poll(now)` from the frame loop, so nothing is retried while the tab is
 * hidden or the loop is stopped.
 *
 * `onReady(ok)` reports each creation, `onError(consecutiveErrors, stopped)` each failed detection.
 */
export function createHandTracker(create, { onReady, onError } = {}) {
  const backoff = createBackoff();
  let recognizer = null;
  let loading = false;
  let closed = false;
  let retryAt = null;
  let consecutiveErrors = 0;

  // A recognizer that lost its GPU context can throw while closing, too.
  const release = (old) => {
    try {
      old?.close();
    } catch (error) {
      console.warn('Hand tracking did not close cleanly:', error);
    }
  };

  async function load() {
    loading = true;
    try {
      const created = await create();
      if (closed) {
        release(created);
        return;
      }
      recognizer = created;
      consecutiveErrors = 0;
      onReady?.(true);
    } catch (error) {
      if (closed) return;
      console.error('Hand tracking is unavailable:', error);
      onReady?.(false);
    } finally {
      loading = false;
    }
  }
  load();

  return {
    /** Call every frame. Returns whether `detect` can be called, and retries when it is time. */
    poll(now) {
      if (recognizer) return true;
      if (loading || closed) return false;
      if (retryAt === null) {
        retryAt = now + backoff.down(now);
      } else if (now >= retryAt) {
        retryAt = null;
        load();
      }
      return false;
    },

    /** Returns `{ hands, gestures }` for the video's current frame, or null if detection failed. */
    detect(video, now) {
      try {
        const result = recognizer.detect(video, now);
        consecutiveErrors = 0;
        backoff.up(now);
        return result;
      } catch (error) {
        consecutiveErrors++;
        if (consecutiveErrors === 1) console.warn('Hand tracking error:', error);
        if (consecutiveErrors >= MAX_TRACKING_ERRORS) {
          // Repeated failures, not a single glitch during a reconnect.
          console.error('Hand tracking stopped:', error);
          const broken = recognizer;
          recognizer = null;
          release(broken);
        }
        onError?.(consecutiveErrors, recognizer === null);
        return null;
      }
    },

    /** Stops for good. */
    close() {
      closed = true;
      release(recognizer);
      recognizer = null;
    }
  };
}
