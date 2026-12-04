import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRenderer, FRAGMENT_SHADER, VERTEX_SHADER } from '../src/renderers.js';

globalThis.window ??= { devicePixelRatio: 2 };

const FLOAT_TYPES = /^(float|vec[234]|mat[234])$/;

/** Effective precision of every uniform in a GLSL ES 1.0 shader. */
function uniformPrecisions(source, stage) {
  const defaultFloat = source.match(/precision\s+(lowp|mediump|highp)\s+float\s*;/)?.[1] ?? (stage === 'vertex' ? 'highp' : null);
  const uniforms = new Map();
  for (const [, precision, type, names] of source.matchAll(/uniform\s+(?:(lowp|mediump|highp)\s+)?(\w+)\s+([\w\s,[\]]+);/g)) {
    for (const name of names.split(',').map((n) => n.trim().replace(/\[.*$/, ''))) {
      uniforms.set(name, precision ?? (FLOAT_TYPES.test(type) ? defaultFloat : 'int-default'));
    }
  }
  return uniforms;
}

test('uniforms shared by both shaders have the same precision (otherwise the program fails to link)', () => {
  const vertex = uniformPrecisions(VERTEX_SHADER, 'vertex');
  const fragment = uniformPrecisions(FRAGMENT_SHADER, 'fragment');
  for (const [name, precision] of vertex) {
    if (fragment.has(name)) {
      assert.equal(fragment.get(name), precision, `uniform "${name}": vertex ${precision}, fragment ${fragment.get(name)}`);
    }
  }
});

test('fragment shader declares a default float precision', () => {
  assert.match(FRAGMENT_SHADER, /precision\s+(lowp|mediump|highp)\s+float\s*;/);
});

function fakeCanvas({ webgl }) {
  const requests = [];
  const ctx2d = new Proxy({}, { get: (target, key) => target[key] ?? (() => {}), set: (target, key, value) => ((target[key] = value), true) });
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    requests,
    addEventListener() {},
    getContext(type, options) {
      requests.push({ type, options });
      return type === '2d' ? ctx2d : webgl;
    }
  };
  return canvas;
}

test('every canvas context is opaque, so the hidden camera video never shows through', () => {
  const canvas = fakeCanvas({ webgl: null });
  const renderer = createRenderer(canvas);
  renderer.resize({ width: 300, height: 200 });
  renderer.draw([{ x: 10, y: 10, color: 0xff0000 }], 1, [0, 0, 0]);

  assert.deepEqual(
    canvas.requests.map(({ type }) => type),
    ['webgl', '2d']
  );
  for (const { type, options } of canvas.requests) {
    assert.equal(options?.alpha, false, `${type} context must be requested with alpha: false`);
  }
});

test('the backing store is capped at 2x device pixels', () => {
  window.devicePixelRatio = 3;
  const canvas = fakeCanvas({ webgl: null });
  createRenderer(canvas).resize({ width: 300, height: 200 });
  assert.equal(canvas.width, 600);
  assert.equal(canvas.height, 400);
  assert.equal(canvas.style.width, '300px');
});
