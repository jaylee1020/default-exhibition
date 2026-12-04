# default

웹캠으로 손을 인식해 파티클 포스터와 상호작용하는 인터랙티브 전시 앱입니다. → https://default.o5102o.com

- 빌드 없이 정적 파일만으로 동작합니다. 앱 코드는 `src/`의 ES 모듈입니다.
- 손 인식: MediaPipe Gesture Recognizer (모델과 WASM은 `models/`, `vendor/mediapipe/`에 포함).
- 조작: Space / Enter / → 또는 ✌️ 제스처로 다음 포스터, `F` 키나 클릭으로 전체화면. `?kiosk=1`을 붙이면 전시용 모드.

## 로컬 실행

```bash
python3 -m http.server 8082
```

카메라 권한이 필요하므로 `localhost` 또는 HTTPS에서 여세요. `?debug=1`을 붙이면 화면에 진단 패널이 뜹니다.

## 검사

```bash
node --test                        # 단위 테스트와 정적 검사
node scripts/browser-smoke.mjs     # 헤드리스 Chrome + 가짜 카메라
node scripts/check-live-headers.mjs  # 배포된 사이트의 캐시 헤더
```
