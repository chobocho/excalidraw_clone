// 공유 기능의 화면: 상태 배지, 게시물 목록 대화 상자, 공유 설정(권한) 대화 상자.
// 편집기 바깥(형제)에 그리므로 편집기의 테마 변수를 쓸 수 없다. 대신 theme 을 받아 app.css 의 .clone-modal 색을 고른다.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { api, HttpError } from "./server";
import type { AclEntry, DirectoryHit, Level, SceneSummary } from "./server";
import type { SyncStatus } from "./sharedSession";

export type UiLang = "ko-KR" | "en";

const T = {
  "ko-KR": {
    local: "로컬 그림",
    status: { synced: "동기화됨", saving: "저장 중…", offline: "오프라인 · 나중에 올립니다", readonly: "보기 전용" },
    level: { owner: "소유자", write: "쓰기", read: "읽기" },
    scenes: "공유 게시물",
    newFromCurrent: "지금 그림을 새 게시물로 올리기",
    titlePlaceholder: "제목",
    publish: "올리기",
    open: "열기",
    del: "삭제",
    confirmDelete: (t: string) => `"${t}" 게시물을 지울까요? 되돌릴 수 없습니다.`,
    empty: "볼 수 있는 게시물이 없습니다.",
    loading: "불러오는 중…",
    loadFailed: "목록을 불러오지 못했습니다. 서버 연결을 확인하세요.",
    close: "닫기",
    owner: "만든 사람",
    updated: "고친 때",
    share: "공유 설정",
    shareHelp: "부서에 준 권한은 하위 부서에도 적용됩니다. 쓰기 권한은 읽기를 포함합니다.",
    search: "부서·사람 찾기",
    dept: "부서",
    user: "사용자",
    noGrants: "아직 아무에게도 공유하지 않았습니다.",
    remove: "빼기",
    save: "저장",
    saved: "공유 설정을 저장했습니다.",
    saveFailed: "저장하지 못했습니다.",
    current: "지금 연 게시물",
  },
  en: {
    local: "Local drawing",
    status: { synced: "Synced", saving: "Saving…", offline: "Offline · will upload later", readonly: "View only" },
    level: { owner: "Owner", write: "Write", read: "Read" },
    scenes: "Shared drawings",
    newFromCurrent: "Publish the current drawing",
    titlePlaceholder: "Title",
    publish: "Publish",
    open: "Open",
    del: "Delete",
    confirmDelete: (t: string) => `Delete "${t}"? This cannot be undone.`,
    empty: "No drawings shared with you.",
    loading: "Loading…",
    loadFailed: "Could not load the list. Check the server connection.",
    close: "Close",
    owner: "Owner",
    updated: "Updated",
    share: "Sharing",
    shareHelp: "A department grant also applies to its sub-departments. Write includes read.",
    search: "Find departments or people",
    dept: "Dept",
    user: "User",
    noGrants: "Not shared with anyone yet.",
    remove: "Remove",
    save: "Save",
    saved: "Sharing saved.",
    saveFailed: "Could not save.",
    current: "Open now",
  },
} as const;

export const sharedText = (lang: UiLang) => T[lang];

// ── 공통: 모달 ──────────────────────────────────────────────────────────
const Modal = ({
  title,
  theme,
  onClose,
  children,
}: {
  title: string;
  theme: "light" | "dark";
  onClose: () => void;
  children: ReactNode;
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation(); // 편집기가 Escape 를 받아 선택을 푸는 것을 막는다
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className={`clone-modal-backdrop theme--${theme}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="clone-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="clone-modal__head">
          <h2>{title}</h2>
          <button type="button" className="clone-btn clone-btn--ghost" onClick={onClose} aria-label="close">
            ✕
          </button>
        </div>
        <div className="clone-modal__body">{children}</div>
      </div>
    </div>
  );
};

// 24시간제로 짧게: "12. 11. 14:44" / "12/11, 14:44". 오전·오후를 빼야 좁은 화면에서도 한 줄에 든다
const fmtTime = (ms: number, lang: UiLang) =>
  new Date(ms).toLocaleString(lang, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

// ── 상태 배지(오른쪽 위) ────────────────────────────────────────────────
export const SyncBadge = ({
  lang,
  title,
  status,
  onClick,
}: {
  lang: UiLang;
  title: string | null;
  status: SyncStatus | null;
  onClick: () => void;
}) => {
  const t = T[lang];
  return (
    <button
      type="button"
      className={`clone-badge clone-badge--${status ?? "local"}`}
      onClick={onClick}
      title={t.scenes}
      data-testid="sync-badge"
    >
      <span className="clone-badge__dot" />
      <span className="clone-badge__title">{title ?? t.local}</span>
      {status && <span className="clone-badge__status">{t.status[status]}</span>}
    </button>
  );
};

// ── 게시물 목록 ─────────────────────────────────────────────────────────
export const ScenesDialog = ({
  lang,
  theme,
  currentId,
  onOpen,
  onPublish,
  onDeleted,
  onClose,
}: {
  lang: UiLang;
  theme: "light" | "dark";
  currentId: string | null;
  onOpen: (id: string) => void;
  onPublish: (title: string) => Promise<void>;
  onDeleted: (id: string) => void;
  onClose: () => void;
}) => {
  const t = T[lang];
  const [list, setList] = useState<SceneSummary[] | null>(null);
  const [error, setError] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setError(false);
    api.listScenes().then(setList, () => setError(true));
  }, []);
  useEffect(load, [load]);

  const publish = async () => {
    if (!title.trim() || busy) {
      return;
    }
    setBusy(true);
    try {
      await onPublish(title.trim());
    } finally {
      setBusy(false);
    }
  };

  const remove = async (s: SceneSummary) => {
    if (!window.confirm(t.confirmDelete(s.title))) {
      return;
    }
    try {
      await api.deleteScene(s.id);
      onDeleted(s.id);
      load();
    } catch {
      setError(true);
    }
  };

  return (
    <Modal title={t.scenes} theme={theme} onClose={onClose}>
      <form
        className="clone-row"
        onSubmit={(e) => {
          e.preventDefault();
          void publish();
        }}
      >
        <input
          className="clone-input"
          placeholder={t.titlePlaceholder}
          aria-label={t.newFromCurrent}
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
        />
        <button type="submit" className="clone-btn clone-btn--primary" disabled={!title.trim() || busy}>
          {t.publish}
        </button>
      </form>
      <p className="clone-hint">{t.newFromCurrent}</p>
      {error && <p className="clone-error">{t.loadFailed}</p>}
      {!list && !error && <p className="clone-hint">{t.loading}</p>}
      {list?.length === 0 && <p className="clone-hint">{t.empty}</p>}
      {!!list?.length && (
        <table className="clone-table" data-testid="scene-list">
          <thead>
            <tr>
              <th>{t.titlePlaceholder}</th>
              <th className="clone-col-owner">{t.owner}</th>
              <th className="clone-col-time">{t.updated}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.id} className={s.id === currentId ? "is-current" : undefined}>
                <td>
                  <span className="clone-title">{s.title}</span>{" "}
                  <span className={`clone-level clone-level--${s.level}`}>{t.level[s.level]}</span>
                </td>
                <td className="clone-col-owner">{s.owner_id}</td>
                <td className="clone-col-time">{fmtTime(s.updated_at, lang)}</td>
                <td className="clone-actions">
                  {s.id === currentId ? (
                    <span className="clone-hint">{t.current}</span>
                  ) : (
                    <button type="button" className="clone-btn" onClick={() => onOpen(s.id)}>
                      {t.open}
                    </button>
                  )}
                  {s.level === "owner" && (
                    <button type="button" className="clone-btn clone-btn--danger" onClick={() => void remove(s)}>
                      {t.del}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
};

// ── 공유 설정(소유자) ───────────────────────────────────────────────────
const keyOf = (e: { kind: string; principal: string }) => `${e.kind}:${e.principal}`;

export const AclDialog = ({
  lang,
  theme,
  sceneId,
  title,
  selfId,
  onClose,
  onSaved,
}: {
  lang: UiLang;
  theme: "light" | "dark";
  sceneId: string;
  title: string;
  /** 소유자(지금 사용자) id. 자기 자신은 이미 소유자라 찾기 결과에서 뺀다(서버도 무시한다) */
  selfId: string;
  onClose: () => void;
  onSaved: () => void;
}) => {
  const t = T[lang];
  const [entries, setEntries] = useState<AclEntry[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({}); // "kind:id" → 보여 줄 이름(찾기 결과에서 안다)
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<DirectoryHit[]>([]);
  const [error, setError] = useState("");
  const seq = useRef(0);

  useEffect(() => {
    api.getAcl(sceneId).then(setEntries, () => setError(t.loadFailed));
  }, [sceneId, t]);

  // 찾기: 입력이 멈추고 250ms 뒤에 묻는다(debounce). 늦게 온 옛 응답은 seq 로 버린다
  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setHits([]);
      return;
    }
    const my = ++seq.current;
    const timer = window.setTimeout(() => {
      api.searchDirectory(query).then(
        (r) => my === seq.current && setHits(r.filter((h) => !(h.kind === "user" && h.id === selfId))),
        () => my === seq.current && setHits([]),
      );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [q, selfId]);

  const have = useMemo(() => new Set((entries ?? []).map(keyOf)), [entries]);

  const add = (h: DirectoryHit) => {
    const e: AclEntry = { kind: h.kind, principal: h.id, perm: "read" };
    setNames((n) => ({ ...n, [keyOf(e)]: h.kind === "user" ? `${h.name} (${h.dept_name})` : h.name }));
    setEntries((list) => (list && !have.has(keyOf(e)) ? [...list, e] : list));
    setQ("");
  };

  const save = async () => {
    try {
      await api.setAcl(sceneId, entries ?? []);
      onSaved();
    } catch (e) {
      setError(e instanceof HttpError ? `${t.saveFailed} (${e.status})` : t.saveFailed);
    }
  };

  return (
    <Modal title={`${t.share} · ${title}`} theme={theme} onClose={onClose}>
      <p className="clone-hint">{t.shareHelp}</p>
      <input
        className="clone-input"
        placeholder={t.search}
        aria-label={t.search}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        data-testid="acl-search"
      />
      {hits.length > 0 && (
        <ul className="clone-hits" data-testid="acl-hits">
          {hits.map((h) => (
            <li key={keyOf({ kind: h.kind, principal: h.id })}>
              <button type="button" disabled={have.has(`${h.kind}:${h.id}`)} onClick={() => add(h)}>
                <span className="clone-tag">{h.kind === "dept" ? t.dept : t.user}</span>
                {h.name} <span className="clone-hint">{h.kind === "user" ? `${h.id} · ${h.dept_name}` : h.id}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {entries?.length === 0 && <p className="clone-hint">{t.noGrants}</p>}
      {!!entries?.length && (
        <table className="clone-table" data-testid="acl-list">
          <tbody>
            {entries.map((e, i) => (
              <tr key={keyOf(e)}>
                <td>
                  <span className="clone-tag">{e.kind === "dept" ? t.dept : t.user}</span>
                  {names[keyOf(e)] ?? e.principal}
                </td>
                <td>
                  <select
                    className="clone-input"
                    value={e.perm}
                    aria-label={e.principal}
                    onChange={(ev) =>
                      setEntries((list) =>
                        list!.map((x, j) => (j === i ? { ...x, perm: ev.target.value as AclEntry["perm"] } : x)),
                      )
                    }
                  >
                    <option value="read">{t.level.read}</option>
                    <option value="write">{t.level.write}</option>
                  </select>
                </td>
                <td className="clone-actions">
                  <button
                    type="button"
                    className="clone-btn clone-btn--ghost"
                    onClick={() => setEntries((list) => list!.filter((_, j) => j !== i))}
                  >
                    {t.remove}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {error && <p className="clone-error">{error}</p>}
      <div className="clone-row clone-row--end">
        <button type="button" className="clone-btn" onClick={onClose}>
          {t.close}
        </button>
        <button type="button" className="clone-btn clone-btn--primary" disabled={!entries} onClick={() => void save()}>
          {t.save}
        </button>
      </div>
    </Modal>
  );
};

export type { Level };
