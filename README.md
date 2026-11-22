# default

웹캠으로 손을 인식해 파티클 포스터와 상호작용하는 인터랙티브 전시 앱입니다. → https://default.o5102o.com

- 빌드 없이 정적 파일만으로 동작합니다 (Vite 빌드 결과물을 직접 관리).
- 손 인식: MediaPipe Gesture Recognizer (모델과 WASM은 `models/`, `vendor/mediapipe/`에 포함).
- 조작: Space / Enter / → 또는 ✌️ 제스처로 다음 포스터, `F` 키로 전체화면.

## 로컬 실행

```bash
python3 -m http.server 8082
```

카메라 권한이 필요하므로 `localhost` 또는 HTTPS에서 여세요.

## 참고

- 원본 소스(`src/`)는 빌드 후 삭제되었고 커밋 `54a23d4`에만 남아 있습니다: `git show 54a23d4:src/lib/particlePoster.js`
- `assets/*`는 장기 캐시되므로 번들을 수정하면 파일명도 바꾸고 `index.html` 참조를 갱신해야 합니다. 자세한 내용은 `CLAUDE.md`.
- 이 저장소는 `jaylee1020/o5102o.com`의 `default/` 폴더를 히스토리와 함께 분리한 것입니다.
