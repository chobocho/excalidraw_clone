// 브라우저 안 저장소. 서버가 없으므로 그림은 이 컴퓨터의 브라우저에만 남는다.
//
//   장면(도형 + 화면 상태) → localStorage  : 동기 API 라서 탭을 닫는 순간(pagehide)에도 확실히 쓴다
//   그림 파일, 라이브러리    → IndexedDB     : data URL 이 커서 localStorage 한도(약 5 MB)를 넘기 쉽다
//
// file:// 로 열면 출처(origin)가 브라우저마다 다르게 정해진다(Chrome 은 파일마다, Firefox 는 폴더 단위 등).
// 그래서 index.html 을 다른 곳으로 옮기면 저장한 그림이 보이지 않을 수 있다.
// 오래 둘 그림은 메뉴의 "저장"으로 .excalidraw 파일로 내려받는 것이 안전하다.
//
// 저장소가 막힌 환경(사생활 보호 모드 등)에서도 편집은 돼야 하므로 모든 접근을 try/catch 로 감싸고,
// 쓰기는 성공 여부(boolean)를 돌려준다. 실패를 성공으로 착각하면 다시 쓰지 않아 데이터를 잃는다.

const PREFIX = "excalidraw-clone:";
const DB_NAME = "excalidraw-clone";
// settings: 동기화 사용 여부 같은 이 브라우저의 설정(버전 2 에서 추가. 열 때 없으면 만든다)
const STORES = ["files", "library", "settings"] as const;
const DB_VERSION = 2;
type StoreName = typeof STORES[number];

export const local = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(PREFIX + key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): boolean {
    try {
      localStorage.setItem(PREFIX + key, value);
      return true;
    } catch {
      return false; // 한도 초과 또는 접근 금지
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(PREFIX + key);
    } catch {
      // 접근 금지: 지울 것도 없다
    }
  },
};

// ── 탭 사이 동기화 표식 ───────────────────────────────────────────────────
// 같은 index.html 을 탭 두 개로 열면 두 탭이 같은 저장소를 쓴다. 표식이 없으면
// 오래된 탭이 나중에 저장하면서 다른 탭의 그림을 통째로 덮어쓴다.
// 그래서 저장할 때마다 "누가 몇 번째로 썼는지"를 짧은 문자열로 남기고(장면 JSON 을 읽지 않고도 비교할 수 있게),
// 탭이 다시 앞에 올 때 이 값이 자기가 마지막으로 본 값과 다르면 저장소에서 다시 읽는다.
const TAB_ID = Math.random().toString(36).slice(2, 10);
let writeCount = 0;
/** 이 탭이 마지막으로 쓰거나 읽은 표식 */
let seenStamp = local.get("stamp");

export const stamp = {
  /** 이 탭이 방금 저장했음을 남긴다 */
  bump() {
    const next = `${TAB_ID}:${++writeCount}`;
    if (local.set("stamp", next)) {
      seenStamp = next;
    }
  },
  /** 다른 탭이 이 탭이 본 뒤에 저장했는가 */
  changedElsewhere: () => {
    const now = local.get("stamp");
    return now !== null && now !== seenStamp;
  },
  /** 저장소에서 다시 읽었으므로 지금 표식을 본 것으로 한다 */
  markSeen() {
    seenStamp = local.get("stamp");
  },
};

// ── IndexedDB ───────────────────────────────────────────────────────────
// 연결은 한 번만 열어 재사용한다. 실패하면 null 로 굳혀 매번 다시 시도하지 않는다.
let dbPromise: Promise<IDBDatabase | null> | null = null;
const openDB = () =>
  (dbPromise ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        for (const name of STORES) {
          if (!req.result.objectStoreNames.contains(name)) {
            req.result.createObjectStore(name);
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  }));

type TxResult<T> = { ok: boolean; value?: T };

/**
 * 트랜잭션 하나를 열어 fn 을 돌린다. 커밋까지 끝나야 ok 가 true 다.
 * (요청의 onsuccess 가 아니라 트랜잭션의 oncomplete 를 기다린다: 그때가 디스크에 반영된 때다)
 */
const tx = async <T>(
  store: StoreName,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T> | void,
): Promise<TxResult<T>> => {
  const db = await openDB();
  if (!db) {
    return { ok: false };
  }
  return new Promise<TxResult<T>>((resolve) => {
    try {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve({ ok: true, value: req ? req.result : undefined });
      t.onerror = t.onabort = () => resolve({ ok: false }); // 한도 초과(QuotaExceededError)도 여기로 온다
    } catch {
      resolve({ ok: false });
    }
  });
};

export const idb = {
  /** 값. 없거나 읽지 못하면 undefined */
  get: async <T>(store: StoreName, key: string) =>
    (await tx<T>(store, "readonly", (s) => s.get(key))).value,
  /** 지운다 */
  del: async (store: StoreName, key: string) =>
    (await tx(store, "readwrite", (s) => void s.delete(key))).ok,
  /** 저장소의 모든 값. 키 순서로 온다 */
  values: async <T>(store: StoreName) =>
    (await tx<T[]>(store, "readonly", (s) => s.getAll())).value,
  /** 저장소의 모든 키. 읽지 못하면 null(빈 목록과 구별해야 "다 지워졌다"로 오해하지 않는다) */
  keys: async (store: StoreName) =>
    (await tx<IDBValidKey[]>(store, "readonly", (s) => s.getAllKeys())).value ?? null,
  set: async (store: StoreName, key: string, value: unknown) =>
    (await tx(store, "readwrite", (s) => void s.put(value, key))).ok,
  /**
   * 여러 건을 트랜잭션 하나로 넣고 지운다. 건마다 트랜잭션을 열면 디스크 동기화가 그만큼 는다.
   * 하나라도 실패하면 트랜잭션 전체가 되돌려지고 false 다(일부만 반영되는 일이 없다).
   */
  batch: async (
    store: StoreName,
    puts: ReadonlyArray<readonly [string, unknown]>,
    deletes: ReadonlyArray<string>,
  ) =>
    (
      await tx(store, "readwrite", (s) => {
        for (const [key, value] of puts) {
          s.put(value, key);
        }
        for (const key of deletes) {
          s.delete(key);
        }
      })
    ).ok,
};
