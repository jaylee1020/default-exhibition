import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { hexToRgb } from '../src/palette.js';

const previousDocument = globalThis.document;
after(() => {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
});

function makeElement(tag = 'div') {
  return {
    tagName: tag.toUpperCase(),
    hidden: false,
    textContent: '',
    className: '',
    style: {},
    children: [],
    listeners: {},
    blurred: false,
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    },
    blur() {
      this.blurred = true;
      if (globalThis.document.activeElement === this) {
        globalThis.document.activeElement = null;
      }
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    }
  };
}

const elements = {
  caption: makeElement('p'),
  splash: makeElement('div'),
  'camera-error': Object.assign(makeElement('section'), { hidden: true }),
  'error-title': makeElement('h1'),
  'error-message': makeElement('div'),
  'error-status': Object.assign(makeElement('p'), { hidden: true }),
  'error-code': makeElement('p'),
  retry: makeElement('button'),
  'use-touch': Object.assign(makeElement('button'), { hidden: true })
};

globalThis.document = {
  activeElement: null,
  querySelector: (selector) => (selector === '.caption' ? elements.caption : null),
  getElementById: (id) => elements[id] ?? null,
  createElement: (tag) => makeElement(tag)
};

const { hideError, hideSplash, showCameraError, showCaption, showStartupError } = await import('../src/ui.js');

function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, b] = hexToRgb(hex).map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('showCameraError maps aliases, displays raw error name, reveals error screen, and hides splash', () => {
  elements.splash.hidden = false;
  elements['camera-error'].hidden = true;

  showCameraError(new DOMException('blocked', 'SecurityError'));
  assert.equal(elements['error-title'].textContent, 'CAMERA ACCESS NEEDED');
  assert.equal(elements['error-code'].textContent, 'SecurityError');
  assert.equal(elements['camera-error'].hidden, false);
  assert.equal(elements['use-touch'].hidden, false);
  assert.equal(elements.splash.hidden, true);
  assert.ok(elements['error-message'].children.length > 0);

  showCameraError(new DOMException('busy', 'AbortError'));
  assert.equal(elements['error-title'].textContent, 'CAMERA IN USE');
  assert.equal(elements['error-code'].textContent, 'AbortError');
  assert.equal(elements['use-touch'].hidden, false);

  showCameraError(new DOMException('missing', 'OverconstrainedError'));
  assert.equal(elements['error-title'].textContent, 'NO CAMERA AVAILABLE');
  assert.equal(elements['use-touch'].hidden, false);

  showCameraError(new DOMException('none', 'NotFoundError'));
  assert.equal(elements['error-title'].textContent, 'NO CAMERA FOUND');
  assert.equal(elements['use-touch'].hidden, false);

  showCameraError(new DOMException('unsupported', 'NotSupportedError'));
  assert.equal(elements['error-title'].textContent, 'CAMERA NOT SUPPORTED');
  assert.equal(elements['use-touch'].hidden, false);

  showCameraError(new Error('weird'));
  assert.equal(elements['error-title'].textContent, 'CAMERA UNAVAILABLE');
  assert.equal(elements['error-code'].textContent, 'Error');
  assert.equal(elements['use-touch'].hidden, false);
});

test('clicking use-touch hides camera error and invokes fallback callback once', () => {
  let calls = 0;
  showCameraError(new DOMException('missing', 'OverconstrainedError'), () => {
    calls++;
  });
  assert.equal(elements['camera-error'].hidden, false);
  assert.equal(elements['use-touch'].hidden, false);

  elements['use-touch'].listeners.click();
  assert.equal(calls, 1);
  assert.equal(elements['camera-error'].hidden, true);

  elements['use-touch'].listeners.click();
  assert.equal(calls, 1);
});

test('showStartupError displays startup failure, hides splash, hides use-touch, and clears fallback handler', () => {
  let calls = 0;
  showCameraError(new DOMException('blocked', 'NotAllowedError'), () => {
    calls++;
  });
  elements.splash.hidden = false;
  elements['camera-error'].hidden = true;
  showStartupError(new TypeError('boom'));
  assert.equal(elements['error-title'].textContent, "COULDN'T START");
  assert.equal(elements['error-code'].textContent, 'TypeError');
  assert.equal(elements['camera-error'].hidden, false);
  assert.equal(elements['use-touch'].hidden, true);
  assert.equal(elements.splash.hidden, true);

  elements['use-touch'].listeners.click();
  assert.equal(calls, 0);
});

test('hideError hides error screen and blurs whichever button is focused', () => {
  for (const id of ['use-touch', 'retry']) {
    elements['camera-error'].hidden = false;
    elements[id].blurred = false;
    globalThis.document.activeElement = elements[id];

    hideError();
    assert.equal(elements['camera-error'].hidden, true);
    assert.equal(elements[id].blurred, true);
    assert.equal(globalThis.document.activeElement, null);
  }
});

test('the reconnecting line shows only while the camera is being retried', () => {
  showCameraError(new DOMException('busy', 'NotReadableError'), null, { retrying: true });
  assert.equal(elements['error-status'].hidden, false);
  showCameraError(new DOMException('blocked', 'NotAllowedError'), null, { retrying: false });
  assert.equal(elements['error-status'].hidden, true);
  showCameraError(new DOMException('busy', 'NotReadableError'), null, { retrying: true });
  showStartupError(new TypeError('boom'));
  assert.equal(elements['error-status'].hidden, true);
});

test('showCaption sets legible text color, rounded border radius, and unhides caption', () => {
  elements.caption.hidden = true;
  showCaption({
    text: 'hello world',
    palette: { canvas: '#000000', text: '#ffffff', boxes: ['#ffe916'] },
    borderRadius: 20
  });
  assert.equal(elements.caption.hidden, false);
  assert.equal(elements.caption.textContent, 'hello world');
  assert.equal(elements.caption.style.background, '#ffe916');
  assert.equal(elements.caption.style.borderRadius, '8px');
  assert.ok(contrast('#ffe916', elements.caption.style.color) >= 4.5);

  hideSplash();
  assert.equal(elements.splash.hidden, true);
});
