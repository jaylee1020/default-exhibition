import { createHangulBackdrop } from './backdrop.js';
import { startCamera } from './camera.js';
import { createPosterEngine } from './engine.js';
import { importRetrying } from './load.js';
import { startTouchInput } from './touch.js';
import { createHandTracker } from './tracking.js';
import { hideError, hideSplash, posterInsets, showCameraError, showCaption, showStartupError } from './ui.js';
import { viewportSize } from './util.js';
import { createVictoryDetector } from './victory.js';

const NEXT_POSTER_KEYS = new Set([' ', 'Enter', 'ArrowRight']);
const HANDS_TIMEOUT = 500; // ms without a camera frame after which hands are dropped
const FALLBACK_DETECT_INTERVAL = 31; // ms, when requestVideoFrameCallback is unavailable
const RESIZE_DEBOUNCE = 150; // ms
// The two largest files of hand tracking, which MediaPipe would only ask for one after the other.
const TRACKING_FILES = ['/models/gesture_recognizer.task', '/vendor/mediapipe/wasm/vision_wasm_internal.wasm'];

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
 * Animates the poster every frame. With `tracker`, hand tracking also runs on new camera frames;
 * with `null`, only the poster runs (touch fallback). Returns `start()` and `stop()`: stop it
 * while a screen covers the poster.
 */
function createFrameLoop(engine, tracker, telemetry) {
  const updateEngine = (now) => {
    if (telemetry) {
      const t0 = performance.now();
      const drew = engine.update(now);
      telemetry.onUpdate(now, drew, performance.now() - t0, engine.getStats());
    } else {
      engine.update(now);
    }
  };

  const isNewFrame = tracker && createNewFrameCheck(video);
  const detectVictory = createVictoryDetector(() => {
    telemetry?.onVictory();
    engine.next();
  });
  let frame = 0;
  let lastDetection = -Infinity;

  function trackHands(now) {
    const t0 = telemetry ? performance.now() : 0;
    const result = tracker.detect(video, now);
    if (!result) return;
    const { hands, gestures } = result;
    engine.setHands(hands, video.videoWidth, video.videoHeight);
    detectVictory(gestures, now);
    lastDetection = now;
    telemetry?.onDetect(performance.now() - t0, hands.length, gestures, now, engine.getStats());
  }

  function tick(now) {
    // Schedule first so an unexpected error can't stop the animation for good, and draw before
    // hand tracking so a slow detection never holds back the poster (hands apply next frame).
    frame = requestAnimationFrame(tick);
    updateEngine(now);
    if (!tracker) return;
    const hasVideoFrame =
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      video.videoWidth > 0 &&
      video.videoHeight > 0;
    if (tracker.poll(now) && hasVideoFrame && isNewFrame(now)) {
      trackHands(now);
    } else if (now - lastDetection > HANDS_TIMEOUT) {
      // The camera stalled or disconnected: don't leave particles pushed by a stale hand.
      engine.clearHands();
      telemetry?.onHandsCleared(engine.getStats());
    }
  }

  return {
    start() {
      // Draw the first frame now rather than a frame later.
      if (!frame) tick(performance.now());
    },
    stop() {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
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

function prefetch(urls) {
  for (const href of urls) document.head.append(Object.assign(document.createElement('link'), { rel: 'prefetch', href }));
}

async function boot(replay, telemetry) {
  telemetry?.onBootStart(performance.now());
  if (kiosk) {
    shell.classList.add('kiosk');
    keepScreenAwake();
  }

  let engine = null;
  let touchMode = false;
  bindControls(
    () => {
      if (!engine) return false;
      engine.next();
      return true;
    },
    () => !touchMode
  );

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

  // Hand tracking is almost everything this site downloads, so it starts only once the camera is
  // live: visitors who refuse the camera, have none or use touch never fetch it. It is imported
  // lazily so that, if it fails to load, the poster still runs.
  let prefetched = false; // once: a recognizer that keeps failing is created again all day
  const tracker = createHandTracker(
    async () => {
      if (replay) return replay.createRecognizer();
      if (!prefetched) prefetch(TRACKING_FILES);
      prefetched = true;
      const { createGestureRecognizer } = await importRetrying('./gesture.js');
      return createGestureRecognizer();
    },
    {
      onReady: (ok) =>
        telemetry?.onMediaPipeReady(performance.now(), ok ? (replay ? 'replay' : 'ready') : 'unavailable'),
      onError: (count, trackingStopped) => {
        engine.clearHands();
        telemetry?.onDetectError(count, trackingStopped, engine.getStats());
      }
    }
  );

  const loop = createFrameLoop(engine, tracker, telemetry);
  loop.start();

  let hasBackdrop = false;
  let shownError = null; // name of the camera error on screen

  const useWithoutCamera = () => {
    if (touchMode) return;
    touchMode = true;
    stopCamera();
    tracker.close();
    shell.classList.add('touch-mode');
    engine.setPaused(false);
    engine.clearHands();
    engine.setBackdrop(createHangulBackdrop());
    startTouchInput(shell, (points) => {
      engine.setPointers(points);
      telemetry?.onPointers?.(points.length, engine.getStats());
    });
    createFrameLoop(engine, null, telemetry).start();
    telemetry?.onTouchMode?.(performance.now(), engine.getStats());
  };

  // A camera that disconnects leaves the poster up for the first quick retry. Once an attempt has
  // failed, the error screen covers the poster, so everything behind it stops until it is back.
  const stopCamera = startCamera(video, {
    onLive() {
      tracker.start();
      if (shownError !== null) {
        shownError = null;
        hideError();
        engine.setPaused(false);
        loop.start();
      }
      if (hasBackdrop) return;
      hasBackdrop = true;
      telemetry?.onCameraReady(performance.now());
      engine.setBackdrop(createHangulBackdrop(video));
    },
    onError(error, { retrying }) {
      const name = String(error?.name);
      if (name === shownError) {
        console.warn('Camera is still unavailable:', error);
        return;
      }
      shownError = name;
      loop.stop();
      engine.setPaused(true);
      engine.clearHands();
      console.error(error);
      showCameraError(error, useWithoutCamera, { retrying });
    }
  });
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
