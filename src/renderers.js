// Particle renderers. WebGL draws every particle in one gl.POINTS call; Canvas 2D is the
// fallback when WebGL is unavailable. Both canvases are opaque (alpha: false) so the hidden
// camera video underneath never shows through.
//
// Shared interface:
//   resize({ width, height })            size the canvas in CSS px (backing store uses DPR ≤ 2)
//   draw(particles, radius, background, backdrop?)
//                                        positions in CSS px, background as [r, g, b] 0–255;
//                                        backdrop ({ canvas, version }) is painted under the
//                                        particles, re-uploaded only when `version` changes

import { syncTierFromRenderer } from './device.js';

const MAX_DEVICE_PIXEL_RATIO = 2;
const CONTEXT_OPTIONS = { alpha: false, desynchronized: true };
// Canvas 2D groups colors that differ only in the low 3 bits per channel (antialiased word-box
// edges) into one fill(), which cuts its fill() count several-fold.
// Bit 24 (poster.js TOP_LAYER) is part of the key so glyph particles sort, and draw, last.
const COLOR_BUCKET = 0x1f8f8f8;

export const VERTEX_SHADER = `
attribute vec2 position;
attribute vec3 color;
uniform vec2 viewport;
uniform mediump float pointSize;
varying vec3 vColor;

void main() {
  gl_Position = vec4(position.x / viewport.x * 2.0 - 1.0, 1.0 - position.y / viewport.y * 2.0, 0.0, 1.0);
  gl_PointSize = pointSize;
  vColor = color;
}`;

// Antialiased round points with premultiplied color. `pointSize` must be declared with the
// same precision in both shaders (mediump) or the program fails to link. Coverage ramps over
// the 1px edge in squared distance, which skips a per-fragment sqrt.
export const FRAGMENT_SHADER = `
precision mediump float;
uniform mediump float pointSize;
uniform float radius;
varying vec3 vColor;

void main() {
  vec2 p = (gl_PointCoord - 0.5) * pointSize;
  float outer = radius + 0.5;
  float coverage = clamp((outer * outer - dot(p, p)) / (2.0 * max(radius, 0.5)), 0.0, 1.0);
  if (coverage <= 0.0) discard;
  gl_FragColor = vec4(vColor * coverage, coverage);
}`;

// Full-screen textured quad for the backdrop canvas (premultiplied on upload).
export const BACKDROP_VERTEX_SHADER = `
attribute vec2 corner;
varying vec2 uv;

void main() {
  gl_Position = vec4(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0);
  uv = corner;
}`;

export const BACKDROP_FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D image;
varying vec2 uv;

void main() {
  gl_FragColor = texture2D(image, uv);
}`;

/** Sizes `canvas` for `size` in CSS px and returns the device pixel ratio used. */
function sizeCanvas(canvas, { width, height }) {
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  return dpr;
}

function createProgram(gl, vertexSource = VERTEX_SHADER, fragmentSource = FRAGMENT_SHADER) {
  const program = gl.createProgram();
  const shaders = [];
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragmentSource]
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    shaders.push(shader);
  }
  gl.linkProgram(program);
  for (const shader of shaders) gl.deleteShader(shader);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`WebGL program failed to link: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

function packColors(particles) {
  const colors = new Uint8Array(particles.length * 3);
  particles.forEach(({ color }, i) => {
    colors[i * 3] = (color >> 16) & 255; // drops poster.js TOP_LAYER
    colors[i * 3 + 1] = (color >> 8) & 255;
    colors[i * 3 + 2] = color & 255;
  });
  return colors;
}

function createWebGLRenderer(canvas) {
  const gl = canvas.getContext('webgl', {
    ...CONTEXT_OPTIONS,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance'
  });
  if (!gl) return null;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  syncTierFromRenderer(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || '' : '');

  let resources;
  let backdropResources = null; // created on the first backdrop draw
  let backdropFailed = false;
  let positions = new Float32Array(0);
  let colorsUploadedFor = null; // colors only change when the engine swaps the particle array
  let dpr = 1;

  function init() {
    const program = createProgram(gl);
    resources = {
      program,
      viewport: gl.getUniformLocation(program, 'viewport'),
      pointSize: gl.getUniformLocation(program, 'pointSize'),
      radius: gl.getUniformLocation(program, 'radius'),
      position: gl.getAttribLocation(program, 'position'),
      color: gl.getAttribLocation(program, 'color'),
      positionBuffer: gl.createBuffer(),
      colorBuffer: gl.createBuffer()
    };
    colorsUploadedFor = null;
    backdropResources = null;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  try {
    init();
  } catch (error) {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    throw error;
  }
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    resources = null;
    backdropResources = null;
    colorsUploadedFor = null;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try {
      init();
    } catch (error) {
      resources = null;
      console.error(error);
    }
  });

  function uploadPositions(particles) {
    if (positions.length < particles.length * 2) positions = new Float32Array(particles.length * 2 + 4096);
    for (let i = 0; i < particles.length; i++) {
      positions[i * 2] = particles[i].x;
      positions[i * 2 + 1] = particles[i].y;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, resources.positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions.subarray(0, particles.length * 2), gl.STREAM_DRAW);
    gl.enableVertexAttribArray(resources.position);
    gl.vertexAttribPointer(resources.position, 2, gl.FLOAT, false, 0, 0);
  }

  function bindColors(particles) {
    gl.bindBuffer(gl.ARRAY_BUFFER, resources.colorBuffer);
    if (particles !== colorsUploadedFor) {
      gl.bufferData(gl.ARRAY_BUFFER, packColors(particles), gl.STATIC_DRAW);
      colorsUploadedFor = particles;
    }
    gl.enableVertexAttribArray(resources.color);
    gl.vertexAttribPointer(resources.color, 3, gl.UNSIGNED_BYTE, true, 0, 0);
  }

  function drawBackdrop({ canvas: image, version }) {
    if (!backdropResources) {
      const program = createProgram(gl, BACKDROP_VERTEX_SHADER, BACKDROP_FRAGMENT_SHADER);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      for (const [name, value] of [
        [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
        [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]
      ]) {
        gl.texParameteri(gl.TEXTURE_2D, name, value);
      }
      backdropResources = { program, buffer, texture, corner: gl.getAttribLocation(program, 'corner'), version: -1 };
    }
    const r = backdropResources;
    gl.useProgram(r.program);
    gl.bindTexture(gl.TEXTURE_2D, r.texture);
    if (r.version !== version && image.width > 0 && image.height > 0) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      r.version = version;
    }
    if (r.version !== version) return; // nothing (current) uploaded: draw no stale or empty texture
    // The particle attributes stay enabled between frames; only the quad's own is needed here.
    gl.disableVertexAttribArray(resources.position);
    gl.disableVertexAttribArray(resources.color);
    gl.bindBuffer(gl.ARRAY_BUFFER, r.buffer);
    gl.enableVertexAttribArray(r.corner);
    gl.vertexAttribPointer(r.corner, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(r.corner);
  }

  return {
    type: 'webgl',

    resize(size) {
      dpr = sizeCanvas(canvas, size);
    },

    draw(particles, radius, background, backdrop = null) {
      if (!resources || gl.isContextLost() || canvas.width === 0 || canvas.height === 0) return false;

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(background[0] / 255, background[1] / 255, background[2] / 255, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (backdrop && !backdropFailed) {
        try {
          drawBackdrop(backdrop);
        } catch (error) {
          // The backdrop is decoration: without it the poster still runs.
          backdropFailed = true;
          console.warn('Backdrop unavailable:', error);
        }
      }
      if (particles.length === 0) return Boolean(backdrop);

      const radiusPx = radius * dpr;
      gl.useProgram(resources.program);
      gl.uniform2f(resources.viewport, canvas.width / dpr, canvas.height / dpr);
      gl.uniform1f(resources.radius, radiusPx);
      gl.uniform1f(resources.pointSize, Math.ceil(radiusPx * 2 + 1));
      uploadPositions(particles);
      bindColors(particles);
      gl.drawArrays(gl.POINTS, 0, particles.length);
      return true;
    }
  };
}

function createCanvas2DRenderer(canvas) {
  syncTierFromRenderer('Software');
  const ctx = canvas.getContext('2d', CONTEXT_OPTIONS);
  let size = { width: 0, height: 0 };
  let sortedFor = null;
  let byColor = []; // same particles sorted by color bucket, so each bucket is a single fill()
  const cssColors = new Map(); // antialiased edges yield many distinct colors; build each once

  const toCss = (color) => {
    let css = cssColors.get(color);
    if (!css) {
      css = `#${(color & 0xffffff).toString(16).padStart(6, '0')}`;
      cssColors.set(color, css);
    }
    return css;
  };

  return {
    type: 'canvas2d',

    resize(nextSize) {
      size = nextSize;
      const dpr = sizeCanvas(canvas, size);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    },

    draw(particles, radius, background, backdrop = null) {
      if (size.width === 0 || size.height === 0) return false;
      ctx.fillStyle = `rgb(${background.map(Math.round).join(',')})`;
      ctx.fillRect(0, 0, size.width, size.height);
      if (backdrop && backdrop.canvas.width > 0 && backdrop.canvas.height > 0) ctx.drawImage(backdrop.canvas, 0, 0, size.width, size.height);

      if (particles !== sortedFor) {
        byColor = particles.slice().sort((a, b) => (a.color & COLOR_BUCKET) - (b.color & COLOR_BUCKET));
        sortedFor = particles;
        cssColors.clear(); // keep only the current poster's colors, or it grows forever
      }

      for (let i = 0; i < byColor.length; ) {
        const bucket = byColor[i].color & COLOR_BUCKET;
        ctx.fillStyle = toCss(byColor[i].color);
        ctx.beginPath();
        // Squares: at these 1–3px sizes they look the same as arcs and fill much faster.
        for (; i < byColor.length && (byColor[i].color & COLOR_BUCKET) === bucket; i++) {
          const { x, y } = byColor[i];
          ctx.rect(x - radius, y - radius, radius * 2, radius * 2);
        }
        ctx.fill();
      }
      return true;
    }
  };
}

/**
 * Returns a WebGL renderer when possible, otherwise a Canvas 2D one. If WebGL setup fails
 * after a context was created, `canvas` is replaced in the DOM by a fresh copy, because a
 * canvas that handed out a WebGL context can't provide a 2D one.
 */
export function createRenderer(canvas) {
  try {
    const renderer = createWebGLRenderer(canvas);
    if (renderer) return renderer;
  } catch (error) {
    console.warn('WebGL renderer unavailable, falling back to Canvas 2D:', error);
    const fresh = canvas.cloneNode();
    canvas.replaceWith(fresh);
    return createCanvas2DRenderer(fresh);
  }
  return createCanvas2DRenderer(canvas);
}
