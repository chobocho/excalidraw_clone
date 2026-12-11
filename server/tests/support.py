"""테스트 공용 도구.

같은 테스트를 SQLite 두 벌(메모리, 파일)과 PostgreSQL(선택)에서 돌린다.
  - SQLite 메모리: 테스트마다 새 DB. 아무 준비 없이 로컬에서 돈다.
  - SQLite 파일: 운영과 같은 방식(WAL, 스레드마다 연결). 임시 폴더에 만들고 지운다.
  - PostgreSQL: 환경 변수 EXCALIDRAW_TEST_PG 에 접속 URL 을 주면 같은 테스트를 PG 에서도 돌린다.
    테스트마다 표를 지우고 다시 만든다(그 DB 는 테스트 전용이어야 한다).
"""
from __future__ import annotations

import os
import tempfile
import unittest

from excalidraw_server.db import connect
from excalidraw_server.directory import StaticDirectory
from excalidraw_server.service import Identity, Service

PG_URL = os.environ.get("EXCALIDRAW_TEST_PG")

# 조직도: 본사 ─ 개발본부 ─ 개발1팀, 개발2팀 / 본사 ─ 영업본부
ORG = {
    "depts": [
        {"code": "HQ", "name": "본사", "parent": None},
        {"code": "DEV", "name": "개발본부", "parent": "HQ"},
        {"code": "DEV1", "name": "개발1팀", "parent": "DEV"},
        {"code": "DEV2", "name": "개발2팀", "parent": "DEV"},
        {"code": "SALES", "name": "영업본부", "parent": "HQ"},
    ],
    "users": [
        {"id": "kim", "name": "김개발", "dept": "DEV1"},
        {"id": "lee", "name": "이개발", "dept": "DEV1"},
        {"id": "park", "name": "박개발", "dept": "DEV2"},
        {"id": "choi", "name": "최본부", "dept": "DEV"},
        {"id": "jung", "name": "정영업", "dept": "SALES"},
    ],
}

KIM = Identity("kim", "DEV1")
LEE = Identity("lee", "DEV1")
PARK = Identity("park", "DEV2")
CHOI = Identity("choi", "DEV")
JUNG = Identity("jung", "SALES")


def element(eid: str, version: int = 1, **extra) -> dict:
    """도형 하나. 서버는 id·version 만 보므로 나머지는 최소한으로 둔다"""
    return {"id": eid, "type": "rectangle", "version": version, "versionNonce": version, "isDeleted": False, **extra}


class Clock:
    """테스트가 시각을 정한다(정렬·갱신 시각 검사가 흔들리지 않게)"""

    def __init__(self, now: int = 1_000):
        self.now = now

    def __call__(self) -> int:
        self.now += 1
        return self.now


def make_db(kind: str, tmpdir: str | None = None):
    if kind == "sqlite":
        return connect("sqlite://:memory:")
    if kind == "sqlite_file":
        return connect(f"sqlite://{tmpdir}/test.db")
    db = connect(PG_URL)
    db.drop_schema()  # 지난 테스트의 표를 지운다
    return db


class DBTestCase(unittest.TestCase):
    """하위 클래스가 db_kind 를 정한다. 서비스와 DB 를 테스트마다 새로 만든다"""

    db_kind = "sqlite"

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory() if self.db_kind == "sqlite_file" else None
        self.db = make_db(self.db_kind, self._tmp and self._tmp.name)
        self.db.create_schema()
        self.clock = Clock()
        self.svc = Service(self.db, StaticDirectory(ORG), clock=self.clock)

    def tearDown(self):
        self.db.close()
        if self._tmp:
            self._tmp.cleanup()


def for_each_db(cls, namespace: dict) -> None:
    """DBTestCase 하위 클래스를 SQLite 파일용·PG 용으로 한 벌씩 더 만들어 모듈에 넣는다(PG 는 URL 이 있을 때만)"""
    file_ = type(cls.__name__ + "File", (cls,), {"db_kind": "sqlite_file"})
    pg = type(cls.__name__ + "PG", (cls,), {"db_kind": "pg"})
    pg = unittest.skipUnless(PG_URL, "EXCALIDRAW_TEST_PG 가 없어 PostgreSQL 은 건너뜀")(pg)
    namespace[file_.__name__] = file_
    namespace[pg.__name__] = pg
