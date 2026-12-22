"""HTTP(WSGI) 계층: 경로 → 서비스 호출, JSON 입출력, 상태 코드와 캐시 헤더.

WSGI 는 파이썬 웹 서버와 앱 사이의 표준 약속(PEP 3333)이다. Java 의 Servlet, Go 의 http.Handler 와 같은 자리다.
그래서 이 앱은 표준 라이브러리 wsgiref(server.py)로도, 운영에서 gunicorn·uWSGI·mod_wsgi 로도 그대로 돈다.

API (모두 JSON, 로그인 필요. /api/health 만 예외)
  GET    /api/health                         살아 있는지
  GET    /api/me                             내 id·부서·이름
  GET    /api/scenes                         내가 볼 수 있는 게시물 목록
  POST   /api/scenes                         {title, elements} → 201 {id, revision, ...}
  GET    /api/scenes/{id}                    본문. ETag "r{리비전}.{내 권한}", If-None-Match 가 같으면 304
  PUT    /api/scenes/{id}                    {base_revision, elements, title?} → 200 | 409 {current}
  DELETE /api/scenes/{id}                    소유자
  GET    /api/scenes/{id}/acl                소유자
  PUT    /api/scenes/{id}/acl                [{kind, principal, perm}] 소유자
  GET    /api/scenes/{id}/files/{fileId}     그림 본문(읽기 권한)
  PUT    /api/scenes/{id}/files/{fileId}     그림 본문, Content-Type 은 image/*(쓰기 권한)
  크기 한도를 넘으면 413 {error: file_too_large | scene_too_large, limit}: 그림 1장 4MB, 캔버스 전체 20MB(service.py)
  GET    /api/directory?q=                   조직도 찾기
  GET    / , /index.html                     편집기(release/index.html)

CSRF: 로그인은 쿠키로 되므로, 다른 사이트의 페이지가 사용자 몰래 우리 API 로 요청을 보낼 수 있다.
바꾸는 요청에는 X-Excalidraw 헤더를 요구한다. 사용자 정의 헤더는 교차 출처에서 사전 요청(CORS preflight)을
거쳐야만 보낼 수 있는데, 이 서버는 CORS 를 허락하지 않으므로 다른 출처에서는 보낼 수 없다.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Callable, Iterable
from urllib.parse import parse_qs

from .auth import ProxyHeaderAuth
from .service import BadRequest, Conflict, Forbidden, Identity, NotFound, Service, ServiceError, TooLarge

STATUS = {
    200: "200 OK",
    201: "201 Created",
    204: "204 No Content",
    304: "304 Not Modified",
    400: "400 Bad Request",
    401: "401 Unauthorized",
    403: "403 Forbidden",
    404: "404 Not Found",
    405: "405 Method Not Allowed",
    409: "409 Conflict",
    413: "413 Payload Too Large",
    500: "500 Internal Server Error",
}
JSON_TYPE = "application/json; charset=utf-8"
CSRF_HEADER = "HTTP_X_EXCALIDRAW"


class HttpError(Exception):
    def __init__(self, status: int, code: str, message: str = "", headers: list | None = None):
        super().__init__(message or code)
        self.status, self.code, self.headers = status, code, headers or []


class Request:
    def __init__(self, environ: dict, max_body: int):
        self.environ = environ
        self.method = environ.get("REQUEST_METHOD", "GET").upper()
        self.path = environ.get("PATH_INFO", "/") or "/"
        self.query = parse_qs(environ.get("QUERY_STRING", ""))
        self.max_body = max_body
        self.me: Identity | None = None

    def header(self, name: str) -> str:
        return self.environ.get("HTTP_" + name.upper().replace("-", "_"), "")

    def body(self) -> bytes:
        try:
            n = int(self.environ.get("CONTENT_LENGTH") or 0)
        except ValueError:
            raise HttpError(400, "bad_request", "Content-Length 가 올바르지 않습니다")
        if n > self.max_body:
            raise HttpError(413, "too_large", "본문이 너무 큽니다")  # 읽기 전에 거절한다(메모리 보호)
        return self.environ["wsgi.input"].read(n) if n > 0 else b""

    def json(self) -> Any:
        try:
            return json.loads(self.body() or b"null")
        except (ValueError, UnicodeDecodeError):
            raise HttpError(400, "bad_request", "JSON 이 올바르지 않습니다")


Response = tuple[int, list[tuple[str, str]], bytes]


def _json(status: int, data: Any, headers: list | None = None) -> Response:
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    return status, [("Content-Type", JSON_TYPE), ("Cache-Control", "no-store"), *(headers or [])], body


def _empty(status: int = 204, headers: list | None = None) -> Response:
    return status, list(headers or []), b""


# ── 경로 표: (정규식, {메서드: 처리 함수 이름}) ──────────────────────────
_SEG = r"([A-Za-z0-9_-]{1,128})"
ROUTES: list[tuple[re.Pattern, dict[str, str]]] = [
    (re.compile(r"^/api/health$"), {"GET": "health"}),
    (re.compile(r"^/api/me$"), {"GET": "me"}),
    (re.compile(r"^/api/scenes$"), {"GET": "list_scenes", "POST": "create_scene"}),
    (re.compile(rf"^/api/scenes/{_SEG}$"), {"GET": "get_scene", "PUT": "save_scene", "DELETE": "delete_scene"}),
    (re.compile(rf"^/api/scenes/{_SEG}/acl$"), {"GET": "get_acl", "PUT": "set_acl"}),
    (re.compile(rf"^/api/scenes/{_SEG}/files/{_SEG}$"), {"GET": "get_file", "PUT": "put_file"}),
    (re.compile(r"^/api/directory$"), {"GET": "directory"}),
    (re.compile(r"^/(index\.html)?$"), {"GET": "index", "HEAD": "index"}),
]
PUBLIC = {"health", "index"}  # 로그인 없이 되는 것(index 는 프록시가 이미 로그인을 확인했다)


class App:
    def __init__(self, service: Service, auth: ProxyHeaderAuth, index_html: Path | None, max_body: int):
        self.svc = service
        self.auth = auth
        self.index_html = index_html
        self.max_body = max_body

    # ── WSGI 입구 ──
    def __call__(self, environ: dict, start_response: Callable) -> Iterable[bytes]:
        req = Request(environ, self.max_body)
        try:
            status, headers, body = self.dispatch(req)
        except HttpError as e:
            status, headers, body = _json(e.status, {"error": e.code, "message": str(e)}, e.headers)
        except Conflict as e:
            status, headers, body = _json(409, {"error": e.code, "current": e.current})
        except TooLarge as e:
            # 까닭(file_too_large | scene_too_large)과 한도를 실어, 클라이언트가 맞는 안내를 띄우게 한다
            status, headers, body = _json(413, {"error": e.code, "message": str(e), "limit": e.limit})
        except ServiceError as e:
            code = {NotFound: 404, Forbidden: 403, BadRequest: 400}.get(type(e), 500)
            status, headers, body = _json(code, {"error": e.code, "message": str(e)})
        except Exception:  # 속사정(스택 등)은 응답에 싣지 않는다. 서버 로그로 남긴다
            import traceback

            traceback.print_exc()
            status, headers, body = _json(500, {"error": "internal"})
        if req.method == "HEAD":
            body = b""
        headers.append(("Content-Length", str(len(body))))
        start_response(STATUS[status], headers)
        return [body]

    def dispatch(self, req: Request) -> Response:
        for pattern, methods in ROUTES:
            m = pattern.match(req.path)
            if not m:
                continue
            name = methods.get(req.method)
            if name is None:
                raise HttpError(405, "method_not_allowed", headers=[("Allow", ", ".join(methods))])
            if name not in PUBLIC:
                req.me = self.auth.identify(req.environ)
                if req.me is None:
                    raise HttpError(401, "unauthorized", "로그인 정보가 없습니다")
                if req.method not in ("GET", "HEAD") and not req.environ.get(CSRF_HEADER):
                    raise HttpError(403, "csrf", "X-Excalidraw 헤더가 필요합니다")
            return getattr(self, "h_" + name)(req, *m.groups())
        raise HttpError(404, "not_found")

    # ── 처리 함수 ──
    def h_health(self, req):
        return _json(200, {"ok": True})

    def h_me(self, req):
        me = req.me
        return _json(200, {"id": me.id, "dept": me.dept, "name": me.name})

    def h_list_scenes(self, req):
        return _json(200, self.svc.list_scenes(req.me))

    def h_create_scene(self, req):
        data = req.json()
        if not isinstance(data, dict):
            raise BadRequest("객체를 보내야 합니다")
        return _json(201, self.svc.create_scene(req.me, data.get("title"), data.get("elements")))

    def h_get_scene(self, req, sid):
        # ETag 는 리비전과 내 권한 단계로 만든다("r3.write"). 폴링(몇 초마다 묻기)에서 둘 다 그대로면
        # 본문 없이 304 로 끝난다. 권한이 바뀌면(읽기→쓰기 등) 리비전이 같아도 200 으로 새 단계를 알린다.
        inm = req.header("If-None-Match").strip()
        m = re.fullmatch(r'(?:W/)?"r(\d+)(?:\.(read|write|owner))?"', inm)
        scene = self.svc.get_scene(
            req.me, sid, if_revision=int(m.group(1)) if m else None, if_level=m.group(2) if m else None
        )
        if scene is None:
            return _empty(304, [("ETag", inm), ("Cache-Control", "no-cache")])
        status, headers, body = _json(200, scene)
        headers.append(("ETag", f'"r{scene["revision"]}.{scene["level"]}"'))
        return status, headers, body

    def h_save_scene(self, req, sid):
        data = req.json()
        if not isinstance(data, dict):
            raise BadRequest("객체를 보내야 합니다")
        return _json(200, self.svc.save_scene(req.me, sid, data.get("base_revision"), data.get("elements"), data.get("title")))

    def h_delete_scene(self, req, sid):
        self.svc.delete_scene(req.me, sid)
        return _empty()

    def h_get_acl(self, req, sid):
        return _json(200, self.svc.get_acl(req.me, sid))

    def h_set_acl(self, req, sid):
        self.svc.set_acl(req.me, sid, req.json())
        return _empty()

    def h_get_file(self, req, sid, fid):
        mime, data = self.svc.get_file(req.me, sid, fid)
        return 200, [
            ("Content-Type", mime),
            ("X-Content-Type-Options", "nosniff"),  # 브라우저가 형식을 추측해 HTML 로 실행하지 않게
            # SVG 를 새 탭에서 직접 열어도 스크립트가 돌지 않게 한다
            ("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox"),
            # 파일은 불변이지만 권한이 회수될 수 있으므로 개인 캐시에만, 하루만 둔다
            ("Cache-Control", "private, max-age=86400"),
        ], data

    def h_put_file(self, req, sid, fid):
        mime = req.environ.get("CONTENT_TYPE", "").split(";")[0].strip().lower()
        self.svc.put_file(req.me, sid, fid, mime, req.body())
        return _empty()

    def h_directory(self, req):
        q = (req.query.get("q") or [""])[0]
        return _json(200, self.svc.search_directory(req.me, q))

    def h_index(self, req, _name=None):
        if self.index_html is None or not self.index_html.is_file():
            raise HttpError(404, "not_found", "release/index.html 이 없습니다. ./build.sh 로 만드세요")
        # 배포할 때마다 바뀌므로 매번 확인하게(no-cache: 캐시는 하되 쓰기 전에 서버에 묻는다)
        return 200, [("Content-Type", "text/html; charset=utf-8"), ("Cache-Control", "no-cache")], self.index_html.read_bytes()


def create_app(
    service: Service, auth: ProxyHeaderAuth, index_html: Path | None = None, max_body: int = 50 * 1024 * 1024
) -> App:
    return App(service, auth, index_html, max_body)
