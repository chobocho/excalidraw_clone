"""HTTP 계층: 신원(프록시 헤더), 상태 코드, 캐시 헤더, 정적 파일. 서버를 띄우지 않고 WSGI 앱을 직접 부른다."""
from __future__ import annotations

import io
import json
import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote
from wsgiref.util import setup_testing_defaults

from excalidraw_server.auth import ProxyHeaderAuth
from excalidraw_server.http import create_app
from support import DBTestCase, element, for_each_db

H_USER, H_DEPT, H_NAME = "X-User-Id", "X-User-Dept", "X-User-Name"


class Response:
    def __init__(self, status: str, headers: list, body: bytes):
        self.code = int(status.split()[0])
        self.headers = {k.lower(): v for k, v in headers}
        self.body = body

    def json(self):
        return json.loads(self.body)


class HttpTestCase(DBTestCase):
    def setUp(self):
        super().setUp()
        self.tmp = tempfile.TemporaryDirectory()
        self.index = Path(self.tmp.name) / "index.html"
        self.index.write_text("<!DOCTYPE html><title>t</title>", encoding="utf-8")
        auth = ProxyHeaderAuth(H_USER, H_DEPT, H_NAME, trusted_proxies=["127.0.0.1", "10.0.0.0/8"])
        self.app = create_app(self.svc, auth, index_html=self.index, max_body=1024 * 1024)

    def tearDown(self):
        self.tmp.cleanup()
        super().tearDown()

    def call(self, method, path, body=None, *, user=("kim", "DEV1"), headers=None, remote="127.0.0.1", raw=None, ctype=None):
        env: dict = {}
        setup_testing_defaults(env)
        path, _, query = path.partition("?")
        env.update(REQUEST_METHOD=method, PATH_INFO=path, QUERY_STRING=query, REMOTE_ADDR=remote)
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else b"")
        env["wsgi.input"] = io.BytesIO(data)
        env["CONTENT_LENGTH"] = str(len(data))
        if body is not None:
            env["CONTENT_TYPE"] = "application/json"
        if ctype:
            env["CONTENT_TYPE"] = ctype
        hdrs = {}
        if user:
            hdrs[H_USER], hdrs[H_DEPT] = user
        if method not in ("GET", "HEAD"):
            hdrs["X-Excalidraw"] = "1"  # 클라이언트가 항상 붙이는 헤더(CSRF 방어)
        hdrs.update(headers or {})
        for k, v in hdrs.items():
            if v is None:
                continue
            env["HTTP_" + k.upper().replace("-", "_")] = v
        captured = {}

        def start_response(status, headers, exc_info=None):
            captured["status"], captured["headers"] = status, headers

        out = b"".join(self.app(env, start_response))
        return Response(captured["status"], captured["headers"], out)


class Identity(HttpTestCase):
    def test_me(self):
        r = self.call("GET", "/api/me", headers={H_NAME: quote("김개발")})
        self.assertEqual(r.code, 200)
        self.assertEqual(r.json(), {"id": "kim", "dept": "DEV1", "name": "김개발"})
        self.assertEqual(r.headers["cache-control"], "no-store")

    def test_missing_headers_is_401(self):
        self.assertEqual(self.call("GET", "/api/me", user=None).code, 401)
        self.assertEqual(self.call("GET", "/api/me", user=("kim", "")).code, 401)

    def test_untrusted_peer_is_401(self):
        # 프록시를 거치지 않고 직접 붙은 클라이언트가 헤더를 위조해도 믿지 않는다
        self.assertEqual(self.call("GET", "/api/me", remote="192.168.0.9").code, 401)
        self.assertEqual(self.call("GET", "/api/me", remote="10.1.2.3").code, 200)  # 대역으로도 지정 가능

    def test_health_needs_no_login(self):
        self.assertEqual(self.call("GET", "/api/health", user=None).json(), {"ok": True})

    def test_dev_user(self):
        auth = ProxyHeaderAuth(H_USER, H_DEPT, dev_user="dev:DEV1")
        app = create_app(self.svc, auth, index_html=self.index)
        self.app = app
        self.assertEqual(self.call("GET", "/api/me", user=None, remote="1.2.3.4").json()["id"], "dev")


class Scenes(HttpTestCase):
    def create(self, title="t", elements=None, user=("kim", "DEV1")):
        r = self.call("POST", "/api/scenes", {"title": title, "elements": elements or [element("a")]}, user=user)
        self.assertEqual(r.code, 201, r.body)
        return r.json()

    def test_create_get_list(self):
        s = self.create("설계도")
        self.assertEqual(self.call("GET", "/api/scenes").json()[0]["title"], "설계도")
        r = self.call("GET", f"/api/scenes/{s['id']}")
        self.assertEqual(r.code, 200)
        self.assertEqual(r.headers["etag"], '"r1.owner"')
        self.assertEqual(r.json()["elements"][0]["id"], "a")

    def test_not_modified(self):
        s = self.create()
        r = self.call("GET", f"/api/scenes/{s['id']}", headers={"If-None-Match": '"r1.owner"'})
        self.assertEqual((r.code, r.body), (304, b""))
        self.call("PUT", f"/api/scenes/{s['id']}", {"base_revision": 1, "elements": []})
        self.assertEqual(self.call("GET", f"/api/scenes/{s['id']}", headers={"If-None-Match": '"r1.owner"'}).code, 200)

    def test_permission_change_breaks_not_modified(self):
        # 권한만 바뀌고 리비전은 그대로여도 304 가 아니어야 상대가 새 권한(보기 전용 해제 등)을 안다
        sid = self.create()["id"]
        lee = ("lee", "DEV1")
        self.call("PUT", f"/api/scenes/{sid}/acl", [{"kind": "user", "principal": "lee", "perm": "read"}])
        etag = self.call("GET", f"/api/scenes/{sid}", user=lee).headers["etag"]
        self.assertEqual(etag, '"r1.read"')
        self.assertEqual(self.call("GET", f"/api/scenes/{sid}", user=lee, headers={"If-None-Match": etag}).code, 304)
        self.call("PUT", f"/api/scenes/{sid}/acl", [{"kind": "user", "principal": "lee", "perm": "write"}])
        r = self.call("GET", f"/api/scenes/{sid}", user=lee, headers={"If-None-Match": etag})
        self.assertEqual((r.code, r.json()["level"]), (200, "write"))

    def test_conflict_carries_current(self):
        s = self.create()
        self.call("PUT", f"/api/scenes/{s['id']}", {"base_revision": 1, "elements": [element("a", 2)]})
        r = self.call("PUT", f"/api/scenes/{s['id']}", {"base_revision": 1, "elements": []})
        self.assertEqual(r.code, 409)
        self.assertEqual(r.json()["current"]["revision"], 2)

    def test_status_codes_for_permissions(self):
        s = self.create()
        sid = s["id"]
        self.assertEqual(self.call("GET", f"/api/scenes/{sid}", user=("lee", "DEV1")).code, 404)
        acl = [{"kind": "dept", "principal": "DEV1", "perm": "read"}]
        self.assertEqual(self.call("PUT", f"/api/scenes/{sid}/acl", acl).code, 204)
        self.assertEqual(self.call("GET", f"/api/scenes/{sid}", user=("lee", "DEV1")).json()["level"], "read")
        r = self.call("PUT", f"/api/scenes/{sid}", {"base_revision": 1, "elements": []}, user=("lee", "DEV1"))
        self.assertEqual(r.code, 403)
        self.assertEqual(self.call("GET", f"/api/scenes/{sid}/acl").json(), acl)
        self.assertEqual(self.call("GET", f"/api/scenes/{sid}/acl", user=("lee", "DEV1")).code, 403)

    def test_delete(self):
        s = self.create()
        self.assertEqual(self.call("DELETE", f"/api/scenes/{s['id']}").code, 204)
        self.assertEqual(self.call("GET", f"/api/scenes/{s['id']}").code, 404)

    def test_bad_requests(self):
        self.assertEqual(self.call("POST", "/api/scenes", raw=b"{nope", ctype="application/json").code, 400)
        self.assertEqual(self.call("POST", "/api/scenes", {"title": "t", "elements": "x"}).code, 400)
        s = self.create()
        r = self.call("PUT", f"/api/scenes/{s['id']}", {"base_revision": "1", "elements": []})
        self.assertEqual(r.code, 400)  # 리비전은 정수여야 한다

    def test_mutation_requires_custom_header(self):
        # 다른 사이트의 페이지가 사용자의 로그인 쿠키로 몰래 보내는 요청(CSRF)을 막는다.
        # 사용자 정의 헤더는 교차 출처에서 사전 요청(preflight) 없이 보낼 수 없고, 서버는 그것을 허락하지 않는다.
        r = self.call("POST", "/api/scenes", {"title": "t", "elements": []}, headers={"X-Excalidraw": None})
        self.assertEqual(r.code, 403)

    def test_body_limit(self):
        r = self.call("POST", "/api/scenes", raw=b"x" * (1024 * 1024 + 1), ctype="application/json")
        self.assertEqual(r.code, 413)

    def test_routing_errors(self):
        self.assertEqual(self.call("GET", "/api/nope").code, 404)
        r = self.call("DELETE", "/api/scenes")
        self.assertEqual(r.code, 405)
        self.assertIn("GET", r.headers["allow"])

    def test_errors_are_json(self):
        r = self.call("GET", "/api/scenes/x")
        self.assertEqual(r.headers["content-type"], "application/json; charset=utf-8")
        self.assertEqual(r.json()["error"], "not_found")


class Files(HttpTestCase):
    PNG = b"\x89PNG\r\n\x1a\nfake"

    def test_put_and_get(self):
        sid = self.call("POST", "/api/scenes", {"title": "t", "elements": []}).json()["id"]
        r = self.call("PUT", f"/api/scenes/{sid}/files/f1", raw=self.PNG, ctype="image/png")
        self.assertEqual(r.code, 204)
        r = self.call("GET", f"/api/scenes/{sid}/files/f1")
        self.assertEqual((r.code, r.body, r.headers["content-type"]), (200, self.PNG, "image/png"))
        self.assertEqual(r.headers["x-content-type-options"], "nosniff")
        self.assertIn("private", r.headers["cache-control"])  # 공유 캐시(프록시)에 남지 않게

    def test_missing(self):
        sid = self.call("POST", "/api/scenes", {"title": "t", "elements": []}).json()["id"]
        self.assertEqual(self.call("GET", f"/api/scenes/{sid}/files/none").code, 404)

    def test_too_large_is_413_with_reason_and_limit(self):
        # 클라이언트가 까닭(그림 한 장 / 캔버스 전체)에 맞는 안내를 띄울 수 있게 error 와 limit 을 싣는다
        self.svc.max_file_bytes, self.svc.max_scene_bytes = 10, 100
        sid = self.call("POST", "/api/scenes", {"title": "t", "elements": []}).json()["id"]
        r = self.call("PUT", f"/api/scenes/{sid}/files/f1", raw=self.PNG + b"0123", ctype="image/png")
        self.assertEqual((r.code, r.json()["error"], r.json()["limit"]), (413, "file_too_large", 10))
        r = self.call("PUT", f"/api/scenes/{sid}", {"base_revision": 1, "elements": [element(f"e{i}") for i in range(5)]})
        self.assertEqual((r.code, r.json()["error"], r.json()["limit"]), (413, "scene_too_large", 100))


class Static(HttpTestCase):
    def test_index(self):
        r = self.call("GET", "/", user=None)  # 로그인은 프록시가 하므로 여기서는 묻지 않는다
        self.assertEqual(r.code, 200)
        self.assertTrue(r.body.startswith(b"<!DOCTYPE html>"))
        self.assertEqual(r.headers["content-type"], "text/html; charset=utf-8")
        self.assertEqual(r.headers["cache-control"], "no-cache")
        self.assertEqual(self.call("GET", "/index.html", user=None).code, 200)

    def test_only_index_is_served(self):
        for p in ("/../server.py", "/index.html/..", "/etc/passwd", "/static/x.js"):
            with self.subTest(p=p):
                self.assertEqual(self.call("GET", p, user=None).code, 404)


class Directory(HttpTestCase):
    def test_search(self):
        r = self.call("GET", "/api/directory?q=" + quote("영업"))
        self.assertEqual([h["id"] for h in r.json()], ["SALES", "jung"])


for _cls in (Identity, Scenes, Files, Static, Directory):
    for_each_db(_cls, globals())

if __name__ == "__main__":
    unittest.main()
