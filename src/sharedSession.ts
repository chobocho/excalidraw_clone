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

type Cache = { title: string; level: Level; revision: number; elements: unknown[]; pending: boolean };

type Callbacks = {
  /** 상태가 바뀌었다(배지 표시용) */
  onStatus: (s: SyncStatus) => void;
  /** 권한이 바뀌었다(읽기 ↔ 쓰기. 보기 전용 모드를 켜고 끈다) */
  onLevel: (l: Level) => void;
  /** 게시물이 지워졌거나 권한이 회수됐다. 세션은 이미 멈췄다 */
  onLost: () => void;
};

const restore = (els: readonly unknown[]) => restoreElements(els as ExcalidrawElement[], null);

export class SharedSession {
  private revision = 0;
  private pushedHash = -1; // 서버에 있다고 아는 도형 목록의 해시
  private uploaded = new Set<string>(); // 이 게시물에 올라가 있다고 아는 파일 id
  private requested = new Set<string>(); // 받으러 간 파일 id(같은 파일을 여러 번 받지 않게)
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
      const r = await api.saveScene(this.id, this.revision, elements);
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
    // 서버에 저장된 도형의 그림은 서버에 있다(올리는 쪽이 장면보다 파일을 먼저 올린다)
    this.imageFileIds(serverElements).forEach((id) => this.uploaded.add(id));
  }

  private async uploadFiles(elements: readonly ExcalidrawElement[]) {
    const files = this.editor.getFiles();
    for (const id of this.imageFileIds(elements)) {
      const file = files[id];
      if (this.uploaded.has(id) || !file) {
        continue; // 파일이 아직 편집기에 안 들어왔으면 다음 push 때 올린다
      }
      await api.putFile(this.id, id, dataURLToBlob(file.dataURL));
      this.uploaded.add(id);
    }
  }

  private async loadMissingFiles(elements: readonly ExcalidrawElement[]) {
    const have = this.editor.getFiles();
    const missing = this.imageFileIds(elements).filter((id) => !have[id] && !this.requested.has(id));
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
          if (!this.closed) {
            this.editor.addFiles([file]);
          }
        } catch {
          this.requested.delete(id); // 다음에 다시 받아 본다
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
