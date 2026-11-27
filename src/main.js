import { startCamera } from './camera.js';
import { createPosterEngine } from './engine.js';
import { hideSplash, showCameraError, showCaption, showStartupError } from './ui.js';
import { viewportSize } from './util.js';

const NEXT_POSTER_KEYS = new Set([' ', 'Enter', 'ArrowRight']);
const VICTORY_HOLD = 200; // ms a ✌️ must be held
const VICTORY_COOLDOWN = 3000; // ms
const DETECTION_GAP = 300; // ms without detections that breaks a ✌️ hold
const HANDS_TIMEOUT = 500; // ms without a camera frame after which hands are dropped
const FALLBACK_DETECT_INTERVAL = 31; // ms, when requestVideoFrameCallback is unavailable
const MAX_TRACKING_ERRORS = 10; // consecutive detect errors before disabling hand tracking
const RESIZE_DEBOUNCE = 150; // ms

const shell = document.querySelector('.app-shell');
const video = document.querySelector('.camera');
const kiosk = new URLSearchParams(location.search).get('kiosk') === '1';

/** Returns a function that reports whether `video` produced a frame since its last call. */
function createNewFrameCheck(videoElement) {
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    let hasNewFrame = true;
    const onFrame = () => {
      hasNewFrame = true;
      videoElement.requestVideoFrameCallback(onFrame);
    };
    videoElement.requestVideoFrameCallback(onFrame);
    return () => {
      const result = hasNewFrame;
      hasNewFrame = false;
      return result;
    };
  }

  let lastCheck = -Infinity;
  return (now) => {
    if (now - lastCheck < FALLBACK_DETECT_INTERVAL) return false;
    lastCheck = now;
    return true;
  };
}

/**
 * Calls `onVictory` once a ✌️ has been held for VICTORY_HOLD ms, at most once per cooldown.
 * Any detection without a ✌️, or a gap in detections, restarts the hold.
 */
function createVictoryDetector(onVictory) {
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

/**
 * Animates the poster every frame. Hand tracking runs only on new camera frames, once
 * `recognizerReady` has resolved to a recognizer.
 */
function runFrameLoop(engine, recognizerReady) {
  let recognizer = null;
  recognizerReady.then((ready) => (recognizer = ready));

  const isNewFrame = createNewFrameCheck(video);
  const detectVictory = createVictoryDetector(() => engine.next());
  let lastDetection = -Infinity;
  let consecutiveErrors = 0;

  function trackHands(now) {
    try {
      const { hands, gestures } = recognizer.detect(video, now);
      consecutiveErrors = 0;
      engine.setHands(hands, video.videoWidth, video.videoHeight);
      detectVictory(gestures, now);
      lastDetection = now;
    } catch (error) {
      consecutiveErrors++;
      engine.clearHands();
      if (consecutiveErrors === 1) {
        console.warn('Hand tracking error:', error);
      }
      if (consecutiveErrors >= MAX_TRACKING_ERRORS) {
        // Repeated failures (not a single glitch during reconnect): stop rather than spam.
        console.error('Hand tracking stopped:', error);
        recognizer.close();
        recognizer = null;
      }
    }
  }

  function tick(now) {
    // Schedule first so an unexpected error can't stop the animation for good, and draw before
    // hand tracking so a slow detection never holds back the poster (hands apply next frame).
    requestAnimationFrame(tick);
    engine.update(now);
    const hasVideoFrame =
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      video.videoWidth > 0 &&
      video.videoHeight > 0;
    if (recognizer && hasVideoFrame && isNewFrame(now)) {
      trackHands(now);
    } else if (now - lastDetection > HANDS_TIMEOUT) {
      // The camera stalled or disconnected: don't leave particles pushed by a stale hand.
      engine.clearHands();
    }
  }
  requestAnimationFrame(tick);
}

function requestFullscreen() {
  const root = document.documentElement;
  if (document.fullscreenElement ?? document.webkitFullscreenElement) return;
  const request = root.requestFullscreen ?? root.webkitRequestFullscreen;
  // Browsers may refuse (e.g. iPhone Safari has no element fullscreen); that's fine.
  try {
    Promise.resolve(request?.call(root)).catch(() => {});
  } catch {
    // Some older WebKit versions throw synchronously.
  }
}

/** Click or F: fullscreen. Space / Enter / →: `onNext`. Works from the very first frame. */
function bindControls(onNext) {
  document.addEventListener('click', (event) => {
    if (!event.target?.closest?.('#camera-error')) requestFullscreen();
  });

  window.addEventListener('keydown', (event) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    // Let a focused button (the error screen's retry) handle its own keys.
    if (event.target?.closest?.('button')) return;
    if (NEXT_POSTER_KEYS.has(event.key)) {
      if (onNext()) event.preventDefault();
    } else if (event.key === 'f' || event.key === 'F') {
      requestFullscreen();
    }
  });
}

/** Calls `onChange` whenever devicePixelRatio changes (e.g. the window moves to another monitor). */
function watchPixelRatio(onChange) {
  let query = null;
  const listen = () => {
    query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener?.(
      'change',
      () => {
        onChange();
        listen();
      },
      { once: true }
    );
  };
  listen();
}

/**
 * Rebuilds the poster when the viewport size or pixel ratio really changes. Mobile browsers
 * fire bursts of resize events while the URL bar slides, so wait for them to settle and
 * ignore ±1px jitter.
 */
function watchViewport(engine, initialSize) {
  let size = initialSize;
  let pixelRatio = window.devicePixelRatio;
  let timer = 0;
  const onResize = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const next = viewportSize();
      if (next.width === 0 || next.height === 0) return;
      const sameSize = next.width === size.width && Math.abs(next.height - size.height) < 2;
      if (sameSize && window.devicePixelRatio === pixelRatio) return;
      size = next;
      pixelRatio = window.devicePixelRatio;
      engine.resize(size);
    }, RESIZE_DEBOUNCE);
  };
  window.addEventListener('resize', onResize);
  window.visualViewport?.addEventListener('resize', onResize);
  watchPixelRatio(onResize);
}

function keepScreenAwake() {
  if (!('wakeLock' in navigator)) return;
  let lock = null;
  const request = () => {
    if (lock) return;
    navigator.wakeLock
      .request('screen')
      .then((sentinel) => {
        lock = sentinel;
        sentinel.addEventListener('release', () => {
          if (lock === sentinel) lock = null;
        });
      })
      .catch(() => {});
  };
  request();
  // The lock is released whenever the page is hidden.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') request();
  });
}

async function boot() {
  if (kiosk) {
    shell.classList.add('kiosk');
    keepScreenAwake();
  }

  let engine = null;
  bindControls(() => {
    if (!engine) return false;
    engine.next();
    return true;
  });

  // Load hand tracking while the visitor answers the camera prompt. It is imported lazily so
  // that, if it fails to load, the poster still runs without hands.
  const recognizerReady = import('./gesture.js')
    .then(({ createGestureRecognizer }) => createGestureRecognizer())
    .catch((error) => {
      console.error('Hand tracking is unavailable:', error);
      return null;
    });

  let stopCamera = null;
  try {
    stopCamera = await startCamera(video);
  } catch (error) {
    recognizerReady.then((recognizer) => recognizer?.close());
    console.error(error);
    showCameraError(error);
    return;
  }

  try {
    const size = viewportSize();
    engine = createPosterEngine(document.querySelector('.poster'), size, showCaption);
    hideSplash();
    watchViewport(engine, size);
    runFrameLoop(engine, recognizerReady);
  } catch (error) {
    stopCamera();
    recognizerReady.then((recognizer) => recognizer?.close());
    throw error;
  }
}

// `?debug=1` shows console errors and a live status panel on screen.
if (new URLSearchParams(location.search).has('debug')) await import('./debug.js');

boot().catch((error) => {
  console.error(error);
  showStartupError(error);
});
