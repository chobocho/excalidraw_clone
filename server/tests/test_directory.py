"""조직도: 부서 계층(위로 거슬러 올라가기)과 찾기."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from excalidraw_server.directory import NullDirectory, StaticDirectory, load_directory
from support import ORG


class StaticDirectoryTest(unittest.TestCase):
    def setUp(self):
        self.d = StaticDirectory(ORG)

    def test_ancestors_from_self_to_root(self):
        self.assertEqual(self.d.ancestors("DEV1"), ("DEV1", "DEV", "HQ"))
        self.assertEqual(self.d.ancestors("HQ"), ("HQ",))

    def test_unknown_dept_is_just_itself(self):
        # 조직도에 없는 부서(막 생긴 부서 등)도 자기 부서 권한은 받는다
        self.assertEqual(self.d.ancestors("NEW"), ("NEW",))

    def test_cycle_does_not_hang(self):
        d = StaticDirectory({"depts": [{"code": "A", "parent": "B"}, {"code": "B", "parent": "A"}]})
        self.assertEqual(d.ancestors("A"), ("A", "B"))

    def test_search_matches_name_and_code(self):
        self.assertEqual([h["id"] for h in self.d.search("영업")], ["SALES", "jung"])
        self.assertEqual([h["id"] for h in self.d.search("dev2")], ["DEV2"])  # 대소문자 무시

    def test_search_limit(self):
        self.assertEqual(len(self.d.search("개발", limit=2)), 2)

    def test_user_hit_carries_dept(self):
        hit = next(h for h in self.d.search("이개발") if h["kind"] == "user")
        self.assertEqual(hit, {"kind": "user", "id": "lee", "name": "이개발", "dept": "DEV1", "dept_name": "개발1팀"})


class LoadDirectoryTest(unittest.TestCase):
    def test_none(self):
        d = load_directory("none")
        self.assertIsInstance(d, NullDirectory)
        self.assertEqual(d.ancestors("X"), ("X",))
        self.assertEqual(d.search("x"), [])

    def test_static_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "org.json"
            p.write_text(json.dumps(ORG, ensure_ascii=False), encoding="utf-8")
            self.assertEqual(load_directory(f"static:{p}").ancestors("DEV2"), ("DEV2", "DEV", "HQ"))

    def test_unknown_spec(self):
        with self.assertRaises(ValueError):
            load_directory("ldap:whatever")


if __name__ == "__main__":
    unittest.main()
