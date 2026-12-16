// 공유 게시물 하나를 서버와 맞추는 세션.
//
// 흐름(타이머 하나로 돈다)
//   tick ─┬─ 이 탭에 안 올린 변경이 있고 쓰기 권한이 있으면 → push: 그림 파일 → 장면 저장(PUT, 기준 리비전 포함)
//         │      409(그사이 남이 저장) → 서버 내용과 reconcileElements 로 합쳐 화면에 넣고 다시 올린다
//         └─ 없으면 → poll: GET + If-None-Match "r{리비전}" → 304 면 끝, 200 이면 합쳐서 화면에 넣는다
//   다음 tick: 보통 2초 뒤. 서버에 닿지 못하면 2→4→8→…→30초로 늘린다(오프라인 동안 요청을 줄인다).
//   그리는 중에는 kick(800ms)로 당겨 빨리 올린다.
//
// "안 올린 변경" 판단: 서버에 있다고 아는 도형 목록의 해시(pushedHash)와 지금 도형 목록의 해시를 비교한다.
//   hashElementsVersion = 도형마다 바뀔 때마다 새로 뽑히는 versionNonce 를 djb2 로 섞은 32비트 값. O(n) 정수 연산.
//
// 합치기(reconcileElements): 같은 id 면 version 이 높은 쪽, 같으면 versionNonce 가 작은 쪽. 한쪽에만 있는 도형은 살린다.
//   지운 도형도 isDeleted=true 인 채 version 이 올라가 있으므로 "지움" 도 이긴 쪽으로 전해진다(툼스톤).
//   그래서 공유 게시물은 지운 도형까지 통째로 올린다(getSceneElementsIncludingDeleted).
//
// 그림 파일(도형과 따로 올리고 받는다)
//   올리기: 장면보다 먼저 올린다(남이 빈 그림 틀을 보지 않게). 그러나 한 파일이 거절돼도(크기 한도 413, 사내 프록시의
//     본문 제한, 서버 오류) 장면 저장은 막지 않는다. 그 파일만 나중에 다시 올린다(2→4→…→30초).
//     도형이 안 바뀌어도 다시 올린다: 파일이 늦게 들어왔거나 거절됐던 그림이 영영 안 올라가는 일이 없게.
//   받기: 실패하면 같은 간격으로 다시 받는다. 남이 장면을 다시 고칠 때까지 기다리지 않는다.
//
// 오프라인: 바뀐 도형은 사용자별 캐시(localStorage "shared:{사용자}:{게시물}")에 남긴다.
//   다시 열거나 연결이 돌아오면 서버 내용과 합쳐 올린다. 게시물을 서버 없이 처음 여는 것은 캐시가 있을 때만 된다.
import {
  CaptureUpdateAction,
  hashElementsVersion,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type { BinaryFileData, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { api, dataURLToBlob, HttpError, OfflineError } from "./server";
import type { Level, Me, SceneDoc } from "./server";
import { isStickerFileId } from "./stickers";
import { local } from "./storage";

export type SyncStatus = "synced" | "saving" | "offline" | "readonly";

const POLL_MS = 2000;
const PUSH_DELAY_MS = 800; // 그리는 동안 이만큼 모아서 올린다
const MAX_BACKOFF_MS = 30000;
const CACHE_DELAY_MS = 400;

// unsent: 못 올린 그림 파일 id. 다시 열었을 때 "서버 장면에 있으니 서버에 있다" 로 착각하지 않고 다시 올린다
type Cache = { title: string; level: Level; revision: number; elements: unknown[]; pending: boolean; unsent?: string[] };

type Callbacks = {
  /** 상태가 바뀌었다(배지 표시용) */
  onStatus: (s: SyncStatus) => void;
  /** 권한이 바뀌었다(읽기 ↔ 쓰기. 보기 전용 모드를 켜고 끈다) */
  onLevel: (l: Level) => void;
  /** 게시물이 지워졌거나 권한이 회수됐다. 세션은 이미 멈췄다 */
  onLost: () => void;
  /** 서버에서 받은 도형을 화면에 넣기 직전(이미 있던 그림이므로 크기 한도 검사에서 새 그림으로 치지 않게) */
  onRemoteElements: (elements: readonly ExcalidrawElement[]) => void;
  /** 사용자에게 알릴 문제(한 번씩만 부른다) */
  onProblem: (p: SyncProblem) => void;
};

/**
 * file-too-large : 서버가 그림 한 장의 한도(4MB)를 넘는다고 거절했다
 * scene-too-large: 서버가 캔버스 전체 한도(20MB)를 넘는다고 거절했다(그림 올리기 또는 장면 저장)
 * file-failed    : 그 밖의 까닭으로 그림을 못 올렸다(프록시의 본문 제한 등). 나중에 다시 해 본다
 */
export type SyncProblem = "file-too-large" | "scene-too-large" | "file-failed";

/** 다시 해 볼 시각과 그때까지의 간격(실패할 때마다 두 배, 최대 MAX_BACKOFF_MS) */
type Retry = { at: number; delay: number };

const nextRetry = (prev: Retry | undefined): Retry => {
  const delay = prev ? Math.min(MAX_BACKOFF_MS, prev.delay * 2) : POLL_MS;
  return { at: Date.now() + delay, delay };
};

const restore = (els: readonly unknown[]) => restoreElements(els as ExcalidrawElement[], null);

export class SharedSession {
  private revision = 0;
  private pushedHash = -1; // 서버에 있다고 아는 도형 목록의 해시
  private uploaded = new Set<string>(); // 이 게시물에 올라가 있다고 아는 파일 id
  private requested = new Set<string>(); // 받으러 간 파일 id(같은 파일을 여러 번 받지 않게)
  private uploadRetry = new Map<string, Retry>(); // 못 올린 파일 id → 다시 올릴 때
  private fetchRetry = new Map<string, Retry>(); // 못 받은 파일 id → 다시 받을 때
  private told = new Set<string>(); // 이미 알린 문제(파일 id 또는 장면 해시별로 한 번)
  private timer = 0;
  private nextAt = 0;
  private backoff = 0;
  private busy = false;
  private closed = false;
  private cacheTimer = 0;
  status: SyncStatus = "synced";

  private constructor(
    private editor: ExcalidrawImperativeAPI,
    readonly id: string,
    public title: string,
    public level: Level,
    private me: Me,
    private cb: Callbacks,
  ) {}

  private get cacheKey() {
    return `shared:${this.me.id}:${this.id}`;
  }

  // ── 열기 ──────────────────────────────────────────────────────────────
  /**
   * 서버에서 게시물을 읽어 편집기에 넣고 세션을 시작한다.
   * 서버에 닿지 못하면 캐시로 연다(없으면 OfflineError). 권한이 없으면 HttpError(404).
   */
  static async open(editor: ExcalidrawImperativeAPI, id: string, me: Me, cb: Callbacks): Promise<SharedSession> {
    const cached = readCache(me, id);
    let doc: SceneDoc | null = null;
    try {
      doc = await api.getScene(id);
    } catch (e) {
      if (!(e instanceof OfflineError) || !cached) {
        throw e;
      }
    }
    const s = new SharedSession(editor, id, doc?.title ?? cached!.title, doc?.level ?? cached!.level, me, cb);
    for (const fid of cached?.unsent ?? []) {
      s.uploadRetry.set(fid, { at: 0, delay: 0 }); // 지난번에 못 올린 그림: 바로 다시 올린다
    }
    if (doc) {
      const remote = restore(doc.elements);
      // 지난번에 오프라인에서 고친 것이 남아 있으면 서버 내용과 합친다(다음 tick 에 올라간다)
      const elements =
        cached?.pending && doc.level !== "read"
          ? reconcileElements(restore(cached.elements), remote as RemoteExcalidrawElement[], editor.getAppState())
          : remote;
      s.revision = doc.revision;
      s.pushedHash = hashElementsVersion(remote);
      s.markUploaded(remote);
      s.show(elements);
    } else {
      // 오프라인으로 연다: 캐시의 리비전을 기준으로 삼고, 고친 것이 있었다면 다음 연결 때 올린다
      const els = restore(cached!.elements);
      s.revision = cached!.revision;
      s.pushedHash = cached!.pending ? -1 : hashElementsVersion(els);
      s.show(els);
      s.setStatus("offline");
    }
    s.writeCache();
    s.refreshStatus();
    s.schedule(doc ? POLL_MS : 0);
    return s;
  }

  /**
   * 방금 만든 빈 게시물을 지금 편집기 내용으로 채우는 세션. 화면은 그대로 두고, 첫 tick 이 올린다.
   * (만들 때 바로 도형을 싣지 않는 까닭: 그림 파일을 먼저 올려야 다른 사람이 빈 그림 틀을 보지 않는다)
   */
  static adopt(editor: ExcalidrawImperativeAPI, id: string, title: string, me: Me, cb: Callbacks): SharedSession {
    const s = new SharedSession(editor, id, title, "owner", me, cb);
    s.revision = 1;
    s.pushedHash = hashElementsVersion([]);
    s.writeCache();
    s.schedule(0);
    return s;
  }

  // ── 바깥에서 부르는 것 ─────────────────────────────────────────────────
  /** 편집기의 onChange 에서 부른다(마우스 이동마다 불리므로 가볍게) */
  onChange(elements: readonly ExcalidrawElement[]) {
    if (this.closed || this.level === "read" || hashElementsVersion(elements) === this.pushedHash) {
      return;
    }
    this.cacheSoon();
    this.kick(PUSH_DELAY_MS);
  }

  /** 지금 바로 한 번 맞춘다(탭이 다시 보일 때 등) */
  kick(ms = 0) {
    if (!this.closed && (!this.timer || this.nextAt > Date.now() + ms)) {
      this.schedule(ms);
    }
  }

  /** 떠날 때: 캐시를 바로 쓴다(올리기는 다음에 열 때 이어서 한다) */
  persistNow() {
    window.clearTimeout(this.cacheTimer);
    this.cacheTimer = 0;
    this.writeCache();
  }

  /** 세션을 끝낸다. 남은 변경은 한 번 올려 보고, 못 올리면 캐시에 남는다 */
  async close() {
    if (this.closed) {
      return;
    }
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.persistNow();
    if (this.dirty() && this.level !== "read" && !this.busy) {
      try {
        await this.push();
      } catch {
        // 캐시에 pending 으로 남았다
      }
    }
    this.closed = true;
    window.clearTimeout(this.timer);
  }

  // ── 안쪽 ──────────────────────────────────────────────────────────────
  private dirty() {
    return hashElementsVersion(this.editor.getSceneElementsIncludingDeleted()) !== this.pushedHash;
  }

  private schedule(ms: number) {
    window.clearTimeout(this.timer);
    this.nextAt = Date.now() + ms;
    this.timer = window.setTimeout(() => void this.tick(), ms);
  }

  private async tick() {
    this.timer = 0;
    if (this.closed) {
      return;
    }
    // 숨은 탭은 묻지도 올리지도 않는다(로컬 저장과 같은 규칙). 보이면 main.tsx 가 kick 한다
    if (document.hidden || this.busy) {
      this.schedule(POLL_MS);
      return;
    }
    this.busy = true;
    let next = POLL_MS;
    try {
      if (this.level !== "read" && this.dirty()) {
        await this.push();
      } else {
        if (this.level !== "read" && this.hasFilesToUpload()) {
          await this.uploadFiles(this.editor.getSceneElementsIncludingDeleted()); // 도형은 그대로인데 못 올린 그림이 있다
        }
        await this.poll();
      }
      this.backoff = 0;
      this.refreshStatus();
    } catch (e) {
      if (e instanceof OfflineError) {
        this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff ? this.backoff * 2 : POLL_MS);
        next = this.backoff;
        this.setStatus("offline");
        this.writeCache();
      } else if (e instanceof HttpError && (e.status === 404 || e.status === 403)) {
        this.lose();
        return;
      } else if (e instanceof HttpError && e.status === 413) {
        next = MAX_BACKOFF_MS; // 캔버스가 한도를 넘었다: 줄이기 전에는 다시 해도 같다(알림은 push 가 했다)
      } else {
        console.error(e);
        next = MAX_BACKOFF_MS; // 알 수 없는 오류: 너무 자주 되풀이하지 않는다
      }
    } finally {
      this.busy = false;
    }
    if (!this.closed) {
      this.schedule(next);
    }
  }

  /** 안 올린 변경을 올린다. 409 면 합쳐서 다시(남이 계속 저장 중이어도 끝나도록 4번까지) */
  private async push() {
    this.setStatus("saving");
    for (let attempt = 0; attempt < 4; attempt++) {
      const elements = this.editor.getSceneElementsIncludingDeleted();
      const hash = hashElementsVersion(elements);
      if (hash === this.pushedHash) {
        break;
      }
      await this.uploadFiles(elements);
      let r;
      try {
        r = await api.saveScene(this.id, this.revision, elements);
      } catch (e) {
        if (e instanceof HttpError && e.status === 413) {
          this.tell(`scene:${hash}`, "scene-too-large");
        }
        throw e;
      }
      if ("revision" in r) {
        this.revision = r.revision;
        this.pushedHash = hash;
        this.writeCache();
        continue; // 올리는 사이에 또 그렸으면 이어서 올린다
      }
      this.applyRemote(r.conflict); // 합친 결과가 서버와 다르면 다음 반복에서 올린다
    }
  }

  /** 남이 저장한 것이 있으면 받아 합친다 */
  private async poll() {
    const doc = await api.getScene(this.id, { revision: this.revision, level: this.level });
    if (doc) {
      this.applyRemote(doc);
      if (this.level !== "read" && this.dirty()) {
        this.schedule(0); // 합친 결과에 이 탭의 변경이 있다 → 바로 올린다
      }
    } else {
      void this.loadMissingFiles(this.editor.getSceneElementsIncludingDeleted()); // 지난번에 못 받은 그림을 다시 받는다
    }
  }

  /** 서버 내용을 화면에 반영한다. 이 탭에 안 올린 변경이 있으면 합치고, 없으면 그대로 받는다 */
  private applyRemote(doc: SceneDoc) {
    const remote = restore(doc.elements);
    const current = this.editor.getSceneElementsIncludingDeleted();
    const elements =
      hashElementsVersion(current) !== this.pushedHash
        ? reconcileElements(current, remote as RemoteExcalidrawElement[], this.editor.getAppState())
        : remote;
    this.revision = doc.revision;
    this.pushedHash = hashElementsVersion(remote);
    this.title = doc.title;
    this.markUploaded(remote);
    this.show(elements);
    if (doc.level !== this.level) {
      this.level = doc.level;
      this.cb.onLevel(doc.level);
    }
    this.writeCache();
  }

  private show(elements: readonly ExcalidrawElement[]) {
    this.cb.onRemoteElements(elements); // 화면에 넣기 전에: 넣는 순간 onChange 가 불린다
    // 되돌리기 기록에 넣지 않는다(남이 한 일을 이 사람이 되돌리면 안 된다)
    this.editor.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
    void this.loadMissingFiles(elements);
  }

  private imageFileIds(elements: readonly ExcalidrawElement[]) {
    const ids: string[] = [];
    for (const el of elements) {
      if (el.type === "image" && !el.isDeleted && el.fileId && !isStickerFileId(el.fileId)) {
        ids.push(el.fileId); // 스티커 그림은 모든 클라이언트에 들어 있어 주고받지 않는다
      }
    }
    return ids;
  }

  private markUploaded(serverElements: readonly ExcalidrawElement[]) {
    // 서버에 저장된 도형의 그림은 서버에 있다(올리는 쪽이 장면보다 파일을 먼저 올린다).
    // 다만 이 탭이 올리다 실패한 그림은 예외다: 그래도 장면은 저장하므로, 장면에 있다고 서버에 있는 것이 아니다
    this.imageFileIds(serverElements).forEach((id) => this.uploadRetry.has(id) || this.uploaded.add(id));
  }

  /** 올릴 차례가 된 파일 id(안 올렸고, 편집기에 있고, 다시 해 볼 때가 됐다). O(n) */
  private filesToUpload(elements: readonly ExcalidrawElement[]) {
    const files = this.editor.getFiles();
    const now = Date.now();
    return this.imageFileIds(elements).filter(
      (id) => !this.uploaded.has(id) && files[id] && (this.uploadRetry.get(id)?.at ?? 0) <= now,
    );
  }

  private hasFilesToUpload() {
    return this.filesToUpload(this.editor.getSceneElementsIncludingDeleted()).length > 0;
  }

  private async uploadFiles(elements: readonly ExcalidrawElement[]) {
    const files = this.editor.getFiles();
    // 파일이 아직 편집기에 안 들어온 그림은 여기서 빠지고, 들어온 뒤의 tick 이 올린다(hasFilesToUpload)
    for (const id of new Set(this.filesToUpload(elements))) {
      try {
        await api.putFile(this.id, id, dataURLToBlob(files[id].dataURL));
        this.uploaded.add(id);
        this.uploadRetry.delete(id);
      } catch (e) {
        // 끊김은 tick 이 기다렸다가 통째로 다시 하고, 권한이 없어진 것은 세션을 끝낸다
        if (e instanceof OfflineError || (e instanceof HttpError && (e.status === 403 || e.status === 404))) {
          throw e;
        }
        // 이 파일만 못 올렸다. 다른 도형까지 막지 않도록 장면 저장은 그대로 하고, 이 파일은 나중에 다시 올린다.
        // 한 장 한도(4MB)는 다시 해도 같으므로 이 세션에서는 다시 올리지 않는다
        const code = e instanceof HttpError ? e.code : "";
        const problem: SyncProblem =
          code === "file_too_large" ? "file-too-large" : code === "scene_too_large" ? "scene-too-large" : "file-failed";
        this.uploadRetry.set(id, problem === "file-too-large" ? { at: Infinity, delay: 0 } : nextRetry(this.uploadRetry.get(id)));
        this.tell(`file:${id}`, problem);
      }
    }
  }

  /** 같은 문제는 한 번만 알린다(30초마다 다시 해 볼 때마다 알림이 뜨지 않게) */
  private tell(key: string, problem: SyncProblem) {
    if (!this.told.has(key)) {
      this.told.add(key);
      this.cb.onProblem(problem);
    }
  }

  private async loadMissingFiles(elements: readonly ExcalidrawElement[]) {
    const have = this.editor.getFiles();
    const now = Date.now();
    const missing = [...new Set(this.imageFileIds(elements))].filter(
      (id) => !have[id] && !this.requested.has(id) && (this.fetchRetry.get(id)?.at ?? 0) <= now,
    );
    // 동시에 받는다(파일끼리는 서로 무관하다). 하나가 실패해도 나머지는 넣는다
    await Promise.all(
      missing.map(async (id) => {
        this.requested.add(id);
        try {
          const { mimeType, dataURL } = await api.getFile(this.id, id);
          const file: BinaryFileData = {
            id: id as FileId,
            mimeType: mimeType as BinaryFileData["mimeType"],
            dataURL: dataURL as BinaryFileData["dataURL"],
            created: Date.now(),
          };
          this.fetchRetry.delete(id);
          if (!this.closed) {
            this.editor.addFiles([file]);
          }
        } catch {
          // 다음 poll 에서 다시 받아 본다(끊김, 아직 안 올라온 그림의 404 등). 실패할수록 간격을 늘린다
          this.requested.delete(id);
          this.fetchRetry.set(id, nextRetry(this.fetchRetry.get(id)));
        }
      }),
    );
  }

  private lose() {
    this.closed = true;
    window.clearTimeout(this.timer);
    local.remove(this.cacheKey);
    this.cb.onLost();
  }

  private refreshStatus() {
    this.setStatus(this.level === "read" ? "readonly" : this.dirty() ? "saving" : "synced");
  }

  private setStatus(s: SyncStatus) {
    if (s !== this.status) {
      this.status = s;
      this.cb.onStatus(s);
    }
  }

  private cacheSoon() {
    if (!this.cacheTimer) {
      this.cacheTimer = window.setTimeout(() => {
        this.cacheTimer = 0;
        this.writeCache();
      }, CACHE_DELAY_MS);
    }
  }

  private writeCache() {
    const elements = this.editor.getSceneElementsIncludingDeleted();
    const cache: Cache = {
      title: this.title,
      level: this.level,
      revision: this.revision,
      elements: elements as unknown[],
      pending: hashElementsVersion(elements) !== this.pushedHash,
      unsent: [...this.uploadRetry.keys()],
    };
    local.set(this.cacheKey, JSON.stringify(cache)); // 실패(한도 초과)해도 서버에는 올라간다
  }
}

const readCache = (me: Me, id: string): Cache | null => {
  try {
    const c = JSON.parse(local.get(`shared:${me.id}:${id}`) ?? "null");
    return c && Array.isArray(c.elements) ? (c as Cache) : null;
  } catch {
    return null;
  }
};
