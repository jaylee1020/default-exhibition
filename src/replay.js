// Deterministic replay harness, loaded lazily only when `?replay=<fixture>` is set.
// Installs a seeded PRNG, a controllable synthetic camera stream backed by canvas.captureStream,
// and a scripted gesture recognizer so E2E tests and benchmarks run through the real app code
// with zero overhead on the default production path.

const LANDMARK_OFFSETS = [
  [0.0, 0.08], // wrist
  [-0.04, 0.05], [-0.06, 0.02], [-0.08, -0.01], [-0.09, -0.04], // thumb
  [-0.03, 0.01], [-0.04, -0.04], [-0.045, -0.08], [-0.05, -0.11], // index
  [0.0, 0.0], [0.0, -0.05], [0.0, -0.09], [0.0, -0.12], // middle
  [0.03, 0.01], [0.035, -0.04], [0.04, -0.08], [0.045, -0.1], // ring
  [0.06, 0.02], [0.07, -0.02], [0.075, -0.05], [0.08, -0.07] // pinky
];

/** Deterministic mulberry32 PRNG returning floats in [0, 1). */
export function createSeededRandom(seed = 1337) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Builds a 21-point normalized hand skeleton centered near `(cx, cy)`. */
export function makeHandLandmarks(cx, cy, scale = 1) {
  return LANDMARK_OFFSETS.map(([dx, dy]) => ({
    x: Math.min(0.99, Math.max(0.01, cx + dx * scale)),
    y: Math.min(0.99, Math.max(0.01, cy + dy * scale)),
    z: 0
  }));
}

/**
 * Evaluates a named replay fixture at `elapsedMs` since the first detection.
 * Pure function so it can be unit-tested in Node as well as driven in the browser.
 */
export function evaluateFixture(fixture, elapsedMs, state = {}) {
  switch (fixture) {
    case 'hands-repel': {
      if (elapsedMs < 350) return { phase: 'baseline', hands: [], gestures: [], done: false };
      if (elapsedMs < 1400) {
        const p = (elapsedMs - 350) / 1050;
        const cx = 0.35 + p * 0.3;
        const cy = 0.5 + Math.sin(p * Math.PI * 2) * 0.08;
        return { phase: 'hand-repel', hands: [makeHandLandmarks(cx, cy)], gestures: ['Open_Palm'], done: false };
      }
      return { phase: 'done', hands: [], gestures: [], done: elapsedMs >= 2000 };
    }

    case 'victory-cooldown': {
      if (elapsedMs < 250) return { phase: 'baseline', hands: [], gestures: [], done: false };
      if (elapsedMs < 700) {
        return { phase: 'victory-1', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Victory'], done: false };
      }
      if (elapsedMs < 1200) {
        return { phase: 'cooldown-gap', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      if (elapsedMs < 1750) {
        return { phase: 'victory-blocked', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Victory'], done: false };
      }
      if (elapsedMs < 3700) {
        return { phase: 'cooldown-wait', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      if (elapsedMs < 4200) {
        return { phase: 'victory-2', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Victory'], done: false };
      }
      return { phase: 'done', hands: [], gestures: [], done: elapsedMs >= 4400 };
    }

    case 'hands-timeout': {
      if (elapsedMs < 250) return { phase: 'baseline', hands: [], gestures: [], done: false };
      if (elapsedMs < 700) {
        return { phase: 'hand-active', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      if (!state.frozeOnce) {
        return { phase: 'frame-freeze', pauseFrames: true, freezeMs: 950, hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      return { phase: 'recovered', pauseFrames: false, hands: [], gestures: [], done: elapsedMs >= 1700 };
    }

    case 'tracking-errors': {
      if (elapsedMs < 250) {
        return { phase: 'normal', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      return { phase: 'error-burst', throwError: true, hands: [], gestures: [], done: false };
    }

    case 'camera-reconnect': {
      if (elapsedMs < 350) {
        return { phase: 'pre-disconnect', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      if (!state.disconnectedOnce) {
        return { phase: 'disconnect', triggerDisconnect: true, hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      const postDetects = state.postReconnectDetects ?? 0;
      return {
        phase: postDetects >= 3 ? 'done' : 'post-reconnect',
        hands: [makeHandLandmarks(0.45, 0.5)],
        gestures: ['Open_Palm'],
        done: postDetects >= 3
      };
    }

    case 'full': {
      if (elapsedMs < 300) return { phase: 'baseline', hands: [], gestures: [], done: false };
      if (elapsedMs < 900) {
        const p = (elapsedMs - 300) / 600;
        return { phase: 'hand-repel', hands: [makeHandLandmarks(0.35 + p * 0.3, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      if (elapsedMs < 1350) {
        return { phase: 'victory-1', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Victory'], done: false };
      }
      if (elapsedMs < 1650) {
        return { phase: 'cooldown-gap', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      if (elapsedMs < 2150) {
        return { phase: 'victory-blocked', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Victory'], done: false };
      }
      if (!state.frozeOnce) {
        return { phase: 'hands-timeout', pauseFrames: true, freezeMs: 950, hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      if (elapsedMs < 3250) {
        return { phase: 'post-timeout', pauseFrames: false, hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      if (!state.disconnectedOnce) {
        return { phase: 'camera-disconnect', triggerDisconnect: true, hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      if ((state.postReconnectDetects ?? 0) < 4) {
        return { phase: 'camera-recovered', hands: [makeHandLandmarks(0.5, 0.5)], gestures: ['Open_Palm'], done: false };
      }
      return { phase: 'tracking-errors', throwError: true, hands: [], gestures: [], done: false };
    }

    case 'bench-idle':
      return { phase: 'bench-idle', hands: [], gestures: [], done: false };

    case 'bench-hands': {
      const a = elapsedMs * 0.002;
      const h1 = makeHandLandmarks(0.35 + Math.cos(a) * 0.15, 0.5 + Math.sin(a * 1.3) * 0.15);
      const h2 = makeHandLandmarks(0.65 - Math.cos(a * 0.9) * 0.15, 0.5 - Math.sin(a * 1.1) * 0.15);
      return { phase: 'bench-hands', hands: [h1, h2], gestures: ['Open_Palm', 'Open_Palm'], done: false };
    }

    case 'manual':
    default:
      return { phase: 'manual', hands: [], gestures: [], done: false };
  }
}

export const FIXTURE_NAMES = [
  'full',
  'hands-repel',
  'victory-cooldown',
  'hands-timeout',
  'tracking-errors',
  'camera-reconnect',
  'bench-idle',
  'bench-hands',
  'manual',
  'camera-overconstrained',
  'camera-error-NotAllowedError',
  'camera-error-NotFoundError',
  'camera-error-NotReadableError',
  'camera-error-OverconstrainedError'
];

function createSyntheticCamera(fixture, params) {
  const width = Number(params?.get('camW')) || 640;
  const height = Number(params?.get('camH')) || 360;
  let cameraError = params?.get('cameraError') || (fixture.startsWith('camera-error-') ? fixture.slice('camera-error-'.length) : null);
  const overconstrainedOnce = fixture === 'camera-overconstrained' || params?.get('overconstrainedOnce') === '1';

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  let frameCounter = 0;
  let framesPaused = false;
  let activeStream = null;
  let activeTrack = null;
  let pumpTimer = 0;
  let cameraOpens = 0;
  let cameraDisconnects = 0;
  const constraintsLog = [];

  function paintFrame() {
    frameCounter++;
    ctx.fillStyle = '#111111';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#eeeeee';
    const x = (frameCounter * 7) % (width - 20);
    ctx.fillRect(x, 20, 20, 20);
  }

  function startPump(track) {
    clearInterval(pumpTimer);
    paintFrame();
    track?.requestFrame?.();
    pumpTimer = setInterval(() => {
      if (framesPaused || !track || track.readyState !== 'live') return;
      paintFrame();
      track.requestFrame?.();
    }, 33);
  }

  function setFramesPaused(paused) {
    framesPaused = Boolean(paused);
    const videoEl = document.querySelector('.camera');
    if (framesPaused) {
      videoEl?.pause?.();
      return;
    }
    if (activeTrack && activeTrack.readyState === 'live') {
      paintFrame();
      activeTrack.requestFrame?.();
    }
    videoEl?.play?.().catch(() => {});
  }

  function disconnectCamera() {
    if (!activeTrack || activeTrack.readyState === 'ended') return false;
    cameraDisconnects++;
    const track = activeTrack;
    clearInterval(pumpTimer);
    track.stop();
    // Programmatic track.stop() does not fire 'ended' per W3C spec; dispatch to mirror hardware loss.
    track.dispatchEvent(new Event('ended'));
    return true;
  }

  const fakeMediaDevices = {
    async getUserMedia(constraints) {
      constraintsLog.push(constraints);
      if (cameraError) {
        const err = new DOMException(`Simulated ${cameraError}`, cameraError);
        if (cameraError === 'OverconstrainedError') {
          try {
            Object.defineProperty(err, 'constraint', { value: 'frameRate' });
          } catch {
            // ignore if non-configurable
          }
        }
        throw err;
      }
      if (overconstrainedOnce && constraintsLog.length === 1 && typeof constraints?.video === 'object') {
        const err = new DOMException('Simulated OverconstrainedError', 'OverconstrainedError');
        try {
          Object.defineProperty(err, 'constraint', { value: 'frameRate' });
        } catch {
          // ignore
        }
        throw err;
      }

      cameraOpens++;
      paintFrame();
      const stream = canvas.captureStream(0);
      const [track] = stream.getVideoTracks();
      activeStream = stream;
      activeTrack = track;
      startPump(track);
      return stream;
    },
    async enumerateDevices() {
      return [{ kind: 'videoinput', label: 'Replay Synthetic Camera', deviceId: 'replay-cam-0', groupId: 'replay' }];
    },
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: fakeMediaDevices
    });
  } catch {
    navigator.mediaDevices.getUserMedia = fakeMediaDevices.getUserMedia;
  }

  return {
    disconnectCamera,
    setFramesPaused,
    /** Makes every later getUserMedia call fail with this error name, or succeed again if null. */
    setCameraError(name) {
      cameraError = name;
    },
    getState() {
      return {
        cameraOpens,
        cameraDisconnects,
        framesPaused,
        frameCounter,
        trackState: activeTrack?.readyState ?? 'none',
        constraintsCount: constraintsLog.length
      };
    }
  };
}

/** Initializes deterministic `?replay=<fixture>` mode before `boot()`. */
export function initReplay(fixture, params) {
  const seed = Number.isFinite(Number(params?.get('seed'))) && params?.get('seed') !== null ? Number(params.get('seed')) : 1337;
  Math.random = createSeededRandom(seed);

  const camera = createSyntheticCamera(fixture, params);
  let engine = null;
  let timelineStartMs = null;
  let detectCalls = 0;
  let recognizersCreated = 0;
  let closed = false; // whether the latest recognizer is closed
  let errorThrows = 0;
  let currentPhase = 'init';
  let done = false;
  let frozeOnce = false;
  let disconnectedOnce = false;
  let opensAtDisconnect = 0;
  let postReconnectDetects = 0;
  let override = null;
  const phaseLog = [];
  let freezeTimer = 0;
  let freezeCheckTimer = 0;
  const milestones = {
    maxRepellers: 0,
    clearedDuringFreeze: false,
    detectsDuringFreeze: 0,
    repellersAtFreezeCheck: null,
    swapsBeforeCooldownBlock: null,
    swapsAfterCooldownBlock: null
  };

  function recordPhase(name, now) {
    if (name !== currentPhase) {
      const prev = currentPhase;
      currentPhase = name;
      phaseLog.push({ phase: name, atMs: Math.round(now) });
      const swaps = window.__debugMetrics?.events?.posterSwaps ?? null;
      if (name === 'victory-blocked') milestones.swapsBeforeCooldownBlock = swaps;
      if (prev === 'victory-blocked') milestones.swapsAfterCooldownBlock = swaps;
    }
  }

  function scheduleFreezeResume(ms) {
    clearTimeout(freezeTimer);
    clearTimeout(freezeCheckTimer);
    camera.setFramesPaused(true);
    const detectsAtStart = detectCalls;
    // Check right before resuming (after >500ms HANDS_TIMEOUT) that engine cleared hands.
    freezeCheckTimer = setTimeout(() => {
      const repellers = engine?.getStats?.().repellerCount ?? -1;
      milestones.detectsDuringFreeze = detectCalls - detectsAtStart;
      milestones.repellersAtFreezeCheck = repellers;
      if (repellers === 0) milestones.clearedDuringFreeze = true;
    }, Math.max(700, ms - 80));
    freezeTimer = setTimeout(() => {
      camera.setFramesPaused(false);
    }, ms);
  }

  const controller = {
    fixture,
    seed,
    attachEngine(eng) {
      engine = eng;
    },
    createRecognizer() {
      recognizersCreated++;
      closed = false;
      return {
        detect(_video, timestamp) {
          detectCalls++;
          if (timelineStartMs === null) timelineStartMs = timestamp;
          const elapsedMs = timestamp - timelineStartMs;

          if (override) {
            recordPhase('override', elapsedMs);
            if (override.throwError) {
              errorThrows++;
              throw new Error(override.errorMessage || 'Replay injected tracking error');
            }
            return {
              hands: override.hands ?? [],
              gestures: override.gestures ?? []
            };
          }

          if (disconnectedOnce && camera.getState().cameraOpens > opensAtDisconnect) {
            postReconnectDetects++;
          }

          const step = evaluateFixture(fixture, elapsedMs, {
            frozeOnce,
            disconnectedOnce,
            postReconnectDetects
          });

          recordPhase(step.phase, elapsedMs);
          if (step.done) done = true;

          const repellers = engine?.getStats?.().repellerCount ?? 0;
          if (repellers > milestones.maxRepellers) milestones.maxRepellers = repellers;

          if (step.pauseFrames === true && !frozeOnce) {
            frozeOnce = true;
            scheduleFreezeResume(step.freezeMs ?? 750);
          } else if (step.pauseFrames === false && camera.getState().framesPaused) {
            camera.setFramesPaused(false);
          }

          if (step.triggerDisconnect && !disconnectedOnce) {
            disconnectedOnce = true;
            opensAtDisconnect = camera.getState().cameraOpens;
            setTimeout(() => camera.disconnectCamera(), 0);
          }

          if (step.throwError) {
            errorThrows++;
            throw new Error(`Replay synthetic tracking error #${errorThrows}`);
          }

          return {
            hands: step.hands ?? [],
            gestures: step.gestures ?? []
          };
        },

        close() {
          closed = true;
          clearTimeout(freezeTimer);
          clearTimeout(freezeCheckTimer);
          recordPhase('closed', timelineStartMs === null ? 0 : performance.now() - timelineStartMs);
          if (fixture === 'tracking-errors' || fixture === 'full') done = true;
        }
      };
    },
    disconnectCamera: camera.disconnectCamera,
    setFramesPaused: camera.setFramesPaused,
    setCameraError: camera.setCameraError,
    setOverride(next) {
      override = next;
    },
    clearOverride() {
      override = null;
    },
    nextPoster() {
      engine?.next();
    },
    getEngineStats() {
      return engine?.getStats?.() ?? null;
    },
    getState() {
      return {
        fixture,
        seed,
        phase: currentPhase,
        done,
        detectCalls,
        recognizersCreated,
        closed,
        errorThrows,
        disconnectedOnce,
        postReconnectDetects,
        milestones: { ...milestones },
        phaseLog: [...phaseLog],
        ...camera.getState()
      };
    }
  };

  window.__replay = controller;
  return controller;
}
