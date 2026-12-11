"""앱 조립. 운영 WSGI 서버(gunicorn 등)는 여기의 application 을 쓴다.

  gunicorn -w 4 'excalidraw_server.wsgi:application'

application 은 처음 쓰일 때 환경 변수(EXCALIDRAW_*, __main__.py 표 참고)로 만든다.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Iterable

from .auth import ProxyHeaderAuth
from .db import connect
from .directory import load_directory
from .http import App, create_app
from .service import Service

# 저장소 안에서 돌릴 때의 편집기 파일: server/../release/index.html
DEFAULT_INDEX = Path(__file__).resolve().parent.parent.parent / "release" / "index.html"


def build_app(
    *,
    db_url: str,
    index: Path | None = DEFAULT_INDEX,
    directory: str = "none",
    user_header: str = "X-User-Id",
    dept_header: str = "X-User-Dept",
    name_header: str | None = "X-User-Name",
    trusted_proxies: Iterable[str] = ("127.0.0.1", "::1"),
    max_body: int = 50 * 1024 * 1024,
    dev_user: str | None = None,
) -> App:
    db = connect(db_url)
    db.create_schema()  # IF NOT EXISTS 라 여러 번 불러도 된다
    service = Service(db, load_directory(directory))
    auth = ProxyHeaderAuth(user_header, dept_header, name_header or None, trusted_proxies, dev_user)
    return create_app(service, auth, index_html=index, max_body=max_body)


_app: App | None = None


def application(environ, start_response):
    global _app
    if _app is None:
        env = os.environ.get
        _app = build_app(
            db_url=env("EXCALIDRAW_DB", "sqlite://excalidraw.db"),
            index=Path(env("EXCALIDRAW_INDEX", str(DEFAULT_INDEX))),
            directory=env("EXCALIDRAW_DIRECTORY", "none"),
            user_header=env("EXCALIDRAW_USER_HEADER", "X-User-Id"),
            dept_header=env("EXCALIDRAW_DEPT_HEADER", "X-User-Dept"),
            name_header=env("EXCALIDRAW_NAME_HEADER", "X-User-Name"),
            trusted_proxies=[x.strip() for x in env("EXCALIDRAW_TRUSTED_PROXIES", "127.0.0.1,::1").split(",") if x.strip()],
            max_body=int(env("EXCALIDRAW_MAX_BODY_MB", "50")) * 1024 * 1024,
            dev_user=env("EXCALIDRAW_DEV_USER"),
        )
    return _app(environ, start_response)
