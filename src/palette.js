import { randomFrom, shuffle } from './util.js';

// Each poster uses black, white and one of these accent pairs.
const ACCENT_PAIRS = [
  ['#ff6c2f', '#0078bf'],
  ['#00a95c', '#f65058'],
  ['#925f52', '#5ec8e5'],
  ['#ffe916', '#ff48b0']
];

const TEXT_CONTRAST = 4.5; // WCAG AA, normal text
const BOX_CONTRAST = 3; // WCAG AA, large text

export function hexToRgb(hex) {
  const value = parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

// WCAG relative luminance.
function luminance(rgb) {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const la = luminance(hexToRgb(a));
  const lb = luminance(hexToRgb(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function blackOrWhiteOn(background) {
  return luminance(hexToRgb(background)) > 0.179 ? '#000000' : '#ffffff';
}

/** Whether `a` is darker than `b` (WCAG relative luminance). */
export function isDarker(a, b) {
  return luminance(hexToRgb(a)) < luminance(hexToRgb(b));
}

/** `preferred` if it is legible on `background`, otherwise black or white. */
export function readableTextColor(background, preferred) {
  return contrastRatio(background, preferred) >= TEXT_CONTRAST ? preferred : blackOrWhiteOn(background);
}

export function generatePalette() {
  const colors = ['#000000', '#ffffff', ...randomFrom(ACCENT_PAIRS)];
  const canvas = randomFrom(colors);

  const textCandidates = colors.filter((c) => c !== canvas && contrastRatio(canvas, c) >= TEXT_CONTRAST);
  const text = textCandidates.length > 0 ? randomFrom(textCandidates) : blackOrWhiteOn(canvas);

  // The canvas is always drawn dimmed towards black, so a black box would vanish into it.
  const others = colors.filter((c) => c !== canvas && c !== text && c !== '#000000');
  const boxCandidates = others.filter((c) => contrastRatio(c, text) >= BOX_CONTRAST);
  const boxes = shuffle(boxCandidates.length > 0 ? boxCandidates : others);

  return { canvas, text, boxes };
}
