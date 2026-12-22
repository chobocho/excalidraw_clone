# excalidraw_clone

[Excalidraw](https://github.com/excalidraw/excalidraw) 소스로 만드는, **서버 없이 더블클릭으로 열리는 `index.html` 한 개**입니다.

- 파일 하나(약 2 MB)에 편집기·스타일·그림이 모두 들어 있습니다. 인터넷에 접속하지 않습니다.
- **폐쇄망에서 쓰고, 폐쇄망에서 빌드합니다.** `./build.sh` 가 `release/index.html` 을 만듭니다.
- 그림은 브라우저에 자동 저장되고, `.excalidraw` 파일·PNG·SVG 로 내보냅니다.
- 원본의 온라인 기능은 뺀 **기능을 줄인 클론**입니다.
- 원본에 없는 그림(아이콘, 로고, 스티커 16종)은 [gamemaker](https://github.com/chobocho/gamemaker) 의 도트 엔진으로 그렸습니다.
- **선택: 공유 서버**(`server/`, Python 표준 라이브러리). 사내 로그인 사이트 뒤에 두면 게시물을 부서·사용자별
  읽기/쓰기 권한으로 함께 씁니다. 서버가 없으면 같은 `index.html` 이 지금처럼 혼자 동작합니다. → [공유 서버](#공유-서버-선택)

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
| 실시간 협업(커서·획 실시간), Excalidraw+ | ○ | ✕ |
| 공유 게시물(링크, 부서·사용자 권한, 2초 간격 동기화) | Excalidraw+ | ○ 공유 서버가 있을 때 |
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
- **크기 한도**: 그림 1장 4MB(편집기가 1440px 로 줄인 뒤의 크기), 캔버스 전체 20MB(지우지 않은 도형의 JSON + 그 도형들의 그림.
  지운 도형의 그림과 기본 스티커는 세지 않음). 넘게 하는 그림은 넣지 않고 알립니다. 공유 게시물에서는 서버도 같은 규칙으로
  막습니다(`413`). 이미 있던 그림(불러온 것, 서버에서 받은 것)은 한도를 넘어도 지우지 않습니다(`src/limits.ts`).

## 빌드 (폐쇄망)

```bash
./build.sh           # → release/index.html (압축)
./build.sh --dev     # → release/index.dev.html (압축 안 함, 디버깅용)
./build.sh --test    # 빌드한 뒤 검사: file:// 브라우저 검사 + (python3 이 있으면) 공유 서버 단위·브라우저 검사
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
- 한국어 번역 보충 — 원본 `ko-KR.json` 에 아직 없는 글은 `src/locales/ko-KR.extra.json` 에 넣습니다.
  빌드가 덮어 합치고, 그래도 빠진 글이 있으면 열쇠 이름을 경고로 알립니다(빠지면 화면에 영어가 섞입니다).

원본을 올리는 순서는 `vendor/excalidraw/UPSTREAM.md` 에 있습니다.

## 공유 서버 (선택)

사내 로그인 사이트 안에서 게시물을 함께 쓰기 위한 서버입니다. **Python 3.10 이상 표준 라이브러리만** 씁니다
(PostgreSQL 을 쓸 때만 `psycopg` 3 또는 `psycopg2`). 빌드할 것이 없어 폐쇄망 반입이 간단합니다.

```
브라우저 ──(로그인 쿠키)──▶ 사내 사이트 프록시 ──(X-User-Id, X-User-Dept 헤더)──▶ server/ ──▶ SQLite 또는 PostgreSQL
                                                                                 └─ / 에서 release/index.html 도 내려준다
```

### 실행

```bash
cd server
python3 -m excalidraw_server --db sqlite:///var/lib/excalidraw/draw.db --directory static:/etc/excalidraw/org.json
python3 -m excalidraw_server --db postgresql://draw:비밀번호@db:5432/draw          # PostgreSQL
python3 -m excalidraw_server --dev-user kim:DEV1 --directory static:org.sample.json  # 로컬 개발(프록시 없이 고정 사용자)
gunicorn -w 4 'excalidraw_server.wsgi:application'                                  # 운영(설정은 EXCALIDRAW_* 환경 변수)
```

| 옵션 | 환경 변수 | 기본값 | 설명 |
|---|---|---|---|
| `--host` / `--port` | `EXCALIDRAW_HOST` / `_PORT` | `127.0.0.1` / `8080` | 프록시만 붙도록 바깥에 열지 않습니다 |
| `--db` | `EXCALIDRAW_DB` | `sqlite://excalidraw.db` | `sqlite:///절대경로`, `postgresql://…` |
| `--index` | `EXCALIDRAW_INDEX` | `../release/index.html` | 내려줄 편집기 |
| `--directory` | `EXCALIDRAW_DIRECTORY` | `none` | 조직도: `none`, `static:파일.json`, `site:URL`(포팅 시 구현) |
| `--user-header` 등 | `EXCALIDRAW_USER_HEADER` / `_DEPT_HEADER` / `_NAME_HEADER` | `X-User-Id` / `X-User-Dept` / `X-User-Name` | 프록시가 붙이는 헤더 이름. 이름은 퍼센트 인코딩(UTF-8)으로 받습니다 |
| `--trusted-proxies` | `EXCALIDRAW_TRUSTED_PROXIES` | `127.0.0.1,::1` | 이 주소(대역 가능)에서 온 헤더만 믿습니다 |
| `--max-body-mb` | `EXCALIDRAW_MAX_BODY_MB` | `50` | 요청 본문 한도 |

### 권한

- 게시물을 만든 사람이 **소유자**입니다. 소유자만 권한을 바꾸고 게시물을 지웁니다.
- 소유자는 **부서** 또는 **사용자**에게 **읽기** 또는 **쓰기**를 줍니다. 쓰기는 읽기를 포함합니다.
- **부서 권한은 하위 부서로 내려갑니다.** "개발본부"에 주면 "개발1팀"도 받습니다(위로는 가지 않음).
- 여러 권한이 겹치면 가장 높은 것을 받습니다. 부서는 요청할 때의 소속으로 판단합니다(부서를 옮기면 권한도 따라감).
- 권한이 없는 사람에게는 게시물이 **없는 것처럼**(404) 보입니다. 읽기 권한자는 **보기 전용**으로 엽니다.

### 동기화

- 편집기는 열 때 `api/me` 를 묻습니다. **2초 안에 답이 없거나 404 면 동기화를 끄고 IndexedDB 에 기억**합니다.
  다음부터는 묻지 않습니다. 메뉴의 **서버 동기화** 로 다시 켜면 그때 다시 시도합니다. `file://` 로 열면 묻지 않습니다.
- 공유 게시물은 고치면 1초 안에 올리고, 2초마다 바뀌었는지 묻습니다(`ETag`/`304` 라 바뀐 것이 없으면 본문이 오가지 않음).
- 두 사람이 동시에 고치면 서버가 `409` 와 지금 내용을 돌려주고, 편집기가 원본의 `reconcileElements` 로
  **도형 단위로 합쳐** 다시 올립니다. 지운 도형도 "지움" 표시로 남겨 되살아나지 않습니다.
- 서버에 닿지 않으면 배지가 **오프라인** 으로 바뀌고, 고친 것은 브라우저에 남았다가 연결되면 올라갑니다.
- 그림 파일 하나를 못 올려도(크기 한도, 사내 프록시의 본문 크기 제한 등) 다른 도형의 동기화는 멈추지 않습니다.
  못 올린 그림은 알리고 나중에 다시 올립니다. 큰 그림은 느린 망(초당 32KB)에서도 끝까지 기다립니다.
  사내 프록시(nginx 등)의 본문 크기 제한은 **25MB 이상**으로 두세요(nginx 기본값 1MB 로는 큰 그림이 거절됩니다).
- 공유 게시물을 보는 동안 **로컬 그림은 그대로** 있습니다. 메뉴의 "로컬 그림으로 돌아가기" 로 돌아옵니다.

### 포팅할 때 채울 것

AI 코딩 에이전트에게 포팅을 맡길 때는 [`docs/PORTING_FOR_AI.md`](docs/PORTING_FOR_AI.md) 를 주세요. 불변 조건, 작업 순서, 완료 조건, 검증 절차가 들어 있습니다.

| 곳 | 할 일 |
|---|---|
| 프록시 | 로그인 확인 뒤 `X-User-Id`·`X-User-Dept`(·`X-User-Name`) 를 붙여 `/` 와 `/api/` 를 이 서버로 넘깁니다. **브라우저가 보낸 같은 이름의 헤더는 지우고** 붙여야 합니다 |
| 헤더 이름 | 사이트가 쓰는 이름이 다르면 `--user-header` 등으로 바꿉니다 |
| 조직도 | `server/excalidraw_server/directory.py` 의 `SiteDirectory` (부서 계층 `ancestors`, 찾기 `search`). 그 전에는 `static:` JSON 으로 씁니다(`server/org.sample.json`) |
| 하위 경로 | `/draw/` 처럼 하위 경로에 붙여도 됩니다. 편집기는 상대 경로(`api/…`)로 부릅니다 |

### 보안 메모

- 헤더 위조: `--trusted-proxies` 밖에서 온 요청의 신원 헤더는 무시합니다(401). 서버도 내부 주소에만 엽니다.
- CSRF: 바꾸는 요청은 `X-Excalidraw` 헤더가 있어야 합니다. 다른 사이트의 페이지는 사전 요청(CORS) 없이 이 헤더를 못 보냅니다.
- 그림 파일: 서버가 계산한 **내용 SHA-256** 으로 저장합니다. 남이 같은 파일 id 로 다른 그림을 먼저 올려 바꿔치기하지 못하고,
  같은 그림은 한 번만 저장됩니다. 파일은 그 게시물의 읽기 권한으로만 받습니다. 그림 형식(`image/*`)만 받고 `nosniff`·CSP 를 붙입니다.

### 서버 테스트

```bash
cd server && python3 -m unittest discover -s tests                     # SQLite(메모리·파일), 1초 이내
node --test tests/limits.test.mjs                                      # 크기 한도 계산(브라우저 없이)
EXCALIDRAW_TEST_PG=postgresql://user@host/testdb python3 -m unittest discover -s tests   # PostgreSQL 도
node tests/shared.mjs                                                  # 서버를 띄우고 사용자 셋이 브라우저로 써 보기
```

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
| `tests/shared.mjs` | 공유 서버를 띄운 브라우저 검사(사용자 셋, 권한·동시 편집·오프라인·그림 파일) |
| `server/` | 공유 서버(Python): `service.py` 권한·저장 규칙, `db.py` SQLite/PostgreSQL, `http.py` API, `auth.py` 프록시 헤더, `directory.py` 조직도 |
| `docs/PORTING_FOR_AI.md` | AI 에이전트용 포팅 가이드(불변 조건·작업 순서·검증 절차) |
| `src/server.ts`, `src/sharedSession.ts`, `src/SharedUI.tsx` | 편집기 쪽 공유: API·연결 확인·동기화 설정, 게시물 동기화, 목록·권한 대화 상자 |
| `vendor/excalidraw/` | 복사한 Excalidraw 소스(MIT) |

## 라이선스

MIT. Excalidraw 와 함께 묶인 라이브러리의 고지는 `THIRD_PARTY_NOTICES.md` 에 있습니다.
