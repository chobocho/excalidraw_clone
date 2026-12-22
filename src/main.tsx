// Excalidraw 클론의 시작점.
//
// 원본의 excalidraw-app(협업·공유·Firebase·AI·PWA 가 붙은 웹 앱) 대신,
// 편집기 컴포넌트(@excalidraw/excalidraw)만 가져와 얇게 감싼다.
// 덧붙이는 것: 브라우저 안 자동 저장(탭 사이 동기화 포함), 한국어/영어 전환, 기본 스티커,
// 그리고 서버가 있을 때만 켜지는 공유 게시물(server.ts, sharedSession.ts, SharedUI.tsx).
//
// 편집기에 보이는 그림은 둘 중 하나다(modeRef).
//   "local"  : 이 브라우저의 로컬 그림. 지금까지의 자동 저장·탭 동기화가 돈다
//   "shared" : 서버의 공유 게시물. SharedSession 이 서버와 맞춘다. 로컬 그림 저장은 멈춘다
//              (공유 게시물의 내용이 로컬 그림을 덮어쓰지 않게. 바꾸는 중에 오는 onChange 도 로컬로 보내지 않는다)
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  WelcomeScreen,
  newElementWith,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";

import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  LibraryItems,
} from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import logo from "../assets/logo.png";

import { setLibraryFileSource } from "./libraryFiles";
import { ImageGuard, MAX_IMAGE_BYTES } from "./limits";
import type { Rejection } from "./limits";
import {
  createFileSync,
  createSceneWriter,
  readFiles,
  readLibrary,
  readScene,
  writeLibrary,
} from "./persistence";
import { api as serverApi, OfflineError, probe, readSyncSetting, serverPossible, writeSyncSetting } from "./server";
import type { Level, Me, SyncSetting } from "./server";
import { AclDialog, ScenesDialog, SyncBadge } from "./SharedUI";
import { SharedSession } from "./sharedSession";
import type { SyncProblem, SyncStatus } from "./sharedSession";
import { local, stamp } from "./storage";
import { isStickerFileId, stickerFiles, stickerLibrary } from "./stickers";

import "./app.css";

// ── 언어 ────────────────────────────────────────────────────────────────
// 번역 파일은 영어와 한국어만 복사해 두었다(원본은 40여 개).
const LANGS = [
  { code: "ko-KR", label: "한국어" },
  { code: "en", label: "English" },
] as const;
type Lang = typeof LANGS[number]["code"];

const initialLang = (): Lang => {
  const saved = local.get("lang");
  if (LANGS.some((l) => l.code === saved)) {
    return saved as Lang;
  }
  return navigator.language?.toLowerCase().startsWith("ko") ? "ko-KR" : "en";
};

/** 편집기 번역에 없는, 이 클론이 덧붙인 글자 */
const TEXT = {
  "ko-KR": {
    heading: "서버 없이 이 파일 하나로 동작합니다. 그림은 이 브라우저에 자동 저장됩니다.",
    language: "언어",
    restoreStickers: "기본 스티커 다시 넣기",
    storageFull: "브라우저 저장 공간이 부족해 자동 저장하지 못했습니다. 메뉴의 '다른 이름으로 저장'으로 파일로 내려받아 주세요.",
    reloaded: "다른 탭에서 바꾼 그림을 불러왔습니다.",
    headingServer: "그림은 이 브라우저에 자동 저장됩니다. 오른쪽 위에서 공유 게시물을 열거나 올릴 수 있습니다.",
    syncOn: "서버 동기화: 켜짐",
    syncOff: "서버 동기화: 꺼짐 (켜기)",
    syncProbing: "서버에 연결하는 중…",
    syncAutoOff: "서버가 응답하지 않아 동기화를 껐습니다. 메뉴에서 다시 켤 수 있습니다.",
    syncConnectFailed: "서버에 연결하지 못했습니다. 동기화는 꺼진 채로 둡니다.",
    syncConnected: "서버에 연결했습니다.",
    sharedScenes: "공유 게시물…",
    shareSettings: "공유 설정…",
    backToLocal: "로컬 그림으로 돌아가기",
    openFailed: "게시물을 열 수 없습니다. 지워졌거나 권한이 없습니다.",
    openOffline: "서버에 연결할 수 없어 게시물을 열지 못했습니다.",
    lost: "게시물이 지워졌거나 권한이 회수되어 로컬 그림으로 돌아왔습니다.",
    published: "게시물로 올렸습니다. 로컬 그림은 그대로 남아 있습니다.",
    publishFailed: "올리지 못했습니다. 서버 연결을 확인하세요.",
    shareSaved: "공유 설정을 저장했습니다.",
    imageTooLarge: "그림은 한 장에 4MB까지 넣을 수 있습니다. 그림을 넣지 않았습니다.",
    sceneTooLarge: "캔버스 전체는 20MB까지입니다. 그림을 넣지 않았습니다.",
    uploadFileTooLarge: "그림 파일이 4MB를 넘어 서버에 올리지 못했습니다.",
    uploadSceneTooLarge: "캔버스 전체가 20MB를 넘어 서버에 올리지 못했습니다. 그림이나 도형을 줄여 주세요.",
    uploadFailed: "그림 파일을 서버에 올리지 못했습니다. 잠시 뒤 다시 올립니다.",
  },
  en: {
    heading: "Runs from this single file, no server. Drawings are saved in this browser.",
    language: "Language",
    restoreStickers: "Restore default stickers",
    storageFull: "Autosave failed: browser storage is full. Use 'Save to…' in the menu to download a file.",
    reloaded: "Loaded changes made in another tab.",
    headingServer: "Drawings are saved in this browser. Open or publish shared drawings from the top right.",
    syncOn: "Server sync: on",
    syncOff: "Server sync: off (turn on)",
    syncProbing: "Connecting to the server…",
    syncAutoOff: "The server did not respond, so sync was turned off. You can turn it on from the menu.",
    syncConnectFailed: "Could not reach the server. Sync stays off.",
    syncConnected: "Connected to the server.",
    sharedScenes: "Shared drawings…",
    shareSettings: "Sharing…",
    backToLocal: "Back to local drawing",
    openFailed: "Cannot open this drawing. It was deleted or you have no access.",
    openOffline: "Cannot reach the server to open this drawing.",
    lost: "The drawing was deleted or access was revoked. Switched back to the local drawing.",
    published: "Published. Your local drawing is kept as it was.",
    publishFailed: "Could not publish. Check the server connection.",
    shareSaved: "Sharing saved.",
    imageTooLarge: "Each image can be at most 4 MB. The image was not added.",
    sceneTooLarge: "The canvas is limited to 20 MB in total. The image was not added.",
    uploadFileTooLarge: "Could not upload: the image is larger than 4 MB.",
    uploadSceneTooLarge: "Could not upload: the canvas is larger than 20 MB. Remove some images or shapes.",
    uploadFailed: "Could not upload the image. Will retry shortly.",
  },
} as const;

// ── 저장과 불러오기 ─────────────────────────────────────────────────────
/**
 * 저장 간격(ms). 첫 변경에서 타이머를 걸고, 울리면 그때의 최신 상태를 저장한다(throttle).
 * 마지막 변경 뒤 조용해지기를 기다리는 debounce 와 달리, 오래 그리는 동안에도 이 간격마다 저장된다.
 */
const SAVE_INTERVAL = 400;

// 저장 계층은 탭마다 하나다. React 컴포넌트 밖에 두어 StrictMode 의 이중 마운트에도 하나로 남는다.
const sceneWriter = createSceneWriter();
const fileSync = createFileSync();
// 크기 한도(그림 1장 4MB, 캔버스 전체 20MB. limits.ts). 로컬 그림과 공유 게시물에 똑같이 적용한다.
// 불러오거나 서버에서 받은 그림은 acceptAll 로 "이미 있던 것" 이 되어, 한도를 넘어도 지우지 않는다
const imageGuard = new ImageGuard(isStickerFileId);
/** Excalidraw 자체의 넣을 때 검사(줄인 뒤 크기)도 같은 한도로 맞춘다. 객체를 한 번만 만들어 prop 이 바뀌지 않게 */
const IMAGE_OPTIONS = { maxFileSizeBytes: MAX_IMAGE_BYTES };

/** 저장해 둔 장면·그림·라이브러리를 읽어 편집기의 초기 데이터로 만든다. */
const loadInitialData = async (
  lang: Lang,
): Promise<ExcalidrawInitialDataState> => {
  const scene = readScene();
  // IndexedDB 두 건은 서로 무관하므로 동시에 읽는다
  const [savedFiles, savedLibrary] = await Promise.all([readFiles(), readLibrary()]);
  const files: BinaryFiles = {};
  for (const file of [...stickerFiles(), ...savedFiles]) {
    files[file.id] = file;
  }
  // 라이브러리를 한 번도 저장한 적이 없을 때만 기본 스티커를 넣는다.
  // 사용자가 스티커를 지웠다면 빈 배열이 저장돼 있으므로 다시 살아나지 않는다.
  const libraryItems = savedLibrary ?? stickerLibrary(lang);
  // 파일 정리가 라이브러리를 처음부터 알게 한다. 편집기가 onLibraryChange 를 부르기 전에
  // 첫 저장이 돌면 라이브러리에만 있는 그림을 "안 쓰임"으로 보고 지울 수 있다.
  fileSync.setLibrary(libraryItems);
  sceneWriter.markSaved(scene.elements);
  imageGuard.acceptAll(scene.elements);
  stamp.markSeen();
  return { elements: scene.elements, appState: scene.appState, files, libraryItems };
};

/** 서버 연결 상태. unavailable 은 file:// 로 열어 서버가 있을 수 없는 경우 */
type ServerState =
  | { kind: "unavailable" }
  | { kind: "off"; reason: SyncSetting["reason"] }
  | { kind: "probing" }
  | { kind: "on"; me: Me };
type SharedView = { id: string; title: string; level: Level; status: SyncStatus };

/** 주소의 #scene=… (공유 게시물 링크) */
const sceneFromHash = () => new URLSearchParams(location.hash.slice(1)).get("scene");
const setSceneHash = (id: string | null) =>
  history.replaceState(null, "", id ? `#scene=${encodeURIComponent(id)}` : location.pathname + location.search);

// ── 화면 ────────────────────────────────────────────────────────────────
const App = () => {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [server, setServer] = useState<ServerState>(() =>
    serverPossible() ? { kind: "probing" } : { kind: "unavailable" },
  );
  const [shared, setShared] = useState<SharedView | null>(null);
  const [dialog, setDialog] = useState<null | "scenes" | "acl">(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const text = TEXT[lang];

  // 초기 데이터는 한 번만 만든다(언어를 바꿔도 장면을 다시 읽지 않는다)
  const initialData = useMemo(() => loadInitialData(lang), []); // eslint-disable-line react-hooks/exhaustive-deps

  // 타이머·이벤트 처리기는 만들어질 때의 값을 붙잡으므로, 바뀌는 값은 ref 로 읽는다.
  // 그러면 아래 콜백들이 한 번만 만들어지고(의존성 []), 이벤트를 다시 걸 일도 없다.
  const apiRef = useRef(api);
  apiRef.current = api;
  const textRef = useRef(text);
  textRef.current = text;

  // onChange 는 마우스를 움직일 때마다 불리므로 그 안에서는 참조만 바꾸고, 타이머가 울릴 때 저장한다
  const latest = useRef<{
    elements: readonly ExcalidrawElement[];
    appState: AppState;
    files: BinaryFiles;
  } | null>(null);
  const timer = useRef(0);
  const deferred = useRef(false); // 숨어 있어서 미룬 저장이 있는가
  const warned = useRef(false);
  /** 다른 탭의 내용을 편집기에 넣는 중. 그 때문에 생기는 onLibraryChange 를 다시 저장하지 않는다 */
  const applyingRemote = useRef(false);
  /** 편집기에 보이는 것이 로컬 그림인가 공유 게시물인가(맨 위 주석) */
  const modeRef = useRef<"local" | "shared">("local");
  const sessionRef = useRef<SharedSession | null>(null);
  const meRef = useRef<Me | null>(null);
  const themeRef = useRef(theme);

  const warnStorageFull = useCallback(() => {
    if (!warned.current) {
      warned.current = true; // 같은 경고를 변경마다 띄우지 않는다
      apiRef.current?.setToast({ message: textRef.current.storageFull, duration: 8000 });
    }
  }, []);

  /**
   * 다른 탭이 저장한 것을 이 탭에 들인다. 저장소의 표식이 이 탭이 본 것과 다를 때만 일한다.
   *
   *   - 이 탭에 저장하지 않은 도형 변경이 없으면: 저장소의 도형을 그대로 쓴다.
   *   - 있으면(두 탭에서 모두 고쳤으면): reconcileElements 로 합친다. 원본의 실시간 협업이 쓰는 함수로,
   *     같은 도형은 version 이 높은 쪽을, 한쪽에만 있는 도형은 그대로 살린다. 그런 뒤 합친 것을 곧바로 저장한다.
   *
   * 도형은 동기로 합치고 저장한다(탭을 닫는 중에 불려도 남도록). 그림 파일·라이브러리는 그 뒤 비동기로 맞춘다.
   * 주의: 저장소에는 지운 도형을 남기지 않으므로, 다른 탭에서 지운 도형을 이 탭이 고쳤다면 되살아난다(잃는 것보다 낫다).
   */
  const adoptOtherTab = useCallback((): boolean => {
    const editor = apiRef.current;
    if (!editor || modeRef.current !== "local" || !stamp.changedElsewhere()) {
      return false;
    }
    stamp.markSeen();
    const current = editor.getSceneElementsIncludingDeleted();
    const stored = restoreElements(readScene().elements, null);
    const dirty = sceneWriter.isDirty(current);
    const elements = dirty
      ? reconcileElements(current, stored as RemoteExcalidrawElement[], editor.getAppState())
      : stored;
    sceneWriter.markSaved(stored); // 저장소에 있는 것은 stored 다. 합쳤다면 다르므로 아래에서 다시 쓴다
    imageGuard.acceptAll(stored); // 다른 탭이 넣은 그림은 그 탭이 이미 검사했다
    editor.updateScene({
      elements,
      captureUpdate: CaptureUpdateAction.NEVER, // 되돌리기 기록에 넣지 않는다(이 탭이 한 일이 아니다)
    });
    if (dirty && sceneWriter.write(elements, editor.getAppState()) === "failed") {
      warnStorageFull();
    }
    void (async () => {
      const [files, library] = await Promise.all([readFiles(), readLibrary()]);
      editor.addFiles(files); // 그림 도형은 파일이 올 때까지 빈 틀로 보였다가 채워진다
      fileSync.reset();
      if (library) {
        applyingRemote.current = true;
        try {
          await editor.updateLibrary({ libraryItems: library, merge: false });
        } finally {
          applyingRemote.current = false;
        }
      }
    })();
    editor.setToast({ message: textRef.current.reloaded, duration: 2500 });
    return true;
  }, [warnStorageFull]);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    deferred.current = false;
    const state = latest.current;
    if (!state || modeRef.current !== "local") {
      return;
    }
    // 다른 탭이 그사이 저장했다면 그대로 쓰지 않는다: 이 탭이 연 때의 도형으로 그 탭의 그림을 덮어쓴다.
    // (뒤에 있는 탭은 브라우저가 타이머를 늦추므로, 오래전에 걸린 타이머가 이제야 울리는 일이 흔하다)
    if (adoptOtherTab()) {
      return; // 합친 것은 adoptOtherTab 이 저장했다. 화면 상태(스크롤 등)만 바뀐 것이었다면 버린다
    }
    if (sceneWriter.write(state.elements, state.appState) === "failed") {
      warnStorageFull();
    }
    void fileSync.sync(state.elements, state.files).then((ok) => ok || warnStorageFull());
  }, [adoptOtherTab, warnStorageFull]);

  /**
   * 타이머로 하는 저장은 탭이 보일 때만 한다(원본 excalidraw-app 의 LocalData.isSavePaused 와 같은 규칙).
   * 뒤에 숨은 탭은 사용자가 보고 있는 탭이 아니다. 그 탭이 저장하면 앞에 있는 탭의 그림과 다툴 수밖에 없다.
   * adoptOtherTab 의 병합이 이미 막아 주지만, 다투는 경로 자체를 없애 두면 병합에 버그가 있어도 덮어쓰지 않는다.
   * 미룬 저장은 탭이 다시 보일 때(arrive) 다른 탭의 그림을 먼저 받은 뒤 한다.
   * 떠날 때(leave)의 저장은 숨김 여부와 상관없이 한다: 숨는 그 순간이 이 탭의 마지막 저장 기회다.
   */
  const onTimer = useCallback(() => {
    timer.current = 0;
    if (document.hidden) {
      deferred.current = true;
      return;
    }
    flush();
  }, [flush]);

  const schedule = useCallback(() => {
    if (!timer.current) {
      timer.current = window.setTimeout(onTimer, SAVE_INTERVAL);
    }
  }, [onTimer]);

  /** 한도를 넘는 새 그림을 지우고 까닭을 알린다 */
  const rejectImages = useCallback((rejected: Rejection[]) => {
    const ids = new Set(rejected.map((r) => r.fileId));
    const message = rejected.some((r) => r.reason === "image") ? textRef.current.imageTooLarge : textRef.current.sceneTooLarge;
    // onChange 안에서 바로 장면을 바꾸지 않는다(편집기가 그리는 중일 수 있다). 다음 차례에 지운다
    window.setTimeout(() => {
      const editor = apiRef.current;
      if (!editor) {
        return;
      }
      editor.updateScene({
        elements: editor
          .getSceneElementsIncludingDeleted()
          .map((el) =>
            el.type === "image" && !el.isDeleted && el.fileId && ids.has(el.fileId) ? newElementWith(el, { isDeleted: true }) : el,
          ),
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      editor.setToast({ message, duration: 6000 });
    }, 0);
  }, []);

  const onChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      if (appState.theme !== themeRef.current) {
        themeRef.current = appState.theme; // 대화 상자 색을 편집기 테마에 맞춘다
        setTheme(appState.theme);
      }
      // 크기 한도를 넘는 새 그림은 넣지 않는다(지운다). 넣는 길(도구·붙여넣기·끌어 놓기·파일 열기·라이브러리)이
      // 여럿이라, 넣는 곳마다 막지 않고 결과(장면)를 보고 막는다. 새 그림이 없으면 도형을 한 번 훑고 끝난다
      const rejected = imageGuard.check(elements, files);
      if (rejected.length) {
        rejectImages(rejected);
        return; // 지운 뒤의 onChange 가 저장·동기화한다
      }
      if (modeRef.current === "shared") {
        sessionRef.current?.onChange(elements); // 세션이 열리는 중(null)이면 버린다: 로컬 그림이 아니다
        return;
      }
      latest.current = { elements, appState, files };
      schedule();
    },
    [schedule, rejectImages],
  );

  const onLibraryChange = useCallback(
    (items: LibraryItems) => {
      fileSync.setLibrary(items);
      if (applyingRemote.current) {
        return; // 방금 저장소에서 읽은 것이다
      }
      void writeLibrary(items).then((ok) => ok || warnStorageFull());
      // 라이브러리에서 빠진 그림 파일을 정리하고, 새로 든 그림 파일을 저장한다
      if (latest.current) {
        schedule();
      }
    },
    [schedule, warnStorageFull],
  );

  useEffect(() => {
    // 떠날 때(숨김·창 포커스 잃음·페이지 닫힘): 밀린 저장을 바로 끝낸다. 다른 탭에 가서 볼 때 이미 저장돼 있게.
    //   beforeunload 는 모바일에서 안 불리는 일이 많아 pagehide 를 쓴다.
    // 올 때(보임·창 포커스): 다른 탭이 그동안 저장했는지 본다. 창 두 개를 나란히 띄운 경우를 위해 focus 도 본다.
    const leave = () => {
      if (modeRef.current === "shared") {
        sessionRef.current?.persistNow();
        return;
      }
      if (timer.current || deferred.current) {
        flush();
      }
    };
    const arrive = () => {
      if (modeRef.current === "shared") {
        sessionRef.current?.kick(0);
        return;
      }
      adoptOtherTab();
      if (deferred.current) {
        deferred.current = false;
        schedule(); // 숨어 있는 동안 미룬 저장(받은 그림과 합친 뒤라 덮어쓰지 않는다)
      }
    };
    const onVisibility = () =>
      document.visibilityState === "hidden" ? leave() : arrive();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", leave);
    window.addEventListener("blur", leave);
    window.addEventListener("focus", arrive);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", arrive);
    };
  }, [flush, adoptOtherTab, schedule]);

  // ── 공유 게시물 ───────────────────────────────────────────────────────
  const toast = useCallback((message: string, duration = 4000) => {
    apiRef.current?.setToast({ message, duration });
  }, []);

  /** 로컬 그림으로 돌아간다: 세션을 닫고, 저장해 둔 로컬 그림을 다시 편집기에 넣는다 */
  const showLocal = useCallback(async () => {
    const editor = apiRef.current;
    const prev = sessionRef.current;
    sessionRef.current = null; // 닫는 동안 오는 onChange 는 버려진다(mode 는 아직 shared)
    setShared(null);
    setSceneHash(null);
    await prev?.close();
    if (!editor) {
      modeRef.current = "local";
      return;
    }
    const elements = restoreElements(readScene().elements, null);
    sceneWriter.markSaved(elements); // 저장소에서 읽은 그대로이므로 다시 쓰지 않는다
    imageGuard.acceptAll(elements);
    stamp.markSeen();
    editor.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
    editor.history.clear(); // 공유 게시물의 되돌리기 기록을 로컬 그림에 남기지 않는다
    modeRef.current = "local";
    editor.addFiles(await readFiles());
  }, []);

  const callbacks = useMemo(
    () => ({
      onStatus: (status: SyncStatus) => setShared((v) => (v ? { ...v, status } : v)),
      onLevel: (level: Level) => setShared((v) => (v ? { ...v, level } : v)),
      onLost: () => {
        toast(textRef.current.lost, 6000);
        void showLocal();
      },
      onRemoteElements: (elements: readonly ExcalidrawElement[]) => imageGuard.acceptAll(elements),
      onProblem: (p: SyncProblem) => {
        const t = textRef.current;
        toast(p === "file-too-large" ? t.uploadFileTooLarge : p === "scene-too-large" ? t.uploadSceneTooLarge : t.uploadFailed, 6000);
      },
    }),
    [toast, showLocal],
  );

  /** 로컬 그림을 떠난다: 밀린 저장을 끝내고 로컬 저장을 멈춘다 */
  const leaveLocal = useCallback(() => {
    if (modeRef.current === "local") {
      flush();
    }
    window.clearTimeout(timer.current);
    timer.current = 0;
    deferred.current = false;
    latest.current = null;
    modeRef.current = "shared";
  }, [flush]);

  const openShared = useCallback(
    async (id: string) => {
      const editor = apiRef.current;
      const me = meRef.current;
      if (!editor || !me) {
        return;
      }
      if (sessionRef.current?.id === id) {
        setDialog(null);
        return;
      }
      const prev = sessionRef.current;
      leaveLocal();
      sessionRef.current = null;
      await prev?.close();
      try {
        const s = await SharedSession.open(editor, id, me, callbacks);
        sessionRef.current = s;
        setShared({ id, title: s.title, level: s.level, status: s.status });
        editor.history.clear();
        setSceneHash(id);
        setDialog(null);
      } catch (e) {
        toast(e instanceof OfflineError ? textRef.current.openOffline : textRef.current.openFailed, 6000);
        await showLocal();
      }
    },
    [callbacks, leaveLocal, showLocal, toast],
  );

  /** 지금 편집기의 그림을 새 게시물로 올린다(공유 게시물을 보던 중이면 그 사본이 된다) */
  const publish = useCallback(
    async (title: string) => {
      const editor = apiRef.current;
      const me = meRef.current;
      if (!editor || !me) {
        return;
      }
      let summary;
      try {
        summary = await serverApi.createScene(title, []);
      } catch {
        toast(textRef.current.publishFailed, 6000);
        return;
      }
      const prev = sessionRef.current;
      leaveLocal();
      sessionRef.current = null;
      await prev?.close();
      const s = SharedSession.adopt(editor, summary.id, summary.title, me, callbacks);
      sessionRef.current = s;
      setShared({ id: s.id, title: s.title, level: s.level, status: "saving" });
      setSceneHash(s.id);
      setDialog(null);
      toast(textRef.current.published);
    },
    [callbacks, leaveLocal, toast],
  );

  /** 서버에 연결해 본다. 처음(manual=false)에는 실패하면 조용히 끄고, 사용자가 켠 것이면 결과를 알린다 */
  const connect = useCallback(
    async (manual: boolean) => {
      setServer({ kind: "probing" });
      const me = await probe();
      if (!me) {
        // 꺼짐을 기억해 다음에 열 때 기다리지 않는다. 다시 켜는 것은 사용자가 한다
        await writeSyncSetting(false, "no-server");
        setServer({ kind: "off", reason: "no-server" });
        toast(manual ? textRef.current.syncConnectFailed : textRef.current.syncAutoOff, 6000);
        return;
      }
      meRef.current = me;
      if (manual) {
        await writeSyncSetting(true, "user");
        toast(textRef.current.syncConnected);
      }
      setServer({ kind: "on", me });
      const id = sceneFromHash();
      if (id) {
        await openShared(id);
      }
    },
    [openShared, toast],
  );

  // 처음 한 번: 설정이 켜져 있으면 서버에 연결해 본다(편집기는 기다리지 않고 로컬 그림으로 먼저 뜬다)
  const started = useRef(false);
  useEffect(() => {
    if (!api || started.current || !serverPossible()) {
      return;
    }
    started.current = true; // StrictMode 의 이중 실행에도 한 번만
    void readSyncSetting().then((st) =>
      st.on ? connect(false) : setServer({ kind: "off", reason: st.reason }),
    );
  }, [api, connect]);

  const toggleSync = useCallback(async () => {
    if (server.kind === "on") {
      if (modeRef.current === "shared") {
        await showLocal();
      }
      meRef.current = null;
      await writeSyncSetting(false, "user");
      setServer({ kind: "off", reason: "user" });
    } else if (server.kind === "off") {
      await connect(true);
    }
  }, [server, showLocal, connect]);

  // 주소창에 다른 게시물 링크를 붙여 넣으면 그 게시물을 연다
  useEffect(() => {
    const onHash = () => {
      const id = sceneFromHash();
      if (id && meRef.current && id !== sessionRef.current?.id) {
        void openShared(id);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [openShared]);

  // 라이브러리 미리보기가 스티커 그림을 찾을 수 있게 편집기의 파일 목록을 알려 준다
  useEffect(() => {
    setLibraryFileSource(() => api?.getFiles() ?? null);
  }, [api]);

  useEffect(() => {
    local.set("lang", lang);
    document.title = lang === "ko-KR" ? "Excalidraw 클론" : "Excalidraw Clone";
  }, [lang]);

  const restoreStickers = () => {
    api?.addFiles(stickerFiles());
    // 지금 라이브러리에 없는 스티커만 앞에 채운다. 사용자가 만든 항목과 남아 있는 스티커는 그대로 둔다.
    // 원본의 merge 는 도형의 id·versionNonce 로 같은 항목인지 보는데, 스티커는 만들 때마다 versionNonce 가
    // 새로 뽑혀 늘 "새 항목" 이 된다(누를 때마다 16개씩 늘었다). 그래서 항목 id 로 직접 거른다.
    void api?.updateLibrary({
      libraryItems: (current) => {
        const have = new Set(current.map((item) => item.id));
        return [...stickerLibrary(lang).filter((item) => !have.has(item.id)), ...current];
      },
      merge: false,
      openLibraryMenu: true,
    });
  };

  const online = server.kind === "on";
  return (
    <>
    <Excalidraw
      onExcalidrawAPI={setApi}
      initialData={initialData}
      onChange={onChange}
      onLibraryChange={onLibraryChange}
      langCode={lang}
      autoFocus
      handleKeyboardGlobally
      // 아래 셋은 서버가 있어야 하는 기능이다
      aiEnabled={false}
      isCollaborating={false}
      validateEmbeddable={false} // 모든 웹 임베드(유튜브 등)를 거부한다. 인터넷이 필요하다
      UIOptions={{ tools: { image: true } }}
      imageOptions={IMAGE_OPTIONS}
      viewModeEnabled={shared?.level === "read"}
      renderTopRightUI={() =>
        online ? (
          <SyncBadge
            lang={lang}
            title={shared?.title ?? null}
            status={shared?.status ?? null}
            onClick={() => setDialog("scenes")}
          />
        ) : null
      }
    >
      <MainMenu>
        <MainMenu.DefaultItems.LoadScene />
        <MainMenu.DefaultItems.SaveToActiveFile />
        <MainMenu.DefaultItems.Export />
        <MainMenu.DefaultItems.SaveAsImage />
        <MainMenu.DefaultItems.SearchMenu />
        <MainMenu.DefaultItems.Help />
        <MainMenu.DefaultItems.ClearCanvas />
        <MainMenu.Separator />
        <MainMenu.Item onSelect={restoreStickers} icon={<StickerIcon />}>
          {text.restoreStickers}
        </MainMenu.Item>
        {server.kind !== "unavailable" && (
          <>
            <MainMenu.Separator />
            <MainMenu.Item
              onSelect={() => void toggleSync()}
              icon={<CloudIcon />}
              disabled={server.kind === "probing"}
              data-testid="sync-toggle"
            >
              {server.kind === "on" ? text.syncOn : server.kind === "probing" ? text.syncProbing : text.syncOff}
            </MainMenu.Item>
            {online && (
              <MainMenu.Item onSelect={() => setDialog("scenes")} icon={<ListIcon />} data-testid="open-scenes">
                {text.sharedScenes}
              </MainMenu.Item>
            )}
            {online && shared?.level === "owner" && (
              <MainMenu.Item onSelect={() => setDialog("acl")} icon={<ShareIcon />} data-testid="open-acl">
                {text.shareSettings}
              </MainMenu.Item>
            )}
            {shared && (
              <MainMenu.Item onSelect={() => void showLocal()} icon={<HomeIcon />} data-testid="back-to-local">
                {text.backToLocal}
              </MainMenu.Item>
            )}
          </>
        )}
        <MainMenu.Separator />
        {/* 밝음·어두움 두 가지만 고른다("시스템 설정 따름" 은 원본 앱이 테마를 직접 관리할 때 쓴다) */}
        <MainMenu.DefaultItems.ToggleTheme allowSystemTheme={false} />
        <MainMenu.ItemCustom>
          <label className="clone-lang">
            <span>{text.language}</span>
            <select
              className="dropdown-select"
              value={lang}
              onChange={(e) => setLang(e.target.value as Lang)}
            >
              {LANGS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
        </MainMenu.ItemCustom>
        <MainMenu.DefaultItems.ChangeCanvasBackground />
      </MainMenu>
      <WelcomeScreen>
        <WelcomeScreen.Hints.MenuHint />
        <WelcomeScreen.Hints.ToolbarHint />
        <WelcomeScreen.Hints.HelpHint />
        <WelcomeScreen.Center>
          <WelcomeScreen.Center.Logo>
            <img className="clone-logo" src={logo} alt="" width={96} height={96} />
          </WelcomeScreen.Center.Logo>
          <WelcomeScreen.Center.Heading>{online ? text.headingServer : text.heading}</WelcomeScreen.Center.Heading>
          <WelcomeScreen.Center.Menu>
            <WelcomeScreen.Center.MenuItemLoadScene />
            <WelcomeScreen.Center.MenuItemHelp />
          </WelcomeScreen.Center.Menu>
        </WelcomeScreen.Center>
      </WelcomeScreen>
    </Excalidraw>
    {dialog === "scenes" && online && (
      <ScenesDialog
        lang={lang}
        theme={theme}
        currentId={shared?.id ?? null}
        onOpen={(id) => void openShared(id)}
        onPublish={publish}
        onDeleted={(id) => id === sessionRef.current?.id && void showLocal()}
        onClose={() => setDialog(null)}
      />
    )}
    {dialog === "acl" && shared && (
      <AclDialog
        lang={lang}
        theme={theme}
        sceneId={shared.id}
        title={shared.title}
        selfId={meRef.current?.id ?? ""}
        onClose={() => setDialog(null)}
        onSaved={() => {
          setDialog(null);
          toast(text.shareSaved);
        }}
      />
    )}
    </>
  );
};

// 메뉴 아이콘: 편집기 아이콘과 같은 24칸 선 그림
const Svg = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
const CloudIcon = () => <Svg d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 9.5 4.25 4.25 0 0 0 7 18z" />;
const ListIcon = () => <Svg d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />;
const ShareIcon = () => <Svg d="M16 8a3 3 0 1 0 0-.01M8 15a3 3 0 1 0 0-.01M16 22a3 3 0 1 0 0-.01M10.6 13.5l2.8-1.6M10.6 16.5l2.8 1.6" />;
const HomeIcon = () => <Svg d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" />;

/** 메뉴의 스티커 아이콘(별). 편집기 아이콘과 같은 24칸 선 그림 */
const StickerIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.9z" />
  </svg>
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
