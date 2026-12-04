export const VICTORY_HOLD = 200; // ms a ✌️ must be held
export const VICTORY_COOLDOWN = 3000; // ms
export const DETECTION_GAP = 300; // ms without detections that breaks a ✌️ hold

/**
 * Calls `onVictory` once a ✌️ has been held for VICTORY_HOLD ms, at most once per cooldown.
 * Any detection without a ✌️, or a gap in detections, restarts the hold. Returns a function
 * to call with each detection's gesture names and its time in ms.
 */
export function createVictoryDetector(onVictory) {
  let heldSince = null;
  let lastSeen = -Infinity;
  let lastTriggered = -Infinity;
  return (gestures, now) => {
    if (!gestures.includes('Victory')) {
      heldSince = null;
      return;
    }
    if (heldSince === null || now - lastSeen > DETECTION_GAP) heldSince = now;
    lastSeen = now;
    if (now - heldSince >= VICTORY_HOLD && now - lastTriggered > VICTORY_COOLDOWN) {
      heldSince = null;
      lastTriggered = now;
      onVictory();
    }
  };
}
