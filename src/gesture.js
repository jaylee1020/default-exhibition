import { isSoftwareGpu } from './device.js';
import { importRetrying } from './load.js';

const MODEL_URL = '/models/hand-gestures-int8.bin';
const WASM_ROOT = '/vendor/mediapipe/wasm';

/** The WebGL context on `canvas`, normally the one MediaPipe made. */
const contextOf = (canvas) => canvas?.getContext('webgl2') ?? canvas?.getContext('webgl') ?? null;

/**
 * Browsers keep only ~16 WebGL contexts and drop another one (possibly the poster's) beyond that.
 * MediaPipe leaves its context to the garbage collector, so give it back explicitly.
 */
const releaseContext = (canvas) => contextOf(canvas)?.getExtension('WEBGL_lose_context')?.loseContext();

let offscreenWebGL = null; // whether OffscreenCanvas can do WebGL (Safari 16's can't)

/** The kind of canvas MediaPipe would make itself, but one whose context we can reach. */
function createCanvas() {
  if (offscreenWebGL === null) {
    const probe = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1);
    offscreenWebGL = Boolean(contextOf(probe));
    releaseContext(probe);
  }
  return offscreenWebGL ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
}

/** Not a static import: if it failed to load, this module could never be imported again. */
async function loadMediaPipe() {
  const { FilesetResolver, GestureRecognizer } = await importRetrying('../vendor/mediapipe/tasks-vision.js');
  return { FilesetResolver, GestureRecognizer, createCanvas, loadModel };
}

let modelFailed = false;

/** The model is cached for a year, so after a failure ask the server again instead of reading the same broken copy. */
export async function loadModel() {
  try {
    const [response, { unpackModel }] = await Promise.all([
      fetch(MODEL_URL, modelFailed ? { cache: 'reload' } : undefined),
      importRetrying('./unpack-model.js')
    ]);
    if (!response.ok) throw new Error(`Hand model failed to load: ${response.status}`);
    const model = unpackModel(await response.arrayBuffer());
    modelFailed = false;
    return model;
  } catch (error) {
    modelFailed = true;
    throw error;
  }
}

async function createRecognizer(deps, fileset, model, delegate) {
  const canvas = deps.createCanvas?.();
  try {
    const recognizer = await deps.GestureRecognizer.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: model, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      canvas
    });
    return { recognizer, canvas };
  } catch (error) {
    releaseContext(canvas);
    throw error;
  }
}

export async function createGestureRecognizer(deps) {
  deps ??= await loadMediaPipe();
  const [fileset, model] = await Promise.all([deps.FilesetResolver.forVisionTasks(WASM_ROOT), deps.loadModel?.()]);
  let created;
  try {
    // On software WebGL (SwiftShader, llvmpipe) the GPU delegate compiles its shaders on the CPU
    // for seconds before the first detection; the CPU (XNNPACK) delegate is faster there.
    created = await createRecognizer(deps, fileset, model, isSoftwareGpu ? 'CPU' : 'GPU');
  } catch (error) {
    if (isSoftwareGpu) throw error;
    console.warn('GPU hand tracking failed, falling back to CPU:', error);
    created = await createRecognizer(deps, fileset, model, 'CPU');
  }

  const { recognizer, canvas } = created;
  const gl = contextOf(canvas);
  let lastTimestamp = 0;

  return {
    /** Returns landmarks per hand and the top gesture name per hand ("None" if unknown). */
    detect(video, timestamp) {
      // Without its context MediaPipe reports no error, only never finds a hand again.
      if (gl?.isContextLost()) throw new Error('Hand tracking lost its WebGL context.');
      // MediaPipe rejects timestamps that don't strictly increase.
      lastTimestamp = Math.max(Math.floor(timestamp), lastTimestamp + 1);
      const result = recognizer.recognizeForVideo(video, lastTimestamp);
      return {
        hands: result.landmarks ?? [],
        gestures: (result.gestures ?? []).map((candidates) => candidates[0]?.categoryName ?? 'None')
      };
    },

    close() {
      try {
        recognizer.close();
      } finally {
        releaseContext(canvas);
      }
    }
  };
}
