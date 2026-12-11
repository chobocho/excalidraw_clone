"""서버 실행: python -m excalidraw_server [옵션]

설정은 명령행 옵션 > 환경 변수 > 기본값 순으로 정한다(컨테이너·systemd 에서는 환경 변수가 편하다).

  옵션                 환경 변수                    기본값
  --host               EXCALIDRAW_HOST              127.0.0.1   (프록시만 붙게 바깥에는 열지 않는다)
  --port               EXCALIDRAW_PORT              8080
  --db                 EXCALIDRAW_DB                sqlite://excalidraw.db
  --index              EXCALIDRAW_INDEX             ../release/index.html
  --directory          EXCALIDRAW_DIRECTORY         none | static:/경로/org.json | site:https://...
  --user-header        EXCALIDRAW_USER_HEADER       X-User-Id
  --dept-header        EXCALIDRAW_DEPT_HEADER       X-User-Dept
  --name-header        EXCALIDRAW_NAME_HEADER       X-User-Name
  --trusted-proxies    EXCALIDRAW_TRUSTED_PROXIES   127.0.0.1,::1   (쉼표로 구분, 대역 가능 10.0.0.0/8)
  --max-body-mb        EXCALIDRAW_MAX_BODY_MB       50
  --dev-user           EXCALIDRAW_DEV_USER          (없음)  로컬 개발용 "id:부서". 운영에서 쓰지 말 것

운영에서는 wsgiref 대신 gunicorn 같은 WSGI 서버를 권한다(프로세스 여러 개, 재시작 관리):
  gunicorn -w 4 'excalidraw_server.wsgi:application'     (설정은 위 환경 변수로)
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from socketserver import ThreadingMixIn
from wsgiref.simple_server import WSGIRequestHandler, WSGIServer, make_server

from .wsgi import DEFAULT_INDEX, build_app


class ThreadingWSGIServer(ThreadingMixIn, WSGIServer):
    """요청마다 스레드 하나. 폴링이 많아도 느린 요청 하나가 다른 요청을 막지 않게"""

    daemon_threads = True


class QuietHandler(WSGIRequestHandler):
    def log_request(self, code="-", size="-"):
        # 폴링(304)은 너무 많아 기록하지 않는다. 나머지는 표준 형식으로 남긴다
        if str(code) != "304":
            super().log_request(code, size)


def main(argv: list[str] | None = None) -> None:
    env = os.environ.get
    p = argparse.ArgumentParser(prog="excalidraw_server", description="Excalidraw 클론 공유 서버")
    p.add_argument("--host", default=env("EXCALIDRAW_HOST", "127.0.0.1"))
    p.add_argument("--port", type=int, default=int(env("EXCALIDRAW_PORT", "8080")))
    p.add_argument("--db", default=env("EXCALIDRAW_DB", "sqlite://excalidraw.db"))
    p.add_argument("--index", default=env("EXCALIDRAW_INDEX", str(DEFAULT_INDEX)))
    p.add_argument("--directory", default=env("EXCALIDRAW_DIRECTORY", "none"))
    p.add_argument("--user-header", default=env("EXCALIDRAW_USER_HEADER", "X-User-Id"))
    p.add_argument("--dept-header", default=env("EXCALIDRAW_DEPT_HEADER", "X-User-Dept"))
    p.add_argument("--name-header", default=env("EXCALIDRAW_NAME_HEADER", "X-User-Name"))
    p.add_argument("--trusted-proxies", default=env("EXCALIDRAW_TRUSTED_PROXIES", "127.0.0.1,::1"))
    p.add_argument("--max-body-mb", type=int, default=int(env("EXCALIDRAW_MAX_BODY_MB", "50")))
    p.add_argument("--dev-user", default=env("EXCALIDRAW_DEV_USER"))
    a = p.parse_args(argv)

    app = build_app(
        db_url=a.db,
        index=Path(a.index),
        directory=a.directory,
        user_header=a.user_header,
        dept_header=a.dept_header,
        name_header=a.name_header,
        trusted_proxies=[x.strip() for x in a.trusted_proxies.split(",") if x.strip()],
        max_body=a.max_body_mb * 1024 * 1024,
        dev_user=a.dev_user,
    )
    if a.dev_user:
        print(f"⚠ 개발용 고정 사용자 {a.dev_user} 로 동작합니다. 운영에서 쓰지 마세요.", file=sys.stderr)
    with make_server(a.host, a.port, app, server_class=ThreadingWSGIServer, handler_class=QuietHandler) as srv:
        print(f"http://{a.host}:{a.port}/  (DB: {a.db.split('@')[-1]})", file=sys.stderr)  # 비밀번호는 찍지 않는다
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
