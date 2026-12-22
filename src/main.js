import { createHangulBackdrop } from './backdrop.js';
import { startCamera } from './camera.js';
import { createPosterEngine } from './engine.js';
import { startTouchInput } from './touch.js';
import { hideSplash, posterInsets, showCameraError, showCaption, showStartupError } from './ui.js';
import { viewportSize } from './util.js';
import { createVictoryDetector } from './victory.js';

const NEXT_POSTER_KEYS = new Set([' ', 'Enter', 'ArrowRight']);
const HANDS_TIMEOUT = 500; // ms without a camera frame after which hands are dropped
const FALLBACK_DETECT_INTERVAL = 31; // ms, when requestVideoFrameCallback is unavailable
const MAX_TRACKING_ERRORS = 10; // consecutive detect errors before disabling hand tracking
const RESIZE_DEBOUNCE = 150; // ms

const shell = document.querySelector('.app-shell');
const video = document.querySelector('.camera');
const params = new URLSearchParams(location.search);
const kiosk = params.get('kiosk') === '1';

/** Returns a function that reports whether `video` produced a frame since its last call. */
function createNewFrameCheck(videoElement) {
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    let hasNewFrame = true;
    let handle = 0;
    const onFrame = () => {
      hasNewFrame = true;
      handle = videoElement.requestVideoFrameCallback(onFrame);
    };
    const arm = () => {
      if (handle) videoElement.cancelVideoFrameCallback?.(handle);
      handle = videoElement.requestVideoFrameCallback(onFrame);
    };
    arm();
    // Re-arm after camera reconnect swaps video.srcObject in case the browser dropped the callback.
    videoElement.addEventListener('playing', arm);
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
 * Animates the poster every frame. When `recognizerReady` is provided, hand tracking runs on
 * new camera frames once it resolves; when `null`, only the poster loop runs (touch fallback).
 * Returns a function that stops the loop.
 */
function runFrameLoop(engine, recognizerReady, telemetry) {
  const updateEngine = (now) => {
    if (telemetry) {
      const t0 = performance.now();
      const drew = engine.update(now);
      telemetry.onUpdate(now, drew, performance.now() - t0, engine.getStats());
    } else {
      engine.update(now);
    }
  };

  if (!recognizerReady) {
    let frame = 0;
    const tick = (now) => {
      frame = requestAnimationFrame(tick);
      updateEngine(now);
    };
    tick(performance.now());
    return () => cancelAnimationFrame(frame);
  }

  let recognizer = null;
  let frame = 0;
  recognizerReady.then((ready) => (recognizer = ready));

  const isNewFrame = createNewFrameCheck(video);
  const detectVictory = createVictoryDetector(() => {
    telemetry?.onVictory();
    engine.next();
  });
  let lastDetection = -Infinity;
  let consecutiveErrors = 0;

  function trackHands(now) {
    const t0 = telemetry ? performance.now() : 0;
    try {
      const { hands, gestures } = recognizer.detect(video, now);
      consecutiveErrors = 0;
      engine.setHands(hands, video.videoWidth, video.videoHeight);
      detectVictory(gestures, now);
      lastDetection = now;
      telemetry?.onDetect(performance.now() - t0, hands.length, gestures, now, engine.getStats());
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
      telemetry?.onDetectError(consecutiveErrors, recognizer === null, engine.getStats());
    }
  }

  function tick(now) {
    // Schedule first so an unexpected error can't stop the animation for good, and draw before
    // hand tracking so a slow detection never holds back the poster (hands apply next frame).
    frame = requestAnimationFrame(tick);
    updateEngine(now);
    const hasVideoFrame =
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      video.videoWidth > 0 &&
      video.videoHeight > 0;
    if (recognizer && hasVideoFrame && isNewFrame(now)) {
      trackHands(now);
    } else if (now - lastDetection > HANDS_TIMEOUT) {
      // The camera stalled or disconnected: don't leave particles pushed by a stale hand.
      engine.clearHands();
      telemetry?.onHandsCleared(engine.getStats());
    }
  }
  // Draw the first frame now rather than a frame later.
  tick(performance.now());
  return () => cancelAnimationFrame(frame);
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
function bindControls(onNext, allowClickFullscreen = () => true) {
  document.addEventListener('click', (event) => {
    if (!allowClickFullscreen()) return;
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
function watchViewport(engine, initialSize, telemetry) {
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
      telemetry?.onResize(size, engine.getStats());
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

async function boot(replay, telemetry) {
  telemetry?.onBootStart(performance.now());
  if (kiosk) {
    shell.classList.add('kiosk');
    keepScreenAwake();
  }

  let engine = null;
  let touchMode = false;
  let cameraFailed = false;
  bindControls(
    () => {
      if (!engine) return false;
      engine.next();
      return true;
    },
    () => !touchMode
  );

  // Hand tracking is imported lazily so that, if it fails to load, the poster still runs. The
  // import starts now but resolves only after the poster engine below has read the GPU name
  // that the tier and the hand-tracking delegate depend on.
  const gesture = replay ? null : import('./gesture.js');

  // The poster starts first, so it is up while the visitor answers the camera prompt.
  const size = viewportSize();
  const onPosterChange = telemetry
    ? (poster) => {
        showCaption(poster);
        telemetry.onPosterChange(poster, engine?.getStats?.());
      }
    : showCaption;
  engine = createPosterEngine(document.querySelector('.poster'), size, onPosterChange, { getInsets: posterInsets });
  hideSplash();
  telemetry?.onFirstPoster(performance.now(), engine.getStats());
  replay?.attachEngine?.(engine);
  watchViewport(engine, size, telemetry);

  const recognizerReady = (
    replay
      ? Promise.resolve(replay.createRecognizer())
      : gesture
          .then(({ createGestureRecognizer }) => createGestureRecognizer())
          .catch((error) => {
            console.error('Hand tracking is unavailable:', error);
            return null;
          })
  ).then((ready) => {
    if (!cameraFailed) {
      telemetry?.onMediaPipeReady(performance.now(), ready ? (replay ? 'replay' : 'ready') : 'unavailable');
    }
    return ready;
  });

  const stopLoop = runFrameLoop(engine, recognizerReady, telemetry);

  try {
    await startCamera(video);
  } catch (error) {
    cameraFailed = true;
    stopLoop();
    engine.setPaused(true);
    recognizerReady.then((recognizer) => recognizer?.close());
    console.error(error);
    showCameraError(error, () => {
      if (touchMode) return;
      touchMode = true;
      shell.classList.add('touch-mode');
      engine.setPaused(false);
      engine.clearHands();
      engine.setBackdrop(createHangulBackdrop());
      startTouchInput(shell, (points) => {
        engine.setPointers(points);
        telemetry?.onPointers?.(points.length, engine.getStats());
      });
      runFrameLoop(engine, null, telemetry);
      telemetry?.onTouchMode?.(performance.now(), engine.getStats());
    });
    return;
  }
  telemetry?.onCameraReady(performance.now());
  engine.setBackdrop(createHangulBackdrop(video));
}

// `?debug=1` shows console errors and a live status panel on screen.
if (params.has('debug')) await import('./debug.js');
// `?replay=<fixture>` injects a deterministic fake camera and hand-tracking timeline.
const replayName = params.get('replay');
const replay = replayName ? (await import('./replay.js')).initReplay(replayName, params) : null;

boot(replay, window.__debugHook ?? null).catch((error) => {
  console.error(error);
  showStartupError(error);
});
