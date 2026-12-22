// 빌드한 release/index.html 을 file:// 로 열어 실제로 그려 보는 검사.
// 서버 없이 여는 것이 이 프로젝트의 요구 사항이므로, 반드시 file:// 로 검사한다.
//
//   node tests/smoke.mjs            검사만
//   node tests/smoke.mjs --shots    tests/.shots/ 에 화면도 남긴다
//
// 고정 시간 대기(sleep) 대신 "저장소에 결과가 나타날 때까지" 기다린다. 느린 컴퓨터에서도 같은 결과가 나온다.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Playwright 는 이 프로젝트의 의존성으로 두지 않는다(브라우저 내려받기가 따라오므로).
// 전역에 설치된 것을 require 로 찾는다: ESM import 는 NODE_PATH 를 보지 않는다.
const { chromium } = createRequire(import.meta.url)("playwright");

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const URL_ = pathToFileURL(path.join(ROOT, "release/index.html")).href;
const SHOTS = process.argv.includes("--shots");
const shotDir = path.join(ROOT, "tests/.shots");
if (SHOTS) {
  fs.mkdirSync(shotDir, { recursive: true });
}

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "✔" : "✘"} ${name}${detail ? ` — ${detail}` : ""}`);
  failed += ok ? 0 : 1;
};
const section = (name) => console.log(`\n· ${name}`);

const browser = await chromium.launch();

// 콘솔 오류와, file:// · data: · blob: 이 아닌 모든 요청을 모든 페이지에서 모은다(둘 다 0 이어야 한다)
const errors = [];
const requests = [];

/** 새 브라우저 문맥(= 새 저장소). 같은 문맥의 페이지끼리는 저장소를 함께 쓴다(같은 파일을 탭 두 개로 연 것) */
const newContext = async (locale = "ko-KR") => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale,
  });
  // Chromium 은 file:// 에서도 showSaveFilePicker 를 주는데, 머리 없는 브라우저에서는 그 대화 상자를
  // 누를 수 없다. 지워 두면 browser-fs-access 가 <a download> 방식으로 내려받아 검사할 수 있다.
  // 장면을 몇 번 썼는지도 센다(바뀐 것이 없으면 쓰지 않는지 보려고).
  await context.addInitScript(() => {
    delete window.showSaveFilePicker;
    delete window.showOpenFilePicker;
    window.__sceneWrites = 0;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "excalidraw-clone:scene") {
        window.__sceneWrites++;
      }
      return setItem.call(this, key, value);
    };
  });
  return context;
};

const openPage = async (context) => {
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => {
    if (!/^(file|data|blob):/.test(r.url())) {
      requests.push(r.url());
    }
  });
  await page.goto(URL_);
  await page.waitForSelector(".excalidraw canvas.interactive", { timeout: 15000 });
  return page;
};

const shot = async (page, name) => {
  if (SHOTS) {
    await page.screenshot({ path: path.join(shotDir, `${name}.png`) });
  }
};

// ── 페이지 안에서 저장소를 들여다보는 도우미 ─────────────────────────────
const savedTypes = (page) =>
  page.evaluate(() =>
    (JSON.parse(localStorage.getItem("excalidraw-clone:scene") ?? "{}").elements ?? [])
      .map((e) => e.type)
      .sort()
      .join(","),
  );
/** 저장된 도형 종류가 기대와 같아질 때까지 기다린다(최대 5초) */
const waitSaved = async (page, expected) => {
  try {
    await page.waitForFunction(
      (exp) =>
        (JSON.parse(localStorage.getItem("excalidraw-clone:scene") ?? "{}").elements ?? [])
          .map((e) => e.type)
          .sort()
          .join(",") === exp,
      expected,
      { timeout: 5000, polling: 50 },
    );
  } catch {
    // 아래 check 가 실제 값과 함께 실패를 알린다
  }
  return savedTypes(page);
};
const idbKeys = (page, store) =>
  page.evaluate(
    (store) =>
      new Promise((resolve) => {
        const q = indexedDB.open("excalidraw-clone");
        q.onsuccess = () => {
          const r = q.result.transaction(store).objectStore(store).getAllKeys();
          r.onsuccess = () => {
            q.result.close();
            resolve(r.result);
          };
        };
      }),
    store,
  );
const drag = async (page, x0, y0, x1, y1) => {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
};
/** 탭이 다시 앞에 온 것처럼 알린다(머리 없는 브라우저는 모든 탭을 "보이는 중" 으로 둔다) */
const focusTab = async (page) => {
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
};

// ════════════════════════════════════════════════════════════════════════
section("열기");
const ctx = await newContext();
const page = await openPage(ctx);
check("file:// 에서 편집기가 뜬다", true);
check("환영 화면에 도트 로고가 있다", (await page.locator("img.clone-logo").count()) === 1);
check("한국어로 뜬다(브라우저 언어 ko)", (await page.locator("html").getAttribute("lang")) === "ko-KR");
check(
  "안내 글씨가 손글씨 글꼴 목록을 쓴다",
  (await page.locator(".welcome-screen-decor.excalifont").first().evaluate((el) => getComputedStyle(el).fontFamily)).includes("cursive"),
);
await shot(page, "1-welcome");

await page.locator(".App-toolbar__extra-tools-trigger").click();
await page.locator("[role='menu']").waitFor();
const extra = await page.locator("[role='menu']").innerText();
check("추가 도구에 웹 임베드·Mermaid·AI 가 없다", !/Mermaid|임베드|Generate/.test(extra), extra.replace(/\s+/g, " "));
await page.keyboard.press("Escape");

// ════════════════════════════════════════════════════════════════════════
section("그리기와 자동 저장");
await page.keyboard.press("r");
await drag(page, 300, 250, 480, 360);
await page.keyboard.press("o");
await drag(page, 620, 250, 800, 360);
await page.keyboard.press("a");
await drag(page, 485, 305, 615, 305);
await page.keyboard.press("t");
await page.mouse.click(340, 450);
await page.keyboard.type("안녕 Excalidraw");
await page.keyboard.press("Escape");
const types = await waitSaved(page, "arrow,ellipse,rectangle,text");
check("도형 네 개가 자동 저장된다", types === "arrow,ellipse,rectangle,text", types);
const arrow = await page.evaluate(() =>
  JSON.parse(localStorage.getItem("excalidraw-clone:scene")).elements.find((e) => e.type === "arrow"),
);
check("화살표가 두 도형에 붙는다", !!arrow?.startBinding && !!arrow?.endBinding);
check(
  "글꼴 고르기에 '더 보기'(구글 글꼴)가 보이지 않는다",
  !(await page.locator("[data-openpopup='fontFamily']").isVisible()),
);
await shot(page, "2-drawn");

// 바뀐 것 없이 마우스만 움직이면 장면을 다시 쓰지 않는다
await page.keyboard.press("Escape");
await page.keyboard.press("v");
await page.waitForTimeout(600); // 앞서 걸린 저장 타이머가 끝나기를 기다린다
const writesBefore = await page.evaluate(() => window.__sceneWrites);
for (let i = 0; i < 20; i++) {
  await page.mouse.move(900 + i * 5, 600 + (i % 3) * 7);
}
await page.waitForTimeout(600);
const writesAfter = await page.evaluate(() => window.__sceneWrites);
check("마우스만 움직이면 장면을 다시 쓰지 않는다", writesAfter === writesBefore, `${writesAfter - writesBefore}번 씀`);

// 미니맵(원본은 모듈 워커를 쓰지만 file:// 에서는 메인 스레드로 돈다)
await page.locator("button[title*='미니맵'], button[aria-label*='미니맵']").first().click();
await page.locator(".minimap__canvas").waitFor({ timeout: 3000 }).catch(() => {});
check("미니맵이 그려진다", (await page.locator(".minimap__canvas").count()) === 1);
await page.locator("button[title*='미니맵'], button[aria-label*='미니맵']").first().click();

// ════════════════════════════════════════════════════════════════════════
section("스티커 라이브러리");
await page.locator(".sidebar-trigger").first().click();
// 첫 격자는 "개인 라이브러리"(지금 고른 도형을 넣는 칸), 마지막 격자가 기본 스티커다
const stickers = page.locator(".library-menu-items-container__grid").last().locator(".library-unit");
await stickers.nth(15).locator("svg image").waitFor({ timeout: 5000 }).catch(() => {});
check("'라이브러리 찾기' 단추가 보이지 않는다", !(await page.locator(".library-menu-browse-button").isVisible()));
check("기본 스티커 16종이 라이브러리에 있다", (await stickers.count()) === 16, `${await stickers.count()}개`);
check("스티커 미리보기에 그림이 들어 있다", (await stickers.first().locator("svg image").count()) > 0);
await shot(page, "3-library");
await stickers.first().click();
const withImage = await waitSaved(page, "arrow,ellipse,image,rectangle,text");
check("스티커를 누르면 그림 도형이 놓인다", withImage.includes("image"), withImage);

// "기본 스티커 다시 넣기" 를 눌러도 겹치지 않는다
await page.locator(".main-menu-trigger").click();
await page.getByText("기본 스티커 다시 넣기").click();
await page.waitForTimeout(300);
check("'기본 스티커 다시 넣기' 가 스티커를 겹쳐 넣지 않는다", (await stickers.count()) === 16, `${await stickers.count()}개`);
await page.keyboard.press("Escape");

// ════════════════════════════════════════════════════════════════════════
section("새로 고침과 내보내기");
await page.reload();
await page.waitForSelector(".excalidraw canvas.interactive");
const restored = await page.evaluate(
  () => JSON.parse(localStorage.getItem("excalidraw-clone:scene")).elements.length,
);
check("새로 고침해도 도형이 남는다", restored === 5, `${restored}개`);
await shot(page, "4-reloaded");

await page.locator(".main-menu-trigger").click();
await page.locator("[data-testid='image-export-button']").click();
await page.waitForSelector(".ImageExportModal", { timeout: 5000 });
await shot(page, "5-export");
// 원본 한국어 번역에 빠진 글을 src/locales/ko-KR.extra.json 으로 채웠는지(빠지면 "your display" 가 나온다)
const exportText = await page.locator(".ImageExportModal").innerText();
check("내보내기 창에 영어가 섞이지 않는다", /지금 화면/.test(exportText) && !/your display/.test(exportText));
const [download] = await Promise.all([
  page.waitForEvent("download", { timeout: 10000 }),
  page.getByRole("button", { name: "SVG" }).click(),
]);
const svg = fs.readFileSync(await download.path(), "utf8");
check("SVG 로 내보낸다", svg.includes("<svg"), `${svg.length} 바이트`);
// 이 주석 문자열은 빌드가 HTML 안전을 위해 "\x3C!--" 로 바꿔 넣은 것이다. 뜻이 그대로인지 본다
check("SVG 의 원본 표시 주석이 그대로다(스크립트 이스케이프 확인)", svg.includes("<!-- svg-source:excalidraw -->"));
check("SVG 에 글꼴 파일을 넣지 않는다", !svg.includes("@font-face"));
await page.keyboard.press("Escape");
await page.keyboard.press("?");
await page.waitForSelector(".HelpDialog", { timeout: 5000 });
check("도움말에 바깥 링크(블로그·GitHub 등)가 없다", (await page.locator(".HelpDialog__header").count()) === 0);
check("도움말의 단축키 표는 보인다", await page.locator(".HelpDialog__islands-container").isVisible());
await page.keyboard.press("Escape");
await page.locator(".HelpDialog").waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
check("도움말이 Escape 로 닫힌다", (await page.locator(".HelpDialog").count()) === 0);

// ════════════════════════════════════════════════════════════════════════
section("언어와 테마");
await page.locator(".main-menu-trigger").click();
await page.locator(".clone-lang select").selectOption("en");
check("영어로 바꿀 수 있다", (await page.locator("html").getAttribute("lang")) === "en");
await shot(page, "6-menu-en");
await page.keyboard.press("Escape");
await page.keyboard.press("Alt+Shift+D");
await page.locator(".excalidraw.theme--dark").waitFor({ timeout: 3000 }).catch(() => {});
check("어두운 테마로 바뀐다", (await page.locator(".excalidraw.theme--dark").count()) === 1);
await shot(page, "7-dark");
await ctx.close();

// ════════════════════════════════════════════════════════════════════════
section("탭 두 개");
// 같은 파일을 탭 A, B 로 연다. A 에서 그린 뒤 B 로 가서 그리면, 둘 다 남아야 한다.
// (고치기 전에는 B 가 자기가 연 때의 빈 장면에 그려 저장하면서 A 의 그림을 지웠다)
{
  const c = await newContext();
  const a = await openPage(c);
  const b = await openPage(c);
  await focusTab(a);
  await a.keyboard.press("r");
  await drag(a, 300, 250, 480, 360);
  await waitSaved(a, "rectangle");
  await focusTab(b);
  await b.locator(".Toast").waitFor({ timeout: 3000 }).catch(() => {});
  check("B 가 앞에 오면 A 의 그림을 불러온다", (await b.locator(".Toast").count()) === 1);
  await b.keyboard.press("o");
  await drag(b, 620, 250, 800, 360);
  const both = await waitSaved(b, "ellipse,rectangle");
  check("B 에서 그려도 A 의 그림이 지워지지 않는다", both === "ellipse,rectangle", both);
  await focusTab(a);
  await a.keyboard.press("d");
  await drag(a, 300, 450, 400, 550);
  const three = await waitSaved(a, "diamond,ellipse,rectangle");
  check("다시 A 로 와서 그려도 B 의 그림이 남는다", three === "diamond,ellipse,rectangle", three);
  await shot(a, "8-two-tabs");
  await c.close();
}

// ════════════════════════════════════════════════════════════════════════
section("라이브러리에만 있는 그림 파일");
// 사용자가 라이브러리에 넣은 그림(캔버스에서는 지운 것)의 파일이 첫 자동 저장 때 지워지지 않아야 한다
{
  const c = await newContext();
  const p = await openPage(c);
  const PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await p.evaluate(async (PNG) => {
    const db = await new Promise((r) => {
      const q = indexedDB.open("excalidraw-clone");
      q.onsuccess = () => r(q.result);
    });
    const put = (store, key, val) =>
      new Promise((r) => {
        const t = db.transaction(store, "readwrite");
        t.objectStore(store).put(val, key);
        t.oncomplete = r;
      });
    await put("files", "u1", { id: "u1", dataURL: PNG, mimeType: "image/png", created: 1 });
    await put("library", "items", [
      {
        id: "lib1", status: "unpublished", created: 1,
        elements: [{
          type: "image", id: "e1", x: 0, y: 0, width: 10, height: 10, fileId: "u1", status: "saved",
          scale: [1, 1], angle: 0, strokeColor: "transparent", backgroundColor: "transparent",
          fillStyle: "solid", strokeWidth: 1, strokeStyle: "solid", roughness: 1, opacity: 100,
          groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1,
          isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, index: "a0",
        }],
      },
    ]);
    db.close();
  }, PNG);
  await p.reload();
  await p.waitForSelector(".excalidraw canvas.interactive");
  await p.keyboard.press("r");
  await drag(p, 300, 300, 400, 380);
  await waitSaved(p, "rectangle");
  await p.waitForTimeout(300); // 파일 동기화(IndexedDB)는 장면 저장 뒤에 비동기로 끝난다
  const keys = await idbKeys(p, "files");
  check("첫 저장 뒤에도 라이브러리 전용 그림 파일이 남는다", keys.includes("u1"), JSON.stringify(keys));
  await c.close();
}

// ════════════════════════════════════════════════════════════════════════
section("숨은 탭");
// 뒤에 숨은 탭은 타이머로 저장하지 않고, 다시 보일 때 저장한다(원본 앱의 isSavePaused 규칙)
{
  const c = await newContext();
  const p = await openPage(c);
  /** document.hidden·visibilityState 를 바꾼다. 알림(visibilitychange)은 따로 보낸다 */
  const setHidden = (h) =>
    p.evaluate((h) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
    }, h);
  await p.keyboard.press("r");
  await drag(p, 300, 250, 420, 340);
  await waitSaved(p, "rectangle");
  await setHidden(true); // 알림 없이 숨김 상태만: 떠날 때 저장(leave)을 거치지 않고 타이머만 돌게 한다
  const before = await p.evaluate(() => window.__sceneWrites);
  await p.keyboard.press("o");
  await drag(p, 520, 250, 640, 340);
  await p.waitForTimeout(900); // 저장 간격(400ms)의 두 배 넘게 기다린다
  const after = await p.evaluate(() => window.__sceneWrites);
  check("숨은 탭은 타이머로 저장하지 않는다", after === before && (await savedTypes(p)) === "rectangle", `${after - before}번 씀`);
  await setHidden(false);
  await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const shown = await waitSaved(p, "ellipse,rectangle");
  check("다시 보이면 미룬 저장을 한다", shown === "ellipse,rectangle", shown);
  await c.close();
}

// ════════════════════════════════════════════════════════════════════════
section("안 쓰이는 그림 파일의 유예");
// 캔버스에도 라이브러리에도 없는 그림 파일은 바로 지우지 않고, 하루 동안 아무도 안 썼을 때 지운다
{
  const c = await newContext();
  const p = await openPage(c);
  const PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await p.evaluate(async (PNG) => {
    const db = await new Promise((r) => {
      const q = indexedDB.open("excalidraw-clone");
      q.onsuccess = () => r(q.result);
    });
    await new Promise((r) => {
      const t = db.transaction("files", "readwrite");
      t.objectStore("files").put({ id: "orphan", dataURL: PNG, mimeType: "image/png", created: 1 }, "orphan");
      t.oncomplete = r;
    });
    db.close();
  }, PNG);
  await p.reload();
  await p.waitForSelector(".excalidraw canvas.interactive");
  await p.keyboard.press("r");
  await drag(p, 300, 300, 400, 380);
  await waitSaved(p, "rectangle");
  await p.waitForTimeout(300);
  check("안 쓰이는 파일을 바로 지우지 않는다", (await idbKeys(p, "files")).includes("orphan"));
  const seen = await p.evaluate(() => JSON.parse(localStorage.getItem("excalidraw-clone:file-seen") ?? "{}"));
  check("유예 시계가 시작된다", typeof seen.orphan === "number", JSON.stringify(seen));
  // 하루 넘게 지난 것으로 바꾸고 다시 저장하게 한다
  await p.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("excalidraw-clone:file-seen"));
    s.orphan = Date.now() - 25 * 3600 * 1000;
    localStorage.setItem("excalidraw-clone:file-seen", JSON.stringify(s));
  });
  await p.keyboard.press("o");
  await drag(p, 500, 300, 600, 380);
  await waitSaved(p, "ellipse,rectangle");
  let gone = false;
  for (let i = 0; i < 20 && !gone; i++) {
    await p.waitForTimeout(100);
    gone = !(await idbKeys(p, "files")).includes("orphan");
  }
  check("하루가 지나면 지운다", gone);
  const left = await p.evaluate(() => JSON.parse(localStorage.getItem("excalidraw-clone:file-seen") ?? "{}"));
  check("지운 파일은 시각 표에서도 빠진다", !("orphan" in left), JSON.stringify(left));
  await c.close();
}

// ════════════════════════════════════════════════════════════════════════
section("그림 크기 한도(그림 1장 4MB, 캔버스 전체 20MB)");
{
  const c = await newContext();
  const p = await openPage(c);
  /** 무작위 점 PNG 를 붙여 넣는다(폭 1000px 이하라 Excalidraw 가 줄이지 않는다). 실제 크기를 돌려준다 */
  const pasteNoise = (bytes) =>
    p.evaluate(async (bytes) => {
      const w = 1000;
      const make = (h) => {
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const img = new ImageData(w, h);
        for (let i = 0; i < img.data.length; i += 65536) {
          crypto.getRandomValues(img.data.subarray(i, i + 65536));
        }
        cv.getContext("2d").putImageData(img, 0, 0);
        return new Promise((r) => cv.toBlob(r, "image/png"));
      };
      let h = Math.max(1, Math.round(bytes / (w * 4)));
      let blob = await make(h);
      h = Math.max(1, Math.round((h * bytes) / blob.size));
      blob = await make(h);
      const dt = new DataTransfer();
      dt.items.add(new File([blob], "noise.png", { type: "image/png" }));
      document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
      return blob.size;
    }, bytes);
  const liveImages = () =>
    p.evaluate(
      () =>
        (JSON.parse(localStorage.getItem("excalidraw-clone:scene") ?? "{}").elements ?? []).filter(
          (e) => e.type === "image" && !e.isDeleted,
        ).length,
    );
  const toastText = () => p.locator(".Toast").innerText().catch(() => "");
  const settle = async (n) => {
    for (let i = 0; i < 60 && (await liveImages()) !== n; i++) {
      await p.waitForTimeout(100);
    }
    await p.waitForTimeout(800); // 넣은 뒤 거절(지우기)까지 기다린다
    return liveImages();
  };
  const MB = 1024 * 1024;

  // 3.4~3.95MB 짜리 다섯 장은 들어가고(20MB 이하), 여섯째는 넘는다
  const sizes = [];
  for (let i = 1; i <= 5; i++) {
    await p.mouse.move(150 + i * 120, 300);
    sizes.push(await pasteNoise(3.7 * MB));
    await settle(i);
  }
  check("시험용 그림 크기가 맞다(3.4~3.95MB)", sizes.every((s) => s >= 3.4 * MB && s <= 3.95 * MB), sizes.join(","));
  check("다섯 장(20MB 이하)은 들어간다", (await liveImages()) === 5, String(await liveImages()));
  await p.mouse.move(700, 500);
  await pasteNoise(3.7 * MB);
  // 알림은 6초 뒤 사라지므로, 넣지 않았는지 기다리기 전에 먼저 본다
  let told = "";
  for (let i = 0; i < 50 && !/20MB/.test(told); i++) {
    await p.waitForTimeout(100);
    told = await toastText();
  }
  check("캔버스 한도를 알린다", /20MB/.test(told), told);
  check("20MB 를 넘게 하는 그림은 넣지 않는다", (await settle(6)) === 5, String(await liveImages()));

  // 한 장을 지우면(지운 도형의 그림은 세지 않는다) 다시 넣을 수 있다
  await p.keyboard.press("Escape");
  await p.mouse.click(150 + 120, 300);
  await p.keyboard.press("Delete");
  await settle(4);
  await p.mouse.move(700, 500);
  await pasteNoise(3.7 * MB);
  check("지운 그림은 세지 않아 다시 넣을 수 있다", (await settle(5)) === 5, String(await liveImages()));
  await c.close();
}

// ════════════════════════════════════════════════════════════════════════
section("전체");
check("콘솔 오류가 없다", errors.length === 0, errors.slice(0, 5).join(" | "));
check("밖으로 나가는 요청이 없다", requests.length === 0, requests.slice(0, 5).join(" | "));

await browser.close();
console.log(failed ? `\n${failed}건 실패` : "\n모두 통과");
process.exit(failed ? 1 : 0);
