// How long to wait between attempts to bring back the camera or hand tracking. The exhibition
// runs unattended, so attempts never stop; they only become less frequent.

export const RETRY_DELAYS = [2000, 5000, 15000, 60000]; // ms; the last one repeats
export const STABLE_TIME = 10000; // ms something must have worked before its next failure counts as the first

/**
 * Picks the wait after each failure. Something that starts but keeps failing right away (a loose
 * cable, a broken GPU context) still backs off; only STABLE_TIME of working starts over.
 */
export function createBackoff() {
  let failures = 0;
  let upSince = null;
  return {
    /** Call whenever it is seen working. `now` is in ms, on any steady clock. */
    up(now) {
      upSince ??= now;
    },
    /** Call on each failure. Returns the ms to wait before trying again. */
    down(now) {
      if (upSince !== null && now - upSince >= STABLE_TIME) failures = 0;
      upSince = null;
      return RETRY_DELAYS[Math.min(failures++, RETRY_DELAYS.length - 1)];
    },
    reset() {
      failures = 0;
      upSince = null;
    }
  };
}
