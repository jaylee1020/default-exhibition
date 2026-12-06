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

function fakeWebGL({ linkStatus = true } = {}) {
  let lost = false;
  let activeProgram = null;
  const stats = {
    drawArrays: 0,
    staticUploads: 0,
    streamUploads: 0,
    loseContextCalls: 0,
    createProgramCalls: 0,
    boundUniforms: new Set(),
    lookedUpUniforms: new Set()
  };
  const assertLocation = (loc) => {
    assert.ok(loc && loc.program === activeProgram, `stale or invalid WebGLUniformLocation: ${JSON.stringify(loc)}`);
    stats.boundUniforms.add(loc.name);
  };
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    LINK_STATUS: 0x8b82,
    BLEND: 0x0be2,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    ARRAY_BUFFER: 0x8892,
    STREAM_DRAW: 0x88e0,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    UNSIGNED_BYTE: 0x1401,
    COLOR_BUFFER_BIT: 0x4000,
    POINTS: 0,
    stats,
    setLost(value) {
      lost = value;
    },
    isContextLost: () => lost,
    createProgram: () => ({ id: ++stats.createProgramCalls }),
    createShader: () => ({}),
    shaderSource() {},
    compileShader() {},
    attachShader() {},
    linkProgram() {},
    deleteShader() {},
    getProgramParameter: (_, pname) => (pname === 0x8b82 ? linkStatus : null),
    getProgramInfoLog: () => (linkStatus ? '' : 'precision mismatch'),
    getUniformLocation: (program, name) => {
      stats.lookedUpUniforms.add(name);
      return { program, name };
    },
    getAttribLocation: (_, name) => (name === 'position' ? 0 : 1),
    createBuffer: () => ({}),
    enable() {},
    blendFunc() {},
    bindBuffer() {},
    bufferData(_, __, usage) {
      if (usage === gl.STATIC_DRAW) stats.staticUploads++;
      if (usage === gl.STREAM_DRAW) stats.streamUploads++;
    },
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    viewport() {},
    clearColor() {},
    clear() {},
    useProgram(program) {
      activeProgram = program;
    },
    uniform2f(loc) {
      assertLocation(loc);
    },
    uniform1f(loc) {
      assertLocation(loc);
    },
    drawArrays() {
      stats.drawArrays++;
    },
    getExtension(name) {
      if (name === 'WEBGL_lose_context') return { loseContext: () => stats.loseContextCalls++ };
      return null;
    }
  };
  return gl;
}

test('WebGL link failure clones and replaces the canvas, then falls back to Canvas 2D', () => {
  const listeners = new Map();
  let replacedWith = null;
  const fresh = fakeCanvas({ webgl: null });
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    getContext(type) {
      return type === 'webgl' ? fakeWebGL({ linkStatus: false }) : null;
    },
    cloneNode: () => fresh,
    replaceWith(node) {
      replacedWith = node;
    }
  };

  const originalWarn = console.warn;
  console.warn = () => {};
  let renderer;
  try {
    renderer = createRenderer(canvas);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(replacedWith, fresh, 'failed WebGL canvas must be replaced with a fresh clone');
  assert.deepEqual(
    fresh.requests.map(({ type }) => type),
    ['2d']
  );
  renderer.resize({ width: 100, height: 100 });
  renderer.draw([{ x: 1, y: 1, color: 0xffffff }], 1, [0, 0, 0]);
});

test('WebGL uploads colors once per particle array and recovers cleanly from context loss', () => {
  const gl = fakeWebGL();
  const listeners = new Map();
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    getContext: (type) => (type === 'webgl' ? gl : null)
  };

  const renderer = createRenderer(canvas);
  renderer.resize({ width: 200, height: 100 });
  const batchA = [
    { x: 10, y: 20, color: 0xff0000 },
    { x: 30, y: 40, color: 0x00ff00 }
  ];
  renderer.draw(batchA, 1, [0, 0, 0]);
  renderer.draw(batchA, 1, [0, 0, 0]);
  assert.equal(gl.stats.drawArrays, 2);
  assert.equal(gl.stats.staticUploads, 1, 'same particle array should not re-upload color buffer');

  const batchB = [{ x: 5, y: 5, color: 0x0000ff }];
  renderer.draw(batchB, 1, [0, 0, 0]);
  assert.equal(gl.stats.staticUploads, 2, 'new particle array must re-upload color buffer');

  let prevented = false;
  gl.setLost(true);
  listeners.get('webglcontextlost')({ preventDefault: () => (prevented = true) });
  assert.equal(prevented, true, 'webglcontextlost must call preventDefault()');
  renderer.draw(batchB, 1, [0, 0, 0]);
  assert.equal(gl.stats.drawArrays, 3, 'draws must be skipped while context is lost');

  gl.setLost(false);
  gl.stats.lookedUpUniforms.clear();
  gl.stats.boundUniforms.clear();
  listeners.get('webglcontextrestored')();
  renderer.draw(batchB, 1, [0, 0, 0]);
  assert.equal(gl.stats.createProgramCalls, 2);
  assert.equal(gl.stats.drawArrays, 4, 'drawing must resume after context restore');
  assert.equal(gl.stats.staticUploads, 3, 'colors must re-upload after context restore');

  // Every declared shader uniform must be re-fetched on the restored program and bound on draw.
  const declared = new Set([
    ...uniformPrecisions(VERTEX_SHADER, 'vertex').keys(),
    ...uniformPrecisions(FRAGMENT_SHADER, 'fragment').keys()
  ]);
  assert.deepEqual(gl.stats.lookedUpUniforms, declared);
  assert.deepEqual(gl.stats.boundUniforms, declared);
});

test('Canvas 2D batches particles into one fill() per distinct color', () => {
  let fillCalls = 0;
  const seenStyles = [];
  const ctx2d = {
    setTransform() {},
    fillRect() {},
    beginPath() {},
    moveTo() {},
    arc() {},
    fill() {
      fillCalls++;
      seenStyles.push(this.fillStyle);
    }
  };
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    addEventListener() {},
    getContext: (type) => (type === '2d' ? ctx2d : null)
  };
  const renderer = createRenderer(canvas);
  renderer.resize({ width: 100, height: 100 });
  const particles = [
    { x: 1, y: 1, color: 0xff0000 },
    { x: 2, y: 2, color: 0x00ff00 },
    { x: 3, y: 3, color: 0xff0000 },
    { x: 4, y: 4, color: 0x00ff00 }
  ];
  renderer.draw(particles, 1, [0, 0, 0]);
  assert.equal(fillCalls, 2);
  assert.deepEqual(seenStyles.sort(), ['#00ff00', '#ff0000']);
});
