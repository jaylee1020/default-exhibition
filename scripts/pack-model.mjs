#!/usr/bin/env node
// Makes the small hand model the site sends, models/hand-gestures-int8.bin, from Google's gesture_recognizer.task.
// src/unpack-model.js describes the format and undoes it in the browser.
//
//   node scripts/pack-model.mjs [original.task] [packed.bin]     # then node scripts/compress.mjs
//
// The original is https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task
// (SHA-256 97952348cf6a6a4915c2ea1496b4b37ebabc50cbbf80571435643c455f2b0482).

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { unpackModel } from '../src/unpack-model.js';

const DEPTHWISE_CONV = 4;
const PRELU = 54;
const FLOAT32 = 0;
const FLOAT16 = 1;

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The files in an uncompressed zip: where their data and their two checksums are. */
export function zipEntries(zip) {
  const v = view(zip);
  let end = zip.length - 22;
  while (v.getUint32(end, true) !== 0x06054b50) end--;
  const entries = [];
  for (let i = 0, at = v.getUint32(end + 16, true); i < v.getUint16(end + 10, true); i++) {
    const nameLength = v.getUint16(at + 28, true);
    const local = v.getUint32(at + 42, true);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    if (v.getUint16(at + 10, true) !== 0) throw new Error('compressed zip entry');
    entries.push({
      name: new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength)),
      start, end: start + v.getUint32(at + 24, true), checksums: [local + 14, at + 16]
    });
    at += 46 + nameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return entries;
}

/** Writes the checksums that belong to the data. The .task holds two more .task files, so the inner ones come first. */
function fixChecksums(zip) {
  for (const { name, start, end, checksums } of zipEntries(zip)) {
    const data = zip.subarray(start, end);
    if (name.endsWith('.task')) fixChecksums(data);
    for (const at of checksums) view(zip).setUint32(at, crc32(data), true);
  }
}

/** Every TFLite network in the .task, with its place in the file. */
function* networks(zip, offset = 0) {
  for (const { name, start, end } of zipEntries(zip)) {
    const data = zip.subarray(start, end);
    if (name.endsWith('.task')) yield* networks(data, offset + start);
    else yield { offset: offset + start, data };
  }
}

/** The few parts of TFLite's FlatBuffers schema that lead to the weights. */
function readNetwork(data) {
  const v = view(data);
  const ref = (at) => at + v.getUint32(at, true);
  const field = (table, id) => {
    const layout = table - v.getInt32(table, true);
    const at = 4 + 2 * id < v.getUint16(layout, true) ? v.getUint16(layout + 4 + 2 * id, true) : 0;
    return at && table + at;
  };
  const list = (table, id, item) => {
    const at = field(table, id);
    if (!at) return [];
    return Array.from({ length: v.getUint32(ref(at), true) }, (_, i) => item(ref(at) + 4 + 4 * i));
  };
  const int = (at) => v.getInt32(at, true);
  const model = ref(0);
  const [graph] = list(model, 2, ref);
  const codes = list(model, 1, ref).map((t) => Math.max(field(t, 0) && v.getInt8(field(t, 0)), field(t, 3) && int(field(t, 3))));
  const buffers = list(model, 4, ref).map((t) => field(t, 0) && { start: ref(field(t, 0)) + 4, size: v.getUint32(ref(field(t, 0)), true) });
  return {
    tensors: list(graph, 0, ref).map((t) => ({ shape: list(t, 0, int), type: field(t, 1) && v.getInt8(field(t, 1)), buffer: field(t, 2) && int(field(t, 2)) })),
    operators: list(graph, 3, ref).map((t) => ({ code: codes[field(t, 0) && int(field(t, 0))], inputs: list(t, 1, int), output: list(t, 2, int)[0] })),
    buffers
  };
}

function float16(bits) {
  const exponent = (bits >> 10) & 31;
  const size = exponent ? (1 + (bits & 1023) / 1024) * 2 ** (exponent - 15) : (bits & 1023) * 2 ** -24;
  return bits & 0x8000 ? -size : size;
}
const roundHalfEven = (x) => (Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x));

/** Rounds the weights of one tensor: one step per channel, just large enough for its largest weight to fit in a byte. */
function quantize(v, start, [offset, channels, count, interleaved, isFloat32]) {
  const weight = (c, i) => {
    const at = start + (interleaved ? i * channels + c : c * count + i) * (isFloat32 ? 4 : 2);
    return isFloat32 ? v.getFloat32(at, true) : float16(v.getUint16(at, true));
  };
  const scales = new Uint8Array(channels);
  const codes = new Int8Array(channels * count);
  for (let c = 0; c < channels; c++) {
    let largest = 0;
    for (let i = 0; i < count; i++) largest = Math.max(largest, Math.abs(weight(c, i)));
    scales[c] = Math.min(255, Math.max(0, Math.floor(-8 * Math.log2(Math.max(largest / 127, 1e-12)))));
    for (let i = 0; i < count; i++) codes[c * count + i] = Math.min(127, Math.max(-127, roundHalfEven(weight(c, i) * 2 ** (scales[c] / 8))));
  }
  return { header: [offset, channels, count, interleaved, isFloat32], scales, codes: new Uint8Array(codes.buffer) };
}

export function packModel(original) {
  const tensors = [];
  for (const { offset, data } of networks(original)) {
    const { tensors: all, operators, buffers } = readNetwork(data);
    const usersOf = (tensor) => operators.filter((o) => o.inputs.includes(tensor));
    const seen = new Set();
    all.forEach(({ shape, type, buffer }, index) => {
      const bytes = buffers[buffer];
      // Biases and other small tensors stay exact.
      if (!bytes || bytes.size < 256 || shape.length < 2 || (type !== FLOAT32 && type !== FLOAT16) || seen.has(buffer)) return;
      seen.add(buffer);
      // Float16 weights reach their layer through a step that widens them.
      const [user] = type === FLOAT16 ? usersOf(usersOf(index)[0].output) : usersOf(index);
      if (user.code === PRELU) return;
      const depthwise = user.code === DEPTHWISE_CONV;
      const channels = depthwise ? shape[3] : shape[0];
      const count = bytes.size / (type === FLOAT32 ? 4 : 2) / channels;
      tensors.push(quantize(view(data), bytes.start, [offset + bytes.start, channels, count, Number(depthwise), Number(type === FLOAT32)]));
    });
  }
  tensors.sort((a, b) => a.header[0] - b.header[0]);

  let header = JSON.stringify({ size: original.length, tensors: tensors.map((t) => t.header) });
  header = header.padEnd(Math.ceil(header.length / 4) * 4);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);
  const pack = (source) => {
    const rest = [];
    let done = 0;
    for (const [offset, channels, count, , isFloat32] of tensors.map((t) => t.header)) {
      rest.push(source.subarray(done, offset));
      done = offset + channels * count * (isFloat32 ? 4 : 2);
    }
    rest.push(source.subarray(done));
    return Buffer.concat([length, Buffer.from(header), ...tensors.map((t) => t.scales), ...tensors.map((t) => t.codes), ...rest]);
  };
  // The checksums cover the rounded weights, so round first and take the other bytes from the corrected result.
  const rounded = unpackModel(pack(original));
  fixChecksums(rounded);
  return pack(rounded);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const models = new URL('../models/', import.meta.url);
  const [, , from = new URL('gesture_recognizer.task', models), to = new URL('hand-gestures-int8.bin', models)] = process.argv;
  const packed = packModel(readFileSync(from));
  writeFileSync(to, packed);
  console.log(`${packed.length} bytes`);
}
