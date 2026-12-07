// Multi-touch and pointer input tracking for the camera-free fallback mode.

/**
 * Tracks active touch, pen, and mouse pointers on `target` and calls `onChange(points)`
 * with an array of `{ x, y }` coordinates in CSS pixels relative to `target`.
 * Returns a `stop()` cleanup function.
 */
export function startTouchInput(target, onChange, { win = window, doc = document, hoverIdleMs = 1500 } = {}) {
  const pointers = new Map();
  const pressed = new Set();
  const hoverTimers = new Map();
  const setTimer = win.setTimeout?.bind(win) ?? setTimeout;
  const clearTimer = win.clearTimeout?.bind(win) ?? clearTimeout;
  let stopped = false;

  const emit = () => {
    if (!stopped) onChange(Array.from(pointers.values()));
  };

  const clearHoverTimer = (id) => {
    const timer = hoverTimers.get(id);
    if (timer === undefined) return;
    clearTimer(timer);
    hoverTimers.delete(id);
  };

  const scheduleHoverExpire = (id) => {
    clearHoverTimer(id);
    if (hoverIdleMs <= 0) return;
    const timer = setTimer(() => {
      hoverTimers.delete(id);
      if (stopped || pressed.has(id)) return;
      if (pointers.delete(id)) emit();
    }, hoverIdleMs);
    hoverTimers.set(id, timer);
  };

  const toLocalPoint = (event) => {
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null;
    const rect = target.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const onPointerDown = (event) => {
    if (event.pointerType === 'mouse' && typeof event.button === 'number' && event.button !== 0) return;
    const point = toLocalPoint(event);
    if (!point) return;
    const id = event.pointerId ?? 0;
    clearHoverTimer(id);
    pressed.add(id);
    pointers.set(id, point);
    emit();
  };

  const onPointerMove = (event) => {
    const point = toLocalPoint(event);
    if (!point) return;
    const id = event.pointerId ?? 0;
    if (event.pointerType === 'touch') {
      pressed.add(id);
      clearHoverTimer(id);
      pointers.set(id, point);
      emit();
      return;
    }
    pointers.set(id, point);
    const isPressed = pressed.has(id) || (typeof event.buttons === 'number' && event.buttons > 0);
    if (isPressed) clearHoverTimer(id);
    else scheduleHoverExpire(id);
    emit();
  };

  const removePointer = (id) => {
    clearHoverTimer(id);
    pressed.delete(id);
    if (pointers.delete(id)) emit();
  };

  const onPointerUp = (event) => {
    const id = event.pointerId ?? 0;
    if (event.pointerType === 'mouse' && typeof event.button === 'number' && event.button !== 0 && !pressed.has(id)) {
      return;
    }
    removePointer(id);
  };

  const onPointerCancel = (event) => {
    removePointer(event.pointerId ?? 0);
  };

  const onPointerLeave = (event) => {
    const id = event.pointerId ?? 0;
    if (pressed.has(id)) return;
    removePointer(id);
  };

  const clearAll = () => {
    for (const timer of hoverTimers.values()) clearTimer(timer);
    hoverTimers.clear();
    const hadActive = pointers.size > 0 || pressed.size > 0;
    pressed.clear();
    pointers.clear();
    if (hadActive) emit();
  };

  const onVisibilityChange = () => {
    if (doc.hidden) clearAll();
  };

  const preventIfCancelable = (event) => {
    if (event.cancelable) event.preventDefault();
  };

  target.addEventListener('pointerdown', onPointerDown);
  target.addEventListener('pointermove', onPointerMove);
  target.addEventListener('pointerleave', onPointerLeave);
  target.addEventListener('touchmove', preventIfCancelable, { passive: false });
  target.addEventListener('gesturestart', preventIfCancelable, { passive: false });
  target.addEventListener('contextmenu', preventIfCancelable);
  win.addEventListener('pointerup', onPointerUp);
  win.addEventListener('pointercancel', onPointerCancel);
  win.addEventListener('blur', clearAll);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    if (stopped) return;
    stopped = true;
    target.removeEventListener('pointerdown', onPointerDown);
    target.removeEventListener('pointermove', onPointerMove);
    target.removeEventListener('pointerleave', onPointerLeave);
    target.removeEventListener('touchmove', preventIfCancelable);
    target.removeEventListener('gesturestart', preventIfCancelable);
    target.removeEventListener('contextmenu', preventIfCancelable);
    win.removeEventListener('pointerup', onPointerUp);
    win.removeEventListener('pointercancel', onPointerCancel);
    win.removeEventListener('blur', clearAll);
    doc.removeEventListener('visibilitychange', onVisibilityChange);
    for (const timer of hoverTimers.values()) clearTimer(timer);
    hoverTimers.clear();
    pressed.clear();
    pointers.clear();
  };
}
