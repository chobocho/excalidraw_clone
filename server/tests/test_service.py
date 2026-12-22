"""서비스 계층(HTTP 없이): 권한, 동시 저장, 파일.

권한 규칙(요약)
  - 소유자: 모든 권한 + 권한 설정
  - 그 밖: 사용자 권한과 (내 부서 + 상위 부서들) 권한 중 가장 높은 것. 쓰기는 읽기를 포함
  - 아무 권한도 없으면 게시물이 "없는 것" 처럼 보인다(NotFound). 있다는 사실도 알리지 않는다
  - 읽을 수는 있는데 쓰기·설정 권한이 없으면 Forbidden
"""
from __future__ import annotations

import json
import unittest

from excalidraw_server.service import (
    MAX_FILE_BYTES,
    MAX_SCENE_BYTES,
    BadRequest,
    Conflict,
    Forbidden,
    NotFound,
    Service,
    TooLarge,
)
from support import CHOI, JUNG, KIM, LEE, PARK, DBTestCase, element, for_each_db


class SceneBasics(DBTestCase):
    def test_owner_creates_and_reads(self):
        s = self.svc.create_scene(KIM, "설계도", [element("a")])
        self.assertEqual(s["revision"], 1)
        self.assertEqual(s["level"], "owner")
        got = self.svc.get_scene(KIM, s["id"])
        self.assertEqual(got["title"], "설계도")
        self.assertEqual([e["id"] for e in got["elements"]], ["a"])
        self.assertEqual(got["owner_id"], "kim")

    def test_others_cannot_see_private_scene(self):
        s = self.svc.create_scene(KIM, "비공개", [])
        with self.assertRaises(NotFound):
            self.svc.get_scene(LEE, s["id"])  # 같은 부서여도 권한을 주기 전에는 못 본다
        self.assertEqual(self.svc.list_scenes(LEE), [])

    def test_unknown_scene(self):
        with self.assertRaises(NotFound):
            self.svc.get_scene(KIM, "nope")

    def test_list_is_newest_first(self):
        a = self.svc.create_scene(KIM, "A", [])
        b = self.svc.create_scene(KIM, "B", [])
        self.svc.save_scene(KIM, a["id"], 1, [element("x")])  # A 를 나중에 고쳤다
        self.assertEqual([s["title"] for s in self.svc.list_scenes(KIM)], ["A", "B"])
        self.assertNotIn("elements", self.svc.list_scenes(KIM)[0])  # 목록에는 본문을 싣지 않는다

    def test_title_is_required_and_trimmed(self):
        with self.assertRaises(BadRequest):
            self.svc.create_scene(KIM, "   ", [])
        self.assertEqual(self.svc.create_scene(KIM, "  제목 ", [])["title"], "제목")

    def test_elements_must_have_id_and_version(self):
        for bad in ([{"id": "a"}], [{"version": 1}], [1], "x", [{"id": "", "version": 1}]):
            with self.subTest(bad=bad), self.assertRaises(BadRequest):
                self.svc.create_scene(KIM, "t", bad)

    def test_deleted_elements_are_kept(self):
        # 지운 도형(툼스톤)을 서버가 버리면, 오래된 사본을 가진 사람이 올릴 때 되살아난다
        s = self.svc.create_scene(KIM, "t", [element("a", 2, isDeleted=True)])
        self.assertTrue(self.svc.get_scene(KIM, s["id"])["elements"][0]["isDeleted"])

    def test_delete_is_owner_only(self):
        s = self.svc.create_scene(KIM, "t", [])
        self.svc.set_acl(KIM, s["id"], [{"kind": "user", "principal": "lee", "perm": "write"}])
        with self.assertRaises(Forbidden):
            self.svc.delete_scene(LEE, s["id"])
        self.svc.delete_scene(KIM, s["id"])
        with self.assertRaises(NotFound):
            self.svc.get_scene(KIM, s["id"])
        self.assertEqual(self.svc.list_scenes(LEE), [])  # 권한 행도 같이 지워졌다


class Permissions(DBTestCase):
    def setUp(self):
        super().setUp()
        self.sid = self.svc.create_scene(KIM, "공유", [element("a")])["id"]

    def grant(self, *entries):
        self.svc.set_acl(KIM, self.sid, [dict(zip(("kind", "principal", "perm"), e)) for e in entries])

    def level(self, who):
        try:
            return self.svc.get_scene(who, self.sid)["level"]
        except NotFound:
            return None

    def test_user_read(self):
        self.grant(("user", "lee", "read"))
        self.assertEqual(self.level(LEE), "read")
        with self.assertRaises(Forbidden):  # 볼 수는 있으니 NotFound 가 아니라 Forbidden
            self.svc.save_scene(LEE, self.sid, 1, [])
        self.assertEqual([s["level"] for s in self.svc.list_scenes(LEE)], ["read"])

    def test_user_write(self):
        self.grant(("user", "lee", "write"))
        r = self.svc.save_scene(LEE, self.sid, 1, [element("a", 2)])
        self.assertEqual(r["revision"], 2)
        self.assertEqual(self.svc.get_scene(KIM, self.sid)["updated_by"], "lee")

    def test_dept_grant_reaches_members(self):
        self.grant(("dept", "DEV1", "read"))
        self.assertEqual(self.level(LEE), "read")
        self.assertIsNone(self.level(PARK))  # 개발2팀은 아니다

    def test_dept_grant_inherits_down_not_up(self):
        self.grant(("dept", "DEV", "read"))  # 개발본부에 주면
        self.assertEqual(self.level(LEE), "read")  # 하위 개발1팀도
        self.assertEqual(self.level(PARK), "read")  # 하위 개발2팀도
        self.assertEqual(self.level(CHOI), "read")  # 개발본부 소속도
        self.assertIsNone(self.level(JUNG))  # 영업본부는 아니다

    def test_child_grant_does_not_reach_parent(self):
        self.grant(("dept", "DEV1", "write"))
        self.assertIsNone(self.level(CHOI))  # 개발1팀에 준 권한은 개발본부 소속에게 가지 않는다

    def test_highest_grant_wins(self):
        self.grant(("user", "lee", "read"), ("dept", "DEV", "write"))
        self.assertEqual(self.level(LEE), "write")
        self.grant(("user", "lee", "write"), ("dept", "DEV", "read"))
        self.assertEqual(self.level(LEE), "write")

    def test_owner_level_beats_grants(self):
        self.grant(("dept", "DEV1", "read"))
        self.assertEqual(self.level(KIM), "owner")

    def test_acl_is_owner_only(self):
        self.grant(("user", "lee", "write"))
        with self.assertRaises(Forbidden):
            self.svc.get_acl(LEE, self.sid)
        with self.assertRaises(Forbidden):
            self.svc.set_acl(LEE, self.sid, [])
        with self.assertRaises(NotFound):  # 권한이 없는 사람에게는 게시물이 없는 것과 같다
            self.svc.get_acl(PARK, self.sid)

    def test_set_acl_replaces_and_revokes(self):
        self.grant(("user", "lee", "write"), ("dept", "SALES", "read"))
        self.assertEqual(
            self.svc.get_acl(KIM, self.sid),
            [
                {"kind": "dept", "principal": "SALES", "perm": "read"},
                {"kind": "user", "principal": "lee", "perm": "write"},
            ],
        )
        self.grant(("dept", "SALES", "read"))  # lee 를 뺀다
        self.assertIsNone(self.level(LEE))
        self.assertEqual(self.level(JUNG), "read")

    def test_set_acl_validates(self):
        bad_entries = (
            [{"kind": "team", "principal": "x", "perm": "read"}],
            [{"kind": "user", "principal": "", "perm": "read"}],
            [{"kind": "user", "principal": "lee", "perm": "admin"}],
            [{"kind": "user", "principal": "lee"}],
            "nope",
        )
        for bad in bad_entries:
            with self.subTest(bad=bad), self.assertRaises(BadRequest):
                self.svc.set_acl(KIM, self.sid, bad)

    def test_set_acl_dedups_keeping_highest(self):
        self.grant(("user", "lee", "read"), ("user", "lee", "write"))
        self.assertEqual(self.svc.get_acl(KIM, self.sid), [{"kind": "user", "principal": "lee", "perm": "write"}])

    def test_owner_entry_is_ignored(self):
        self.grant(("user", "kim", "read"))  # 소유자가 자기 자신을 넣어도 권한이 줄지 않는다
        self.assertEqual(self.svc.get_acl(KIM, self.sid), [])
        self.assertEqual(self.level(KIM), "owner")

    def test_moving_department_moves_access(self):
        # 부서 권한은 저장해 둔 소속이 아니라 요청할 때의 소속으로 판단한다
        from excalidraw_server.service import Identity

        self.grant(("dept", "DEV1", "read"))
        self.assertEqual(self.level(Identity("lee", "DEV1")), "read")
        self.assertIsNone(self.level(Identity("lee", "SALES")))


class ConcurrentSave(DBTestCase):
    def setUp(self):
        super().setUp()
        self.sid = self.svc.create_scene(KIM, "t", [element("a")])["id"]
        self.svc.set_acl(KIM, self.sid, [{"kind": "user", "principal": "lee", "perm": "write"}])

    def test_stale_base_revision_conflicts(self):
        self.svc.save_scene(KIM, self.sid, 1, [element("a", 2)])
        with self.assertRaises(Conflict) as cm:
            self.svc.save_scene(LEE, self.sid, 1, [element("b")])  # lee 는 리비전 1 을 보고 고쳤다
        # 충돌 응답에 지금 내용을 실어 보낸다: 클라이언트가 다시 읽지 않고 바로 합칠 수 있게
        self.assertEqual(cm.exception.current["revision"], 2)
        self.assertEqual(cm.exception.current["elements"][0]["version"], 2)

    def test_merge_then_retry_succeeds(self):
        self.svc.save_scene(KIM, self.sid, 1, [element("a", 2)])
        try:
            self.svc.save_scene(LEE, self.sid, 1, [element("a"), element("b")])
        except Conflict as c:
            merged = c.current["elements"] + [element("b")]  # 클라이언트가 합쳤다고 친다
            r = self.svc.save_scene(LEE, self.sid, c.current["revision"], merged)
        self.assertEqual(r["revision"], 3)
        self.assertEqual(sorted(e["id"] for e in self.svc.get_scene(KIM, self.sid)["elements"]), ["a", "b"])

    def test_if_revision_unchanged_returns_none(self):
        self.assertIsNone(self.svc.get_scene(KIM, self.sid, if_revision=1))
        self.svc.save_scene(KIM, self.sid, 1, [])
        self.assertEqual(self.svc.get_scene(KIM, self.sid, if_revision=1)["revision"], 2)

    def test_if_revision_still_checks_permission(self):
        with self.assertRaises(NotFound):  # 리비전만 맞춰도 권한 없이 존재를 알아내지 못한다
            self.svc.get_scene(PARK, self.sid, if_revision=1)

    def test_threads_racing_on_same_revision(self):
        # 같은 리비전을 보고 동시에 저장하면 정확히 하나만 이기고 나머지는 모두 Conflict 다(갱신 손실 없음)
        import threading

        results: list[str] = []
        lock = threading.Lock()
        start = threading.Barrier(8)

        def save(i):
            start.wait()
            try:
                self.svc.save_scene(KIM, self.sid, 1, [element(f"t{i}")])
                r = "ok"
            except Conflict:
                r = "conflict"
            except Exception as e:  # 다른 예외로 죽으면 결과에 남겨 실패 원인이 보이게
                r = f"{type(e).__name__}: {e}"
            with lock:
                results.append(r)

        threads = [threading.Thread(target=save, args=(i,)) for i in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(sorted(results), ["conflict"] * 7 + ["ok"])
        self.assertEqual(self.svc.get_scene(KIM, self.sid)["revision"], 2)

    def test_rename(self):
        self.svc.save_scene(KIM, self.sid, 1, [element("a")], title="새 이름")
        self.assertEqual(self.svc.get_scene(KIM, self.sid)["title"], "새 이름")


class Files(DBTestCase):
    PNG = b"\x89PNG\r\n\x1a\n-fake"

    def setUp(self):
        super().setUp()
        self.sid = self.svc.create_scene(KIM, "t", [])["id"]
        self.other = self.svc.create_scene(PARK, "남의 것", [])["id"]

    def test_writer_puts_reader_gets(self):
        self.svc.set_acl(KIM, self.sid, [{"kind": "user", "principal": "lee", "perm": "read"}])
        self.svc.put_file(KIM, self.sid, "f1", "image/png", self.PNG)
        self.assertEqual(self.svc.get_file(LEE, self.sid, "f1"), ("image/png", self.PNG))

    def test_reader_cannot_put(self):
        self.svc.set_acl(KIM, self.sid, [{"kind": "user", "principal": "lee", "perm": "read"}])
        with self.assertRaises(Forbidden):
            self.svc.put_file(LEE, self.sid, "f1", "image/png", self.PNG)

    def test_no_access_is_not_found(self):
        self.svc.put_file(KIM, self.sid, "f1", "image/png", self.PNG)
        with self.assertRaises(NotFound):
            self.svc.get_file(PARK, self.sid, "f1")

    def test_file_is_reachable_only_through_linked_scene(self):
        # park 이 자기 게시물 id 로 kim 의 파일 id 를 물어도 받을 수 없다(연결된 게시물로만 읽는다)
        self.svc.put_file(KIM, self.sid, "f1", "image/png", self.PNG)
        with self.assertRaises(NotFound):
            self.svc.get_file(PARK, self.other, "f1")

    def test_same_file_in_two_scenes_is_stored_once(self):
        self.svc.put_file(KIM, self.sid, "f1", "image/png", self.PNG)
        mine2 = self.svc.create_scene(KIM, "t2", [])["id"]
        self.svc.put_file(KIM, mine2, "f1", "image/png", self.PNG)
        self.assertEqual(self.svc.get_file(KIM, mine2, "f1")[1], self.PNG)
        self.assertEqual(self.db.query("SELECT COUNT(*) AS n FROM files")[0]["n"], 1)

    def test_file_validation(self):
        for fid, mime, data in (("", "image/png", b"x"), ("f", "text/html", b"x"), ("f", "image/png", b"")):
            with self.subTest(fid=fid, mime=mime), self.assertRaises(BadRequest):
                self.svc.put_file(KIM, self.sid, fid, mime, data)


def image(eid: str, file_id: str, version: int = 1, **extra) -> dict:
    """그림 도형 하나(fileId 로 그림 파일을 가리킨다)"""
    return element(eid, version, type="image", fileId=file_id, **extra)


def live_json_bytes(elements: list) -> int:
    """서버가 세는 도형 크기: 지우지 않은 도형만, 공백 없는 UTF-8 JSON"""
    live = [e for e in elements if not e.get("isDeleted")]
    return len(json.dumps(live, ensure_ascii=False, separators=(",", ":")).encode())


class SizeLimits(DBTestCase):
    """그림 1장 4MB, 캔버스 전체(지우지 않은 도형의 JSON + 그 도형들이 가리키는 그림) 20MB"""

    PNG = b"\x89PNG\r\n\x1a\n"

    def setUp(self):
        super().setUp()
        self.sid = self.svc.create_scene(KIM, "t", [])["id"]

    def blob(self, n: int, fill: bytes = b"a") -> bytes:
        return (self.PNG + fill * n)[:n]

    def small(self, max_file: int, max_scene: int) -> Service:
        """경계를 작은 수로 시험하려고 한도만 바꾼 서비스(같은 DB)"""
        return Service(self.db, self.svc.directory, clock=self.clock, max_file_bytes=max_file, max_scene_bytes=max_scene)

    # ── 기본값 ──
    def test_defaults_are_4mb_and_20mb(self):
        self.assertEqual(MAX_FILE_BYTES, 4 * 1024 * 1024)
        self.assertEqual(MAX_SCENE_BYTES, 20 * 1024 * 1024)

    def test_file_of_exactly_4mb_is_accepted(self):
        self.svc.put_file(KIM, self.sid, "f1", "image/png", self.blob(MAX_FILE_BYTES))
        self.assertEqual(len(self.svc.get_file(KIM, self.sid, "f1")[1]), MAX_FILE_BYTES)

    def test_file_over_4mb_is_rejected(self):
        with self.assertRaises(TooLarge) as cm:
            self.svc.put_file(KIM, self.sid, "f1", "image/png", self.blob(MAX_FILE_BYTES + 1))
        self.assertEqual(cm.exception.code, "file_too_large")
        self.assertEqual(self.db.query("SELECT COUNT(*) AS n FROM files")[0]["n"], 0)  # 저장하지 않았다

    def test_scene_over_20mb_is_rejected_at_real_size(self):
        # 4MB 그림 다섯 장 = 정확히 20MB. 도형 JSON 이 더해지면 넘는다
        els = []
        for i in range(5):
            self.svc.put_file(KIM, self.sid, f"f{i}", "image/png", self.blob(MAX_FILE_BYTES, bytes([65 + i])))
            els.append(image(f"i{i}", f"f{i}"))
        with self.assertRaises(TooLarge) as cm:
            self.svc.save_scene(KIM, self.sid, 1, els)
        self.assertEqual(cm.exception.code, "scene_too_large")
        self.svc.save_scene(KIM, self.sid, 1, els[:4])  # 넉 장이면 된다

    # ── 경계(작은 한도로) ──
    def test_scene_total_boundary(self):
        els = [image("i1", "f1")]
        budget = live_json_bytes(els) + 100
        svc = self.small(1000, budget)
        svc.put_file(KIM, self.sid, "f1", "image/png", self.blob(100))
        svc.save_scene(KIM, self.sid, 1, els)  # 정확히 한도: 된다
        tight = self.small(1000, budget - 1)
        with self.assertRaises(TooLarge):
            tight.save_scene(KIM, self.sid, 2, els + [element("x")])  # 한도를 넘고 더 커진다

    def test_deleted_image_is_not_counted(self):
        svc = self.small(1000, 1500)
        svc.put_file(KIM, self.sid, "f1", "image/png", self.blob(900))
        svc.put_file(KIM, self.sid, "f2", "image/png", self.blob(900, b"b"))
        with self.assertRaises(TooLarge):
            svc.save_scene(KIM, self.sid, 1, [image("i1", "f1"), image("i2", "f2")])
        # 한 장을 지우면(툼스톤으로 남아도) 그 그림은 세지 않는다
        svc.save_scene(KIM, self.sid, 1, [image("i1", "f1"), image("i2", "f2", 2, isDeleted=True)])

    def test_same_file_twice_is_counted_once(self):
        svc = self.small(1000, 1500)
        svc.put_file(KIM, self.sid, "f1", "image/png", self.blob(900))
        svc.save_scene(KIM, self.sid, 1, [image("i1", "f1"), image("i2", "f1")])  # 복제한 그림은 파일이 하나다

    def test_put_file_checks_scene_total(self):
        svc = self.small(1000, 1500)
        svc.put_file(KIM, self.sid, "f1", "image/png", self.blob(900))
        svc.save_scene(KIM, self.sid, 1, [image("i1", "f1")])
        with self.assertRaises(TooLarge) as cm:
            svc.put_file(KIM, self.sid, "f2", "image/png", self.blob(900, b"b"))
        self.assertEqual(cm.exception.code, "scene_too_large")
        svc.put_file(KIM, self.sid, "f1", "image/png", self.blob(900))  # 이미 있는 파일을 다시 올리는 것은 두 번 세지 않는다

    def test_put_file_ignores_deleted_images(self):
        svc = self.small(1000, 1500)
        svc.put_file(KIM, self.sid, "f1", "image/png", self.blob(900))
        svc.save_scene(KIM, self.sid, 1, [image("i1", "f1", 2, isDeleted=True)])
        svc.put_file(KIM, self.sid, "f2", "image/png", self.blob(900, b"b"))

    def test_shrinking_an_oversized_scene_is_allowed(self):
        # 한도가 생기기 전에 커진 게시물도, 줄이는 저장은 받아야 한다(못 줄이면 영영 못 고친다)
        self.svc.put_file(KIM, self.sid, "f1", "image/png", self.blob(900))
        self.svc.put_file(KIM, self.sid, "f2", "image/png", self.blob(900, b"b"))
        self.svc.save_scene(KIM, self.sid, 1, [image("i1", "f1"), image("i2", "f2"), element("x")])
        svc = self.small(1000, 1500)
        svc.save_scene(KIM, self.sid, 2, [image("i1", "f1"), image("i2", "f2")])  # 아직 넘지만 줄었다
        with self.assertRaises(TooLarge):
            svc.save_scene(KIM, self.sid, 3, [image("i1", "f1"), image("i2", "f2"), element("y"), element("z")])

    def test_create_scene_checks_elements_size(self):
        svc = self.small(1000, 200)
        with self.assertRaises(TooLarge):
            svc.create_scene(KIM, "t", [element(f"e{i}") for i in range(10)])

    def test_limit_is_checked_after_permission(self):
        # 권한이 없는 사람에게는 크기보다 "없음" 이 먼저다(게시물이 있다는 것도 알리지 않는다)
        with self.assertRaises(NotFound):
            self.svc.put_file(PARK, self.sid, "f1", "image/png", self.blob(MAX_FILE_BYTES + 1))


class Directory(DBTestCase):
    def test_search_users_and_depts(self):
        hits = self.svc.search_directory(KIM, "개발")
        kinds = {(h["kind"], h["id"]) for h in hits}
        self.assertIn(("dept", "DEV1"), kinds)
        self.assertIn(("user", "lee"), kinds)
        self.assertNotIn(("user", "jung"), kinds)

    def test_short_query_returns_nothing(self):
        self.assertEqual(self.svc.search_directory(KIM, " "), [])


for _cls in (SceneBasics, Permissions, ConcurrentSave, Files, SizeLimits, Directory):
    for_each_db(_cls, globals())

if __name__ == "__main__":
    unittest.main()
