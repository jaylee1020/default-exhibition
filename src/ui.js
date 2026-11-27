// DOM around the poster canvas: caption, splash screen and camera error overlay.

import { readableTextColor } from './palette.js';

const CAMERA_ERRORS = {
  NotSupportedError: {
    title: '카메라를 사용할 수 없습니다',
    message: '이 브라우저는 카메라 기능을 지원하지 않습니다. Safari 또는 Chrome으로 열어주세요.'
  },
  NotAllowedError: {
    title: '카메라 권한이 필요합니다',
    message: '브라우저 주소창의 카메라 권한을 허용한 뒤 다시 시도해주세요.'
  },
  NotFoundError: {
    title: '카메라를 찾을 수 없습니다',
    message: '연결된 카메라가 없습니다. 카메라를 연결한 뒤 다시 시도해주세요.'
  },
  NotReadableError: {
    title: '카메라가 사용 중입니다',
    message: '다른 앱이나 탭에서 카메라를 쓰고 있습니다. 종료한 뒤 다시 시도해주세요.'
  },
  default: {
    title: '카메라를 시작할 수 없습니다',
    message: '카메라 권한이 허용되어 있는지 확인한 뒤 다시 시도해주세요.'
  }
};

// getUserMedia errors that mean the same thing to the visitor.
const ERROR_ALIASES = {
  SecurityError: 'NotAllowedError',
  OverconstrainedError: 'NotFoundError',
  AbortError: 'NotReadableError'
};

const caption = document.querySelector('.caption');
const splash = document.getElementById('splash');
const errorOverlay = document.getElementById('camera-error');

document.getElementById('retry').addEventListener('click', () => location.reload());

/** Shows the current poster's text in a pill styled like its first word box. */
export function showCaption({ text, palette, borderRadius }) {
  const background = palette.boxes[0] ?? '#333333';
  caption.textContent = text;
  caption.style.background = background;
  caption.style.color = readableTextColor(background, palette.text);
  caption.style.borderRadius = `${Math.round(borderRadius * 0.4)}px`;
  caption.hidden = false;
}

export function hideSplash() {
  splash.hidden = true;
}

export function showCameraError(error) {
  const name = ERROR_ALIASES[error?.name] ?? error?.name;
  const { title, message } = CAMERA_ERRORS[name] ?? CAMERA_ERRORS.default;
  document.getElementById('error-title').textContent = title;
  document.getElementById('error-message').textContent = message;
  errorOverlay.hidden = false;
  hideSplash();
}
