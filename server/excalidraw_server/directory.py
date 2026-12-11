"""조직도: 부서 계층과 사용자·부서 찾기.

권한 판단에 쓰는 것은 ancestors() 하나다. "개발본부" 에 준 권한이 "개발1팀" 사람에게 가려면,
개발1팀 사람의 (자기 부서, 상위 부서, 그 위 …) 목록에 개발본부가 들어 있으면 된다.
  ancestors("DEV1") == ("DEV1", "DEV", "HQ")
권한 검사 SQL 은 이 목록을 IN (...) 으로 받는다. 그래서 계층 깊이가 d 면 비교가 d 개 늘 뿐,
게시물 수와는 상관없다(인덱스 scene_acl_principal 을 탄다).

구현
  - NullDirectory   : 조직도 없음. 계층 없이 자기 부서만, 찾기는 빈 결과
  - StaticDirectory : JSON 파일(또는 dict). 시험·소규모 운영용
  - SiteDirectory   : 사내 조직도 API. ★ 포팅할 때 채운다 ★

포팅할 때 지킬 것
  - ancestors() 는 요청마다 불린다. 원격 API 라면 결과를 캐시하라(부서 이동이 드물어 수 분 TTL 이면 충분)
  - 조직도에 없는 부서를 받아도 예외 대신 (그 부서,) 를 돌려라: 조직도 동기화가 늦어도 자기 부서 권한은 받게
"""
from __future__ import annotations

import json
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any


class Directory(ABC):
    @abstractmethod
    def ancestors(self, dept: str) -> tuple[str, ...]:
        """자기 부서부터 맨 위까지의 부서 코드. 언제나 dept 자신이 맨 앞에 있다"""

    @abstractmethod
    def search(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        """이름·코드에 query 가 든 부서와 사용자. 부서가 먼저 온다.
        부서: {"kind": "dept", "id", "name"}
        사용자: {"kind": "user", "id", "name", "dept", "dept_name"}"""


class NullDirectory(Directory):
    def ancestors(self, dept):
        return (dept,)

    def search(self, query, limit=20):
        return []


class StaticDirectory(Directory):
    """{"depts": [{"code", "name", "parent"}], "users": [{"id", "name", "dept"}]}"""

    def __init__(self, data: dict[str, Any]):
        self.depts = {d["code"]: d for d in data.get("depts", [])}
        self.users = list(data.get("users", []))
        self._cache: dict[str, tuple[str, ...]] = {}

    def ancestors(self, dept):
        hit = self._cache.get(dept)
        if hit is None:
            chain = [dept]
            seen = {dept}
            parent = (self.depts.get(dept) or {}).get("parent")
            while parent and parent not in seen:  # 잘못된 자료에 고리가 있어도 멈춘다
                chain.append(parent)
                seen.add(parent)
                parent = (self.depts.get(parent) or {}).get("parent")
            hit = self._cache[dept] = tuple(chain)
        return hit

    def search(self, query, limit=20):
        q = query.strip().casefold()
        if not q:
            return []
        out: list[dict[str, Any]] = []
        for d in self.depts.values():
            if q in d["code"].casefold() or q in d.get("name", "").casefold():
                out.append({"kind": "dept", "id": d["code"], "name": d.get("name", d["code"])})
        for u in self.users:
            if q in u["id"].casefold() or q in u.get("name", "").casefold():
                dept = self.depts.get(u.get("dept", ""), {})
                out.append(
                    {
                        "kind": "user",
                        "id": u["id"],
                        "name": u.get("name", u["id"]),
                        "dept": u.get("dept", ""),
                        "dept_name": dept.get("name", u.get("dept", "")),
                    }
                )
        return out[:limit]


class SiteDirectory(Directory):
    """사내 조직도 API 연결. ★ 포팅할 때 채운다 ★

    예시(가정): GET {base}/depts/{code} → {"code", "name", "parent"},  GET {base}/search?q= → [...]
    urllib.request 로 부르고, ancestors 결과는 functools.lru_cache 대신 TTL 캐시(시각과 함께 dict)에 둔다.
    """

    def __init__(self, base_url: str):
        self.base_url = base_url

    def ancestors(self, dept):
        raise NotImplementedError("사내 조직도 API 연결은 포팅할 때 구현합니다(SiteDirectory.ancestors)")

    def search(self, query, limit=20):
        raise NotImplementedError("사내 조직도 API 연결은 포팅할 때 구현합니다(SiteDirectory.search)")


def load_directory(spec: str) -> Directory:
    """설정 문자열로 조직도를 만든다: "none" | "static:/경로/org.json" | "site:https://조직도-API" """
    if spec in ("", "none"):
        return NullDirectory()
    kind, _, arg = spec.partition(":")
    if kind == "static":
        return StaticDirectory(json.loads(Path(arg).read_text(encoding="utf-8")))
    if kind == "site":
        return SiteDirectory(arg)
    raise ValueError(f"모르는 조직도 설정입니다: {spec}")
