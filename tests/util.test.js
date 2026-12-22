import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { viewportSize } from '../src/util.js';

const previousWindow = globalThis.window;
afterEach(() => {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
});

test('viewportSize follows the URL bar but not pinch zoom', () => {
  globalThis.window = { innerWidth: 390, innerHeight: 844, visualViewport: { height: 744, scale: 1 } };
  assert.deepEqual(viewportSize(), { width: 390, height: 744 });
  window.visualViewport = { height: 372, scale: 2 };
  assert.deepEqual(viewportSize(), { width: 390, height: 744 });
  window.visualViewport = undefined;
  assert.deepEqual(viewportSize(), { width: 390, height: 844 });
});
