import { createBackoff } from './retry.js';

export const MAX_TRACKING_ERRORS = 10; // consecutive detect errors before the recognizer is replaced

/**
 * Owns the hand recognizer. `start()` creates it with `create()` (async) and, when creating it fails or
 * it fails MAX_TRACKING_ERRORS times in a row, closed and created again after a growing wait.
 * Everything is driven by `poll(now)` from the frame loop, so nothing is retried while the tab is
 * hidden or the loop is stopped.
 *
 * `onReady(ok)` reports each creation, `onError(consecutiveErrors, stopped)` each failed detection.
 */
export function createHandTracker(create, { onReady, onError } = {}) {
  const backoff = createBackoff();
  let recognizer = null;
  let started = false;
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

  return {
    /** Loads the recognizer. Only the first call counts. */
    start() {
      if (started || closed) return;
      started = true;
      load();
    },

    /** Call every frame. Returns whether `detect` can be called, and retries when it is time. */
    poll(now) {
      if (recognizer) return true;
      if (!started || loading || closed) return false;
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
