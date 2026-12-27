import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { syncTierFromRenderer } from '../src/device.js';
import { packModel, zipEntries } from '../scripts/pack-model.mjs';
import { createGestureRecognizer, loadModel } from '../src/gesture.js';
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

const packed = readFileSync(new URL('../models/hand-gestures-int8.bin', import.meta.url));

// Its accuracy was measured with these exact weights. A decoder that is only slightly off would still find hands, just worse.
test('the hand model unpacks to the file that was compared with the original', () => {
  assert.equal(createHash('sha256').update(unpackModel(packed)).digest('hex'), '416c04f68abb5d77a21bb4b2884a824f64cabf66705bb30008aa1ee7ed0e4ee7');
});

test('scripts/pack-model.mjs makes the shipped model from the original', () => {
  const original = readFileSync(new URL('../models/gesture_recognizer.task', import.meta.url));
  assert.ok(packModel(original).equals(packed));
});

test('the unpacked model has the right checksums, also in the archives inside it', () => {
  let checked = 0;
  const check = (zip) => {
    for (const { name, start, end, checksums } of zipEntries(zip)) {
      const data = zip.subarray(start, end);
      for (const at of checksums) assert.equal(new DataView(zip.buffer, zip.byteOffset).getUint32(at, true), crc32(data), name);
      checked++;
      if (name.endsWith('.task')) check(data);
    }
  };
  check(unpackModel(packed));
  assert.equal(checked, 6);
});

test('a hand model of the wrong length is rejected, wherever it was cut', () => {
  const headerEnd = 4 + packed.readUInt32LE(0);
  const cuts = { empty: 0, 'in the header length': 3, 'in the header': 100, 'after the header': headerEnd, 'in the scales': headerEnd + 50, 'in the weights': 2_000_000, 'in the rest': packed.length - 1 };
  for (const [where, length] of Object.entries(cuts)) assert.throws(() => unpackModel(packed.subarray(0, length)), Error, where);
  assert.throws(() => unpackModel(Buffer.concat([packed, Buffer.alloc(1)])), /instead of/, 'too long');
  assert.throws(() => unpackModel(Buffer.alloc(packed.length)), Error, 'only zeros');
  assert.throws(() => unpackModel(Buffer.from('<!doctype html><title>Home</title>')), Error, 'a web page');

  const withHeader = (header) => {
    const text = Buffer.from(JSON.stringify(header));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(text.length);
    return Buffer.concat([length, text, Buffer.alloc(8)]);
  };
  for (const tensors of [[], [[0, 0, 4, 0, 0]], [[0, 4, 0, 0, 0]], [[4, 1, 4, 0, 0]]]) {
    assert.throws(() => unpackModel(withHeader({ size: 8, tensors })), /broken header/, JSON.stringify(tensors));
  }
});

test('a broken download fails to load, and the next try goes past the cache', async (t) => {
  const answers = [packed.subarray(0, 3_000_000), packed, packed];
  const caches = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    caches.push(options?.cache);
    return new Response(answers.shift());
  });
  await assert.rejects(loadModel(), /instead of/);
  assert.equal((await loadModel()).length, 8373440);
  await loadModel();
  assert.deepEqual(caches, [undefined, 'reload', undefined]);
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
