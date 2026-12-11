# excalidraw_clone

[Excalidraw](https://github.com/excalidraw/excalidraw) 소스로 만드는, **서버 없이 더블클릭으로 열리는 `index.html` 한 개**입니다.

- 파일 하나(약 2 MB)에 편집기·스타일·그림이 모두 들어 있습니다. 인터넷에 접속하지 않습니다.
- 그림은 브라우저에 자동 저장되고, `.excalidraw` 파일·PNG·SVG 로 내보냅니다.
- 원본의 온라인 기능은 뺀 **기능을 줄인 클론**입니다.
- 원본에 없는 그림(아이콘, 로고, 스티커 16종)은 [gamemaker](https://github.com/chobocho/gamemaker) 의 도트 엔진으로 그렸습니다.

## 쓰기

저장소의 `index.html` 을 브라우저로 엽니다. 설치도 빌드도 필요 없습니다.

## 원본과 다른 점

| | 원본(excalidraw.com) | 이 클론 |
|---|---|---|
| 그리기·편집(도형, 화살표 붙이기, 글자, 자유 곡선, 프레임, 그림 넣기, 레이저, 색 채우기, 미니맵, 찾기) | ○ | ○ (원본 코드 그대로) |
| 저장 | 브라우저 + 파일 | 브라우저(localStorage·IndexedDB) + 파일 |
| 내보내기(PNG, SVG, 클립보드, `.excalidraw`) | ○ | ○ (SVG 에 글꼴을 넣지 않음) |
| 라이브러리 | 온라인 목록에서 받기 | 내장 도트 스티커 16종 + 직접 추가 + `.excalidrawlib` 불러오기 |
| 실시간 협업, 공유 링크, Excalidraw+ | ○ | ✕ |
| AI(글 → 다이어그램, 와이어프레임 → 코드), Mermaid 변환 | ○ | ✕ |
| 웹 임베드(유튜브 등) | ○ | ✕ |
| 글꼴 | 손글씨 글꼴(Excalifont 등) 내장, 구글 글꼴 | **시스템 글꼴만** (손글씨·보통·코드 세 가지) |
| 언어 | 40여 개 | 한국어, 영어 |
| 명령 팔레트, PWA(설치·오프라인 캐시) | ○ | ✕ |

글꼴을 넣지 않았으므로 "손글씨"는 운영체제에 있는 손글씨 글꼴로 보입니다
(Windows 는 Segoe Print, macOS 는 Bradley Hand, 그 밖에는 브라우저의 `cursive`).
같은 그림도 컴퓨터마다 글자 모양과 폭이 조금 다를 수 있습니다.

### 저장에 대해

`file://` 로 연 페이지의 저장소는 브라우저마다 다르게 나뉩니다(Chrome 은 파일 경로마다 따로).
`index.html` 을 다른 폴더로 옮기거나 다른 브라우저로 열면 전에 그린 그림이 보이지 않습니다.
오래 둘 그림은 메뉴의 **다른 이름으로 저장** 으로 `.excalidraw` 파일로 내려받아 두세요.

## 빌드

```bash
npm install          # 처음 한 번. Node.js 22 이상
npm run build        # → index.html (압축)
npm run build:dev    # → index.dev.html (압축 안 함, 디버깅용)
npm test             # index.html 을 file:// 로 열어 그려 보는 검사 (Playwright 가 전역에 있어야 함)
```

Excalidraw 소스는 `vendor/` 에 복사해 두었으므로 빌드할 때 원본 저장소에 접속하지 않습니다.
npm 패키지(react 등)는 `npm install` 로 받습니다.

### 빌드가 하는 일

```
src/main.tsx ─┐
vendor/…      ├─ esbuild (IIFE 한 덩어리, 코드 분할 없음) ─▶ JS + CSS ─▶ src/index.template.html 에 끼움 ─▶ index.html
assets/*.png ─┘   └ build/patches.mjs 의 stub·패치 적용
```

`file://` 에서는 ES 모듈, 동적 `import()`, `fetch`, 모듈 워커가 막힙니다. 그래서

- 출력 형식을 IIFE 로 하고 코드 분할을 끕니다. `import()` 는 번들 안의 함수 호출이 됩니다.
- 그림은 data URL 로 넣고, CSS 에 바깥을 가리키는 `url()` 이 남으면 빌드가 실패합니다.
- 워커를 쓰던 미니맵은 원본의 대체 경로(메인 스레드)로 돕니다.

의존성을 실행 파일 하나에 모두 넣는다는 점에서 C/C++ 의 정적 링크(`-static`), Go 의 단일 바이너리,
Python 의 zipapp, Java 의 fat JAR 과 같은 생각입니다. 브라우저에는 링커가 없으니 번들러가 그 일을 합니다.

### 원본을 고치는 방법

`vendor/` 의 파일은 원본 그대로 두고, 달라지는 점은 **`build/patches.mjs` 한 파일**에 모았습니다.

- `STUBS` — 모듈 전체를 `src/stubs/` 의 파일로 바꿉니다(글꼴 파일 목록, 글꼴 서브셋, AI·Mermaid 대화 상자).
- `PATCHES` — 파일 안의 문자열 하나를 바꿉니다. 찾는 문자열이 없으면 빌드가 실패하므로,
  원본을 새로 복사했을 때 패치가 조용히 빠지지 않습니다.

원본을 올리는 순서는 `vendor/excalidraw/UPSTREAM.md` 에 있습니다.

## 그림 에셋

```bash
python tools/make_assets.py     # ../gamemaker 가 있어야 함 (또는 GAMEMAKER_DIR=…)
```

gamemaker 의 `core/pixelart.py`(Canvas, 색상 이동 램프, 외곽선)와 `core/png.py`(PNG 인코더)를 불러
32칸 격자에 그리고 4배 최근접 확대해 `assets/` 에 PNG 로 씁니다. 표준 라이브러리만 쓰고 난수가 없어
언제 실행해도 같은 파일이 나옵니다. 만든 PNG 는 저장소에 들어 있으므로 **빌드에는 gamemaker 가 필요 없습니다.**

스티커를 더하려면 `tools/make_assets.py` 에 그리는 함수를 쓰고 `STICKERS` 목록에 한 줄 더합니다.
빌드가 `assets/stickers/index.json` 을 읽어 라이브러리에 넣습니다.

## 폴더

| 경로 | 내용 |
|---|---|
| `index.html` | 빌드 결과물(배포용). 이것만 있으면 됩니다 |
| `build.mjs`, `build/patches.mjs` | 빌드 스크립트, 원본과 달라지는 점 |
| `src/main.tsx` | 편집기를 감싸는 앱: 자동 저장, 언어 전환, 메뉴, 환영 화면 |
| `src/storage.ts` | localStorage·IndexedDB 래퍼 |
| `src/stickers.ts`, `src/libraryFiles.ts` | 기본 스티커 라이브러리 |
| `src/stubs/` | 원본 모듈을 대신하는 파일 |
| `assets/`, `tools/make_assets.py` | 도트 그림과 그리는 스크립트 |
| `tests/smoke.mjs` | `file://` 브라우저 검사 |
| `vendor/excalidraw/` | 복사한 Excalidraw 소스(MIT) |

## 라이선스

MIT. Excalidraw 와 함께 묶인 라이브러리의 고지는 `THIRD_PARTY_NOTICES.md` 에 있습니다.
