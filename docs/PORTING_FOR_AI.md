# 포팅 가이드 (AI 에이전트용)

> 이 문서는 **사내 사이트에 이 프로젝트를 붙이는 일을 맡은 AI 코딩 에이전트**를 위해 썼습니다.
> 사람이 읽어도 되지만, 순서·완료 조건·금지 사항을 기계적으로 따를 수 있게 적었습니다.
> 사람용 설명은 `README.md` 의 "공유 서버 (선택)" 절을 보세요.

---

## 0. 먼저 읽을 것 (요약)

- **목표**: 사내 로그인 사이트 뒤에 `server/` 를 붙여, 편집기(`release/index.html`)의 그림을 여러 사람이 권한에 따라 함께 쓰게 한다.
- **이미 끝난 것**: 서버(REST·권한·동시 저장·파일), 클라이언트(동기화·권한 UI·오프라인), SQLite/PostgreSQL 추상화, 테스트.
- **포팅에서 할 일** (이 문서의 본론):
  1. 프록시가 신원 헤더를 붙이게 한다 (§3)
  2. 헤더 이름을 사이트에 맞춘다 (§4)
  3. 조직도 연결 `SiteDirectory` 를 구현한다 (§5)
  4. DB 와 배포를 고른다 (§6, §7)
  5. 검증한다 (§9)
- **절대 깨면 안 되는 것**: §2 불변 조건. 하나라도 바꿔야 한다면 **멈추고 사람에게 묻는다.**

---

## 1. 지도

```
브라우저 ──(로그인 쿠키)──▶ 사내 프록시 ──(X-User-Id / X-User-Dept / X-User-Name)──▶ server/ (WSGI) ──▶ SQLite | PostgreSQL
                                                                                    └─ GET / 에서 release/index.html
```

| 경로 | 역할 | 포팅 중 수정 |
|---|---|---|
| `server/excalidraw_server/auth.py` | 프록시 헤더 → `Identity(id, dept, name)`; `trusted_proxies` 검사 | 거의 없음 (설정으로 해결) |
| `server/excalidraw_server/directory.py` | 조직도: `ancestors(dept)`, `search(q)` | **`SiteDirectory` 구현** |
| `server/excalidraw_server/service.py` | 권한·게시물·파일 비즈니스 규칙 (HTTP 모름) | 원칙적으로 **수정 금지** |
| `server/excalidraw_server/http.py` | WSGI 라우팅, 상태 코드, ETag, CSRF | 원칙적으로 **수정 금지** |
| `server/excalidraw_server/db.py` | DB 추상화 (`?` 자리표시자, `{blob}`/`{bigint}`) | 새 DB 를 더할 때만 |
| `server/excalidraw_server/wsgi.py` | `application` (gunicorn 진입점), `EXCALIDRAW_*` 환경 변수 | 설정 항목을 더할 때만 |
| `server/excalidraw_server/__main__.py` | 표준 라이브러리 스레드 서버 (개발·소규모) | 설정 항목을 더할 때만 |
| `server/tests/` | `unittest` (SQLite 메모리·파일, PG 선택) | **새 코드에 테스트 추가** |
| `server/org.sample.json` | 정적 조직도 예시 (테스트 픽스처) | 수정 금지 (테스트가 의존) |
| `src/server.ts` | REST 클라이언트, 2초 탐침, 동기화 설정 (IndexedDB `settings`/`sync`) | 거의 없음 |
| `src/sharedSession.ts` | 공유 게시물 동기화 (푸시·폴링·충돌 병합·오프라인 캐시) | 수정 금지 |
| `src/SharedUI.tsx` | 게시물 목록·공유 설정·배지 UI | 문구 정도 |
| `tests/shared.mjs` | 서버 + 브라우저 3인 E2E | 수정 금지 (회귀 기준) |
| `vendor/excalidraw/` | 원본 소스 사본 | **절대 직접 수정 금지** (패치는 `build/patches.mjs`) |

---

## 2. 불변 조건 (바꾸지 말 것)

아래 항목은 클라이언트·서버·테스트가 서로 기대는 **계약**입니다. 바꿔야 할 이유가 생기면 작업을 멈추고 사람에게 확인받으세요.

| # | 불변 조건 | 깨지면 |
|---|---|---|
| I1 | 신원 헤더는 `trusted_proxies` 안의 피어(REMOTE_ADDR)에서 온 것만 믿는다. 그 밖은 401 | 누구나 남을 사칭 |
| I2 | 프록시는 **브라우저가 보낸 같은 이름의 신원 헤더를 지우고(덮어쓰고)** 붙인다 | 로그인한 사용자가 남을 사칭 |
| I3 | 권한이 없으면 **404**(존재를 숨김), 읽을 수는 있는데 모자라면 **403** | 게시물 id 로 존재 여부 탐지 가능 |
| I4 | 권한 단계: NONE 0 < READ 1 < WRITE 2 < OWNER 3. 실효 권한 = max(사용자 권한, 내 부서와 **상위** 부서 권한). 아래로만 상속 | 권한 의미가 바뀜 |
| I5 | 소유자만 ACL 변경·삭제. 소유자 자신의 ACL 항목은 무시 | 권한 탈취 |
| I6 | 저장은 `UPDATE … WHERE id=? AND revision=?`. 0행이면 409 + `{"error":"conflict","current":{…}}` | 동시 편집 시 덮어쓰기(유실) |
| I7 | `GET /api/scenes/{id}` 의 ETag 는 정확히 `"r{revision}.{level}"` (level ∈ read/write/owner) | 권한 변경이 폴링에 안 보임, 클라이언트 304 처리 오작동 |
| I8 | 바꾸는 요청(POST/PUT/DELETE)은 `X-Excalidraw` 헤더 필수. CORS 허용 헤더를 **추가하지 않는다** | CSRF |
| I9 | 그림 파일은 서버가 계산한 **내용 SHA-256** 으로 저장, `scene_files(scene_id, file_id, hash)` 로 연결. 읽기는 게시물 권한으로만 | 파일 바꿔치기, 권한 우회 |
| I10 | 파일 응답 헤더: `nosniff`, `CSP default-src 'none'; style-src 'unsafe-inline'; sandbox`, `Cache-Control: private` | SVG 를 통한 XSS |
| I11 | 클라이언트는 모든 API 를 **상대 경로** `api/…` 로 부른다 | 하위 경로 배포가 깨짐 |
| I12 | `index.html` 은 서버 없이(`file://`)도 동작한다. 서버 기능은 탐침 성공 시에만 켜진다 | 폐쇄망 단독 사용이 깨짐 |
| I13 | SQL 은 `?` 자리표시자 한 벌. 문자열 상수 안에 `?`·`%` 를 쓰지 않는다 (PG 변환이 단순 치환) | PG 에서만 깨짐 |
| I14 | 시각은 밀리초 정수 (`Date.now()` 와 같은 단위) | 목록 정렬·표시 오류 |

---

## 3. 프록시 (작업 1)

### 할 일
1. 로그인 확인이 끝난 요청만 `/`(또는 하위 경로)와 `/api/` 를 이 서버로 넘긴다.
2. 다음 헤더를 **덮어써서** 붙인다 (I2). 이름은 사이트에 맞게 바꿔도 된다 (§4).
   - `X-User-Id`: 사번 등 변하지 않는 id (필수)
   - `X-User-Dept`: 부서 **코드** (필수, 조직도의 `code` 와 같은 체계)
   - `X-User-Name`: 표시 이름 (선택). 한글이면 **UTF-8 퍼센트 인코딩**해서 보낸다 (헤더는 Latin-1)
3. 서버는 `127.0.0.1` 또는 내부 주소에만 연다. `--trusted-proxies` 에 프록시 주소(또는 대역)를 넣는다.

### nginx 예시 (참고용, 사이트 구조에 맞게 바꿀 것)
```nginx
location /draw/ {
    auth_request /_auth;                                   # 사이트의 로그인 확인
    auth_request_set $uid  $upstream_http_x_auth_user;
    auth_request_set $dept $upstream_http_x_auth_dept;
    proxy_set_header X-User-Id   $uid;                     # proxy_set_header 는 같은 이름의 클라이언트 헤더를 대체한다
    proxy_set_header X-User-Dept $dept;
    proxy_set_header X-User-Name "";                       # 인코딩할 수 없으면 비워서라도 클라이언트 값을 지운다
    proxy_pass http://127.0.0.1:8080/;                     # 끝의 / 로 /draw/ 접두사를 떼어 넘긴다
    client_max_body_size 50m;                              # --max-body-mb 와 맞춘다
}
```
- Apache 라면 `RequestHeader set`(대체)을 쓴다. `RequestHeader add` 는 **안 된다** (클라이언트 값이 남음).
- nginx 는 이름에 밑줄(`_`)이 든 헤더를 기본으로 버린다. 헤더 이름에는 하이픈을 쓴다.

### 완료 조건
- [ ] 프록시를 거치지 않은 직접 요청: `curl -H 'X-User-Id: x' -H 'X-User-Dept: y' http://서버/api/me` → **401** (피어가 신뢰 목록 밖일 때)
- [ ] 프록시 경유, 브라우저가 `X-User-Id: 남` 을 보내도 `/api/me` 는 **로그인한 본인**을 돌려준다
- [ ] 한글 이름이 `/api/me` 의 `name` 에 깨지지 않고 나온다 (보내는 경우)

---

## 4. 헤더 이름 (작업 2)

코드 수정 없이 설정으로 바꾼다.

| CLI | 환경 변수 | 기본값 |
|---|---|---|
| `--user-header` | `EXCALIDRAW_USER_HEADER` | `X-User-Id` |
| `--dept-header` | `EXCALIDRAW_DEPT_HEADER` | `X-User-Dept` |
| `--name-header` | `EXCALIDRAW_NAME_HEADER` | `X-User-Name` (빈 문자열이면 사용 안 함) |
| `--trusted-proxies` | `EXCALIDRAW_TRUSTED_PROXIES` | `127.0.0.1,::1` (쉼표 구분, CIDR 가능) |

- `--dev-user id:DEPT` / `EXCALIDRAW_DEV_USER` 는 **로컬 개발 전용**이다. 운영 설정에 넣으면 모든 요청이 그 사람이 된다. 운영 배포 스크립트에 이 값이 없는지 확인한다.
- 사이트가 id·부서를 헤더가 아닌 다른 방식(예: 서명된 JWT)으로 준다면, `ProxyHeaderAuth` 와 같은 `identify(environ) -> Identity | None` 를 가진 클래스를 새로 만들고 `wsgi.build_app` 에서 고른다. `http.py` 는 `auth.identify` 하나만 부른다. 서명 검증 실패는 `None`(401)이어야 한다.

---

## 5. 조직도 `SiteDirectory` (작업 3, 핵심)

파일: `server/excalidraw_server/directory.py`. 지금은 `NotImplementedError` 를 던진다.

### 계약
```python
class Directory(ABC):
    def ancestors(self, dept: str) -> tuple[str, ...]: ...
    # 자기 부서부터 최상위까지. 언제나 dept 자신이 맨 앞. 예) ancestors("DEV1") == ("DEV1", "DEV", "HQ")
    def search(self, query: str, limit: int = 20) -> list[dict]: ...
    # 부서가 먼저, 그다음 사용자. 대소문자 무시 부분 일치.
    #   부서:   {"kind": "dept", "id": 코드, "name": 이름}
    #   사용자: {"kind": "user", "id": 사용자id, "name": 이름, "dept": 부서코드, "dept_name": 부서이름}
```

### 구현 규칙
1. **`ancestors` 는 요청마다 불린다** (권한 검사 SQL 의 `IN (...)` 인자). 원격 API 결과는 **TTL 캐시**에 둔다 (권장 5분). `functools.lru_cache` 는 만료가 없어 쓰지 않는다.
2. 캐시는 **스레드 안전**해야 한다 (gunicorn 스레드 워커, 표준 서버의 스레드). `dict` + `threading.Lock`, 또는 갱신 시 새 dict 로 교체.
3. **조직도에 없는 부서**나 **API 장애** 때는 예외 대신 `(dept,)` 를 돌려준다. 그래야 자기 부서에 직접 받은 권한은 계속 쓸 수 있다. 장애는 로그에 남긴다. 단, 만료된 캐시 값이 있으면 그것을 우선 쓴다 (stale-while-error).
4. 계층에 **고리**가 있어도 멈춰야 한다 (`StaticDirectory.ancestors` 의 `seen` 집합 참고).
5. `search` 는 빈 질의에 `[]`. 결과는 `limit` 이하. 장애 시 `[]` 를 돌려주고 로그를 남긴다 (UI 는 "결과 없음"으로 보인다).
6. HTTP 는 표준 라이브러리 `urllib.request` 로 부르고 **타임아웃을 반드시** 준다 (권장 2초). 폐쇄망이므로 외부 패키지 추가는 피한다.
7. 테스트 가능하게 **가져오기 함수를 주입**받는다. 예:
   ```python
   class SiteDirectory(Directory):
       def __init__(self, base_url: str, fetch=None, ttl=300.0, clock=time.monotonic):
           self._fetch = fetch or self._http_get_json   # 테스트에서는 가짜 함수
   ```
8. `load_directory("site:URL")` 이 이 클래스를 만든다. 인증 토큰이 필요하면 **환경 변수**(예: `EXCALIDRAW_DIRECTORY_TOKEN`)로 받고 코드·저장소에 넣지 않는다.

### 테스트 (반드시 추가: `server/tests/test_directory.py`)
- 가짜 `fetch` 로 `ORG` 와 같은 계층을 흉내 내고, `StaticDirectory` 와 **같은 결과**가 나오는지 (`ancestors`, `search` 순서·모양)
- TTL 안에서는 `fetch` 를 다시 부르지 않음 / TTL 이 지나면 다시 부름 (`clock` 주입)
- `fetch` 가 예외를 던지면 `(dept,)` 또는 만료 캐시 값
- 고리가 있는 자료에서 멈춤
- 여러 스레드에서 동시에 불러도 예외 없음
- 권한 통합: `support.DBTestCase` 패턴으로 `Service(db, SiteDirectory(fetch=가짜))` 를 만들어 "부서 권한이 하위로 내려간다" 를 확인 (`test_service.py` 의 `Permissions` 참고)

### 완료 조건
- [ ] `cd server && python3 -m unittest discover -s tests` 통과 (기존 테스트 하나도 깨지지 않음)
- [ ] 실제 조직도로 `GET /api/directory?q=팀이름` 이 부서·사용자를 돌려줌
- [ ] 상위 부서에 준 권한으로 하위 부서 사용자가 게시물을 연다

---

## 6. DB (작업 4)

| 상황 | 권장 |
|---|---|
| 사용자 수십 명, 서버 한 대 | SQLite 파일 `sqlite:////var/lib/excalidraw/draw.db` (WAL, 스레드별 연결) |
| 여러 워커/서버, 백업 체계 있음 | PostgreSQL `postgresql://user:pass@host:5432/db` (`psycopg` 3 또는 `psycopg2`) |

- 스키마는 시작할 때 `create_schema()`(`IF NOT EXISTS`)로 만든다. **마이그레이션 도구는 없다.** 스키마를 바꿔야 하면 사람에게 확인받고, `db.py` 의 `SCHEMA` 와 별도의 일회성 SQL 을 함께 만든다.
- SQLite 를 gunicorn **여러 프로세스**로 쓰는 것은 가능하지만 (WAL + `BEGIN IMMEDIATE`, timeout 10초) 쓰기가 몰리면 PG 로 옮긴다.
- `:memory:` 는 테스트 전용이다.
- 다른 DB (예: Oracle, MySQL) 를 더해야 한다면: `Database` 를 상속해 `_connect`, `_cursor`, `_begin`, `blob_type`, `bigint_type` 을 채우고, `_PgCursor` 처럼 자리표시자를 변환한다. `ON CONFLICT … DO NOTHING` 을 쓰는 곳(`service.put_file`, `set_acl`)이 그 DB 에서 되는지 확인한다. 그리고 `support.make_db` / `for_each_db` 에 종류를 더해 **같은 테스트 전체**를 그 DB 로도 돌린다.
- PG 테스트: `EXCALIDRAW_TEST_PG=postgresql://…/빈_테스트_DB python3 -m unittest discover -s tests` (테스트가 테이블을 지우고 만든다. **운영 DB 를 넣지 말 것**).

---

## 7. 배포 (작업 5)

```bash
# 빌드 (Node 필요, 인터넷 불필요: vendor/ 와 node_modules 가 저장소에 있음)
./build.sh                       # → release/index.html (단일 파일)
./build.sh --test                # smoke + 서버 unittest + 서버 연동 E2E

# 운영 실행 예
EXCALIDRAW_DB=postgresql://draw:****@db/draw \
EXCALIDRAW_DIRECTORY=site:https://org-api.사내/v1 \
EXCALIDRAW_TRUSTED_PROXIES=10.0.0.5 \
EXCALIDRAW_INDEX=/opt/excalidraw/release/index.html \
gunicorn -w 4 -b 127.0.0.1:8080 'excalidraw_server.wsgi:application'
```

- **하위 경로**(`/draw/`)에 붙여도 된다 (I11). 프록시에서 접두사를 떼어 넘기거나, 떼지 않을 거라면 WSGI 서버에 `SCRIPT_NAME` 을 설정한다.
- `index.html` 을 이 서버가 아닌 사이트의 정적 서버에서 줄 수도 있다. 그때도 **페이지 위치 기준 `api/`** 가 이 서버로 가야 한다.
- 정적 파일 응답은 `Cache-Control: no-cache` 라 배포 즉시 반영된다.
- 본문 한도 `--max-body-mb`(기본 50)와 프록시 한도를 맞춘다. 초과 시 413.
- 로그: 표준 서버는 304 를 기록하지 않는다 (2초 폴링 소음). gunicorn 은 access log 설정으로 거른다.

---

## 8. 다른 언어로 옮겨야 할 때 (선택)

사이트가 Python 운영을 허락하지 않으면 서버만 다시 쓴다. 클라이언트(`index.html`)는 그대로다.
**명세는 문서가 아니라 테스트**다: `server/tests/test_http.py` 와 `tests/shared.mjs` 가 새 서버에서 통과해야 한다
(`tests/shared.mjs` 는 서버 실행 명령만 바꾸면 된다).

| 이 저장소 (Python) | Java | Go | TypeScript(Node) |
|---|---|---|---|
| WSGI `App.__call__` | Servlet / Spring `@RestController` | `http.Handler` | Express/Fastify 핸들러 |
| `ROUTES` 정규식 표 | `@RequestMapping` | `http.ServeMux` 패턴 (1.22+) | 라우터 |
| `Database.tx()` 컨텍스트 | `@Transactional` / JDBC `setAutoCommit(false)` | `db.BeginTx` | `pg` 트랜잭션 |
| `?` → `%s` 변환 | JDBC 는 `?` 그대로 | `database/sql` + pgx 는 `$1` | `pg` 는 `$1` |
| `UPDATE … WHERE revision=?` 행 수 | `executeUpdate()` 반환값 | `Result.RowsAffected()` | `rowCount` |
| `hashlib.sha256` | `MessageDigest("SHA-256")` | `crypto/sha256` | `crypto.createHash` |
| `secrets.token_urlsafe(12)` | `SecureRandom` + Base64URL | `crypto/rand` + `base64.RawURLEncoding` | `crypto.randomBytes(12).toString("base64url")` |
| `ipaddress.ip_network` | `InetAddress` + 서브넷 계산 | `netip.Prefix.Contains` | `net.BlockList` |

옮길 때 특히 지킬 것: I3 (404/403), I6 (조건부 UPDATE, **읽고-비교하고-쓰기 금지**), I7 (ETag 문자열), I9 (내용 해시), `list_scenes` 를 **한 번의 SQL** 로 (N+1 금지).

---

## 9. 검증 절차

순서대로 실행하고 **모두 통과해야 완료**입니다. 하나라도 실패하면 원인을 고치고 처음부터 다시 돌립니다. 테스트를 건너뛰거나 지우거나 기대값을 바꿔 통과시키지 않습니다.

```bash
cd server && python3 -m unittest discover -s tests && cd ..     # 1. 서버 단위 (SQLite)
EXCALIDRAW_TEST_PG=… python3 -m unittest discover -s server/tests  # 2. PG 를 쓰면 PG 로도
./build.sh --test                                                # 3. 빌드 + smoke + 서버 연동 E2E (Chromium·Playwright 필요)
node build.mjs --check                                           # 4. release/index.html 이 소스와 같은지
```

운영 환경 수동 점검 (프록시 뒤에서):
- [ ] `GET /api/health` → `{"ok": true}` (로그인 없이)
- [ ] `GET /api/me` → 본인 id·부서
- [ ] 편집기 오른쪽 위 배지가 "로컬 그림" 으로 뜬다 (서버 연결됨). 메뉴에 "공유 게시물…" 이 있다
- [ ] 사용자 A 가 게시물을 올리고 A 의 부서 상위 부서에 읽기 권한 → 같은 상위 부서의 B 가 **보기 전용**으로 연다
- [ ] B 에게 쓰기 권한을 주면 B 화면이 2초 안에 편집 가능으로 바뀐다
- [ ] 권한 없는 C 가 A 의 게시물 주소(`#scene=…`)를 열면 "열 수 없습니다" 토스트 (404)
- [ ] 서버를 끄면 배지가 "오프라인", 다시 켜면 편집 내용이 올라간다
- [ ] 브라우저 콘솔에 오류가 없다

---

## 10. 하지 말 것

- `vendor/` 아래 파일 직접 수정 (패치는 `build/patches.mjs` 에 `{file, why, find, replace}` 로 추가한다. `find` 문자열이 없으면 빌드가 실패한다)
- `release/index.html` 손으로 수정 (항상 `./build.sh` 로 만든다)
- CORS 헤더 추가, `X-Excalidraw` 검사 제거 (I8)
- 운영 설정에 `--dev-user`
- `trusted_proxies` 에 `0.0.0.0/0` 같은 넓은 대역
- 비밀번호·토큰을 코드·저장소·로그에 남기기 (환경 변수로)
- 외부 CDN·폰트·패키지 의존 추가 (폐쇄망)
- 테스트 비활성화·삭제로 통과시키기

---

## 11. 알려진 한계 (포팅 범위 밖, 요청이 있을 때만)

| 한계 | 메모 |
|---|---|
| 공유 게시물의 이미지는 오프라인 캐시에 없다 | 도형은 `localStorage` 의 `shared:{사용자}:{게시물}` 에 남지만 이미지 본문은 서버에서 다시 받는다 |
| 로컬 그림은 사용자별로 나뉘지 않는다 | 한 브라우저를 여러 사람이 쓰면 로컬 그림을 공유한다 (게시물 캐시는 사용자별) |
| 지운 도형의 표시(`isDeleted`)가 계속 쌓인다 | 동시 편집 병합에 필요. 오래된 것을 정리하는 작업은 별도 설계 필요 (모든 클라이언트가 본 뒤에만 지워야 함) |
| 실시간 커서·동시 입력 표시 없음 | 2초 폴링 기반. 필요하면 SSE/WebSocket 을 별도 설계 |
| 쓰지 않는 그림 파일 | 게시물 삭제 시 고아 파일은 지우지만, 게시물 안에서 그림을 지운 경우는 남는다 |

---

## 12. 작업 보고 형식 (권장)

작업을 마치면 다음을 사람에게 보고한다.
1. 바꾼 파일 목록과 이유
2. §9 각 단계의 실행 결과 (통과/실패, 테스트 수)
3. §2 불변 조건 중 손댄 것 (없어야 정상. 있다면 승인받은 근거)
4. 사이트 쪽에 남은 설정 (프록시, 환경 변수, 비밀값 위치)
