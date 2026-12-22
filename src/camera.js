import { createBackoff, RETRY_DELAYS } from './retry.js';

const PERMISSION_RECHECK = 180000; // ms between checks whether a refused camera has been allowed
const METADATA_TIMEOUT = 10000; // ms

function stopStream(stream) {
  stream?.getTracks?.().forEach((track) => track.stop());
}

/** Resolves once `video` has loaded stream metadata, or rejects if the stream fails or `signal` aborts first. */
function waitForMetadata(video, stream, signal) {
  return new Promise((resolve, reject) => {
    const [track] = stream.getVideoTracks();
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
      track?.removeEventListener('ended', onEnded);
      signal.removeEventListener('abort', onAbort);
    };
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new DOMException('Camera video stream failed to load.', 'NotReadableError'));
    };
    const onEnded = () => {
      cleanup();
      reject(new DOMException('Camera track ended before starting.', 'NotReadableError'));
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new DOMException('Camera timed out before producing metadata.', 'NotReadableError'));
    }, METADATA_TIMEOUT);

    video.addEventListener('loadedmetadata', onLoaded, { once: true });
    video.addEventListener('error', onError, { once: true });
    track?.addEventListener('ended', onEnded, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const PREFERRED_VIDEO = {
  facingMode: 'user',
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30 }
};

/**
 * Asks for the front camera at 720p. Some iPhones reject even these `ideal`-only settings with
 * OverconstrainedError ("Invalid constraint"), so that error retries with any camera at all.
 */
async function requestStream() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('Camera API is not available in this browser.', 'NotSupportedError');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: false, video: PREFERRED_VIDEO });
  } catch (error) {
    if (error?.name !== 'OverconstrainedError') throw error;
    console.warn(`Camera rejected the preferred settings (${error.constraint || 'no constraint named'}); retrying with defaults.`);
    return navigator.mediaDevices.getUserMedia({ audio: false, video: true });
  }
}

/**
 * Shows `stream` in `video`, which hand tracking and the backdrop share. Rejects with the camera
 * turned off if it produces no picture or `signal` aborts.
 */
async function attachStream(video, stream, signal) {
  try {
    const metadataLoaded = waitForMetadata(video, stream, signal);
    stopStream(video.srcObject);
    video.muted = true;
    video.srcObject = stream;
    await metadataLoaded;
  } catch (error) {
    stopStream(stream);
    if (video.srcObject === stream) video.srcObject = null;
    throw error;
  }

  // The video is muted and inline, so autoplay is allowed; don't let a refusal look like a
  // camera error.
  video.play().catch((error) => console.warn('Camera video did not start playing:', error));
}

const isRefused = (error) => error?.name === 'NotAllowedError' || error?.name === 'SecurityError';

/** False if asking for the camera would be refused again, or would put a prompt on screen. */
async function canAskQuietly() {
  try {
    const { state } = await navigator.permissions.query({ name: 'camera' });
    return state === 'granted';
  } catch {
    // This browser can't tell, so the only way to find out is to ask.
    return true;
  }
}

/**
 * Keeps the camera running in `video` for the life of the page:
 * - A camera that fails to start or disconnects is tried again after a growing wait, for as long
 *   as it takes. Plugging in a device cuts a long wait short.
 * - A camera the visitor refused is only checked on every few minutes, never with a prompt.
 * - While the tab is hidden the camera is off and nothing is tried; it opens again on return.
 *
 * `onLive()` runs each time the camera starts. `onError(error, { retrying })` runs after each
 * failed attempt; `retrying` is false when only the visitor can fix it. Returns `stop()`.
 */
export function startCamera(video, { onLive, onError } = {}) {
  const backoff = createBackoff();
  let stream = null; // the live camera
  let busy = false; // an attempt is in progress
  let loading = null; // AbortController while that attempt waits for the first picture
  let refused = false;
  let stopped = false;
  let timer = 0;
  let wait = 0; // ms, the wait `timer` is on

  function schedule(ms) {
    clearTimeout(timer);
    timer = 0;
    // When a hidden tab is shown again, onVisibilityChange tries at once.
    if (stopped || document.hidden) return;
    wait = ms;
    timer = setTimeout(attempt, ms);
  }

  const isOff = () => stopped || document.hidden;

  async function attempt() {
    clearTimeout(timer);
    timer = 0;
    if (isOff() || stream || busy) return;
    busy = true;
    let next = null;
    let failure = null;
    try {
      if (refused && !(await canAskQuietly())) {
        schedule(PERMISSION_RECHECK);
        return;
      }
      if (!isOff()) next = await requestStream();
      // A permission prompt can stay up while the tab is hidden and shown again, so what counts
      // is whether the camera is wanted now that it is answered.
      if (next && !isOff()) {
        loading = new AbortController();
        await attachStream(video, next, loading.signal);
      }
    } catch (error) {
      failure = error;
    } finally {
      busy = false;
      loading = null;
    }

    if (isOff()) {
      stopStream(next);
      // On return the camera is tried again, but asking after a refusal could prompt again.
      if (stopped || !isRefused(failure)) return;
    }
    if (failure) fail(failure);
    else live(next);
  }

  function live(next) {
    const [track] = next.getVideoTracks();
    stream = next;
    refused = false;
    backoff.up(Date.now());
    const onEnded = () => {
      if (stream !== next) return; // already turned off or replaced
      stream = null;
      console.warn('Camera disconnected; reconnecting…');
      schedule(backoff.down(Date.now()));
    };
    track?.addEventListener('ended', onEnded, { once: true });
    if (!track || track.readyState === 'ended') onEnded();
    else onLive?.();
  }

  function fail(error) {
    refused = isRefused(error);
    if (error?.name === 'NotSupportedError') {
      stop();
      onError?.(error, { retrying: false });
      return;
    }
    schedule(refused ? PERMISSION_RECHECK : backoff.down(Date.now()));
    onError?.(error, { retrying: !refused });
  }

  function onVisibilityChange() {
    if (!document.hidden) {
      attempt();
      return;
    }
    clearTimeout(timer);
    timer = 0;
    loading?.abort(new DOMException('The tab was hidden.', 'AbortError'));
    // Leave the ended stream in `video`: its last frame stands in until the camera is back.
    stopStream(stream);
    stream = null;
  }

  function onDeviceChange() {
    if (!timer || refused || wait <= RETRY_DELAYS[0]) return;
    backoff.reset();
    schedule(backoff.down(Date.now()));
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    timer = 0;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
    loading?.abort(new DOMException('The camera was stopped.', 'AbortError'));
    stopStream(stream);
    stream = null;
    video.srcObject = null;
  }

  document.addEventListener('visibilitychange', onVisibilityChange);
  navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);
  attempt();
  return stop;
}
