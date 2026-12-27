import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { syncTierFromRenderer } from '../src/device.js';
import { createGestureRecognizer } from '../src/gesture.js';
import { unpackModel } from '../src/unpack-model.js';

test('falls back from GPU delegate to CPU delegate on error', async () => {
  const delegates = [];
  const models = [];
  const fakeInstance = {
    recognizeForVideo: () => ({ landmarks: [], gestures: [] }),
    close() {}
  };
  const deps = {
    FilesetResolver: { forVisionTasks: async () => ({ fileset: true }) },
    loadModel: async () => 'model',
    GestureRecognizer: {
      createFromOptions: async (_fileset, options) => {
        delegates.push(options.baseOptions.delegate);
        models.push(options.baseOptions.modelAssetBuffer);
        if (options.baseOptions.delegate === 'GPU') throw new Error('no webgl delegate');
        return fakeInstance;
      }
    }
  };

  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    await createGestureRecognizer(deps);
  } finally {
    console.warn = originalWarn;
  }

  assert.deepEqual(delegates, ['GPU', 'CPU']);
  assert.deepEqual(models, ['model', 'model']);
});

// Its accuracy was measured on this exact file. A decoder that is only slightly off would still find hands, just worse.
test('the hand model unpacks to the file that was compared with the original', () => {
  const packed = readFileSync(new URL('../models/hand-gestures-int8.bin', import.meta.url));
  assert.equal(createHash('sha256').update(unpackModel(packed)).digest('hex'), 'b99a513ce5a485cf7acd6ecf9d88a714a55fb6d44f4ab7ffb8e5ed7603451f5c');
});

test('software WebGL goes straight to the CPU delegate', async () => {
  const delegates = [];
  const deps = {
    FilesetResolver: { forVisionTasks: async () => ({}) },
    GestureRecognizer: {
      createFromOptions: async (_fileset, options) => {
        delegates.push(options.baseOptions.delegate);
        return { recognizeForVideo: () => ({}), close() {} };
      }
    }
  };
  syncTierFromRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)), SwiftShader driver)');
  try {
    await createGestureRecognizer(deps);
  } finally {
    syncTierFromRenderer('');
  }
  assert.deepEqual(delegates, ['CPU']);
});

test('detect() enforces strictly increasing integer timestamps and defaults missing fields', async () => {
  const timestamps = [];
  let closed = false;
  const responses = [
    { landmarks: [[{ x: 0.5, y: 0.5 }]], gestures: [[{ categoryName: 'Victory' }]] },
    { landmarks: undefined, gestures: [[]] },
    {}
  ];
  const deps = {
    FilesetResolver: { forVisionTasks: async () => ({}) },
    GestureRecognizer: {
      createFromOptions: async () => ({
        recognizeForVideo: (_video, ts) => {
          timestamps.push(ts);
          return responses.shift();
        },
        close: () => {
          closed = true;
        }
      })
    }
  };

  const recognizer = await createGestureRecognizer(deps);
  const first = recognizer.detect({}, 100.9);
  const second = recognizer.detect({}, 100.9); // duplicate timestamp
  const third = recognizer.detect({}, 50); // backwards timestamp

  assert.deepEqual(timestamps, [100, 101, 102]);
  assert.deepEqual(first, { hands: [[{ x: 0.5, y: 0.5 }]], gestures: ['Victory'] });
  assert.deepEqual(second, { hands: [], gestures: ['None'] });
  assert.deepEqual(third, { hands: [], gestures: [] });

  recognizer.close();
  assert.equal(closed, true);
});

test('a lost WebGL context is an error, and every recognizer gives its context back', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const contexts = [];
  const createCanvas = () => {
    const gl = { lost: false, isContextLost: () => gl.lost, getExtension: () => ({ loseContext: () => (gl.lost = true) }) };
    contexts.push(gl);
    return { getContext: (type) => (type === 'webgl2' ? gl : null) };
  };
  const deps = {
    createCanvas,
    FilesetResolver: { forVisionTasks: async () => ({}) },
    GestureRecognizer: {
      createFromOptions: async (_fileset, { baseOptions, canvas }) => {
        assert.ok(canvas);
        if (baseOptions.delegate === 'GPU') throw new Error('no webgl delegate');
        return {
          recognizeForVideo: () => ({}),
          close() {
            throw new Error('already gone');
          }
        };
      }
    }
  };
  const recognizer = await createGestureRecognizer(deps);
  assert.deepEqual(contexts.map((gl) => gl.lost), [true, false], 'the failed GPU attempt kept its context');
  recognizer.detect({}, 1);

  contexts[1].lost = true;
  assert.throws(() => recognizer.detect({}, 2), /lost its WebGL context/);

  contexts[1].lost = false;
  assert.throws(() => recognizer.close());
  assert.equal(contexts[1].lost, true);
});
