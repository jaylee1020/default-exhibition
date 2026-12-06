import assert from 'node:assert/strict';
import { test } from 'node:test';
import { syncTierFromRenderer } from '../src/device.js';
import { createGestureRecognizer } from '../src/gesture.js';

test('falls back from GPU delegate to CPU delegate on error', async () => {
  const delegates = [];
  const fakeInstance = {
    recognizeForVideo: () => ({ landmarks: [], gestures: [] }),
    close() {}
  };
  const deps = {
    FilesetResolver: { forVisionTasks: async () => ({ fileset: true }) },
    GestureRecognizer: {
      createFromOptions: async (_fileset, options) => {
        delegates.push(options.baseOptions.delegate);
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
