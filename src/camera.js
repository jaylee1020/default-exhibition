const RECONNECT_DELAY = 3000; // ms
const METADATA_TIMEOUT = 10000; // ms

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/**
 * Opens the front camera into `video` and returns the stream. The feed is only used for hand
 * tracking, whose palm detector works on a 192px input, so 720p is plenty.
 */
async function openCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('Camera API is not available in this browser.', 'NotSupportedError');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: 'user',
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 }
    }
  });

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
 * is reopened every few seconds, and a video the browser paused while the page was hidden
 * (iOS does this) is resumed. Rejects only if the first start fails.
 */
export async function startCamera(video) {
  let reconnecting = false;

  const reconnectWhenEnded = (stream) => {
    const [track] = stream.getVideoTracks();
    if (!track || track.readyState === 'ended') {
      reconnect();
      return;
    }
    track.addEventListener('ended', reconnect, { once: true });
  };

  async function reconnect() {
    if (reconnecting) return;
    reconnecting = true;
    console.warn('Camera disconnected; reconnecting…');
    try {
      for (;;) {
        await sleep(RECONNECT_DELAY);
        try {
          const stream = await openCamera(video);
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

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    const tracks = video.srcObject?.getVideoTracks?.() ?? [];
    if (tracks.length === 0 || tracks.every((track) => track.readyState === 'ended')) {
      reconnect();
    } else if (video.paused) {
      video.play().catch(() => {});
    }
  });
}
