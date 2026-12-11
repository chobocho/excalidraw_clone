// Excalidraw 클론의 시작점.
//
// 원본의 excalidraw-app(협업·공유·Firebase·AI·PWA 가 붙은 웹 앱) 대신,
// 편집기 컴포넌트(@excalidraw/excalidraw)만 가져와 얇게 감싼다.
// 덧붙이는 것은 세 가지뿐이다: 브라우저 안 자동 저장, 한국어/영어 전환, 기본 스티커.
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  Excalidraw,
  MainMenu,
  WelcomeScreen,
  getNonDeletedElements,
} from "@excalidraw/excalidraw";
import { clearAppStateForLocalStorage } from "@excalidraw/excalidraw/appState";

import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  LibraryItems,
} from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import logo from "../assets/logo.png";

import { setLibraryFileSource } from "./libraryFiles";
import { idb, local } from "./storage";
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
    storageFull: "브라우저 저장 공간이 부족해 자동 저장하지 못했습니다. 메뉴의 '저장'으로 파일로 내려받아 주세요.",
  },
  en: {
    heading: "Runs from this single file, no server. Drawings are saved in this browser.",
    language: "Language",
    restoreStickers: "Restore default stickers",
    storageFull: "Autosave failed: browser storage is full. Use 'Save to…' in the menu to download a file.",
  },
} as const;

// ── 저장과 불러오기 ─────────────────────────────────────────────────────
const SAVE_DELAY = 400; // ms. 마지막 변경 뒤 이만큼 조용하면 저장한다

/** 저장해 둔 장면·그림·라이브러리를 읽어 편집기의 초기 데이터로 만든다. */
const loadInitialData = async (
  lang: Lang,
): Promise<ExcalidrawInitialDataState> => {
  let scene: { elements?: ExcalidrawElement[]; appState?: Partial<AppState> } = {};
  try {
    scene = JSON.parse(local.get("scene") ?? "{}");
  } catch {
    // 깨진 JSON 은 버리고 빈 캔버스로 시작한다
  }
  // IndexedDB 두 건은 서로 무관하므로 동시에 읽는다
  const [savedFiles, savedLibrary] = await Promise.all([
    idb.values<BinaryFileData>("files"),
    idb.get<LibraryItems>("library", "items"),
  ]);
  const files: BinaryFiles = {};
  for (const file of [...stickerFiles(), ...(savedFiles ?? [])]) {
    files[file.id] = file;
  }
  return {
    elements: scene.elements ?? [],
    appState: scene.appState,
    files,
    // 라이브러리를 한 번도 저장한 적이 없을 때만 기본 스티커를 넣는다.
    // 사용자가 스티커를 지웠다면 빈 배열이 저장돼 있으므로 다시 살아나지 않는다.
    libraryItems: savedLibrary ?? stickerLibrary(lang),
  };
};

/**
 * 장면에서 쓰는 그림 파일만 IndexedDB 에 맞춘다(없는 것은 넣고, 안 쓰는 것은 지운다).
 * 이미 저장한 id 는 메모리의 집합으로 기억해, 변경마다 큰 data URL 을 다시 쓰지 않는다.
 */
const createFileSync = () => {
  let stored: Set<string> | null = null; // IndexedDB 에 있는 파일 id. 처음 한 번만 읽는다
  let running: Promise<void> = Promise.resolve(); // 앞선 동기화가 끝난 뒤 다음을 돌린다(직렬화)

  return (
    elements: readonly ExcalidrawElement[],
    library: LibraryItems,
    files: BinaryFiles,
  ) => {
    running = running.then(async () => {
      stored ??= new Set(((await idb.keys("files")) ?? []).map(String));
      // 쓰이는 파일 id: 캔버스의 그림 도형 + 라이브러리 항목 안의 그림 도형
      const used = new Set<string>();
      const collect = (list: readonly ExcalidrawElement[]) => {
        for (const el of list) {
          if (el.type === "image" && el.fileId && !isStickerFileId(el.fileId)) {
            used.add(el.fileId);
          }
        }
      };
      collect(elements);
      library.forEach((item) => collect(item.elements));

      const puts: [string, BinaryFileData][] = [];
      for (const id of used) {
        // 그림을 막 붙여넣은 직후에는 파일이 아직 files 에 없을 수 있다. 다음 변경 때 들어온다
        if (!stored.has(id) && files[id]) {
          puts.push([id, files[id]]);
        }
      }
      const deletes = [...stored].filter((id) => !used.has(id));
      if (puts.length || deletes.length) {
        await idb.batch("files", puts, deletes);
        puts.forEach(([id]) => stored!.add(id));
        deletes.forEach((id) => stored!.delete(id));
      }
    });
  };
};

// ── 화면 ────────────────────────────────────────────────────────────────
const App = () => {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const text = TEXT[lang];

  // 초기 데이터는 한 번만 만든다(언어를 바꿔도 장면을 다시 읽지 않는다)
  const initialData = useMemo(() => loadInitialData(lang), []); // eslint-disable-line react-hooks/exhaustive-deps

  // 최신 상태를 ref 에 두고, 타이머가 울릴 때 한 번에 저장한다.
  // onChange 는 마우스를 움직일 때마다 불리므로 그 안에서는 참조만 바꾼다.
  const latest = useRef<{
    elements: readonly ExcalidrawElement[];
    appState: AppState;
    files: BinaryFiles;
  } | null>(null);
  const library = useRef<LibraryItems>([]);
  const timer = useRef(0);
  const warned = useRef(false);
  const syncFiles = useMemo(createFileSync, []);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    const state = latest.current;
    if (!state) {
      return;
    }
    const elements = getNonDeletedElements(state.elements);
    const ok = local.set(
      "scene",
      JSON.stringify({
        elements,
        appState: clearAppStateForLocalStorage(state.appState),
      }),
    );
    if (!ok && !warned.current) {
      warned.current = true; // 같은 경고를 변경마다 띄우지 않는다
      api?.setToast({ message: text.storageFull, duration: 8000 });
    }
    syncFiles(elements, library.current, state.files);
  }, [api, syncFiles, text]);

  const onChange = useCallback(
    (
      elements: readonly ExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
    ) => {
      latest.current = { elements, appState, files };
      if (!timer.current) {
        timer.current = window.setTimeout(flush, SAVE_DELAY);
      }
    },
    [flush],
  );

  const onLibraryChange = useCallback(
    (items: LibraryItems) => {
      library.current = items;
      void idb.set("library", "items", items);
      // 라이브러리에만 있는 그림 파일도 지워지지 않게 파일 동기화를 다시 건다
      if (latest.current && !timer.current) {
        timer.current = window.setTimeout(flush, SAVE_DELAY);
      }
    },
    [flush],
  );

  // 탭을 닫거나 다른 탭으로 갈 때 밀린 저장을 바로 끝낸다.
  // beforeunload 는 모바일에서 안 불리는 일이 많아 pagehide·visibilitychange 를 쓴다.
  useEffect(() => {
    const onHide = () => {
      if (timer.current) {
        flush();
      }
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [flush]);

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
    // merge: 사용자가 만든 항목은 그대로 두고, 빠진 스티커만 채운다(id 가 같으면 덮어쓰지 않는다)
    void api?.updateLibrary({
      libraryItems: stickerLibrary(lang),
      merge: true,
      openLibraryMenu: true,
    });
  };

  return (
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
      validateEmbeddable={false} // 웹 임베드(유튜브 등)는 인터넷이 필요하다
      UIOptions={{ tools: { image: true } }}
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
        <MainMenu.Separator />
        <MainMenu.DefaultItems.ToggleTheme />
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
          <WelcomeScreen.Center.Heading>{text.heading}</WelcomeScreen.Center.Heading>
          <WelcomeScreen.Center.Menu>
            <WelcomeScreen.Center.MenuItemLoadScene />
            <WelcomeScreen.Center.MenuItemHelp />
          </WelcomeScreen.Center.Menu>
        </WelcomeScreen.Center>
      </WelcomeScreen>
    </Excalidraw>
  );
};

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
