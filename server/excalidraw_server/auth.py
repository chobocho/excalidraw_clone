"""신원: 사내 사이트의 리버스 프록시가 로그인을 확인하고 붙여 주는 헤더에서 읽는다.

  브라우저 ──(로그인 쿠키)──▶ 사이트 프록시 ──(X-User-Id, X-User-Dept 추가)──▶ 이 서버

이 서버는 로그인을 하지 않는다. 대신 "헤더를 붙인 쪽이 정말 프록시인가" 를 반드시 확인한다.
프록시를 거치지 않고 서버에 직접 붙을 수 있으면 누구나 헤더를 꾸며 남이 될 수 있기 때문이다.
  1) trusted_proxies: 연결한 상대(REMOTE_ADDR)가 이 목록(IP 또는 대역) 안에 있어야 헤더를 믿는다
  2) 운영에서는 서버를 127.0.0.1 이나 내부망 주소에만 열어 프록시만 붙을 수 있게 한다(두 겹)

헤더 이름은 사이트마다 다르므로 설정으로 받는다. 한글 이름처럼 ASCII 가 아닌 값은 HTTP 헤더에 그대로
못 싣는 경우가 많아(헤더는 Latin-1), 프록시가 퍼센트 인코딩해서 넘긴다고 보고 풀어서 읽는다.
"""
from __future__ import annotations

import ipaddress
from typing import Iterable, Mapping
from urllib.parse import unquote

from .service import Identity


def _environ_key(header: str) -> str:
    """HTTP 헤더 이름 → WSGI environ 키 (X-User-Id → HTTP_X_USER_ID)"""
    return "HTTP_" + header.upper().replace("-", "_")


class ProxyHeaderAuth:
    def __init__(
        self,
        user_header: str = "X-User-Id",
        dept_header: str = "X-User-Dept",
        name_header: str | None = "X-User-Name",
        trusted_proxies: Iterable[str] = ("127.0.0.1", "::1"),
        dev_user: str | None = None,
    ):
        self.user_key = _environ_key(user_header)
        self.dept_key = _environ_key(dept_header)
        self.name_key = _environ_key(name_header) if name_header else None
        self.trusted = [ipaddress.ip_network(p, strict=False) for p in trusted_proxies]
        # 로컬 개발용 고정 사용자 "id:부서". 운영 설정에서 쓰면 안 된다(누구나 그 사람이 된다)
        self.dev: Identity | None = None
        if dev_user:
            uid, _, dept = dev_user.partition(":")
            self.dev = Identity(uid, dept or "DEV")

    def _from_trusted_peer(self, environ: Mapping[str, str]) -> bool:
        try:
            peer = ipaddress.ip_address(environ.get("REMOTE_ADDR", ""))
        except ValueError:
            return False
        return any(peer in net for net in self.trusted)

    def identify(self, environ: Mapping[str, str]) -> Identity | None:
        """확인된 사람, 또는 None(401)"""
        if self.dev is not None:
            return self.dev
        if not self._from_trusted_peer(environ):
            return None
        uid = unquote(environ.get(self.user_key, "")).strip()
        dept = unquote(environ.get(self.dept_key, "")).strip()
        if not uid or not dept:
            return None
        name = unquote(environ.get(self.name_key, "")).strip() if self.name_key else ""
        return Identity(uid, dept, name)
