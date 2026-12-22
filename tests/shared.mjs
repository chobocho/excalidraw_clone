// 공유 서버를 띄우고 사용자 여러 명(브라우저 문맥 여럿)으로 실제로 써 보는 검사.
//
//   node tests/shared.mjs          (release/index.html 을 먼저 빌드해 두어야 한다)
//
// 사내 사이트의 프록시 대신, 브라우저 문맥마다 신원 헤더(X-User-Id, X-User-Dept)를 붙인다(extraHTTPHeaders).
// 서버는 127.0.0.1 에서 오는 헤더를 믿으므로 프록시를 거친 것과 같다.
// 조직도는 server/org.sample.json: 본사 ─ 개발본부 ─ 개발1팀(kim, lee) · 개발2팀(park) / 영업본부.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "excalidraw-shared-"));
const PORT = 18000 + Math.floor(Math.random() * 1000);
const STATIC_PORT = PORT + 1000;
const BASE = `http://127.0.0.1:${PORT}/`;

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "✔" : "✘"} ${name}${detail ? ` — ${detail}` : ""}`);
  failed += ok ? 0 : 1;
};
const section = (name) => console.log(`\n· ${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** fn() 이 참이 될 때까지 기다린다(최대 timeout). 마지막 값을 돌려준다 */
const until = async (fn, timeout = 8000, step = 100) => {
  const end = Date.now() + timeout;
  let v;
  while (Date.now() < end) {
    v = await fn();
    if (v) {
      return v;
    }
    await sleep(step);
  }
  return v;
};

// ── 서버들 ──────────────────────────────────────────────────────────────
const procs = [];
const start = (args, opts) => {
  const p = spawn("python3", args, { stdio: ["ignore", "ignore", "pipe"], ...opts });
  let log = "";
  p.stderr.on("data", (d) => (log += d));
  p.log = () => log;
  procs.push(p);
  return p;
};
const app = start(
  [
    "-m", "excalidraw_server",
    "--port", String(PORT),
    "--db", `sqlite://${TMP}/shared.db`,
    "--directory", `static:${ROOT}/server/org.sample.json`,
    "--index", `${ROOT}/release/index.html`,
  ],
  { cwd: path.join(ROOT, "server") },
);
// API 가 없는 평범한 웹 서버(nginx 에 index.html 만 올린 경우와 같다)
start(["-m", "http.server", String(STATIC_PORT), "--bind", "127.0.0.1", "--directory", path.join(ROOT, "release")]);
const cleanup = () => {
  procs.forEach((p) => p.kill());
  fs.rmSync(TMP, { recursive: true, force: true });
};
process.on("exit", cleanup);

const up = await until(async () => {
  try {
    return (await fetch(`${BASE}api/health`)).ok && (await fetch(`http://127.0.0.1:${STATIC_PORT}/`)).ok;
  } catch {
    return false;
  }
}, 10000);
if (!up) {
  console.error("서버가 뜨지 않았습니다\n" + app.log());
  process.exit(1);
}

/** 서버 상태를 직접 들여다본다(사람 대신 API 로) */
const serverGet = async (user, dept, p) => {
  const r = await fetch(BASE + p, { headers: { "X-User-Id": user, "X-User-Dept": dept } });
  return r.ok ? r.json() : null;
};
const typesOf = (els) =>
  (els ?? []).filter((e) => !e.isDeleted).map((e) => e.type).sort().join(",");

// ── 브라우저 ────────────────────────────────────────────────────────────
const browser = await chromium.launch();
const errors = [];

const userContext = async (user, dept) => {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: "ko-KR",
    extraHTTPHeaders: user ? { "X-User-Id": user, "X-User-Dept": dept } : {},
  });
  // Chromium 의 파일 시스템 API 대화 상자는 머리 없는 브라우저에서 누를 수 없다.
  // 지우면 <input type=file> 로 바뀌어 Playwright 의 filechooser 로 파일을 고를 수 있다
  await ctx.addInitScript(() => {
    delete window.showOpenFilePicker;
    delete window.showSaveFilePicker;
  });
  return ctx;
};

const openPage = async (ctx, url) => {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    // 일부러 막거나 없는 주소(404·끊김)에서 나는 "자원 불러오기 실패" 는 검사 대상이 아니다
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) {
      errors.push(m.text());
    }
  });
  await page.goto(url);
  await page.waitForSelector(".excalidraw canvas.interactive", { timeout: 15000 });
  return page;
};

const syncSetting = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const q = indexedDB.open("excalidraw-clone");
        q.onsuccess = () => {
          const db = q.result;
          if (!db.objectStoreNames.contains("settings")) {
            resolve(null);
            return;
          }
          const r = db.transaction("settings").objectStore("settings").get("sync");
          r.onsuccess = () => {
            db.close();
            resolve(r.result ?? null);
          };
        };
      }),
  );
const badge = async (page) => {
  const b = page.getByTestId("sync-badge");
  return (await b.count()) ? (await b.innerText()).replace(/\s+/g, " ").trim() : "";
};
const waitBadge = (page, re, timeout = 8000) => until(async () => re.test(await badge(page)) && (await badge(page)), timeout);
const menu = async (page, testId) => {
  await page.getByTestId("main-menu-trigger").click();
  await page.getByTestId(testId).click();
};
const drag = async (page, x0, y0, x1, y1) => {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
};
const draw = async (page, key, x, y) => {
  await page.keyboard.press("Escape");
  await page.keyboard.press(key);
  await drag(page, x, y, x + 120, y + 80);
  await page.keyboard.press("Escape");
};
/** 이 사용자의 브라우저에 남은 공유 게시물 캐시(서버와 맞춘 뒤의 도형) */
const cacheTypes = (page, user, sid) =>
  page.evaluate(
    ([k]) => {
      const c = JSON.parse(localStorage.getItem(k) ?? "null");
      return c ? c.elements.filter((e) => !e.isDeleted).map((e) => e.type).sort().join(",") : "";
    },
    [`excalidraw-clone:shared:${user}:${sid}`],
  );
const localTypes = (page) =>
  page.evaluate(() =>
    (JSON.parse(localStorage.getItem("excalidraw-clone:scene") ?? "{}").elements ?? []).map((e) => e.type).sort().join(","),
  );

/**
 * 무작위 점으로 된 PNG(압축되지 않아 크기를 맞추기 쉽다)를 만들어 클립보드 붙여넣기로 넣는다. 실제 파일 크기를 돌려준다.
 * 폭 1000px 이하라 Excalidraw 가 줄이지 않으므로, 편집기에 들어가는 크기 = 이 크기다.
 */
const pasteNoise = (page, bytes) =>
  page.evaluate(async (bytes) => {
    const w = 1000;
    const make = (h) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const img = new ImageData(w, h);
      for (let i = 0; i < img.data.length; i += 65536) {
        crypto.getRandomValues(img.data.subarray(i, i + 65536));
      }
      c.getContext("2d").putImageData(img, 0, 0);
      return new Promise((r) => c.toBlob(r, "image/png"));
    };
    let h = Math.max(1, Math.round(bytes / (w * 4)));
    let blob = await make(h);
    h = Math.max(1, Math.round((h * bytes) / blob.size)); // 한 번 보정한다(점 하나 ≈ 4바이트)
    blob = await make(h);
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "noise.png", { type: "image/png" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
    return blob.size;
  }, bytes);

// ════════════════════════════════════════════════════════════════════════
section("API 가 없는 웹 서버에 올린 경우");
{
  const ctx = await userContext(null);
  let t0 = Date.now();
  const page = await openPage(ctx, `http://127.0.0.1:${STATIC_PORT}/index.html`);
  const st = await until(async () => (await syncSetting(page))?.on === false && (await syncSetting(page)), 5000);
  check("404 를 받으면 동기화를 끈다", st?.reason === "no-server", JSON.stringify(st));
  check("기다리지 않고 바로 끈다(2초 제한까지 가지 않음)", Date.now() - t0 < 2000 + 1500, `${Date.now() - t0}ms(페이지 열기 포함)`);
  check("오른쪽 위 공유 배지가 없다", (await page.getByTestId("sync-badge").count()) === 0);
  const asked = [];
  page.on("request", (r) => r.url().includes("/api/") && asked.push(r.url()));
  await page.reload();
  await page.waitForSelector(".excalidraw canvas.interactive");
  await sleep(500);
  check("다시 열면 서버에 묻지 않는다", asked.length === 0, asked.join(" "));
  await ctx.close();
}

// ════════════════════════════════════════════════════════════════════════
section("응답 없는 서버");
const kimCtx = await userContext("kim", "DEV1");
const kim = await kimCtx.newPage();
{
  kim.on("pageerror", (e) => errors.push(String(e)));
  // api/me 에 답하지 않는다(요청이 매달린다). 2초 뒤 꺼져야 한다
  await kim.route("**/api/me", () => {});
  const t0 = Date.now();
  await kim.goto(BASE);
  await kim.waitForSelector(".excalidraw canvas.interactive", { timeout: 15000 });
  const st = await until(async () => (await syncSetting(kim))?.on === false && (await syncSetting(kim)), 6000, 50);
  const ms = Date.now() - t0;
  check("2초 안에 답이 없으면 동기화를 끄고 기억한다", st?.reason === "no-server", JSON.stringify(st));
  check("끄는 시점은 약 2초 뒤", ms >= 1900 && ms < 4500, `${ms}ms(페이지 열기 포함)`);
  check("꺼졌다고 알린다", /응답하지 않아/.test(await kim.locator(".Toast").innerText().catch(() => "")));
  await kim.unroute("**/api/me");
  await menu(kim, "sync-toggle"); // 사용자가 다시 켠다
  check("사용자가 켜면 다시 시도해 연결한다", !!(await waitBadge(kim, /로컬 그림/)), await badge(kim));
  const st2 = await syncSetting(kim);
  check("켜짐을 기억한다", st2?.on === true && st2.reason === "user", JSON.stringify(st2));
}

// ════════════════════════════════════════════════════════════════════════
section("게시물 올리기와 권한");
let sid = "";
const leeCtx = await userContext("lee", "DEV1");
const parkCtx = await userContext("park", "DEV2");
let lee;
{
  await kim.mouse.click(640, 400);
  await draw(kim, "r", 300, 250);
  await until(async () => (await localTypes(kim)) === "rectangle");
  await kim.getByTestId("sync-badge").click();
  await kim.getByPlaceholder("제목").fill("설계도");
  await kim.getByRole("button", { name: "올리기" }).click();
  check("올리면 배지에 제목과 동기화 상태가 보인다", !!(await waitBadge(kim, /설계도.*동기화됨/)), await badge(kim));
  sid = new URL(kim.url()).hash.replace("#scene=", "");
  check("주소에 게시물 링크가 붙는다", sid.length > 10, kim.url());
  const doc = await until(async () => {
    const d = await serverGet("kim", "DEV1", `api/scenes/${sid}`);
    return typesOf(d?.elements) === "rectangle" && d;
  });
  check("서버에 도형이 저장된다", typesOf(doc?.elements) === "rectangle", typesOf(doc?.elements));

  const park = await openPage(parkCtx, `${BASE}#scene=${sid}`);
  await until(async () => /열 수 없습니다/.test(await park.locator(".Toast").innerText().catch(() => "")));
  check("권한이 없는 사람(개발2팀)은 열 수 없다", /열 수 없습니다/.test(await park.locator(".Toast").innerText().catch(() => "")));
  check("그 사람은 자기 로컬 그림으로 남는다", /로컬 그림/.test(await badge(park)), await badge(park));

  // 소유자가 개발1팀에 읽기 권한을 준다(조직도 찾기로)
  await menu(kim, "open-acl");
  await kim.getByTestId("acl-search").fill("개발");
  await kim.getByTestId("acl-hits").getByRole("button", { name: /이개발/ }).waitFor();
  const hitText = await kim.getByTestId("acl-hits").innerText();
  check("찾기 결과에 소유자 자신은 없다(같은 부서 사람은 있음)", !/kim ·/.test(hitText) && /lee ·/.test(hitText), hitText.replace(/\s+/g, " "));
  await kim.getByTestId("acl-search").fill("개발1");
  await kim.getByTestId("acl-hits").getByRole("button", { name: /개발1팀/ }).first().click();
  await kim.getByRole("button", { name: "저장" }).click();
  const acl = await until(async () => {
    const a = await serverGet("kim", "DEV1", `api/scenes/${sid}/acl`);
    return a?.length === 1 && a;
  });
  check("부서 권한이 저장된다", JSON.stringify(acl) === '[{"kind":"dept","principal":"DEV1","perm":"read"}]', JSON.stringify(acl));

  lee = await openPage(leeCtx, `${BASE}#scene=${sid}`);
  check("같은 부서 사람은 링크로 연다(보기 전용)", !!(await waitBadge(lee, /설계도.*보기 전용/)), await badge(lee));
  check("보기 전용이면 도구 막대가 없다", (await lee.locator(".App-toolbar").count()) === 0);
  check("보기 전용인 사람에게도 그림이 온다", (await until(() => cacheTypes(lee, "lee", sid))) === "rectangle");

  // lee 에게 쓰기 권한을 따로 준다(사용자 권한이 부서 권한보다 높으면 높은 쪽)
  await menu(kim, "open-acl");
  await kim.getByTestId("acl-search").fill("이개발");
  await kim.getByTestId("acl-hits").getByRole("button", { name: /이개발/ }).click();
  await kim.getByLabel("lee", { exact: true }).selectOption("write");
  await kim.getByRole("button", { name: "저장" }).click();
  check("권한이 바뀌면 리비전이 같아도 상대에게 전해진다(보기 전용 해제)", !!(await waitBadge(lee, /설계도.*동기화됨/)), await badge(lee));
  check("도구 막대가 생긴다", (await until(async () => (await lee.locator(".App-toolbar").count()) === 1)) === true);

  await lee.mouse.click(640, 600);
  await draw(lee, "o", 600, 250);
  const both = await until(async () => {
    const d = await serverGet("kim", "DEV1", `api/scenes/${sid}`);
    return typesOf(d?.elements) === "ellipse,rectangle" && typesOf(d?.elements);
  });
  check("쓰기 권한자가 그린 것이 서버에 저장된다", both === "ellipse,rectangle", String(both));
  check("소유자 화면에도 온다", (await until(async () => (await cacheTypes(kim, "kim", sid)) === "ellipse,rectangle")) === true);
}

// ════════════════════════════════════════════════════════════════════════
section("두 사람이 동시에 그리기");
{
  await Promise.all([draw(kim, "d", 300, 450), draw(lee, "l", 650, 450)]);
  const all = "diamond,ellipse,line,rectangle";
  const got = await until(async () => typesOf((await serverGet("kim", "DEV1", `api/scenes/${sid}`))?.elements) === all, 12000);
  check("둘 다 남는다(충돌하면 합쳐서 다시 올린다)", got === true, typesOf((await serverGet("kim", "DEV1", `api/scenes/${sid}`))?.elements));
  check("두 화면이 같아진다", (await until(async () => (await cacheTypes(kim, "kim", sid)) === all && (await cacheTypes(lee, "lee", sid)) === all, 8000)) === true);
}

// ════════════════════════════════════════════════════════════════════════
section("오프라인");
{
  await kim.route("**/api/scenes/**", (r) => r.abort()); // 서버에 닿지 않는다
  await draw(kim, "a", 300, 620);
  check("끊기면 배지가 오프라인을 알린다", !!(await waitBadge(kim, /오프라인/)), await badge(kim));
  const pending = await kim.evaluate(([k]) => JSON.parse(localStorage.getItem(k)).pending, [`excalidraw-clone:shared:kim:${sid}`]);
  check("못 올린 변경을 브라우저에 남긴다", pending === true);
  check("서버에는 아직 없다", !typesOf((await serverGet("kim", "DEV1", `api/scenes/${sid}`))?.elements).includes("arrow"));
  await kim.unroute("**/api/scenes/**");
  const back = await until(async () => typesOf((await serverGet("kim", "DEV1", `api/scenes/${sid}`))?.elements).includes("arrow"), 15000);
  check("연결이 돌아오면 올린다", back === true);
  check("배지가 동기화됨으로 돌아온다", !!(await waitBadge(kim, /동기화됨/)), await badge(kim));
  check("다른 사람에게도 간다", (await until(async () => (await cacheTypes(lee, "lee", sid)).includes("arrow"), 8000)) === true);
}

// ════════════════════════════════════════════════════════════════════════
section("그림 파일");
{
  const png = path.join(ROOT, "assets/logo.png");
  await kim.keyboard.press("Escape");
  // 파일 선택 창 가로채기는 듣는 쪽을 단 뒤 브라우저에 비동기로 켜진다. 켜지기 전에 "9" 가 먼저 닿으면
  // 헤드리스 Chromium 이 선택 창을 바로 취소하고(편집기는 선택 도구로 돌아감) 이벤트가 오지 않는다.
  // 같은 연결로 한 번 왕복(evaluate)해 가로채기가 켜진 뒤에 누른다.
  const chooserP = kim.waitForEvent("filechooser");
  await kim.evaluate(() => 0);
  await kim.keyboard.press("9");
  const chooser = await chooserP;
  await chooser.setFiles(png);
  await sleep(300);
  await kim.mouse.click(1000, 300); // 커서에 붙은 그림을 놓는다
  const fileOk = await until(async () => {
    const d = await serverGet("kim", "DEV1", `api/scenes/${sid}`);
    const img = d?.elements.find((e) => e.type === "image" && !e.isDeleted && e.fileId);
    if (!img) {
      return false;
    }
    const r = await fetch(`${BASE}api/scenes/${sid}/files/${img.fileId}`, { headers: { "X-User-Id": "lee", "X-User-Dept": "DEV1" } });
    return r.ok && r.headers.get("content-type")?.startsWith("image/") && img.fileId;
  }, 12000);
  check("그림과 그 파일이 서버에 올라간다", !!fileOk, String(fileOk));
  const leeGot = await until(
    () => lee.evaluate(() => performance.getEntriesByType("resource").some((e) => e.name.includes("/files/"))),
    8000,
  );
  check("다른 사람의 화면이 그림 파일을 받아 간다", leeGot === true);
  const parkStatus = (await fetch(`${BASE}api/scenes/${sid}/files/${fileOk}`, { headers: { "X-User-Id": "park", "X-User-Dept": "DEV2" } })).status;
  check("권한이 없는 사람은 파일도 못 받는다", parkStatus === 404, String(parkStatus));
}

// ════════════════════════════════════════════════════════════════════════
section("그림 파일이 거절되거나 느리거나 못 받았을 때");
{
  const imageIds = async () =>
    ((await serverGet("kim", "DEV1", `api/scenes/${sid}`))?.elements ?? [])
      .filter((e) => e.type === "image" && !e.isDeleted && e.fileId)
      .map((e) => e.fileId);
  const fileOnServer = async (fid) =>
    (await fetch(`${BASE}api/scenes/${sid}/files/${fid}`, { headers: { "X-User-Id": "kim", "X-User-Dept": "DEV1" } })).ok;
  /** 새 그림 하나(무작위 점이라 매번 다른 파일)를 붙여 넣고, 서버에 새로 생긴 그림 도형의 파일 id 를 돌려준다 */
  const pasteNew = async (bytes, timeout = 15000) => {
    const before = new Set(await imageIds());
    await kim.mouse.move(400 + Math.random() * 400, 500);
    await pasteNoise(kim, bytes);
    return until(async () => (await imageIds()).find((id) => !before.has(id)), timeout);
  };

  // 1) 사내 프록시의 본문 크기 제한(nginx 기본 1MB 등)처럼 그림 올리기만 413 으로 막힌다
  await kim.route("**/files/**", (r) =>
    r.request().method() === "PUT"
      ? r.fulfill({ status: 413, contentType: "text/html", body: "<html>413 Request Entity Too Large</html>" })
      : r.continue(),
  );
  const fid = await pasteNew(300 * 1024);
  check("그림 올리기가 거절돼도 장면(도형)은 저장된다", !!fid, String(fid));
  await draw(kim, "r", 900, 600);
  const rects = await until(
    async () => typesOf((await serverGet("kim", "DEV1", `api/scenes/${sid}`))?.elements).split(",").filter((t) => t === "rectangle").length >= 2,
    10000,
  );
  check("그 뒤에 그린 도형도 계속 올라간다", rects === true);
  check("거절됐다고 알린다", /올리지 못했/.test(await kim.locator(".Toast").innerText().catch(() => "")), await kim.locator(".Toast").innerText().catch(() => ""));
  await kim.unroute("**/files/**");
  check("막힘이 풀리면 다시 고치지 않아도 그림을 올린다", (await until(() => fid && fileOnServer(fid), 20000)) === true);

  // 2) 느린 망: 그림 올리기가 20초(보통 요청 제한)보다 오래 걸려도 끊지 않는다
  await kim.route("**/files/**", async (r) => {
    if (r.request().method() === "PUT") {
      await sleep(23000);
    }
    await r.continue().catch(() => {}); // 브라우저가 이미 끊었으면 할 일이 없다
  });
  const slow = await pasteNew(700 * 1024, 45000); // 그림을 다 올린 뒤에야 장면을 저장한다(남이 빈 그림 틀을 보지 않게)
  check("느린 그림 올리기도 끝까지 기다려 올린다", (await until(() => slow && fileOnServer(slow), 45000, 500)) === true, String(slow));
  await kim.unroute("**/files/**");

  // 3) 받는 쪽: 처음 받기가 실패해도(일시적인 끊김) 남이 다시 고치기를 기다리지 않고 다시 받는다
  let failedOnce = false;
  const leeGot = [];
  lee.on("response", (r) => r.url().includes("/files/") && r.status() === 200 && leeGot.push(r.url()));
  await lee.route("**/files/**", (r) => {
    if (!failedOnce && r.request().method() === "GET") {
      failedOnce = true;
      return r.abort("connectionreset");
    }
    return r.continue();
  });
  const third = await pasteNew(200 * 1024);
  check("받는 쪽의 첫 받기는 실패했다(시험 조건)", (await until(() => failedOnce, 10000)) === true);
  check("받는 쪽이 스스로 다시 받는다", (await until(() => third && leeGot.some((u) => u.includes(third)), 20000)) === true);
  await lee.unroute("**/files/**");
}

// ════════════════════════════════════════════════════════════════════════
section("로컬 그림으로 돌아가기와 동기화 끄기");
{
  check("공유 게시물의 내용이 로컬 그림에 섞이지 않았다", (await localTypes(kim)) === "rectangle", await localTypes(kim));
  await menu(kim, "back-to-local");
  check("로컬 그림으로 돌아온다", !!(await waitBadge(kim, /^로컬 그림$/)), await badge(kim));
  check("주소의 게시물 링크가 지워진다", !kim.url().includes("#scene="), kim.url());
  await menu(kim, "sync-toggle"); // 끈다
  const st = await until(async () => (await syncSetting(kim))?.on === false && (await syncSetting(kim)));
  check("사용자가 끄면 꺼짐(user)을 기억한다", st?.reason === "user", JSON.stringify(st));
  check("배지가 사라진다", (await kim.getByTestId("sync-badge").count()) === 0);
  const asked = [];
  kim.on("request", (r) => r.url().includes("/api/") && asked.push(r.url()));
  await kim.reload();
  await kim.waitForSelector(".excalidraw canvas.interactive");
  await sleep(500);
  check("꺼 두면 다시 열어도 서버에 묻지 않는다", asked.length === 0, asked.join(" "));
}

// ════════════════════════════════════════════════════════════════════════
section("전체");
check("페이지 오류·콘솔 오류가 없다", errors.length === 0, errors.slice(0, 5).join(" | "));

await browser.close();
console.log(failed ? `\n${failed}건 실패` : "\n모두 통과");
process.exit(failed ? 1 : 0);
