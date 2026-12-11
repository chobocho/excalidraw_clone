// 브라우저 안 저장소. 서버가 없으므로 그림은 이 컴퓨터의 브라우저에만 남는다.
//
//   장면(도형 + 화면 상태) → localStorage  : 동기 API 라서 탭을 닫는 순간(pagehide)에도 확실히 쓴다
//   그림 파일, 라이브러리    → IndexedDB     : data URL 이 커서 localStorage 한도(약 5 MB)를 넘기 쉽다
//
// file:// 로 열면 출처(origin)가 브라우저마다 다르게 정해진다(Chrome 은 파일마다, Firefox 는 폴더 단위 등).
// 그래서 index.html 을 다른 곳으로 옮기면 저장한 그림이 보이지 않을 수 있다.
// 오래 둘 그림은 메뉴의 "저장"으로 .excalidraw 파일로 내려받는 것이 안전하다.
//
// 저장소가 막힌 환경(사생활 보호 모드 등)에서도 편집은 돼야 하므로 모든 접근을 try/catch 로 감싼다.

const PREFIX = "excalidraw-clone:";
const DB_NAME = "excalidraw-clone";
const STORES = ["files", "library"] as const;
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
};

// 연결은 한 번만 열어 재사용한다. 실패하면 null 로 굳혀 매번 다시 시도하지 않는다.
let dbPromise: Promise<IDBDatabase | null> | null = null;
const openDB = () =>
  (dbPromise ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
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

/** 트랜잭션 하나를 열어 fn 을 돌리고, 커밋이 끝나면 fn 의 결과를 돌려준다. */
const tx = async <T>(
  store: StoreName,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> => {
  const db = await openDB();
  if (!db) {
    return undefined;
  }
  return new Promise<T | undefined>((resolve) => {
    try {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = t.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
};

export const idb = {
  get: <T>(store: StoreName, key: string) =>
    tx<T>(store, "readonly", (s) => s.get(key)),
  /** 저장소의 모든 값. 키 순서로 온다. */
  values: <T>(store: StoreName) =>
    tx<T[]>(store, "readonly", (s) => s.getAll()),
  keys: (store: StoreName) =>
    tx<IDBValidKey[]>(store, "readonly", (s) => s.getAllKeys()),
  set: (store: StoreName, key: string, value: unknown) =>
    tx(store, "readwrite", (s) => void s.put(value, key)),
  /** 여러 건을 트랜잭션 하나로 넣고 지운다(건마다 트랜잭션을 열면 디스크 동기화가 그만큼 는다). */
  batch: (
    store: StoreName,
    puts: ReadonlyArray<readonly [string, unknown]>,
    deletes: ReadonlyArray<string>,
  ) =>
    tx(store, "readwrite", (s) => {
      for (const [key, value] of puts) {
        s.put(value, key);
      }
      for (const key of deletes) {
        s.delete(key);
      }
    }),
};
