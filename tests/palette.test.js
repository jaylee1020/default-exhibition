import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generatePalette, hexToRgb, readableTextColor } from '../src/palette.js';

function contrast(a, b) {
  const luminance = (hex) => {
    const [r, g, b] = hexToRgb(hex).map((channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('hexToRgb', () => {
  assert.deepEqual(hexToRgb('#ff6c2f'), [255, 108, 47]);
});

test('poster text is always legible on the poster canvas color and on the caption box', () => {
  for (let i = 0; i < 2000; i++) {
    const palette = generatePalette();
    assert.ok(contrast(palette.canvas, palette.text) >= 4.5, JSON.stringify(palette));
    assert.ok(palette.boxes.length > 0, JSON.stringify(palette));
    for (const box of palette.boxes) {
      assert.ok(contrast(box, readableTextColor(box, palette.text)) >= 4.5, `${box} ${JSON.stringify(palette)}`);
    }
  }
});

test('readableTextColor keeps a legible preferred color', () => {
  assert.equal(readableTextColor('#000000', '#ffe916'), '#ffe916');
  assert.equal(readableTextColor('#ffe916', '#ffffff'), '#000000');
});
