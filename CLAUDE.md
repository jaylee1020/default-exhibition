# CLAUDE.md — default-exhibition

웹캠 손 인식 파티클 포스터 전시 앱. 정적 사이트(빌드 시스템 없음), Cloudflare Pages로 `default.o5102o.com`에 배포.
원래 `jaylee1020/o5102o.com` 저장소의 `default/` 폴더였고, 히스토리를 유지한 채 분리했다.

## 구조

```
assets/            → 번들 JS/CSS (Vite 빌드 결과물, 소스 없음)
models/            → MediaPipe 모델 (gesture_recognizer.task 사용, selfie_segmenter.tflite는 현재 미사용)
vendor/mediapipe/  → MediaPipe WASM 런타임 (오프라인용)
_headers           → 캐시/보안 헤더 (Cloudflare Pages 포맷)
```

### 핵심 구조
- **소스 파일 없음** — `src/`는 빌드 후 삭제됨. 원본 소스는 git 히스토리 `54a23d4` 커밋에만 존재
- **번들 직접 수정** — `assets/index-*.js`를 직접 편집해야 함 (미니파이드)
- 원본 소스 참조: `git show 54a23d4:src/lib/particlePoster.js`

### 미니파이드 함수명 매핑
| 원본 | 미니파이드 | 설명 |
|---|---|---|
| `makeVariation` | `Fh` | 변형 파라미터 생성 (폰트, 색상, 간격 등) |
| `renderVariationToParticles` | `$h` | 텍스트→파티클 변환 (offscreen canvas 샘플링) |
| `createParticlePosterEngine` | `e5` | 파티클 엔진 팩토리 (물리/렌더링 루프) |
| `buildWordLayouts` | `qv` | 텍스트 박스 레이아웃 계산 |
| `wrapWords` | `Qv` | 줄바꿈 처리 |
| `generatePalette` | `Hv` | WCAG 기반 색상 팔레트 생성 |
| `getOffscreen` | `Zv` | 오프스크린 캔버스 싱글턴 |
| `drawRoundRect` | `Jv` | 라운드 사각형 경로 |
| `drawSpacedText` | `Xv` | 자간 적용 텍스트 렌더링 |
| `parseHexToRGB` | `ua` | 16진수→RGB 배열 |
| `lerpColor` | `Gv` | 색상 보간 |
| `clamp` | `Go` | 값 범위 제한 |
| `randomFrom` | `aa` | 배열에서 랜덤 선택 |
| `randomInt` | `dn` | 정수 랜덤 |
| `randomFloat` | `no` | 실수 랜덤 |
| `lerp` | `Pe` | 선형 보간 |
| `getScreenScale` | `Z3` | 화면 크기 기반 스케일 계수 |
| App 컴포넌트 | `t5` | React 앱 루트 (카메라, 손 인식, 파티클) |
| `createMosaicCompositor` | `zv` | 아스키 아트 합성기 (**미사용** — 아래 참고) |

### Apple Silicon 최적화 (현재 적용됨)
- WebGL `UNMASKED_RENDERER_WEBGL`로 Apple GPU 감지
- `hardwareConcurrency`로 코어 수 기반 티어 분류:
  - **ultra**: M칩 8코어+ (간격 0.85-1.55, 반발 190px)
  - **high**: Apple 그 외 (간격 0.9-1.7, 반발 180px)
  - **default**: 비-Apple (간격 1.5-2.5, 반발 140px)
  - 간격은 짧은 변 기준(≤375/≤480/≤768/≤1024/그 이상). 모바일·태블릿은 예전보다 촘촘(파티클 약 2배), 데스크톱은 그대로
- 전역 변수: `window.__APPLE_SILICON`, `window.__PERF_TIER`

### 프레임 게이팅 최적화 (현재 적용됨)
- **비디오 프레임 게이팅**: `requestVideoFrameCallback`(폴백: rAF 타임스탬프 31ms 스로틀)으로 새 카메라 프레임이 있을 때만 제스처(손) 인식 실행 (`_nfF`, `_rvfc`, `_vfc` 변수)
- **WebGL 파티클 렌더러**: `e5`가 `webgl` 컨텍스트로 `gl.POINTS` 한 번에 그림(원형 AA는 프래그먼트 셰이더). 위치는 매 프레임 Float32Array로 업로드, 색은 `n.particles` 배열이 바뀔 때만 업로드. WebGL 사용 시 색 정렬(`_glOn`) 생략. 셰이더 링크 실패 시 캔버스를 교체하고 기존 2D arc 경로로 폴백. 컨텍스트 손실/복구 처리 포함
  - 셰이더 uniform 정밀도는 VS/FS가 같아야 함(`uniform mediump float S`) — 다르면 링크 실패
  - 배경은 기존 2D 결과와 동일하게 `clearColor = bg * trailAlpha` (alpha:false 캔버스에 clearRect→검정 위에 반투명 fill 하던 결과)
- **파티클 스킵 없음**: FPS 거버너가 `setParticleSkip`을 불러도 무시(no-op) — 파티클을 솎아내지 않음
- **모자이크/세그멘테이션 제거**: 파티클 캔버스가 불투명이라 그 아래 아스키 모자이크 레이어는 원래 화면에 보이지 않았음. 그런데 프레임당 수십~수백 ms를 쓰고 있었으므로 `zv`·`Mv` 초기화와 `segmentation-layer` 캔버스를 제거(코드는 번들에 남아 있음)
- **카메라 720p**: 카메라는 손 인식에만 쓰이므로 1280×720@30 요청 (손바닥 검출 입력이 192px라 그 이상은 낭비). 숨겨진 video의 CSS filter도 제거
- **파티클 루프**: `forEach` 클로저 → 인덱스 for 루프, 반발 강도 상수 호이스팅
- **백그라운드 탭**: `document.hidden`이면 12초 변형 재생성 스킵
- **손 반발 컬링**: 랜드마크 바운딩 박스(+반발 반경 `zl`) 밖 파티클은 랜드마크 루프를 건너뜀 (결과 동일)
- **FPS 거버너 갭 무시**: 2.5초 이상 프레임 공백(탭 복귀)은 저FPS로 판정하지 않음
- **리사이즈 디바운스**: 150ms, 크기 변화 없으면 무시 (모바일 주소창 resize 폭주로 포스터가 리셋되던 문제)

### 화면 매핑 / 조작 (현재 적용됨)
- **커버 크롭**: 비디오를 화면 비율에 맞춰 중앙 크롭(`object-fit: cover`와 동일)해서 손 랜드마크(`bv(hands, size, videoWidth, videoHeight)`)에 적용 (모자이크 `s4`에도 같은 크롭 코드가 있음). 예전엔 세로 화면에서 영상이 찌그러지고 손 위치가 어긋났음
- **다음 포스터**: 엔진 `next()` = 변형 재생성 + 12초 타이머 재시작. 트리거: Space/Enter/→ 키, ✌️(Victory) 제스처 약 0.2초 유지(쿨다운 3초). `F` 키는 전체화면
- **카메라 오류**: `NotAllowedError`/`NotFoundError`/`NotReadableError` 별로 다른 안내 문구

### 중요 주의사항

**⚠️ 캐시 버스팅 필수**: `_headers`에서 `/assets/*`가 `max-age=31536000, immutable`로 설정됨. 번들 수정 시 **반드시 파일명을 변경**해야 CDN 캐시가 갱신됨.
```bash
# 파일명 변경 절차
NEW_HASH=$(md5sum assets/index-OLD.js | cut -c1-8)
mv assets/index-OLD.js "assets/index-${NEW_HASH}.js"
# index.html의 preload, stylesheet, script 참조도 모두 업데이트
```

**⚠️ 소수점 particleSpacing**: pixel index 계산 시 반드시 `|0`으로 floor 처리 필요.
```javascript
// 올바른: ((g|0)*r+(y|0))*4
// 잘못된: (g*r+y)*4  ← 소수점 spacing에서 엉뚱한 픽셀 참조
```

**⚠️ Canvas alpha**: 파티클 캔버스는 `alpha:false`(WebGL·2D 폴백 모두) 유지. 투명이면 아래 video/배경이 비침.

## 배포

- **호스팅**: Cloudflare Pages (정적), 빌드 명령 없음, 출력 디렉터리 `/`
- **도메인**: default.o5102o.com
- **HTML 캐시**: `max-age=0, must-revalidate` / **Assets 캐시**: `immutable` (파일명 해시로 버전 관리)

## 로컬 실행

```bash
python3 -m http.server 8082
```
