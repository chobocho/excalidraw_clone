"""DB 추상화: SQLite 와 PostgreSQL 을 같은 인터페이스로 쓴다.

위쪽(service.py)은 SQL 을 한 벌만 쓴다. 두 DB 의 차이는 여기서 흡수한다.
  | 차이              | SQLite                 | PostgreSQL            | 처리                          |
  |-------------------|------------------------|-----------------------|-------------------------------|
  | 자리표시자        | ?                      | %s                    | ? 로 쓰고 PG 에서 바꾼다      |
  | 이진 자료형       | BLOB                   | BYTEA                 | DDL 의 {blob}                 |
  | 64비트 정수       | INTEGER(원래 64비트)   | BIGINT(INTEGER 는 32) | DDL 의 {bigint}               |
  | 쓰기 트랜잭션     | BEGIN IMMEDIATE        | BEGIN                 | tx() 가 고른다                |
  | 연결과 스레드     | 스레드마다 연결        | 스레드마다 연결       | threading.local               |
ON CONFLICT ... DO NOTHING/UPDATE, CASE, MAX, ON DELETE CASCADE 는 두 DB 가 같은 문법이다
(SQLite 3.24+, PG 9.5+). 그래서 방언을 따로 두지 않고 위 다섯 가지만 갈라 쓴다.

Java 의 JDBC, Go 의 database/sql, Python 의 DB-API(PEP 249) 가 하는 일과 같다. 다만 PEP 249 는
자리표시자 형식(paramstyle)을 드라이버마다 다르게 허용하므로, 그 부분만 여기서 맞춘다.

연결 문자열
  sqlite:///절대/경로.db      sqlite://상대/경로.db      sqlite://:memory:
  postgresql://user:pass@host:5432/db   (psycopg 3 또는 psycopg2 가 설치돼 있어야 한다)
"""
from __future__ import annotations

import re
import sqlite3
import threading
from abc import ABC, abstractmethod
from contextlib import contextmanager
from typing import Any, Iterator, Sequence

# ── 스키마 ──────────────────────────────────────────────────────────────
# 시각은 밀리초 정수(JS 의 Date.now() 와 같은 단위).
# elements 는 JSON 문자열: 서버는 내용을 해석하지 않고(id·version 검사 뒤) 그대로 보관한다.
SCHEMA = (
    """CREATE TABLE IF NOT EXISTS scenes (
        id         TEXT PRIMARY KEY,
        title      TEXT NOT NULL,
        owner_id   TEXT NOT NULL,
        owner_dept TEXT NOT NULL,
        revision   {bigint} NOT NULL,
        elements   TEXT NOT NULL,
        created_at {bigint} NOT NULL,
        updated_at {bigint} NOT NULL,
        updated_by TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS scenes_owner ON scenes(owner_id)",
    """CREATE TABLE IF NOT EXISTS scene_acl (
        scene_id  TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
        kind      TEXT NOT NULL CHECK (kind IN ('user', 'dept')),
        principal TEXT NOT NULL,
        perm      TEXT NOT NULL CHECK (perm IN ('read', 'write')),
        PRIMARY KEY (scene_id, kind, principal)
    )""",
    # "내가 볼 수 있는 게시물" 을 찾을 때 (kind, principal) 로 거꾸로 찾는다
    "CREATE INDEX IF NOT EXISTS scene_acl_principal ON scene_acl(kind, principal)",
    # 그림 파일 본문. 열쇠는 서버가 계산한 내용의 SHA-256 이다.
    #   Excalidraw 의 파일 id 는 "줄이기 전" 원본의 SHA-1 이라 받은 데이터로 검증할 수 없다.
    #   id 를 열쇠로 쓰면 남이 같은 id 로 다른 그림을 먼저 올려 내 그림을 바꿔치기할 수 있다.
    #   내용 해시를 열쇠로 쓰면 바꿔치기가 불가능하고, 같은 그림은 게시물이 달라도 한 번만 저장된다.
    """CREATE TABLE IF NOT EXISTS files (
        hash       TEXT PRIMARY KEY,
        mime       TEXT NOT NULL,
        data       {blob} NOT NULL,
        created_at {bigint} NOT NULL,
        created_by TEXT NOT NULL
    )""",
    # 게시물 안의 파일 id → 본문. 파일은 게시물을 통해서만 읽는다(파일 id 만 알아서는 못 읽게)
    """CREATE TABLE IF NOT EXISTS scene_files (
        scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
        file_id  TEXT NOT NULL,
        hash     TEXT NOT NULL REFERENCES files(hash),
        PRIMARY KEY (scene_id, file_id)
    )""",
    "CREATE INDEX IF NOT EXISTS scene_files_hash ON scene_files(hash)",
)
TABLES = ("scene_files", "files", "scene_acl", "scenes")  # 지우는 순서(참조하는 쪽 먼저)

Row = dict[str, Any]


class Cursor(ABC):
    """트랜잭션 안에서 쓰는 조작. SQL 의 자리표시자는 언제나 ? 로 쓴다"""

    @abstractmethod
    def query(self, sql: str, params: Sequence[Any] = ()) -> list[Row]: ...

    @abstractmethod
    def execute(self, sql: str, params: Sequence[Any] = ()) -> int:
        """바뀐 행 수를 돌려준다(낙관적 잠금에서 0 이면 충돌)"""


class Database(ABC):
    dialect: str
    blob_type: str
    bigint_type: str

    def __init__(self):
        self._local = threading.local()  # 스레드마다 연결 하나(두 드라이버 모두 연결을 스레드 사이에 나누지 않는 것이 안전)
        self._all: list[Any] = []
        self._lock = threading.Lock()

    # ── 하위 클래스가 채우는 것 ──
    @abstractmethod
    def _connect(self) -> Any: ...

    @abstractmethod
    def _cursor(self, conn: Any) -> Cursor: ...

    @abstractmethod
    def _begin(self, conn: Any, write: bool) -> None: ...

    # ── 공통 ──
    def _conn(self) -> Any:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = self._connect()
            self._local.conn = conn
            with self._lock:
                self._all.append(conn)
        return conn

    @contextmanager
    def tx(self, write: bool = True) -> Iterator[Cursor]:
        """트랜잭션 하나. 예외가 나면 되돌린다.

        write=True 면 시작할 때 쓰기 잠금을 잡는다(SQLite). 읽고 나서 쓰는 트랜잭션이 잠금을 늦게 올리다
        서로 기다리는(교착) 일을 없앤다. PG 는 행 잠금이라 따로 할 일이 없다.
        """
        with self._serial():
            conn = self._conn()
            self._begin(conn, write)
            try:
                yield self._cursor(conn)
            except BaseException:
                conn.rollback()
                raise
            conn.commit()

    def _serial(self):
        """트랜잭션을 프로세스 안에서 줄 세울 필요가 있으면 잠금을, 없으면 아무것도 하지 않는 문맥을 준다"""
        return _NO_LOCK

    def query(self, sql: str, params: Sequence[Any] = ()) -> list[Row]:
        with self.tx(write=False) as c:
            return c.query(sql, params)

    def create_schema(self) -> None:
        with self.tx() as c:
            for ddl in SCHEMA:
                c.execute(ddl.format(blob=self.blob_type, bigint=self.bigint_type))

    def drop_schema(self) -> None:
        """테스트 전용: 표를 모두 지운다"""
        with self.tx() as c:
            for t in TABLES:
                c.execute(f"DROP TABLE IF EXISTS {t}")

    def close(self) -> None:
        with self._lock:
            for conn in self._all:
                try:
                    conn.close()
                except Exception:
                    pass
            self._all.clear()
        self._local = threading.local()


class _NoLock:
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


_NO_LOCK = _NoLock()


# ── SQLite ──────────────────────────────────────────────────────────────
class _SqliteCursor(Cursor):
    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn

    def query(self, sql, params=()):
        return [dict(r) for r in self.conn.execute(sql, params).fetchall()]

    def execute(self, sql, params=()):
        return self.conn.execute(sql, params).rowcount


class SqliteDatabase(Database):
    dialect = "sqlite"
    blob_type = "BLOB"
    bigint_type = "INTEGER"

    def __init__(self, path: str):
        super().__init__()
        self.path = path
        # 메모리 DB(시험·개발용)는 연결 하나를 모든 스레드가 함께 쓰고, 트랜잭션을 잠금으로 줄 세운다.
        #   연결마다 다른 DB 가 되므로 나눠 쓸 수밖에 없다. "공유 캐시" 로 연결을 여럿 두는 방법은
        #   표 단위 잠금이 걸리면 기다리지 않고 바로 "database table is locked" 를 내서 쓰지 않는다.
        # 파일 DB(운영)는 스레드마다 연결을 두고 WAL + busy timeout 으로 SQLite 가 잠금을 기다리게 한다.
        self.memory = path == ":memory:"
        if self.memory:
            self._shared = self._connect()
            self._mem_lock = threading.RLock()

    def _connect(self):
        conn = sqlite3.connect(self.path, isolation_level=None, check_same_thread=False, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")  # SQLite 는 기본으로 꺼져 있다(ON DELETE CASCADE 가 안 돈다)
        if not self.memory:
            conn.execute("PRAGMA journal_mode = WAL")  # 읽기가 쓰기를 기다리지 않는다
            conn.execute("PRAGMA synchronous = NORMAL")  # WAL 에서는 이것으로도 커밋된 내용이 깨지지 않는다
        return conn

    def _conn(self):
        return self._shared if self.memory else super()._conn()

    def _serial(self):
        return self._mem_lock if self.memory else _NO_LOCK

    def _cursor(self, conn):
        return _SqliteCursor(conn)

    def _begin(self, conn, write):
        conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")

    def close(self):
        super().close()
        if self.memory:
            self._shared.close()


# ── PostgreSQL ──────────────────────────────────────────────────────────
_QMARK = re.compile(r"\?")


class _PgCursor(Cursor):
    def __init__(self, conn):
        self.conn = conn

    @staticmethod
    def _sql(sql: str) -> str:
        # 우리 SQL 에는 문자열 상수 속 ? 나 % 가 없다(service.py 가 지킨다). 그래서 단순 치환으로 충분하다
        return _QMARK.sub("%s", sql)

    def query(self, sql, params=()):
        with self.conn.cursor() as cur:
            cur.execute(self._sql(sql), tuple(params))
            cols = [d[0] for d in cur.description]
            return [dict(zip(cols, (bytes(v) if isinstance(v, memoryview) else v for v in row))) for row in cur.fetchall()]

    def execute(self, sql, params=()):
        with self.conn.cursor() as cur:
            cur.execute(self._sql(sql), tuple(params))
            return cur.rowcount


class PostgresDatabase(Database):
    dialect = "postgresql"
    blob_type = "BYTEA"
    bigint_type = "BIGINT"

    def __init__(self, url: str):
        super().__init__()
        self.url = url
        try:
            import psycopg  # psycopg 3

            self._driver = psycopg
        except ImportError:
            try:
                import psycopg2  # 오래된 서버에 흔한 2.x 도 받는다

                self._driver = psycopg2
            except ImportError as e:
                raise RuntimeError("PostgreSQL 을 쓰려면 psycopg(3) 또는 psycopg2 를 설치하세요") from e

    def _connect(self):
        conn = self._driver.connect(self.url)
        conn.autocommit = False  # 트랜잭션은 tx() 가 연다
        return conn

    def _cursor(self, conn):
        return _PgCursor(conn)

    def _begin(self, conn, write):
        pass  # 드라이버가 첫 문장에서 트랜잭션을 연다


def connect(url: str) -> Database:
    """연결 문자열로 알맞은 DB 를 만든다"""
    if url.startswith("sqlite://"):
        path = url[len("sqlite://"):]
        return SqliteDatabase(path or ":memory:")
    if url.startswith(("postgresql://", "postgres://")):
        return PostgresDatabase(url)
    raise ValueError(f"모르는 DB 주소입니다: {url.split('://')[0]}://...")
