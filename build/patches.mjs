// 복사한 Excalidraw 소스와 달라지는 점을 모두 여기에 적는다.
// vendor/ 아래 파일은 원본 그대로 두고, 빌드할 때만 바꿔 끼운다.
// 원본을 새 버전으로 다시 복사해도 이 파일만 맞추면 된다.

/** 모듈 전체를 다른 파일로 바꾼다. */
export const STUBS = {
  // npm 패키지 이름 → 대신 쓸 파일
  bare: {
    // Mermaid 변환기(수 MB, 지연 로딩 전제)는 넣지 않는다. 붙여넣기 감지 코드가 import 하므로 빈 껍데기를 준다.
    "@excalidraw/mermaid-to-excalidraw": "src/stubs/mermaid.ts",
    // 패치한 원본 코드가 이 프로젝트의 모듈을 부를 때 쓰는 이름(아래 PATCHES 의 useLibraryItemSvg)
    "clone:library-files": "src/libraryFiles.ts",
  },
  // vendor/excalidraw/packages 기준 경로 → 대신 쓸 파일
  files: {
    // 글꼴 파일(.woff2)은 복사하지 않았다. 모든 내장 글꼴을 "local:"(파일 없음)로 등록해
    // 브라우저가 시스템 글꼴에서 찾게 한다.
    "excalidraw/fonts/Excalifont/index.ts": "src/stubs/local-fonts.ts",
    "excalidraw/fonts/Virgil/index.ts": "src/stubs/local-fonts.ts",
    "excalidraw/fonts/Cascadia/index.ts": "src/stubs/local-fonts.ts",
    "excalidraw/fonts/ComicShanns/index.ts": "src/stubs/local-fonts.ts",
    "excalidraw/fonts/Liberation/index.ts": "src/stubs/local-fonts.ts",
    "excalidraw/fonts/Lilita/index.ts": "src/stubs/local-fonts.ts",
    "excalidraw/fonts/Nunito/index.ts": "src/stubs/local-fonts.ts",
    "excalidraw/fonts/Xiaolai/index.ts": "src/stubs/local-fonts.ts",
    // UI 글꼴(Assistant)의 @font-face. 같은 이름을 시스템 글꼴의 별명으로 다시 정의한다.
    "excalidraw/fonts/fonts.css": "src/stubs/ui-font.css",
    // AI·Mermaid 대화 상자(CodeMirror 약 240 KB 가 딸려 온다)
    "excalidraw/components/TTDDialog/TTDDialog.tsx": "src/stubs/ttd-dialog.tsx",
    // SVG 에 글꼴을 넣으려고 woff2 를 잘라 내는 코드(harfbuzz·woff2 WASM 1.7 MB + 모듈 워커).
    // 넣을 글꼴 파일이 없으므로 통째로 뺀다.
    "excalidraw/subset/subset-main.ts": "src/stubs/subset.ts",
  },
};

/** 파일 안의 문자열 하나를 바꾼다. find 가 없으면 빌드가 실패한다. */
export const PATCHES = [
  // 도움말 맨 위의 바깥 링크(설명서·블로그·GitHub·YouTube)는 폐쇄망에서 열리지 않으므로 그리지 않는다.
  // CSS 로 감추면 안 된다: Dialog 가 "두 번째로 초점 받을 수 있는 요소"(=첫 링크)에 초점을 주는데,
  // 감춘 요소는 초점을 못 받아 초점이 대화 상자 밖에 남고 Escape 로 닫히지 않는다. 아예 빼면 닫기 단추가 초점을 받는다.
  {
    file: "excalidraw/components/HelpDialog.tsx",
    why: "도움말의 바깥 링크를 그리지 않는다(폐쇄망)",
    find: "        <Header />\n",
    replace: "",
  },
  // 위처럼 링크를 빼면 도움말 대화 상자에는 초점 받을 요소가 하나도 없다(닫기 단추는 전체 화면일 때만 있다).
  // 그러면 초점이 편집기에 남아 Escape 가 대화 상자(Modal 의 onKeyDown)에 닿지 않는다.
  // 초점 받을 요소가 없으면 Modal__content(tabindex=0)에 초점을 준다. 다른 대화 상자는 동작이 그대로다.
  {
    file: "excalidraw/components/Dialog.tsx",
    why: "초점 받을 요소가 없는 대화 상자도 Escape 로 닫히게",
    find: "        (focusableElements[1] || focusableElements[0]).focus();\n      }\n",
    replace:
      "        (focusableElements[1] || focusableElements[0]).focus();\n      } else if (props.autofocus !== false) {\n" +
      '        islandNode.closest<HTMLElement>(".Modal__content")?.focus();\n      }\n',
  },
  // 편집기는 unload 이벤트에서 onBlur() 를 부른다. 최신 Chromium 은 http(s) 페이지에서 unload 를 기본으로 막고
  // 콘솔에 "Permissions policy violation: unload is not allowed" 를 남긴다(서버에서 열 때만. file:// 은 아님).
  // 권장 대체인 pagehide 로 바꾼다. 페이지를 떠날 때 불린다는 뜻은 같다(뒤로 가기 캐시와도 어울린다).
  {
    file: "excalidraw/components/App.tsx",
    why: "unload 대신 pagehide 로 떠남을 받는다",
    find: "addEventListener(this.ownerWindow, EVENT.UNLOAD, this.onUnload, false),",
    replace: 'addEventListener(this.ownerWindow, "pagehide", this.onUnload, false),',
  },
  // 추가 도구 메뉴의 "Generate" 제목. 그 아래 항목(AI, Mermaid)이 모두 없으므로 제목도 감춘다.
  // 항목 자체(웹 임베드, Mermaid)는 src/app.css 에서 data-testid 로 감춘다.
  ...["excalidraw/components/Toolbar.tsx", "excalidraw/components/MobileToolbar.tsx"].map(
    (file) => ({
      file,
      why: '추가 도구 메뉴의 "Generate" 제목을 감춘다',
      find: `<div style={{ margin: "6px 0", fontSize: 14, fontWeight: 600 }}>`,
      replace: `<div style={{ display: "none" }}>`,
    }),
  ),
  {
    file: "excalidraw/hooks/useLibraryItemSvg.ts",
    why: "라이브러리 미리보기에 그림 파일을 넘긴다(도트 스티커가 빈 칸으로 보이지 않게)",
    find: `import { exportScene } from "../scene/export";`,
    replace: `import { exportScene } from "../scene/export";
import { getLibraryFiles } from "clone:library-files";`,
  },
  {
    file: "excalidraw/hooks/useLibraryItemSvg.ts",
    why: "위와 같음",
    find: `      files: null,`,
    replace: `      files: getLibraryFiles(),`,
  },
  {
    file: "excalidraw/fonts/Fonts.ts",
    why: "내장 글꼴은 FontFace 를 만들지 않는다(주소가 없어 생성자가 실패한다)",
    find: `      // skip registering font faces for local fonts (i.e. Helvetica)
      if (metadata.local) {`,
    replace: `      // [clone] 내장 글꼴은 모두 시스템 글꼴이다
      if (metadata.local || !isCustomFontFamily(family)) {`,
  },
  {
    file: "excalidraw/fonts/Fonts.ts",
    why: "SVG 내보내기에 내장 글꼴을 끼워 넣지 않는다",
    find: `      if (metadata?.local) {
        // don't inline local fonts`,
    replace: `      if (metadata?.local || !isCustomFontFamily(family)) {
        // [clone] 내장 글꼴은 모두 시스템 글꼴이다`,
  },
  {
    file: "common/src/utils.ts",
    why: "손글씨 글꼴(Excalifont, Virgil)을 운영체제에 있는 손글씨 글꼴로 돌린다",
    find: `  for (const [fontFamilyString, id] of Object.entries(FONT_FAMILY)) {
    if (id === fontFamily) {`,
    // 앞에서부터 있는 글꼴이 쓰인다: Windows(Segoe Print), macOS·iOS(Bradley Hand, Chalkboard SE),
    // 그 밖에는 CSS 일반 글꼴 cursive. 한글 글리프가 없으면 글자 단위로 다음 후보로 넘어간다.
    replace: `  if (fontFamily === FONT_FAMILY.Excalifont || fontFamily === FONT_FAMILY.Virgil) {
    return \`"Segoe Print", "Bradley Hand", "Chalkboard SE", "Comic Sans MS", cursive, \${getFontFamilyFallbacks(
      fontFamily,
    )
      .filter((x) => x !== "Xiaolai")
      .join(", ")}\`;
  }
  for (const [fontFamilyString, id] of Object.entries(FONT_FAMILY)) {
    if (id === fontFamily) {`,
  },
];
