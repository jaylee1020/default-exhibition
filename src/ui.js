// DOM around the poster canvas: caption, splash screen and error screen.

import { readableTextColor } from './palette.js';
import { viewportSize } from './util.js';

// Each message line is shown as a `>` prompt, like the documents on o5102o.com.
const CAMERA_ERRORS = {
  NotSupportedError: {
    title: 'CAMERA NOT SUPPORTED',
    lines: ['이 브라우저에서는 카메라를 쓸 수 없습니다.', 'Safari나 Chrome에서 열어주세요.']
  },
  NotAllowedError: {
    title: 'CAMERA ACCESS NEEDED',
    lines: ['카메라 권한이 꺼져 있습니다.', '주소창에서 카메라를 허용한 뒤 다시 시도해주세요.']
  },
  NotFoundError: {
    title: 'NO CAMERA FOUND',
    // In-app browsers (WebViews) often expose no camera at all, even on phones.
    lines: ['카메라를 찾지 못했습니다.', '카메라 연결을 확인하거나, 앱 안의 브라우저라면 Safari나 Chrome에서 열어주세요.']
  },
  // iPhone Safari with camera access turned off lists no camera at all and rejects even
  // `video: true` this way, so this can mean either a missing camera or a blocked one.
  OverconstrainedError: {
    title: 'NO CAMERA AVAILABLE',
    lines: [
      '브라우저가 카메라를 찾지 못했습니다.',
      '카메라 권한이 꺼져 있다면 설정에서 브라우저의 카메라 접근을 허용한 뒤 다시 시도해주세요.',
      '앱 안의 브라우저라면 Safari나 Chrome에서 열어주세요.'
    ]
  },
  NotReadableError: {
    title: 'CAMERA IN USE',
    lines: ['다른 앱이나 탭이 카메라를 쓰고 있습니다.', '그쪽을 닫은 뒤 다시 시도해주세요.']
  },
  default: {
    title: 'CAMERA UNAVAILABLE',
    lines: ['카메라를 시작하지 못했습니다.', '카메라 권한을 확인한 뒤 다시 시도해주세요.']
  }
};

const STARTUP_ERROR = {
  title: "COULDN'T START",
  lines: ['화면을 시작하지 못했습니다.', '다시 시도해주세요.']
};

// getUserMedia errors that mean the same thing to the visitor.
const ERROR_ALIASES = {
  SecurityError: 'NotAllowedError',
  AbortError: 'NotReadableError'
};

const caption = document.querySelector('.caption');
const splash = document.getElementById('splash');
const errorScreen = document.getElementById('camera-error');
const errorStatus = document.getElementById('error-status');
const retry = document.getElementById('retry');
const useTouch = document.getElementById('use-touch');

let touchFallback = null;

retry.addEventListener('click', () => location.reload());
useTouch?.addEventListener('click', () => {
  const handler = touchFallback;
  if (!handler) return;
  touchFallback = null;
  hideError();
  handler();
});

/** Shows the current poster's text in a pill styled like its first word box. */
export function showCaption({ text, palette, borderRadius }) {
  const background = palette.boxes[0] ?? '#333333';
  caption.textContent = text;
  caption.style.background = background;
  caption.style.color = readableTextColor(background, palette.text);
  caption.style.borderRadius = `${Math.round(borderRadius * 0.4)}px`;
  caption.hidden = false;
}

/**
 * Screen bands (CSS px) the poster keeps clear of: the safe-area insets, plus the caption at
 * the bottom when it is shown. Measured from the live CSS, so it follows the caption's styles.
 */
export function posterInsets() {
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)';
  document.body.append(probe);
  const style = getComputedStyle(probe);
  const top = parseFloat(style.paddingTop) || 0;
  const safeBottom = parseFloat(style.paddingBottom) || 0;
  probe.remove();

  if (caption.closest('.kiosk')) {
    return { top, bottom: safeBottom };
  }
  // Measure one line of text even before the first caption is set (an empty <p> has no height).
  const wasHidden = caption.hidden;
  const { visibility } = caption.style;
  const text = caption.textContent;
  caption.style.visibility = 'hidden';
  caption.hidden = false;
  if (!text) caption.textContent = '\u00a0';
  const rect = caption.getBoundingClientRect();
  caption.textContent = text;
  caption.hidden = wasHidden;
  caption.style.visibility = visibility;
  return { top, bottom: Math.max(safeBottom, viewportSize().height - rect.top) };
}

export function hideSplash() {
  splash.hidden = true;
}

export function hideError() {
  // A button left focused behind the poster would swallow the keyboard controls.
  for (const button of [retry, useTouch]) {
    if (button && document.activeElement === button) button.blur?.();
  }
  errorScreen.hidden = true;
}

function showError({ title, lines }, error, { allowTouchFallback = false, retrying = false } = {}) {
  document.getElementById('error-title').textContent = title;
  document.getElementById('error-message').replaceChildren(
    ...lines.map((line) => Object.assign(document.createElement('p'), { className: 'prompt', textContent: line }))
  );
  // The raw error name, so a visitor's screenshot says what actually failed.
  document.getElementById('error-code').textContent = error?.name ?? '';
  if (errorStatus) errorStatus.hidden = !retrying;
  if (useTouch) useTouch.hidden = !allowTouchFallback;
  errorScreen.hidden = false;
  hideSplash();
}

/** Explains why there is no camera. `retrying` adds a line saying it reconnects by itself. */
export function showCameraError(error, onUseWithoutCamera = null, { retrying = false } = {}) {
  touchFallback = typeof onUseWithoutCamera === 'function' ? onUseWithoutCamera : null;
  const name = ERROR_ALIASES[error?.name] ?? error?.name;
  showError(CAMERA_ERRORS[name] ?? CAMERA_ERRORS.default, error, { allowTouchFallback: true, retrying });
}

/** Shown when the camera started but the poster itself failed to start. */
export function showStartupError(error) {
  touchFallback = null;
  showError(STARTUP_ERROR, error, { allowTouchFallback: false });
}
