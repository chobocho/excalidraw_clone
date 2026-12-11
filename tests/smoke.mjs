// 빌드한 index.html 을 file:// 로 열어 실제로 그려 보는 검사.
// 서버 없이 여는 것이 이 프로젝트의 요구 사항이므로, 반드시 file:// 로 검사한다.
//
//   node tests/smoke.mjs            검사만
//   node tests/smoke.mjs --shots    tests/.shots/ 에 화면도 남긴다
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

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: "ko-KR",
});
// Chromium 은 file:// 에서도 showSaveFilePicker 를 주는데, 머리 없는 브라우저에서는 그 대화 상자를
// 누를 수 없다. 지워 두면 browser-fs-access 가 <a download> 방식으로 내려받아 검사할 수 있다.
await context.addInitScript(() => {
  delete window.showSaveFilePicker;
  delete window.showOpenFilePicker;
});
const page = await context.newPage();

// 콘솔 오류와, file:// · data: · blob: 이 아닌 모든 요청을 모은다(둘 다 0 이어야 한다)
const errors = [];
const requests = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
page.on("request", (r) => {
  if (!/^(file|data|blob):/.test(r.url())) {
    requests.push(r.url());
  }
});
const shot = async (name) => {
  if (SHOTS) {
    await page.screenshot({ path: path.join(shotDir, `${name}.png`) });
  }
};

// 저장된 장면(localStorage)을 꺼내 보는 도우미
const savedScene = () =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem("excalidraw-clone:scene") ?? "{}"),
  );
const drag = async (x0, y0, x1, y1) => {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
};

// 1. 열기
await page.goto(URL_);
await page.waitForSelector(".excalidraw canvas.interactive", { timeout: 15000 });
check("file:// 에서 편집기가 뜬다", true);
check("환영 화면에 도트 로고가 있다", (await page.locator("img.clone-logo").count()) === 1);
check("한국어로 뜬다(브라우저 언어 ko)", (await page.locator("html").getAttribute("lang")) === "ko-KR");
await shot("1-welcome");

// 1-1. 온라인 전용 항목이 보이지 않는다
await page.locator(".App-toolbar__extra-tools-trigger").click();
await page.waitForTimeout(200);
const extra = await page.locator("[role='menu']").innerText();
check("추가 도구에 웹 임베드·Mermaid·AI 가 없다", !/Mermaid|임베드|Generate/.test(extra), extra.replace(/\s+/g, " "));
await page.keyboard.press("Escape");

// 2. 그리기: 사각형(키 2 → r), 타원, 화살표, 글자
await page.keyboard.press("r");
await drag(300, 250, 480, 360);
await page.keyboard.press("o");
await drag(620, 250, 800, 360);
await page.keyboard.press("a");
await drag(485, 305, 615, 305);
await page.keyboard.press("t");
await page.mouse.click(340, 450);
await page.keyboard.type("안녕 Excalidraw");
await page.keyboard.press("Escape");
await page.waitForTimeout(700); // 자동 저장 지연(400 ms)보다 길게
let scene = await savedScene();
const types = (scene.elements ?? []).map((e) => e.type).sort().join(",");
check("도형 네 개가 자동 저장된다", types === "arrow,ellipse,rectangle,text", types);
const arrow = scene.elements?.find((e) => e.type === "arrow");
check(
  "화살표가 두 도형에 붙는다",
  !!arrow?.startBinding && !!arrow?.endBinding,
);
check(
  "글꼴 고르기에 '더 보기'(구글 글꼴)가 보이지 않는다",
  !(await page.locator("[data-openpopup='fontFamily']").isVisible()),
);
await shot("2-drawn");

// 2-1. 미니맵(원본은 모듈 워커를 쓰지만 file:// 에서는 메인 스레드로 돈다)
await page.keyboard.press("Escape");
await page.locator("[data-testid='minimap-toggle'], .minimap-toggle, button[aria-label*='미니맵'], button[title*='미니맵']").first().click();
await page.waitForTimeout(600);
check("미니맵이 그려진다", (await page.locator(".minimap__canvas").count()) === 1);
await shot("2-minimap");

// 3. 라이브러리: 스티커 16종이 있고, 눌러서 캔버스에 놓인다
await page.locator(".sidebar-trigger, [data-testid='library-trigger'], .default-sidebar-trigger").first().click();
await page.waitForSelector(".library-unit", { timeout: 5000 });
await page.waitForTimeout(500);
// 첫 격자는 "개인 라이브러리"(지금 고른 도형을 넣는 칸), 마지막 격자가 기본 스티커다
const stickers = page.locator(".library-menu-items-container__grid").last().locator(".library-unit");
const units = await stickers.count();
check("'라이브러리 찾기' 단추가 보이지 않는다", !(await page.locator(".library-menu-browse-button").isVisible()));
check("기본 스티커 16종이 라이브러리에 있다", units === 16, `${units}개`);
check(
  "스티커 미리보기에 그림이 들어 있다",
  (await stickers.first().locator("svg image").count()) > 0,
);
await shot("3-library");
await stickers.first().click();
await page.waitForTimeout(700);
scene = await savedScene();
const image = scene.elements?.find((e) => e.type === "image");
check("스티커를 누르면 그림 도형이 놓인다", !!image, image?.fileId);

// 4. 새로 고침 뒤에도 남는다
await page.reload();
await page.waitForSelector(".excalidraw canvas.interactive");
await page.waitForTimeout(800);
const after = await page.evaluate(() =>
  JSON.parse(localStorage.getItem("excalidraw-clone:scene")).elements.length,
);
check("새로 고침해도 도형이 남는다", after === 5, `${after}개`);
await shot("4-reloaded");

// 5. 내보내기: PNG 와 SVG 가 만들어진다(글꼴 서브셋 없이)
await page.locator(".main-menu-trigger").click();
await page.locator("[data-testid='image-export-button']").click();
await page.waitForSelector(".ImageExportModal", { timeout: 5000 });
await page.waitForTimeout(800);
await shot("5-export");
const [download] = await Promise.all([
  page.waitForEvent("download", { timeout: 10000 }),
  page.getByRole("button", { name: "SVG" }).click(),
]);
const svg = fs.readFileSync(await download.path(), "utf8");
check("SVG 로 내보낸다", svg.startsWith("<svg") || svg.includes("<svg"), `${svg.length} 바이트`);
check("SVG 에 글꼴 파일을 넣지 않는다", !svg.includes("@font-face"));
await page.keyboard.press("Escape");

// 6. 언어 전환
await page.locator(".main-menu-trigger").click();
await page.locator(".clone-lang select").selectOption("en");
await page.waitForTimeout(300);
check("영어로 바꿀 수 있다", (await page.locator("html").getAttribute("lang")) === "en");
await shot("6-menu-en");
await page.keyboard.press("Escape");

// 7. 어두운 테마
await page.keyboard.press("Alt+Shift+D");
await page.waitForTimeout(300);
check("어두운 테마로 바뀐다", (await page.locator(".excalidraw.theme--dark").count()) === 1);
await shot("7-dark");

check("콘솔 오류가 없다", errors.length === 0, errors.slice(0, 5).join(" | "));
check("밖으로 나가는 요청이 없다", requests.length === 0, requests.slice(0, 5).join(" | "));

await browser.close();
console.log(failed ? `\n${failed}건 실패` : "\n모두 통과");
process.exit(failed ? 1 : 0);
