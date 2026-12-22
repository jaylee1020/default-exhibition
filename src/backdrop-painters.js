// Paints the Hangul backdrop (backdrop.js) under the particles. WebGL composites the glyph
// grid, the particle mask and the camera in one full-screen quad, so its cost doesn't grow with
// the number of glyphs; Canvas 2D, the fallback, stamps one tile per grid cell.

import { cameraCover, CELL, drawCamera, TILE } from './backdrop.js';

const CAMERA_ALPHA = 0.24;

// `pos` is in device px from the top left. Full-screen coordinates need highp: mediump can be
// 16 bits, which is too coarse to address single pixels.
export const BACKDROP_VERTEX_SHADER = `
attribute vec2 corner;
uniform highp vec2 canvasSize;
varying highp vec2 pos;

void main() {
  gl_Position = vec4(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0);
  pos = corner * canvasSize;
}`;

// `cells` holds one texel per glyph: tile column, tile row, alpha. At whole-number cell sizes the
// tiles are pre-scaled to device pixels, so each fragment reads exactly one tile texel.
export const BACKDROP_FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D cells;
uniform sampler2D tiles;
uniform sampler2D mask;
uniform sampler2D camera;
uniform vec2 grid;
uniform vec2 sheet;
uniform float cellSize;
uniform float tileSize;
uniform vec4 cover;
uniform float cameraAlpha;
varying highp vec2 pos;

void main() {
  vec2 at = pos / cellSize;
  vec2 cell = floor(at);
  vec4 data = texture2D(cells, (cell + 0.5) / grid);
  vec2 tile = floor(data.rg * 255.0 + 0.5);
  vec2 inside = clamp((at - cell) * tileSize, 0.5, tileSize - 0.5);
  vec4 type = texture2D(tiles, (tile * tileSize + inside) / (sheet * tileSize)) * data.b;
  type *= 1.0 - texture2D(mask, at / grid).a;
  vec2 uv = (pos - cover.xy) / cover.zw;
  vec4 feed = vec4(texture2D(camera, vec2(1.0 - uv.x, uv.y)).rgb, 1.0) * cameraAlpha;
  gl_FragColor = type + feed * (1.0 - type.a);
}`;

const SAMPLERS = ['cells', 'tiles', 'mask', 'camera']; // index = texture unit

/** Returns `paint(backdrop, dpr)` for the current WebGL context; make a new one after a loss. */
export function createWebGLBackdropPainter(gl, createProgram) {
  const program = createProgram(gl, BACKDROP_VERTEX_SHADER, BACKDROP_FRAGMENT_SHADER);
  const uniform = (name) => gl.getUniformLocation(program, name);
  const at = Object.fromEntries(
    ['canvasSize', 'grid', 'sheet', 'cellSize', 'tileSize', 'cover', 'cameraAlpha'].map((name) => [name, uniform(name)])
  );
  const corner = gl.getAttribLocation(program, 'corner');
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

  gl.useProgram(program);
  const textures = SAMPLERS.map((name, unit) => {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    const filter = name === 'cells' ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // A placeholder keeps the texture complete until the first upload (the camera's may never come).
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.uniform1i(uniform(name), unit);
    return texture;
  });

  const scaled = document.createElement('canvas'); // the tile sheet at device resolution
  let version = -1;
  let tilesVersion = -1;
  let tilesDpr = 0;
  let hasCamera = false;

  const select = (name) => {
    const unit = SAMPLERS.indexOf(name);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
  };

  function uploadTiles({ tiles }, dpr) {
    // Scale once: at fractional cell sizes (browser zoom) the shader samples the original tiles.
    const tileSize = Number.isInteger(CELL * dpr) ? CELL * dpr : TILE;
    const columns = tiles.width / TILE;
    const rows = tiles.height / TILE;
    scaled.width = columns * tileSize;
    scaled.height = rows * tileSize;
    const ctx = scaled.getContext('2d');
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        // One tile at a time, so neighbours don't bleed into each other.
        ctx.drawImage(tiles, column * TILE, row * TILE, TILE, TILE, column * tileSize, row * tileSize, tileSize, tileSize);
      }
    }
    select('tiles');
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scaled);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.uniform2f(at.sheet, columns, rows);
    gl.uniform1f(at.tileSize, tileSize);
  }

  function uploadFrame({ cols, rows, cells, mask, camera }) {
    select('cells');
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, cells);
    select('mask');
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
    hasCamera = Boolean(camera);
    if (camera) {
      select('camera');
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, camera);
    }
  }

  return function paint(backdrop, dpr) {
    const { cols, rows, size, tiles, camera } = backdrop;
    if (!cols || !rows || !tiles) return false;
    gl.useProgram(program);
    if (tilesVersion !== backdrop.tilesVersion || tilesDpr !== dpr) {
      uploadTiles(backdrop, dpr);
      tilesVersion = backdrop.tilesVersion;
      tilesDpr = dpr;
    }
    if (version !== backdrop.version) {
      uploadFrame(backdrop);
      version = backdrop.version;
    }
    SAMPLERS.forEach(select);
    gl.uniform2f(at.canvasSize, gl.canvas.width, gl.canvas.height);
    gl.uniform2f(at.grid, cols, rows);
    gl.uniform1f(at.cellSize, CELL * dpr);
    gl.uniform1f(at.cameraAlpha, hasCamera ? CAMERA_ALPHA : 0);
    const cover = camera ? cameraCover(camera, size.width, size.height) : { x: 0, y: 0, w: 1, h: 1 };
    gl.uniform4f(at.cover, cover.x * dpr, cover.y * dpr, cover.w * dpr, cover.h * dpr);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(corner);
    return true;
  };
}

/** Returns `paint(ctx, backdrop, dpr)`, which keeps the composited layer between redraws. */
export function createCanvas2DBackdropPainter() {
  let layer = null;
  let maskLayer = null;
  let version = -1;

  function redraw({ cols, rows, size, cells, tiles, mask, camera }, dpr) {
    layer ??= document.createElement('canvas').getContext('2d');
    maskLayer ??= document.createElement('canvas').getContext('2d');
    layer.canvas.width = Math.round(size.width * dpr); // also clears the layer
    layer.canvas.height = Math.round(size.height * dpr);
    layer.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (let i = 0; i < cols * rows; i++) {
      const x = (i % cols) * CELL;
      const y = Math.floor(i / cols) * CELL;
      layer.globalAlpha = cells[i * 4 + 2] / 255;
      layer.drawImage(tiles, cells[i * 4] * TILE, cells[i * 4 + 1] * TILE, TILE, TILE, x, y, CELL, CELL);
    }
    layer.globalAlpha = 1;
    maskLayer.canvas.width = mask.width;
    maskLayer.canvas.height = mask.height;
    maskLayer.putImageData(mask, 0, 0);
    layer.globalCompositeOperation = 'destination-out';
    layer.drawImage(maskLayer.canvas, 0, 0, cols * CELL, rows * CELL);
    // The feed goes under the type last, so the particle mask only affects the type.
    if (camera) {
      layer.globalCompositeOperation = 'destination-over';
      layer.globalAlpha = CAMERA_ALPHA;
      drawCamera(layer, camera, size.width, size.height);
      layer.globalAlpha = 1;
    }
    layer.globalCompositeOperation = 'source-over';
  }

  return function paint(ctx, backdrop, dpr) {
    const { cols, rows, size, tiles } = backdrop;
    if (!cols || !rows || !tiles) return;
    if (version !== backdrop.version) {
      redraw(backdrop, dpr);
      version = backdrop.version;
    }
    ctx.drawImage(layer.canvas, 0, 0, size.width, size.height);
  };
}
