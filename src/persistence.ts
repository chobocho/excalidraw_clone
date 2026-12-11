// 장면·그림 파일·라이브러리를 브라우저 저장소에 쓰고 읽는 규칙.
// 저장소 자체(localStorage·IndexedDB 래퍼)는 storage.ts, 화면과의 연결(언제 부를지)은 main.tsx 에 있다.
//
// 지키는 것 세 가지:
//   1. 쓰기에 실패하면 "저장됨"으로 기록하지 않는다 → 다음 기회에 다시 쓴다
//   2. 바뀐 것이 없으면 쓰지 않는다 → 마우스를 움직일 때마다 장면 전체를 직렬화하지 않는다
//   3. 어디서 쓰이는지 모르는 그림 파일은 지우지 않는다 → 라이브러리를 아직 모르면 지우기를 미룬다
//   4. 안 쓰이게 된 그림 파일도 바로 지우지 않는다 → FILE_GRACE_MS 동안 아무 탭도 쓰지 않았을 때만 지운다
//      (원본 excalidraw-app 의 LocalFileManager.clearObsoleteFiles 와 같은 생각: 판단이 틀려도 데이터가 바로 사라지지 않는 안전망)
import {
  getNonDeletedElements,
  hashElementsVersion,
} from "@excalidraw/excalidraw";
import { clearAppStateForLocalStorage } from "@excalidraw/excalidraw/appState";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  LibraryItems,
} from "@excalidraw/excalidraw/types";

import { idb, local, stamp } from "./storage";
import { isStickerFileId } from "./stickers";

export type StoredScene = {
  elements: ExcalidrawElement[];
  appState?: Partial<AppState>;
};

// ── 읽기 ────────────────────────────────────────────────────────────────

/** localStorage 의 장면. 없거나 깨졌으면 빈 장면 */
export const readScene = (): StoredScene => {
  try {
    const scene = JSON.parse(local.get("scene") ?? "{}");
    return { elements: Array.isArray(scene.elements) ? scene.elements : [], appState: scene.appState };
  } catch {
    return { elements: [] }; // 깨진 JSON 은 버리고 빈 캔버스로 시작한다
  }
};

/** IndexedDB 의 그림 파일 전부 */
export const readFiles = async (): Promise<BinaryFileData[]> =>
  (await idb.values<BinaryFileData>("files")) ?? [];

/** IndexedDB 의 라이브러리. 한 번도 저장한 적이 없으면 undefined(빈 배열과 다르다: 사용자가 다 지운 것) */
export const readLibrary = () => idb.get<LibraryItems>("library", "items");

// ── 장면 쓰기 ───────────────────────────────────────────────────────────

/**
 * 장면을 localStorage 에 쓴다. 지난번에 쓴 것과 같으면 건너뛴다.
 *
 * "같은가" 는 직렬화하지 않고 판단한다:
 *   - 도형: hashElementsVersion — 도형마다 바뀔 때마다 새로 뽑히는 versionNonce 를 djb2 로 섞은 32비트 값. O(n) 정수 연산
 *   - 화면 상태: clearAppStateForLocalStorage 가 남기는 필드는 수십 개라 JSON 문자열로 견줘도 싸다
 * 도형이 수천 개면 JSON.stringify 가 수 ms~수십 ms 걸리므로, 바뀌지 않은 경우를 걸러 내는 이득이 크다.
 */
export const createSceneWriter = () => {
  let lastHash = -1;
  let lastAppState = "";

  return {
    /** 저장소에서 읽어 편집기에 넣은 장면을 "이미 쓴 것" 으로 표시한다(그대로 다시 쓰지 않게) */
    markSaved(elements: readonly ExcalidrawElement[]) {
      lastHash = hashElementsVersion(getNonDeletedElements(elements));
    },

    /** 마지막으로 쓰거나 읽은 뒤 이 탭에서 도형이 바뀌었는가(화면 상태 변화는 치지 않는다) */
    isDirty(elements: readonly ExcalidrawElement[]) {
      return hashElementsVersion(getNonDeletedElements(elements)) !== lastHash;
    },

    /** @returns "skipped"(바뀐 것 없음) | "saved" | "failed"(한도 초과 등) */
    write(
      elements: readonly ExcalidrawElement[],
      appState: AppState,
    ): "skipped" | "saved" | "failed" {
      const live = getNonDeletedElements(elements);
      const hash = hashElementsVersion(live);
      const app = JSON.stringify(clearAppStateForLocalStorage(appState));
      if (hash === lastHash && app === lastAppState) {
        return "skipped";
      }
      // 화면 상태 JSON 은 이미 만들었으므로 다시 직렬화하지 않고 이어 붙인다
      const ok = local.set("scene", `{"elements":${JSON.stringify(live)},"appState":${app}}`);
      if (!ok) {
        return "failed";
      }
      // 다른 탭이 알아야 하는 것은 도형이다. 스크롤·확대만 바뀌었으면 표식을 올리지 않는다
      // (올리면 다른 탭이 앞에 올 때마다 같은 도형을 다시 읽는다)
      if (hash !== lastHash) {
        stamp.bump();
      }
      lastHash = hash;
      lastAppState = app;
      return "saved";
    },
  };
};

// ── 그림 파일 쓰기 ──────────────────────────────────────────────────────

/** 안 쓰이는 그림 파일을 지우기 전에 기다리는 시간. 원본 앱과 같은 하루 */
export const FILE_GRACE_MS = 24 * 3600 * 1000;
/** 마지막으로 쓰인 시각을 이 간격보다 자주 갱신하지 않는다(매 저장마다 localStorage 를 쓰지 않게) */
const SEEN_REFRESH_MS = 3600 * 1000;

/**
 * 그림 파일별 "마지막으로 쓰인 시각" 표(id → ms). localStorage 에 둔다.
 *   - 원본은 파일 레코드 안의 lastRetrieved 를 고쳐 쓰지만, 그러면 큰 data URL 을 통째로 다시 써야 한다.
 *     여기서는 id 와 숫자만 담은 작은 표를 따로 두어 갱신 비용을 O(파일 수 × 수십 바이트)로 줄인다.
 *   - localStorage 라서 탭 사이에 바로 공유된다: 한 탭이 쓰는 파일을 다른 탭이 지우지 않는다.
 * 읽지 못하거나 깨졌으면 빈 표: 그러면 모든 파일이 "방금 본 것" 이 되어 지우기가 하루 미뤄질 뿐이다(안전한 쪽).
 */
const readSeen = (): Record<string, number> => {
  try {
    const v = JSON.parse(local.get("file-seen") ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

/**
 * 쓰이는 그림 파일만 IndexedDB 에 남긴다(없는 것은 넣고, 안 쓰는 것은 지운다).
 * IndexedDB 에 있는 id 는 메모리 집합으로 기억해, 매번 큰 data URL 을 다시 쓰지 않는다.
 *
 * "쓰인다" = 캔버스의 그림 도형 ∪ 라이브러리 항목 안의 그림 도형.
 * 안 쓰이는 파일은 FILE_GRACE_MS 가 지나야 지운다(그 사이 되돌리기·다른 탭에서 다시 쓰일 수 있다).
 * 라이브러리를 모르는 동안(setLibrary 전)은 지우지 않는다: 라이브러리에만 있는 그림을 지울 수 있다.
 */
export const createFileSync = () => {
  let stored: Set<string> | null = null; // IndexedDB 에 있는 파일 id. 필요할 때 한 번 읽는다
  let library: LibraryItems | null = null;
  let running: Promise<boolean> = Promise.resolve(true); // 앞선 동기화가 끝난 뒤 다음을 돌린다(직렬화)

  const collect = (into: Set<string>, list: readonly ExcalidrawElement[]) => {
    for (const el of list) {
      // 스티커 그림은 빌드에 들어 있어 시작할 때마다 넣으므로 저장하지 않는다
      if (el.type === "image" && el.fileId && !isStickerFileId(el.fileId)) {
        into.add(el.fileId);
      }
    }
  };

  return {
    setLibrary(items: LibraryItems) {
      library = items;
    },

    /** 다른 탭이 저장소를 바꿨을 때: 기억해 둔 id 목록을 버리고 다음에 다시 읽는다 */
    reset() {
      stored = null;
    },

    /** @returns 쓰기에 성공했거나 쓸 것이 없었으면 true */
    sync(elements: readonly ExcalidrawElement[], files: BinaryFiles): Promise<boolean> {
      running = running.then(async () => {
        if (!stored) {
          const keys = await idb.keys("files");
          if (!keys) {
            return false; // 읽지 못했다. 무엇이 있는지 모르면 아무것도 하지 않는다
          }
          stored = new Set(keys.map(String));
        }
        const used = new Set<string>();
        collect(used, elements);
        library?.forEach((item) => collect(used, item.elements));

        const puts: [string, BinaryFileData][] = [];
        for (const id of used) {
          // 그림을 막 넣은 직후에는 파일이 아직 files 에 없을 수 있다. 다음 변경 때 들어온다
          if (!stored.has(id) && files[id]) {
            puts.push([id, files[id]]);
          }
        }
        // 지울 후보: 캔버스에도 라이브러리에도 없고, 마지막으로 쓰인 지 FILE_GRACE_MS 가 지난 것.
        // 표에 없는 파일(이 기능 이전에 저장된 것, 표를 못 읽은 경우)은 지금부터 시간을 잰다.
        const now = Date.now();
        const seen = readSeen();
        let seenChanged = false;
        const touch = (id: string) => {
          seen[id] = now;
          seenChanged = true;
        };
        for (const id of used) {
          if (!(now - (seen[id] ?? 0) < SEEN_REFRESH_MS)) {
            touch(id); // 쓰이는 중: 시계를 다시 맞춘다
          }
        }
        const deletes: string[] = [];
        if (library) {
          for (const id of stored) {
            if (used.has(id)) {
              continue;
            }
            if (seen[id] === undefined) {
              touch(id);
            } else if (now - seen[id] > FILE_GRACE_MS) {
              deletes.push(id);
            }
          }
        }
        // 표에 남은 id 중 저장소에도 없고 쓰이지도 않는 것은 정리한다(표가 끝없이 자라지 않게)
        for (const id of Object.keys(seen)) {
          if (!stored.has(id) && !used.has(id)) {
            delete seen[id];
            seenChanged = true;
          }
        }
        if (seenChanged) {
          local.set("file-seen", JSON.stringify(seen)); // 실패해도 괜찮다: 다음에 다시 잰다(지우기만 늦어진다)
        }
        if (!puts.length && !deletes.length) {
          return true;
        }
        // 트랜잭션 하나라 성공이면 전부, 실패면 하나도 반영되지 않는다.
        // 실패하면 stored 를 그대로 두어 다음 동기화가 같은 일을 다시 시도하게 한다
        const ok = await idb.batch("files", puts, deletes);
        if (ok) {
          puts.forEach(([id]) => stored!.add(id));
          deletes.forEach((id) => stored!.delete(id));
          if (deletes.length) {
            const after = readSeen();
            deletes.forEach((id) => delete after[id]);
            local.set("file-seen", JSON.stringify(after));
          }
          stamp.bump(); // 다른 탭이 새 그림 파일을 읽어 가게 한다
        }
        return ok;
      });
      return running;
    },
  };
};

// ── 라이브러리 쓰기 ─────────────────────────────────────────────────────

export const writeLibrary = async (items: LibraryItems) => {
  const ok = await idb.set("library", "items", items);
  if (ok) {
    stamp.bump();
  }
  return ok;
};
