# CLAUDE.md — default-exhibition

## 검사

- `node --test`: 단위 테스트와 정적 검사(import 경로, 에셋 참조, `_headers` 캐시 규칙, immutable 에셋 덮어쓰기 금지)
- `node scripts/browser-smoke.mjs`: 헤드리스 Chrome과 가짜 카메라로 WebGL·Canvas 2D 경로, 리사이즈·포스터 교체·컨텍스트 손실을 확인
