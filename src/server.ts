// 공유 서버(server/ 의 Python 앱)와 말하는 부분: API 호출, 연결 확인, "동기화 사용" 설정.
//
// 이 파일 하나로 두 가지 배포가 모두 된다.
//   file:// 로 연 index.html   → 서버를 찾지 않는다(로컬 전용). 지금까지와 같다
//   서버가 내려준 index.html   → api/me 로 로그인한 사람을 알아내고 공유 기능을 켠다
// 주소는 모두 상대 경로(api/...)다. 사내 사이트가 /draw/ 같은 하위 경로에 붙여도 그대로 동작한다.
import { idb } from "./storage";

export type Me = { id: string; dept: string; name: string };
export type Level = "read" | "write" | "owner";
export type SceneSummary = {
  id: string;
  title: string;
  owner_id: string;
  revision: number;
  updated_at: number;
  updated_by: string;
  level: Level;
};
export type SceneDoc = SceneSummary & { elements: unknown[] };
export type AclEntry = { kind: "user" | "dept"; principal: string; perm: "read" | "write" };
export type DirectoryHit =
  | { kind: "dept"; id: string; name: string }
  | { kind: "user"; id: string; name: string; dept: string; dept_name: string };

/** 처음 연결을 확인할 때 기다리는 시간. 이 안에 답이 없으면 동기화를 끈다 */
export const PROBE_TIMEOUT_MS = 2000;
/** 그 밖의 요청 제한 시간(서버가 답을 시작할 때까지) */
const REQUEST_TIMEOUT_MS = 20000;
/**
 * 올리는 본문이 크면 그만큼 더 기다린다. 이 속도(초당 32KB, 느린 사내 VPN 정도)로도 끝날 시간을 준다.
 * 고정 20초면 4MB 그림은 초당 200KB 보다 느린 망에서 매번 중간에 끊겨, 끝없이 다시 올리기만 한다.
 * (fetch 는 본문을 다 보내고 응답 머리를 받아야 끝나므로, 제한 시간에 올리는 시간이 들어간다)
 */
const MIN_UPLOAD_BYTES_PER_SEC = 32 * 1024;
const timeoutForUpload = (bytes: number) =>
  REQUEST_TIMEOUT_MS + Math.ceil(bytes / MIN_UPLOAD_BYTES_PER_SEC) * 1000;

/** http(s) 로 열렸을 때만 서버가 있을 수 있다 */
export const serverPossible = () => location.protocol === "http:" || location.protocol === "https:";

// ── 오류 ────────────────────────────────────────────────────────────────
/** 서버가 답한 오류(상태 코드가 있다) */
export class HttpError extends Error {
  constructor(public status: number, public code: string, public body: any) {
    super(`${status} ${code}`);
  }
}
/** 서버에 닿지 못했다(끊김, 시간 초과). 나중에 다시 해 볼 일이다 */
export class OfflineError extends Error {}

const request = async (
  method: string,
  path: string,
  opts: { json?: unknown; body?: Blob; headers?: Record<string, string>; timeout?: number } = {},
): Promise<Response> => {
  const headers: Record<string, string> = { ...opts.headers };
  // 바꾸는 요청에는 서버가 요구하는 헤더를 붙인다(CSRF 방어. server/excalidraw_server/http.py 참고)
  if (method !== "GET") {
    headers["X-Excalidraw"] = "1";
  }
  let body: BodyInit | undefined;
  let size = 0;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
    size = body.length; // 글자 수 ≈ 바이트 수(제한 시간 계산에는 이 정도로 충분하다)
  } else if (opts.body) {
    headers["Content-Type"] = opts.body.type;
    body = opts.body;
    size = opts.body.size;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout ?? timeoutForUpload(size));
  try {
    // credentials: same-origin(기본) → 사내 사이트의 로그인 쿠키가 함께 가고, 프록시가 신원 헤더를 붙인다
    return await fetch(path, { method, headers, body, signal: ctrl.signal, cache: "no-store" });
  } catch {
    throw new OfflineError(`${method} ${path}`);
  } finally {
    clearTimeout(timer);
  }
};

const jsonOrThrow = async <T>(res: Response): Promise<T> => {
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // JSON 이 아닌 응답(프록시의 오류 페이지 등)
  }
  if (!res.ok) {
    throw new HttpError(res.status, data?.error ?? "http", data);
  }
  return data as T;
};

// ── 연결 확인 ───────────────────────────────────────────────────────────
/**
 * 로그인한 사람을 묻는다. 서버가 없다고 볼 경우는 모두 null 이다:
 *   시간 초과(timeoutMs), 연결 실패, 404(정적 웹 서버에 올린 경우), JSON 이 아닌 응답.
 */
export const probe = async (timeoutMs = PROBE_TIMEOUT_MS): Promise<Me | null> => {
  if (!serverPossible()) {
    return null;
  }
  try {
    const res = await request("GET", "api/me", { timeout: timeoutMs });
    if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) {
      return null;
    }
    const me = (await res.json()) as Me;
    return typeof me?.id === "string" && me.id ? me : null;
  } catch {
    return null;
  }
};

// ── "동기화 사용" 설정(IndexedDB) ────────────────────────────────────────
// 기본은 켜짐. 처음 연결에 실패하면 꺼짐으로 바꿔 두어, 서버가 없는 곳에서 열 때마다 기다리지 않게 한다.
// 사용자가 메뉴에서 다시 켜면 그때 다시 시도한다.
export type SyncSetting = { on: boolean; reason: "default" | "user" | "no-server"; at: number };

export const readSyncSetting = async (): Promise<SyncSetting> =>
  (await idb.get<SyncSetting>("settings", "sync")) ?? { on: true, reason: "default", at: 0 };

export const writeSyncSetting = (on: boolean, reason: SyncSetting["reason"]) =>
  idb.set("settings", "sync", { on, reason, at: Date.now() } satisfies SyncSetting);

// ── API ─────────────────────────────────────────────────────────────────
const scenePath = (id: string) => `api/scenes/${encodeURIComponent(id)}`;

export const api = {
  listScenes: async () => jsonOrThrow<SceneSummary[]>(await request("GET", "api/scenes")),

  createScene: async (title: string, elements: readonly unknown[]) =>
    jsonOrThrow<SceneSummary>(await request("POST", "api/scenes", { json: { title, elements } })),

  /** 리비전과 내 권한 단계가 그대로면 null(304: 바뀐 것 없음) */
  getScene: async (id: string, known?: { revision: number; level: Level }): Promise<SceneDoc | null> => {
    const res = await request("GET", scenePath(id), {
      headers: known ? { "If-None-Match": `"r${known.revision}.${known.level}"` } : {},
    });
    return res.status === 304 ? null : jsonOrThrow<SceneDoc>(res);
  },

  /** 저장. 그사이 남이 저장했으면 { conflict } 에 서버의 지금 내용이 온다 */
  saveScene: async (
    id: string,
    baseRevision: number,
    elements: readonly unknown[],
    title?: string,
  ): Promise<{ revision: number } | { conflict: SceneDoc }> => {
    const res = await request("PUT", scenePath(id), {
      json: { base_revision: baseRevision, elements, ...(title ? { title } : {}) },
    });
    if (res.status === 409) {
      return { conflict: (await res.json()).current as SceneDoc };
    }
    return jsonOrThrow<{ revision: number }>(res);
  },

  deleteScene: async (id: string) => {
    await jsonOrThrow(await request("DELETE", scenePath(id)));
  },

  getAcl: async (id: string) => jsonOrThrow<AclEntry[]>(await request("GET", `${scenePath(id)}/acl`)),

  setAcl: async (id: string, entries: AclEntry[]) => {
    await jsonOrThrow(await request("PUT", `${scenePath(id)}/acl`, { json: entries }));
  },

  putFile: async (id: string, fileId: string, blob: Blob) => {
    await jsonOrThrow(
      await request("PUT", `${scenePath(id)}/files/${encodeURIComponent(fileId)}`, { body: blob }),
    );
  },

  /** 그림 파일을 data URL 로 받는다(편집기의 BinaryFileData 형식) */
  getFile: async (id: string, fileId: string): Promise<{ mimeType: string; dataURL: string }> => {
    const res = await request("GET", `${scenePath(id)}/files/${encodeURIComponent(fileId)}`);
    if (!res.ok) {
      await jsonOrThrow(res);
    }
    const blob = await res.blob();
    const dataURL = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
    return { mimeType: blob.type, dataURL };
  },

  searchDirectory: async (q: string) =>
    jsonOrThrow<DirectoryHit[]>(await request("GET", `api/directory?q=${encodeURIComponent(q)}`)),
};

/** data URL → Blob (fetch 를 쓰면 file:// 에서 막히고 CSP 에도 걸리므로 직접 푼다) */
export const dataURLToBlob = (dataURL: string): Blob => {
  const comma = dataURL.indexOf(",");
  const head = dataURL.slice(5, comma); // "image/png;base64"
  const mime = head.split(";")[0] || "application/octet-stream";
  const payload = dataURL.slice(comma + 1);
  if (!head.endsWith(";base64")) {
    return new Blob([decodeURIComponent(payload)], { type: mime }); // data:image/svg+xml,<svg… 처럼 글자 그대로인 것
  }
  const bin = atob(payload);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
};
