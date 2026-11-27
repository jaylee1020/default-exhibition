# CLAUDE.md — default-exhibition

웹캠 손 인식 파티클 포스터 전시 앱. 빌드 단계가 없는 정적 사이트(브라우저 네이티브 ES 모듈)이고, Cloudflare Pages로 `default.o5102o.com`에 배포한다.
원래 `jaylee1020/o5102o.com` 저장소의 `default/` 폴더였고, 히스토리를 유지한 채 분리했다.

## 구조

```
index.html, style.css
src/main.js        → 부팅, 프레임 루프(새 카메라 프레임 판정, ✌️ 판정), 키보드, 리사이즈
src/ui.js          → 캡션, 스플래시, 오류 화면(카메라 오류와 그 밖의 시작 실패를 구분)
src/engine.js      → 포스터 교체(12초)·배경 페이드·손 좌표 매핑을 묶는 엔진
src/particles.js   → 파티클 생성, 포스터 간 모핑, 물리(스프링 + 손 반발)
src/variation.js   → 포스터 한 장의 랜덤 디자인 파라미터
src/poster.js      → 단어 박스 레이아웃, 오프스크린 래스터 → 파티클 샘플링
src/content.js     → 포스터 원문 텍스트와 발췌
src/renderers.js   → WebGL 렌더러(gl.POINTS 한 번)와 Canvas 2D 폴백, 캔버스 크기 관리
src/palette.js     → WCAG 대비 기반 팔레트
src/device.js      → 기기 티어(ultra / apple / default)별 파티클 간격·반지름·반발 설정
src/camera.js, src/gesture.js, src/util.js
src/debug.js       → `?debug=1`일 때만 로드되는 화면 진단 패널(콘솔 오류, 초당 프레임·그리기 수, 카메라·캔버스 상태)
vendor/mediapipe/  → tasks-vision.js(MediaPipe 0.10.33, 원래 Vite 빌드에서 추출) + WASM 런타임
models/            → gesture_recognizer.task
fonts/             → Schibsted Grotesk(o5102o.com과 같은 서체, 라틴 서브셋)
```

React/Vite 시절의 소스는 `54a23d4`, 미니파이드 번들은 `69a9e9c`까지의 히스토리에 남아 있다.

## 동작

- **다음 포스터**: Space / Enter / →, 또는 ✌️ 0.2초 유지(시간 기준, 쿨다운 3초). `F` 또는 화면 클릭은 전체화면(카메라 허용 전에도 동작)
- **시뮬레이션 속도**: 물리·배경 페이드는 60Hz 기준 스텝. 프레임 간격의 이동 평균이 15ms 이상(~66Hz 이하)이면 타임스탬프가 흔들려도 매 프레임 1스텝(따라잡기 없음), 그보다 빠른 화면(75–144Hz)은 누적 시간으로 스텝을 초당 ~60회로 맞추고 그 사이 프레임은 그리지 않는다
- **카메라 복구**: 전면 720p 요청이 OverconstrainedError(일부 iPhone Safari의 "Invalid constraint")로 거부되면 `video: true`로 한 번 더 요청한다. 메타데이터를 10초 안에 못 받으면 실패로 본다. 트랙이 끊기면 3초마다 다시 연결하되, 탭이 숨겨진 동안은 재시도를 멈추고 돌아오면 즉시 다시 연결한다(살아 있는 트랙이 멈춰 있으면 재생 재개). 손 인식이 10회 연속 실패하면 인식을 끈다. 0.5초 넘게 새 프레임이 없으면 손 위치를 지운다
- **캡션**: 첫 단어 박스 색을 배경으로 쓰고, 글자색은 그 배경과 대비가 충분한 색(`readableTextColor`)으로 고른다
- **스플래시·오류 화면**: o5102o.com 문서 페이지와 같은 모양(`#0a0a0b` 배경, 좌상단 정렬, `>` 프롬프트 줄, `[RETRY]` 라벨). 오류 화면 맨 아래에 원래 오류 이름을 흐리게 보여준다
- **키오스크**: `?kiosk=1`이면 하단 캡션과 커서를 숨기고 화면 꺼짐을 막는다
- **손 인식**: 새 카메라 프레임이 있을 때만 실행(`requestVideoFrameCallback`, 없으면 31ms 간격). `gesture.js`는 동적 import로 카메라 권한을 기다리는 동안 미리 로드하고, GPU 실패 시 CPU로 재시도한다. 로드·실행이 실패해도 포스터는 손 없이 계속 돈다
- **좌표 매핑**: 영상을 화면 비율에 맞춰 중앙 크롭(`object-fit: cover`와 동일)하고 좌우 반전해 랜드마크를 화면 좌표로 바꾼다
- **기기 티어**: WebGL 렌더러 문자열과 iOS 여부로 Apple 기기를 감지하고, 8코어 이상이면 ultra. Apple GPU일수록 파티클을 촘촘하게, 반발을 넓고 강하게 준다
- **탭 숨김**: `document.hidden`이면 12초 교체를 건너뛴다
- **리사이즈**: 150ms 디바운스, 크기가 실제로 바뀌었을 때만 포스터를 다시 만든다(모바일 주소창 resize 폭주 대응)

## 주의사항

- **캔버스는 불투명**(`alpha: false`, WebGL·2D 모두). 투명하면 아래 숨겨진 video가 비친다. 배경색은 팔레트 색 × `backgroundAlpha`(0.08–0.18)라서 실제로는 검정에 가깝게 어둡다
- **셰이더 정밀도**: `pointSize` uniform은 VS/FS 모두 `mediump`여야 한다. 다르면 프로그램 링크가 실패하고 2D 폴백으로 떨어진다
- **소수 파티클 간격**: 샘플링 좌표는 픽셀 인덱스를 계산하기 전에 `| 0`으로 내림해야 한다
- **캐시**: `/vendor/*`, `/models/*`, `/fonts/*`는 `immutable`이므로 내용을 바꿀 때는 파일명도 바꾼다. `style.css`와 `/src/*`는 `_headers`에서 `max-age=0, must-revalidate`로 지정해 수정 후 그대로 배포하면 된다. 단 o5102o.com 존의 브라우저 캐시 TTL이 기본값(4시간)이면 CSS·JS(HTML은 제외)에 `max-age=14400`을 덮어써서 새 HTML에 옛 CSS·모듈이 섞여 실행된다. 존 설정은 "기존 헤더 존중"이어야 한다

## 배포

Cloudflare Pages(정적), 빌드 명령 없음, 출력 디렉터리 `/`. 캐시·보안 헤더는 `_headers`.

## 로컬 실행

```bash
python3 -m http.server 8082
```

카메라는 secure context에서만 동작하므로 `localhost`로 연다.
