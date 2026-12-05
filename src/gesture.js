import { FilesetResolver, GestureRecognizer } from '../vendor/mediapipe/tasks-vision.js';

const MODEL_URL = '/models/gesture_recognizer.task';
const WASM_ROOT = '/vendor/mediapipe/wasm';

function createRecognizer(Recognizer, fileset, delegate) {
  return Recognizer.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: 'VIDEO',
    numHands: 2
  });
}

export async function createGestureRecognizer(deps = { FilesetResolver, GestureRecognizer }) {
  const fileset = await deps.FilesetResolver.forVisionTasks(WASM_ROOT);
  let recognizer;
  try {
    recognizer = await createRecognizer(deps.GestureRecognizer, fileset, 'GPU');
  } catch (error) {
    console.warn('GPU hand tracking failed, falling back to CPU:', error);
    recognizer = await createRecognizer(deps.GestureRecognizer, fileset, 'CPU');
  }

  let lastTimestamp = 0;

  return {
    /** Returns landmarks per hand and the top gesture name per hand ("None" if unknown). */
    detect(video, timestamp) {
      // MediaPipe rejects timestamps that don't strictly increase.
      lastTimestamp = Math.max(Math.floor(timestamp), lastTimestamp + 1);
      const result = recognizer.recognizeForVideo(video, lastTimestamp);
      return {
        hands: result.landmarks ?? [],
        gestures: (result.gestures ?? []).map((candidates) => candidates[0]?.categoryName ?? 'None')
      };
    },

    close() {
      recognizer.close();
    }
  };
}
