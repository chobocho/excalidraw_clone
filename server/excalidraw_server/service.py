"""업무 규칙: 게시물, 권한, 동시 저장, 그림 파일. HTTP 를 모른다(테스트는 이 계층을 바로 부른다).

권한 단계(숫자가 클수록 강하다. 비교 한 번으로 "이상" 을 판단한다)
  NONE 0 < READ 1 < WRITE 2 < OWNER 3
  내 단계 = 소유자면 OWNER, 아니면 MAX(사용자 권한, 내 부서·상위 부서들의 권한)

알려 주는 범위
  NONE 인 사람에게는 게시물이 있다는 것도 알리지 않는다(NotFound). id 를 맞혀 보는 탐색을 막는다.
  READ 이상인 사람에게 그 이상의 일을 거절할 때만 Forbidden 이다.

동시 저장(낙관적 잠금)
  저장할 때 "내가 본 리비전" 을 함께 받는다. UPDATE ... WHERE revision = 본 리비전 이 0 행이면
  그사이 다른 사람이 저장한 것이다 → Conflict 에 지금 내용을 실어 돌려준다. 합치기는 클라이언트가
  Excalidraw 의 reconcileElements(도형마다 version 이 높은 쪽)로 한다. 그래서 서버는 도형의 뜻을 몰라도 된다.
  잠금을 잡고 기다리는 방식(SELECT ... FOR UPDATE)과 달리 읽기가 막히지 않고, 충돌이 드문 그림 편집에 맞다.
"""
from __future__ import annotations

import hashlib
import json
import re
import secrets
import time
from dataclasses import dataclass
from typing import Any, Callable

from .db import Cursor, Database
from .directory import Directory

NONE, READ, WRITE, OWNER = 0, 1, 2, 3
LEVEL_NAME = {READ: "read", WRITE: "write", OWNER: "owner"}
PERM_LEVEL = {"read": READ, "write": WRITE}

MAX_TITLE = 200
# 크기 한도(바이트). 그림 1장은 Excalidraw 가 줄인 뒤의 크기, 캔버스는 지우지 않은 도형의 JSON + 그 도형들이 가리키는 그림의 합
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_SCENE_BYTES = 20 * 1024 * 1024
MAX_PRINCIPAL = 200
FILE_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
# Excalidraw 가 받는 그림 형식. 그 밖(HTML 등)은 받지 않는다: 같은 출처에서 열리면 스크립트가 돌 수 있다
IMAGE_MIME = frozenset(
    {"image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/avif", "image/bmp", "image/x-icon"}
)


@dataclass(frozen=True)
class Identity:
    """요청한 사람. 프록시가 확인해 준 값만 담는다(auth.py)"""

    id: str
    dept: str
    name: str = ""


class ServiceError(Exception):
    code = "error"


class NotFound(ServiceError):
    code = "not_found"


class Forbidden(ServiceError):
    code = "forbidden"


class BadRequest(ServiceError):
    code = "bad_request"


class TooLarge(ServiceError):
    """크기 한도를 넘었다(HTTP 413). code 로 까닭을 가른다: file_too_large | scene_too_large"""

    def __init__(self, code: str, limit: int, message: str):
        super().__init__(message)
        self.code, self.limit = code, limit


class Conflict(ServiceError):
    code = "conflict"

    def __init__(self, current: dict[str, Any]):
        super().__init__("리비전이 바뀌었습니다")
        self.current = current


def _now_ms() -> int:
    return int(time.time() * 1000)


def _check_title(title: Any) -> str:
    if not isinstance(title, str) or not title.strip():
        raise BadRequest("제목이 필요합니다")
    title = title.strip()
    if len(title) > MAX_TITLE:
        raise BadRequest(f"제목은 {MAX_TITLE}자까지입니다")
    return title


def _check_elements(elements: Any) -> str:
    """도형 목록을 검사하고 저장할 JSON 으로 바꾼다. 서버가 보는 것은 id 와 version 뿐이다"""
    if not isinstance(elements, list):
        raise BadRequest("elements 는 배열이어야 합니다")
    for el in elements:
        if not isinstance(el, dict):
            raise BadRequest("도형은 객체여야 합니다")
        eid, ver = el.get("id"), el.get("version")
        if not isinstance(eid, str) or not eid:
            raise BadRequest("도형에 id 가 없습니다")
        if not isinstance(ver, int) or isinstance(ver, bool):  # bool 은 int 의 하위형이라 따로 막는다
            raise BadRequest("도형에 version 이 없습니다")
    return json.dumps(elements, ensure_ascii=False, separators=(",", ":"))


def _live_size(elements: list) -> tuple[int, set[str]]:
    """캔버스 크기 계산의 도형 쪽: (지우지 않은 도형의 JSON 바이트 수, 그 도형들이 가리키는 그림 파일 id).
    지운 도형(툼스톤)은 저장은 하지만 세지 않는다: 보이지 않는 것 때문에 새 그림을 못 넣으면 안 된다.
    O(n) time, O(n) extra space(직렬화 한 번)."""
    live = [e for e in elements if not e.get("isDeleted")]
    files = {e["fileId"] for e in live if e.get("type") == "image" and isinstance(e.get("fileId"), str)}
    return len(json.dumps(live, ensure_ascii=False, separators=(",", ":")).encode()), files


def _check_revision(rev: Any) -> int:
    if not isinstance(rev, int) or isinstance(rev, bool) or rev < 1:
        raise BadRequest("base_revision 은 1 이상의 정수여야 합니다")
    return rev


class Service:
    def __init__(
        self,
        db: Database,
        directory: Directory,
        clock: Callable[[], int] = _now_ms,
        max_file_bytes: int = MAX_FILE_BYTES,
        max_scene_bytes: int = MAX_SCENE_BYTES,
    ):
        self.db = db
        self.directory = directory
        self.clock = clock
        self.max_file_bytes = max_file_bytes
        self.max_scene_bytes = max_scene_bytes

    # ── 권한 ────────────────────────────────────────────────────────────
    def _principals(self, me: Identity) -> tuple[str, tuple[str, ...]]:
        """권한 검사 SQL 조각: (사용자 또는 내 부서·상위 부서) 와 그 인자"""
        depts = self.directory.ancestors(me.dept)
        cond = "((a.kind = 'user' AND a.principal = ?) OR (a.kind = 'dept' AND a.principal IN (%s)))" % ",".join(
            "?" * len(depts)
        )
        return cond, (me.id, *depts)

    def _level(self, c: Cursor, me: Identity, sid: str) -> int:
        rows = c.query("SELECT owner_id FROM scenes WHERE id = ?", (sid,))
        if not rows:
            return NONE
        if rows[0]["owner_id"] == me.id:
            return OWNER
        cond, args = self._principals(me)
        lv = c.query(
            f"SELECT MAX(CASE a.perm WHEN 'write' THEN 2 ELSE 1 END) AS lv FROM scene_acl a WHERE a.scene_id = ? AND {cond}",
            (sid, *args),
        )[0]["lv"]
        return int(lv or NONE)

    def _require(self, c: Cursor, me: Identity, sid: str, need: int) -> int:
        lv = self._level(c, me, sid)
        if lv == NONE:
            raise NotFound("게시물이 없습니다")
        if lv < need:
            raise Forbidden("권한이 없습니다")
        return lv

    # ── 크기 ────────────────────────────────────────────────────────────
    def _file_sizes(self, c: Cursor, sid: str) -> dict[str, int]:
        """이 게시물에 올라와 있는 그림 파일 id → 바이트 수.
        LENGTH(BLOB/BYTEA) 는 두 DB 모두 바이트 수다. IN (…) 목록 대신 게시물 단위로 읽고 파이썬에서 거른다
        (그림 수가 많아도 SQL 인자 수 한도에 걸리지 않는다)."""
        rows = c.query(
            "SELECT sf.file_id, LENGTH(f.data) AS n FROM scene_files sf JOIN files f ON f.hash = sf.hash WHERE sf.scene_id = ?",
            (sid,),
        )
        return {r["file_id"]: int(r["n"]) for r in rows}

    def _scene_total(self, c: Cursor, sid: str, elements: list, sizes: dict[str, int] | None = None) -> int:
        """캔버스 크기 = 지우지 않은 도형의 JSON + 그 도형들이 가리키는 그림(같은 파일은 한 번).
        아직 안 올라온 그림은 0 으로 센다: 올릴 때 put_file 이 다시 잰다."""
        json_bytes, file_ids = _live_size(elements)
        sizes = self._file_sizes(c, sid) if sizes is None else sizes
        return json_bytes + sum(sizes.get(f, 0) for f in file_ids)

    def _stored_elements(self, c: Cursor, sid: str) -> list:
        return json.loads(c.query("SELECT elements FROM scenes WHERE id = ?", (sid,))[0]["elements"])

    def _too_large_scene(self) -> TooLarge:
        mb = self.max_scene_bytes // (1024 * 1024)
        return TooLarge("scene_too_large", self.max_scene_bytes, f"캔버스 전체 크기는 {mb}MB 까지입니다")

    # ── 게시물 ──────────────────────────────────────────────────────────
    def _scene(self, c: Cursor, sid: str, level: int) -> dict[str, Any]:
        row = c.query(
            "SELECT id, title, owner_id, revision, elements, updated_at, updated_by FROM scenes WHERE id = ?", (sid,)
        )[0]
        row["elements"] = json.loads(row["elements"])
        row["level"] = LEVEL_NAME[level]
        return row

    def create_scene(self, me: Identity, title: Any, elements: Any) -> dict[str, Any]:
        title = _check_title(title)
        body = _check_elements(elements)
        if _live_size(elements)[0] > self.max_scene_bytes:  # 새 게시물에는 아직 그림 파일이 없다
            raise self._too_large_scene()
        sid = secrets.token_urlsafe(12)  # 96비트 난수: 맞혀 볼 수 없다
        now = self.clock()
        with self.db.tx() as c:
            c.execute(
                "INSERT INTO scenes (id, title, owner_id, owner_dept, revision, elements, created_at, updated_at, updated_by)"
                " VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
                (sid, title, me.id, me.dept, body, now, now, me.id),
            )
        return {"id": sid, "title": title, "revision": 1, "level": "owner", "updated_at": now}

    def list_scenes(self, me: Identity) -> list[dict[str, Any]]:
        """내가 볼 수 있는 게시물(본문 없이), 최근에 고친 것부터.
        LEFT JOIN 의 ON 에 권한 조건을 두어, 권한 행이 없는 내 게시물도 한 번에 얻는다."""
        cond, args = self._principals(me)
        rows = self.db.query(
            "SELECT s.id, s.title, s.owner_id, s.revision, s.updated_at, s.updated_by,"
            " CASE WHEN s.owner_id = ? THEN 3 ELSE MAX(CASE a.perm WHEN 'write' THEN 2 ELSE 1 END) END AS lv"
            f" FROM scenes s LEFT JOIN scene_acl a ON a.scene_id = s.id AND {cond}"
            " WHERE s.owner_id = ? OR a.scene_id IS NOT NULL"
            " GROUP BY s.id, s.title, s.owner_id, s.revision, s.updated_at, s.updated_by"
            " ORDER BY s.updated_at DESC, s.id",
            (me.id, *args, me.id),
        )
        for r in rows:
            r["level"] = LEVEL_NAME[int(r.pop("lv"))]
        return rows

    def get_scene(
        self, me: Identity, sid: str, if_revision: int | None = None, if_level: str | None = None
    ) -> dict[str, Any] | None:
        """리비전과 내 권한 단계가 둘 다 if_* 와 같으면 None(바뀐 것 없음. HTTP 304).
        권한 단계도 견주는 까닭: 소유자가 권한만 바꾸면 리비전은 그대로라, 리비전만 보면 상대가 바뀐 권한을 모른다.
        권한 검사는 언제나 먼저 한다(리비전만 맞혀서 게시물의 존재를 알아내지 못하게)."""
        with self.db.tx(write=False) as c:
            lv = self._require(c, me, sid, READ)
            if if_revision is not None and (if_level is None or if_level == LEVEL_NAME[lv]):
                rev = c.query("SELECT revision FROM scenes WHERE id = ?", (sid,))[0]["revision"]
                if rev == if_revision:
                    return None
            return self._scene(c, sid, lv)

    def save_scene(
        self, me: Identity, sid: str, base_revision: Any, elements: Any, title: Any = None
    ) -> dict[str, Any]:
        base = _check_revision(base_revision)
        body = _check_elements(elements)
        new_title = None if title is None else _check_title(title)
        now = self.clock()
        with self.db.tx() as c:
            lv = self._require(c, me, sid, WRITE)
            sizes = self._file_sizes(c, sid)
            total = self._scene_total(c, sid, elements, sizes)
            # 넘더라도 지금보다 작아지는 저장은 받는다: 한도가 생기기 전에 커진 게시물도 줄여서 고칠 수 있어야 한다.
            # 지금 크기는 넘을 때만 잰다(저장된 JSON 을 푸는 비용을 평소에는 치르지 않는다)
            if total > self.max_scene_bytes and total > self._scene_total(c, sid, self._stored_elements(c, sid), sizes):
                raise self._too_large_scene()
            n = c.execute(
                "UPDATE scenes SET elements = ?, revision = revision + 1, updated_at = ?, updated_by = ?,"
                " title = COALESCE(?, title) WHERE id = ? AND revision = ?",
                (body, now, me.id, new_title, sid, base),
            )
            if n == 0:
                current = self._scene(c, sid, lv)
        if n == 0:
            raise Conflict(current)
        return {"revision": base + 1, "updated_at": now}

    def delete_scene(self, me: Identity, sid: str) -> None:
        with self.db.tx() as c:
            self._require(c, me, sid, OWNER)
            c.execute("DELETE FROM scenes WHERE id = ?", (sid,))  # 권한·파일 연결은 ON DELETE CASCADE
            # 이제 아무 게시물도 쓰지 않는 그림 본문을 치운다(지우기는 드물어 전체 확인으로 충분하다)
            c.execute("DELETE FROM files WHERE NOT EXISTS (SELECT 1 FROM scene_files f WHERE f.hash = files.hash)")

    # ── 권한 설정(소유자만) ─────────────────────────────────────────────
    def get_acl(self, me: Identity, sid: str) -> list[dict[str, str]]:
        with self.db.tx(write=False) as c:
            self._require(c, me, sid, OWNER)
            return c.query(
                "SELECT kind, principal, perm FROM scene_acl WHERE scene_id = ? ORDER BY kind, principal", (sid,)
            )

    def set_acl(self, me: Identity, sid: str, entries: Any) -> None:
        """권한 목록을 통째로 바꾼다(부분 수정 API 보다 단순하고, 대화 상자가 목록 전체를 들고 있다)"""
        if not isinstance(entries, list):
            raise BadRequest("권한 목록은 배열이어야 합니다")
        best: dict[tuple[str, str], str] = {}
        for e in entries:
            if not isinstance(e, dict):
                raise BadRequest("권한 항목은 객체여야 합니다")
            kind, principal, perm = e.get("kind"), e.get("principal"), e.get("perm")
            if kind not in ("user", "dept"):
                raise BadRequest("kind 는 user 또는 dept 입니다")
            if not isinstance(principal, str) or not principal.strip() or len(principal) > MAX_PRINCIPAL:
                raise BadRequest("principal 이 올바르지 않습니다")
            if perm not in PERM_LEVEL:
                raise BadRequest("perm 은 read 또는 write 입니다")
            key = (kind, principal.strip())
            if key == ("user", me.id):
                continue  # 소유자 자신: 이미 가장 높은 권한이다
            if PERM_LEVEL[perm] > PERM_LEVEL.get(best.get(key, ""), NONE):
                best[key] = perm  # 같은 대상이 두 번 오면 높은 쪽
        with self.db.tx() as c:
            self._require(c, me, sid, OWNER)
            c.execute("DELETE FROM scene_acl WHERE scene_id = ?", (sid,))
            for (kind, principal), perm in best.items():
                c.execute(
                    "INSERT INTO scene_acl (scene_id, kind, principal, perm) VALUES (?, ?, ?, ?)",
                    (sid, kind, principal, perm),
                )

    # ── 그림 파일 ───────────────────────────────────────────────────────
    def put_file(self, me: Identity, sid: str, file_id: str, mime: str, data: bytes) -> None:
        if not FILE_ID.match(file_id or ""):
            raise BadRequest("파일 id 가 올바르지 않습니다")
        if mime not in IMAGE_MIME:
            raise BadRequest("그림 파일만 올릴 수 있습니다")
        if not data:
            raise BadRequest("빈 파일입니다")
        digest = hashlib.sha256(data).hexdigest()
        now = self.clock()
        with self.db.tx() as c:
            self._require(c, me, sid, WRITE)  # 크기보다 권한이 먼저다(권한 없는 사람에게 게시물의 존재를 알리지 않는다)
            if len(data) > self.max_file_bytes:
                mb = self.max_file_bytes // (1024 * 1024)
                raise TooLarge("file_too_large", self.max_file_bytes, f"그림 파일은 한 장에 {mb}MB 까지입니다")
            # 지금 게시물(저장된 도형 기준)에 이 파일을 더한 크기. 같은 id 로 다시 올리는 것은 두 번 세지 않는다
            sizes = self._file_sizes(c, sid)
            sizes.pop(file_id, None)
            if self._scene_total(c, sid, self._stored_elements(c, sid), sizes) + len(data) > self.max_scene_bytes:
                raise self._too_large_scene()
            c.execute(
                "INSERT INTO files (hash, mime, data, created_at, created_by) VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT (hash) DO NOTHING",
                (digest, mime, data, now, me.id),
            )
            # 한 게시물 안에서 파일 id 는 한 번 정해지면 바뀌지 않는다(Excalidraw 에서도 파일은 불변이다)
            c.execute(
                "INSERT INTO scene_files (scene_id, file_id, hash) VALUES (?, ?, ?) ON CONFLICT (scene_id, file_id) DO NOTHING",
                (sid, file_id, digest),
            )

    def get_file(self, me: Identity, sid: str, file_id: str) -> tuple[str, bytes]:
        with self.db.tx(write=False) as c:
            self._require(c, me, sid, READ)
            rows = c.query(
                "SELECT f.mime, f.data FROM scene_files sf JOIN files f ON f.hash = sf.hash"
                " WHERE sf.scene_id = ? AND sf.file_id = ?",
                (sid, file_id),
            )
        if not rows:
            raise NotFound("파일이 없습니다")
        return rows[0]["mime"], bytes(rows[0]["data"])

    # ── 조직도 ──────────────────────────────────────────────────────────
    def search_directory(self, me: Identity, query: str) -> list[dict[str, Any]]:
        if len(query.strip()) < 1:
            return []
        return self.directory.search(query.strip())
