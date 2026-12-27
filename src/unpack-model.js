/**
 * Rebuilds the hand model from the smaller form it is sent in. models/hand-gestures-int8.bin is Google's MediaPipe
 * gesture_recognizer.task (float16, Apache License 2.0), modified: every weight is rounded to one of 255 steps,
 * scaled per channel. That halves the download. MediaPipe cannot run such weights on the GPU, so this returns a file of
 * the original's exact layout, with float weights again.
 *
 * Layout: u32 header length, JSON header { size, tensors: [offset, channels, perChannel, interleaved, isFloat32] },
 * scales (u8 per channel, in eighths of a power of two), weights (i8, channel by channel), then every other byte of the
 * original in order. scripts/pack-model.mjs makes it.
 *
 * Throws if the length is not exactly right: MediaPipe accepts a broken model and then just finds no hands.
 */
export function unpackModel(packed) {
  const bytes = new Uint8Array(packed);
  if (bytes.length < 4) throw new Error('Hand model is empty');
  const headerEnd = 4 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
  if (headerEnd > bytes.length) throw new Error('Hand model is cut off');
  const { size, tensors } = JSON.parse(new TextDecoder().decode(bytes.subarray(4, headerEnd)));
  let end = 0; // of the tensor before
  let expected = headerEnd + size;
  for (const [offset, channels, count, , isFloat32] of tensors) {
    const weights = channels * count;
    if (!(channels > 0 && count > 0 && offset >= end)) throw new Error('Hand model has a broken header');
    end = offset + weights * (isFloat32 ? 4 : 2);
    expected += channels + weights - (end - offset);
  }
  if (!(tensors.length > 0 && end <= size)) throw new Error('Hand model has a broken header');
  if (bytes.length !== expected) throw new Error(`Hand model has ${bytes.length} bytes instead of ${expected}`);

  const out = new Uint8Array(size);
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  let step = headerEnd;
  let code = step + tensors.reduce((sum, [, channels]) => sum + channels, 0);
  let rest = code + tensors.reduce((sum, [, channels, count]) => sum + channels * count, 0);
  let done = 0;
  const copyRestUntil = (end) => {
    out.set(bytes.subarray(rest, rest + end - done), done);
    rest += end - done;
  };
  for (const [offset, channels, count, interleaved, isFloat32] of tensors) {
    copyRestUntil(offset);
    const width = isFloat32 ? 4 : 2;
    for (let c = 0; c < channels; c++) {
      const scale = 2 ** (-bytes[step++] / 8);
      let at = offset + (interleaved ? c : c * count) * width;
      const stride = (interleaved ? channels : 1) * width;
      for (let i = 0; i < count; i++, at += stride) {
        const q = (bytes[code++] << 24) >> 24;
        f32[0] = q * scale;
        let bits = u32[0];
        if (isFloat32) {
          out[at + 2] = bits >> 16;
          out[at + 3] = bits >> 24;
        } else {
          const abs = Math.abs(f32[0]);
          // float32 to float16, rounding to nearest; below 2^-14 float16 is a multiple of 2^-24.
          bits = (q < 0 ? 0x8000 : 0) | (abs < 2 ** -14 ? Math.round(abs * 2 ** 24) : (((bits & 0x7fffffff) + 0x1000) >> 13) - 0x1c000);
        }
        out[at] = bits;
        out[at + 1] = bits >> 8;
      }
    }
    done = offset + channels * count * width;
  }
  copyRestUntil(size);
  return out;
}
