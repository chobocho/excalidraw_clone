# 복사해 온 원본

- 저장소: https://github.com/excalidraw/excalidraw
- 커밋: `02fbf77ded170d9405ca7c4b94f30c4652d8278a` (2026-12-09)
- 라이선스: MIT (`LICENSE`)
- 가져온 범위: `packages/` (편집기와 그 하위 패키지). `excalidraw-app/`(협업·공유·Firebase·PWA 가 붙은 웹 앱)은 가져오지 않았다.

## 복사하면서 뺀 파일

| 뺀 것 | 까닭 |
|---|---|
| 테스트(`tests/`, `*.test.ts(x)`, `__snapshots__`, `__mocks__`) | 빌드에 쓰이지 않는다 |
| 글꼴 파일(`*.woff2`, `*.ttf`, `*.sfd`) | 시스템 글꼴만 쓴다 |
| `subset/` 의 harfbuzz·woff2 WASM 과 워커 | 글꼴을 잘라 SVG 에 넣는 코드. 넣을 글꼴이 없다 |
| `locales/` 의 영어·한국어 밖 번역 | 두 언어만 지원한다 |
| `README.md`, `CHANGELOG.md`, `tsconfig.json`, eslint 설정 | 원본 저장소의 개발 설정 |

남은 파일은 **원본 그대로**다. 동작을 바꾸는 곳은 모두 저장소 루트의 `build/patches.mjs` 에 있고
빌드할 때만 적용된다.

## 새 버전으로 올리기

1. 원본을 받아 `packages/` 를 이 폴더에 덮어쓰고 위 표의 파일을 다시 뺀다.
2. `./build.sh` — 패치할 문자열이 사라졌으면 빌드가 어느 패치인지 알리며 실패한다.
3. `./build.sh --test` 로 `file://` 동작을 확인한다.
4. 이 파일의 커밋 해시를 고친다.
