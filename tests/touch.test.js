import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startTouchInput } from '../src/touch.js';

function createEmitter(extra = {}) {
  const listeners = [];
  return {
    ...extra,
    addEventListener(type, listener, options) {
      listeners.push({ type, listener, options });
    },
    removeEventListener(type, listener) {
      for (let i = listeners.length - 1; i >= 0; i--) {
        if (listeners[i].type === type && listeners[i].listener === listener) {
          listeners.splice(i, 1);
        }
      }
    },
    dispatch(type, event = {}) {
      let prevented = false;
      const ev = {
        type,
        cancelable: true,
        preventDefault() {
          prevented = true;
        },
        ...event
      };
      for (const entry of listeners.filter((item) => item.type === type)) {
        entry.listener(ev);
      }
      return { prevented, event: ev };
    },
    listenerCount(type) {
      return listeners.filter((item) => item.type === type).length;
    }
  };
}

function createHarness(rect = { left: 0, top: 0 }) {
  const target = createEmitter({ getBoundingClientRect: () => rect });
  const win = createEmitter();
  const doc = createEmitter({ hidden: false });
  const emissions = [];
  const stop = startTouchInput(target, (points) => emissions.push(points), { win, doc, hoverIdleMs: 1500 });
  return { target, win, doc, emissions, stop };
}

test('single touch down, move, and up tracks coordinates relative to target rect', () => {
  const { target, win, emissions, stop } = createHarness({ left: 10, top: 20 });

  target.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 110, clientY: 220 });
  target.dispatch('pointermove', { pointerId: 1, pointerType: 'touch', clientX: 160, clientY: 250 });
  win.dispatch('pointerup', { pointerId: 1, pointerType: 'touch' });

  assert.deepEqual(emissions, [
    [{ x: 100, y: 200 }],
    [{ x: 150, y: 230 }],
    []
  ]);

  stop();
});

test('multi-touch tracks concurrent pointers independently and handles pointercancel', () => {
  const { target, win, emissions, stop } = createHarness();

  target.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 60 });
  target.dispatch('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 150, clientY: 160 });
  target.dispatch('pointerdown', { pointerId: 3, pointerType: 'touch', clientX: 250, clientY: 260 });
  target.dispatch('pointermove', { pointerId: 2, pointerType: 'touch', clientX: 170, clientY: 180 });
  win.dispatch('pointerup', { pointerId: 1, pointerType: 'touch' });
  win.dispatch('pointercancel', { pointerId: 3, pointerType: 'touch' });
  win.dispatch('pointerup', { pointerId: 2, pointerType: 'touch' });

  assert.deepEqual(emissions, [
    [{ x: 50, y: 60 }],
    [{ x: 50, y: 60 }, { x: 150, y: 160 }],
    [{ x: 50, y: 60 }, { x: 150, y: 160 }, { x: 250, y: 260 }],
    [{ x: 50, y: 60 }, { x: 170, y: 180 }, { x: 250, y: 260 }],
    [{ x: 170, y: 180 }, { x: 250, y: 260 }],
    [{ x: 170, y: 180 }],
    []
  ]);

  stop();
});

test('desktop mouse hover emits, expires when idle, and leaves cleanly without affecting pressed touches', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { target, win, emissions, stop } = createHarness();

  target.dispatch('pointerdown', { pointerId: 7, pointerType: 'touch', clientX: 40, clientY: 50 });
  target.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 300, clientY: 200 });
  assert.deepEqual(emissions.at(-1), [{ x: 40, y: 50 }, { x: 300, y: 200 }]);

  // Advancing past hoverIdleMs removes only the unpressed mouse hover pointer, not the active touch.
  t.mock.timers.tick(1600);
  assert.deepEqual(emissions.at(-1), [{ x: 40, y: 50 }]);

  // pointerleave removes unpressed mouse hover immediately, but leaves active touch intact.
  target.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 310, clientY: 210 });
  target.dispatch('pointerleave', { pointerId: 1, pointerType: 'mouse' });
  target.dispatch('pointerleave', { pointerId: 7, pointerType: 'touch' });
  assert.deepEqual(emissions.at(-1), [{ x: 40, y: 50 }]);

  win.dispatch('pointerup', { pointerId: 7, pointerType: 'touch' });
  assert.deepEqual(emissions.at(-1), []);
  stop();
});

test('desktop mouse drag works across pointerleave and ignores non-primary buttons', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { target, win, emissions, stop } = createHarness();

  // Right-click down/up should be ignored.
  target.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 2, clientX: 10, clientY: 10 });
  win.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse', button: 2 });
  assert.equal(emissions.length, 0);

  // Primary drag survives idle timer and pointerleave until pointerup.
  target.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 80, clientY: 90 });
  target.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 120, clientY: 130 });
  t.mock.timers.tick(2000);
  target.dispatch('pointerleave', { pointerId: 1, pointerType: 'mouse' });
  assert.deepEqual(emissions, [[{ x: 80, y: 90 }], [{ x: 120, y: 130 }]]);

  win.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0 });
  assert.deepEqual(emissions.at(-1), []);
  stop();
});

test('window blur and hidden visibility clear all active pointers', () => {
  const { target, win, doc, emissions, stop } = createHarness();

  target.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 25, clientY: 35 });
  win.dispatch('blur');
  assert.deepEqual(emissions, [[{ x: 25, y: 35 }], []]);

  target.dispatch('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 45, clientY: 55 });
  doc.hidden = false;
  doc.dispatch('visibilitychange');
  assert.equal(emissions.length, 3);

  doc.hidden = true;
  doc.dispatch('visibilitychange');
  assert.deepEqual(emissions.at(-1), []);

  stop();
});

test('prevents default on cancelable touchmove, gesturestart, and contextmenu only', () => {
  const { target, stop } = createHarness();

  assert.equal(target.dispatch('touchmove', { cancelable: true }).prevented, true);
  assert.equal(target.dispatch('touchmove', { cancelable: false }).prevented, false);
  assert.equal(target.dispatch('gesturestart', { cancelable: true }).prevented, true);
  assert.equal(target.dispatch('contextmenu', { cancelable: true }).prevented, true);

  stop();
});

test('ignores non-finite coordinates and stop removes listeners and cancels pending hover timers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { target, win, doc, emissions, stop } = createHarness();

  target.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: Number.NaN, clientY: 10 });
  assert.equal(emissions.length, 0);

  target.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 50, clientY: 60 });
  assert.equal(emissions.length, 1);

  stop();
  t.mock.timers.tick(2000);
  target.dispatch('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 10, clientY: 20 });
  assert.equal(emissions.length, 1);

  for (const type of ['pointerdown', 'pointermove', 'pointerleave', 'touchmove', 'gesturestart', 'contextmenu']) {
    assert.equal(target.listenerCount(type), 0, `target ${type} should be removed`);
  }
  for (const type of ['pointerup', 'pointercancel', 'blur']) {
    assert.equal(win.listenerCount(type), 0, `window ${type} should be removed`);
  }
  assert.equal(doc.listenerCount('visibilitychange'), 0);
});
