# excalidraw_clone

[Excalidraw](https://github.com/excalidraw/excalidraw) 소스로 만드는, **서버 없이 더블클릭으로 열리는 `index.html` 한 개**입니다.

- 파일 하나(약 2 MB)에 편집기·스타일·그림이 모두 들어 있습니다. 인터넷에 접속하지 않습니다.
- **폐쇄망에서 쓰고, 폐쇄망에서 빌드합니다.** `./build.sh` 가 `release/index.html` 을 만듭니다.
- 그림은 브라우저에 자동 저장되고, `.excalidraw` 파일·PNG·SVG 로 내보냅니다.
- 원본의 온라인 기능은 뺀 **기능을 줄인 클론**입니다.
- 원본에 없는 그림(아이콘, 로고, 스티커 16종)은 [gamemaker](https://github.com/chobocho/gamemaker) 의 도트 엔진으로 그렸습니다.

## 쓰기

저장소의 `release/index.html` 을 브라우저로 엽니다. 설치도 빌드도 필요 없습니다.
이 파일 하나만 다른 컴퓨터로 복사해도 됩니다.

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

- 그림은 바뀐 것이 있을 때만 저장합니다(요소 버전 해시와 appState 비교). 마우스를 움직이기만 해서는 쓰지 않습니다.
- **같은 파일을 탭 두 개로 열어도 그림이 지워지지 않습니다.** 탭이 앞으로 오거나 저장하기 직전에
  다른 탭이 쓴 흔적(stamp)을 확인하고, 이 탭에 저장 안 된 변경이 있으면 원본의 `reconcileElements` 로
  요소 단위 병합(버전이 높은 쪽 우선)을, 없으면 저장된 그림을 그대로 불러옵니다.
- IndexedDB 쓰기가 실패하면(용량 초과 등) 저장된 것으로 치지 않고 다음에 다시 씁니다.
- 뒤에 숨은 탭은 타이머로 저장하지 않고, 다시 보일 때 다른 탭의 그림을 먼저 받은 뒤 저장합니다
  (원본 excalidraw-app 의 `LocalData.isSavePaused` 와 같은 규칙). 숨는 순간의 마지막 저장은 합니다.
- 캔버스·라이브러리 어디에도 안 쓰이게 된 그림 파일은 바로 지우지 않고, **하루 동안 아무 탭도 쓰지 않았을 때** 지웁니다
  (원본의 `clearObsoleteFiles` 와 같은 유예). 마지막으로 쓰인 시각은 localStorage 의 작은 표에 둡니다.

## 빌드 (폐쇄망)

```bash
./build.sh           # → release/index.html (압축)
./build.sh --dev     # → release/index.dev.html (압축 안 함, 디버깅용)
./build.sh --test    # 빌드한 뒤 release/index.html 을 file:// 로 열어 그려 보는 검사
./build.sh --check   # 새로 빌드한 결과가 커밋된 release/index.html 과 같은지 확인(다르면 종료 코드 1)
```

**필요한 것은 Node.js 22 이상뿐이고, 빌드 중 네트워크에 접속하지 않습니다.** 저장소를 통째로 폐쇄망에 들이면 됩니다.

| 필요한 것 | 어디에 있나 |
|---|---|
| Excalidraw 소스 | `vendor/excalidraw/` 에 복사 |
| npm 패키지(react, sass 등 138개) | `vendor/npm/*.tgz` 에 보관. `build.sh` 가 `package-lock.json` 의 SHA-512 와 견준 뒤 `node_modules/` 에 풉니다. npm 명령은 쓰지 않습니다 |
| 번들러 | 네이티브 esbuild (linux-x64, linux-arm64, win32-x64, darwin-arm64, darwin-x64). 그 밖의 플랫폼은 esbuild-wasm 으로 자동 전환 |
| 그림 | `assets/` 에 PNG 로 포함 |

같은 소스는 어느 플랫폼, 어느 번들러(네이티브/wasm)로 빌드해도 바이트까지 같은 `index.html` 이 나옵니다.

`--test` 에는 Playwright 와 Chromium 이 전역에 설치돼 있어야 합니다(빌드에는 필요 없습니다).

### 의존성을 바꿀 때 (인터넷 되는 곳에서)

```bash
npm install <패키지>           # package.json, package-lock.json 갱신
npm run vendor:npm             # 잠금 파일에 맞춰 vendor/npm/*.tgz 를 받고, 빠진 것은 지움
```

`vendor:npm` 은 `npm pack` 으로 받으므로 npm 에 설정한 프록시·사설 레지스트리를 그대로 따릅니다.
받은 파일은 잠금 파일의 무결성 해시(SRI)로 검증합니다.

네이티브 esbuild 를 보관할 플랫폼은 `tools/npm_offline.mjs` 의 `NATIVE` 목록에서 정합니다.

### 빌드가 하는 일

```
src/main.tsx ─┐
vendor/…      ├─ esbuild (IIFE 한 덩어리, 코드 분할 없음) ─▶ JS + CSS ─▶ src/index.template.html 에 끼움 ─▶ release/index.html
assets/*.png ─┘   └ build/patches.mjs 의 stub·패치 적용
```

`file://` 에서는 ES 모듈, 동적 `import()`, `fetch`, 모듈 워커가 막힙니다. 그래서

- 출력 형식을 IIFE 로 하고 코드 분할을 끕니다. `import()` 는 번들 안의 함수 호출이 됩니다.
- 그림은 data URL 로 넣고, CSS 에 바깥을 가리키는 `url()` 이 남으면 빌드가 실패합니다.
- 인라인 `<script>` 안의 `</script`, `<!--` 는 `\x3C` 로 바꿉니다. HTML 파서가 스크립트를 중간에
  끊어 빈 화면이 되는 것을 막기 위해서이며, 남아 있으면 빌드가 실패합니다.
- 워커를 쓰던 미니맵은 원본의 대체 경로(메인 스레드)로 돕니다.

의존성을 실행 파일 하나에 모두 넣는다는 점에서 C/C++ 의 정적 링크(`-static`), Go 의 단일 바이너리,
Python 의 zipapp, Java 의 fat JAR 과 같은 생각입니다. 브라우저에는 링커가 없으니 번들러가 그 일을 합니다.

### 원본을 고치는 방법

`vendor/` 의 파일은 원본 그대로 두고, 달라지는 점은 **`build/patches.mjs` 한 파일**에 모았습니다.

- `STUBS` — 모듈 전체를 `src/stubs/` 의 파일로 바꿉니다(글꼴 파일 목록, 글꼴 서브셋, AI·Mermaid 대화 상자).
- `PATCHES` — 파일 안의 문자열 하나를 바꿉니다. 찾는 문자열이 없으면 빌드가 실패하므로,
  원본을 새로 복사했을 때 패치가 조용히 빠지지 않습니다. 두 번 이상 나와도 실패합니다.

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
| `release/index.html` | 빌드 결과물(배포용). 이것만 있으면 됩니다 |
| `build.sh` | 폐쇄망 빌드: 보관한 패키지 풀기 → 묶기 |
| `build.mjs`, `build/patches.mjs` | 묶는 스크립트, 원본과 달라지는 점 |
| `tools/npm_offline.mjs`, `vendor/npm/` | npm 패키지 보관함과 그것을 받고 푸는 스크립트 |
| `src/main.tsx` | 편집기를 감싸는 앱: 자동 저장, 언어 전환, 메뉴, 환영 화면 |
| `src/storage.ts` | localStorage·IndexedDB 래퍼, 탭 사이 stamp |
| `src/persistence.ts` | 그림·파일·라이브러리 저장(변경 감지, 실패 처리) |
| `src/stickers.ts`, `src/libraryFiles.ts` | 기본 스티커 라이브러리 |
| `src/stubs/` | 원본 모듈을 대신하는 파일 |
| `assets/`, `tools/make_assets.py` | 도트 그림과 그리는 스크립트 |
| `tests/smoke.mjs` | `file://` 브라우저 검사 |
| `vendor/excalidraw/` | 복사한 Excalidraw 소스(MIT) |

## 라이선스

MIT. Excalidraw 와 함께 묶인 라이브러리의 고지는 `THIRD_PARTY_NOTICES.md` 에 있습니다.
