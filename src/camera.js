const RECONNECT_DELAY = 3000; // ms
const METADATA_TIMEOUT = 10000; // ms

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function waitUntilVisible() {
  if (!document.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const onVisible = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', onVisible);
      resolve();
    };
    document.addEventListener('visibilitychange', onVisible);
  });
}

function stopStream(stream) {
  stream?.getTracks?.().forEach((track) => track.stop());
}

/** Resolves once `video` has loaded stream metadata, or rejects if the stream fails first. */
function waitForMetadata(video, stream) {
  return new Promise((resolve, reject) => {
    const [track] = stream.getVideoTracks();
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
      track?.removeEventListener('ended', onEnded);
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
    const timer = setTimeout(() => {
      cleanup();
      reject(new DOMException('Camera timed out before producing metadata.', 'NotReadableError'));
    }, METADATA_TIMEOUT);

    video.addEventListener('loadedmetadata', onLoaded, { once: true });
    video.addEventListener('error', onError, { once: true });
    track?.addEventListener('ended', onEnded, { once: true });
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
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: false, video: PREFERRED_VIDEO });
  } catch (error) {
    if (error?.name !== 'OverconstrainedError') throw error;
    console.warn(`Camera rejected the preferred settings (${error.constraint || 'no constraint named'}); retrying with defaults.`);
    return navigator.mediaDevices.getUserMedia({ audio: false, video: true });
  }
}

/**
 * Opens the front camera into `video` and returns the stream. The feed is only used for hand
 * tracking, whose palm detector works on a 192px input, so 720p is plenty.
 */
async function openCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('Camera API is not available in this browser.', 'NotSupportedError');
  }

  const stream = await requestStream();

  try {
    const metadataLoaded = waitForMetadata(video, stream);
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
  await video.play().catch((error) => console.warn('Camera video did not start playing:', error));
  return stream;
}

/**
 * Starts the camera and keeps it running for the life of the page: a camera that disconnects
 * is reopened every few seconds (pausing while the tab is hidden and resuming immediately on
 * return), and a video the browser paused while hidden (iOS does this) is resumed. Rejects
 * only if the first start fails; resolves to a `stop()` cleanup function.
 */
export async function startCamera(video) {
  let reconnecting = false;
  let stopped = false;

  const reconnectWhenEnded = (stream) => {
    if (stopped) {
      stopStream(stream);
      return;
    }
    const [track] = stream.getVideoTracks();
    if (!track || track.readyState === 'ended') {
      reconnect();
      return;
    }
    track.addEventListener('ended', () => reconnect(), { once: true });
  };

  async function reconnect(immediate = false) {
    if (reconnecting || stopped) return;
    reconnecting = true;
    console.warn('Camera disconnected; reconnecting…');
    try {
      let skipDelay = immediate || document.hidden;
      while (!stopped) {
        if (document.hidden) {
          await waitUntilVisible();
          if (stopped) return;
          skipDelay = true;
        }
        if (!skipDelay) {
          await sleep(RECONNECT_DELAY);
          if (stopped) return;
          if (document.hidden) continue;
        }
        skipDelay = false;
        try {
          const stream = await openCamera(video);
          if (stopped) {
            stopStream(stream);
            if (video.srcObject === stream) video.srcObject = null;
            return;
          }
          reconnecting = false;
          reconnectWhenEnded(stream);
          return;
        } catch (error) {
          console.warn('Camera reconnect failed:', error);
        }
      }
    } finally {
      reconnecting = false;
    }
  }

  reconnectWhenEnded(await openCamera(video));

  const onVisibilityChange = () => {
    if (stopped || document.visibilityState !== 'visible') return;
    const tracks = video.srcObject?.getVideoTracks?.() ?? [];
    if (tracks.length === 0 || tracks.every((track) => track.readyState === 'ended')) {
      reconnect(true);
    } else if (video.paused) {
      video.play().catch(() => {});
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    stopStream(video.srcObject);
    video.srcObject = null;
  };
}
