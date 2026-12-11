// build.mjs — Excalidraw 소스를 서버 없이 열리는 index.html 한 개로 묶는다.
//
// 흐름: src/main.tsx ──esbuild──▶ JS 한 덩어리 + CSS 한 덩어리 ──▶ src/index.template.html 에 끼워 넣기
//
// file:// 에서는 ES 모듈·동적 import()·fetch·모듈 워커가 막히므로
//   - format: "iife", splitting 없음 → import() 가 번들 안의 함수 호출로 바뀐다
//   - 글꼴·그림은 파일로 두지 않고 data URL 로 넣는다
// C/C++ 의 정적 링크, Go 의 단일 바이너리와 같은 생각이다(의존성을 실행 파일 하나에 다 넣는다).
//
// 사용: ./build.sh               (폐쇄망용: 보관한 패키지를 풀고 이 스크립트를 돌린다)
//       node build.mjs          (압축한 배포용, release/index.html)
//       node build.mjs --dev    (압축하지 않음, 디버깅용, release/index.dev.html)
//       node build.mjs --check  (쓰지 않고, 저장소의 release/index.html 이 지금 소스로 만든 것과 같은지만 본다)

import { sassPlugin } from "esbuild-sass-plugin";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PATCHES, STUBS } from "./build/patches.mjs";

// ── 0. 번들러 고르기 ──────────────────────────────────────────────────────
// 네이티브 esbuild 가 이 플랫폼용으로 보관돼 있으면 그것을 쓰고(빠르고 안정적),
// 없으면 esbuild-wasm 으로 간다. 둘은 API 가 같다. tools/npm_offline.mjs 의 NATIVE 참고.
const loadBundler = async () => {
  try {
    const native = await import("esbuild");
    await native.transform("0"); // 바이너리가 실제로 실행되는지 본다(import 만으로는 알 수 없다)
    return { esbuild: native, kind: "native" };
  } catch {
    return { esbuild: await import("esbuild-wasm"), kind: "wasm" };
  }
};
const { esbuild, kind: bundlerKind } = await loadBundler();

/**
 * esbuild-wasm 은 결과를 자식 프로세스의 표준 출력으로 넘기다 가끔 죽는다("The service was stopped").
 * 입력이 같으면 결과도 같으므로 몇 번 다시 해 본다. 네이티브는 한 번에 끝난다.
 */
const build = async (options) => {
  const tries = bundlerKind === "wasm" ? 4 : 1;
  for (let i = 1; ; i++) {
    try {
      return await esbuild.build(options);
    } catch (e) {
      // 소스 오류(e.errors 가 채워져 있다)는 다시 해도 같으므로 바로 알린다
      if (i >= tries || e.errors?.length) {
        throw e;
      }
      console.warn(`esbuild-wasm 이 멈춰 다시 시도합니다 (${i}/${tries - 1})`);
    }
  }
};

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PKGS = path.join(ROOT, "vendor/excalidraw/packages");
const DEV = process.argv.includes("--dev");
const CHECK = process.argv.includes("--check");

// ── 1. @excalidraw/* 를 복사해 둔 소스로 연결 ─────────────────────────────
// 원본은 pnpm 워크스페이스 + package.json "exports" 의 "excalidraw-source" 조건으로 풀지만,
// 여기서는 워크스페이스가 없으므로 같은 규칙을 직접 구현한다.
//   @excalidraw/excalidraw        → packages/excalidraw/index.tsx
//   @excalidraw/excalidraw/a/b    → packages/excalidraw/a/b.(ts|tsx)
//   @excalidraw/<pkg>             → packages/<pkg>/src/index.ts
//   @excalidraw/<pkg>/a           → packages/<pkg>/src/a.(ts|tsx)
const EXTS = [".ts", ".tsx", "/index.ts", "/index.tsx", ".json", ""];
const resolveFile = (base) => {
  for (const ext of EXTS) {
    const p = base + ext;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      return p;
    }
  }
  return null;
};

const workspacePlugin = {
  name: "excalidraw-workspace",
  setup(b) {
    b.onResolve({ filter: /^@excalidraw\// }, (args) => {
      const [, pkg, ...rest] = args.path.split("/");
      if (!fs.existsSync(path.join(PKGS, pkg))) {
        return null; // 워크스페이스 밖 패키지(예: mermaid-to-excalidraw)는 아래 stub 이 맡는다
      }
      const sub = rest.join("/");
      const base =
        pkg === "excalidraw"
          ? path.join(PKGS, pkg, sub || "index")
          : path.join(PKGS, pkg, "src", sub || "index");
      const file = resolveFile(base);
      if (!file) {
        return { errors: [{ text: `복사한 소스에 없음: ${args.path}` }] };
      }
      return { path: file };
    });
  },
};

// ── 2. 모듈 바꿔치기(stub) 와 줄 단위 패치 ────────────────────────────────
// 복사한 소스는 고치지 않는다. 달라지는 점은 build/patches.mjs 한 곳에 모은다.
//   STUBS   : 모듈 전체를 src/stubs/ 의 파일로 바꾼다(온라인 기능, 글꼴 파일, 글꼴 서브셋 등)
//   PATCHES : 파일 안의 문자열 하나를 바꾼다. 찾는 문자열이 없으면 빌드를 실패시켜
//             원본을 새로 복사했을 때 패치가 조용히 빠지는 일을 막는다.
const norm = (p) => p.split(path.sep).join("/");
const patchPlugin = {
  name: "clone-patches",
  setup(b) {
    // (a) 패키지 이름으로 바꾸는 stub
    b.onResolve({ filter: /.*/ }, (args) => {
      const hit = STUBS.bare[args.path];
      return hit ? { path: path.join(ROOT, hit) } : null;
    });
    // (b) 복사한 소스 안의 파일을 바꾸는 stub: 확장자 없는 상대 경로를 직접 풀어 비교한다
    const fileStubs = new Map(
      Object.entries(STUBS.files).map(([from, to]) => [
        norm(path.join(PKGS, from)),
        path.join(ROOT, to),
      ]),
    );
    const used = new Set();
    b.onResolve({ filter: /^\.\.?\// }, (args) => {
      if (!norm(args.resolveDir).startsWith(norm(PKGS))) {
        return null;
      }
      const file = resolveFile(path.resolve(args.resolveDir, args.path));
      const hit = file && fileStubs.get(norm(file));
      if (hit) {
        used.add(norm(file));
        return { path: hit };
      }
      return null;
    });
    // (c) 문자열 패치
    const patchMap = new Map();
    for (const p of PATCHES) {
      const key = norm(path.join(PKGS, p.file));
      patchMap.set(key, [...(patchMap.get(key) ?? []), p]);
    }
    const applied = new Set();
    b.onLoad({ filter: /\.(ts|tsx)$/ }, (args) => {
      const list = patchMap.get(norm(args.path));
      if (!list) {
        return null;
      }
      let src = fs.readFileSync(args.path, "utf8");
      for (const p of list) {
        // 정확히 한 곳이어야 한다. 없으면 원본이 바뀐 것이고, 여러 곳이면 어디를 바꿀지 모호하다
        const count = src.split(p.find).length - 1;
        if (count !== 1) {
          return {
            errors: [{ text: `패치할 곳이 ${count}곳(1곳이어야 함): ${p.file} — ${p.why}` }],
          };
        }
        // 바꿀 글을 함수로 넘긴다. 문자열로 넘기면 "$&", "$1" 같은 무늬가 특수하게 해석된다
        src = src.replace(p.find, () => p.replace);
        applied.add(p);
      }
      return { contents: src, loader: args.path.endsWith("x") ? "tsx" : "ts" };
    });
    // (d) 번역 보충: 원본 ko-KR.json 은 en.json 보다 늦게 따라와 빈 글이 있다(빠지면 영어가 나온다).
    //     src/locales/ko-KR.extra.json 을 덮어 채우고, 그래도 빠진 열쇠가 있으면 알린다(원본을 새로 복사했을 때).
    const KO = norm(path.join(PKGS, "excalidraw/locales/ko-KR.json"));
    const EN = path.join(PKGS, "excalidraw/locales/en.json");
    const KO_EXTRA = path.join(ROOT, "src/locales/ko-KR.extra.json");
    b.onLoad({ filter: /[\\/]ko-KR\.json$/ }, (args) => {
      if (norm(args.path) !== KO) {
        return null;
      }
      const merge = (base, add) => {
        for (const [k, v] of Object.entries(add)) {
          base[k] = v && typeof v === "object" ? merge(base[k] ?? {}, v) : v;
        }
        return base;
      };
      const ko = merge(JSON.parse(fs.readFileSync(args.path, "utf8")), JSON.parse(fs.readFileSync(KO_EXTRA, "utf8")));
      const missing = [];
      const walk = (en, tr, at) => {
        for (const [k, v] of Object.entries(en)) {
          const key = at ? `${at}.${k}` : k;
          if (v && typeof v === "object") {
            walk(v, tr?.[k], key);
          } else if (tr?.[k] === undefined) {
            missing.push(key);
          }
        }
      };
      walk(JSON.parse(fs.readFileSync(EN, "utf8")), ko, "");
      if (missing.length) {
        console.warn(`⚠ 한국어 번역이 빠진 글 ${missing.length}개(src/locales/ko-KR.extra.json 에 더하세요): ${missing.join(", ")}`);
      }
      return { contents: JSON.stringify(ko), loader: "json" };
    });
    b.onEnd(() => {
      // 한 번도 쓰이지 않은 패치·stub 은 원본 구조가 바뀌었다는 뜻이므로 알린다
      for (const p of PATCHES) {
        if (!applied.has(p)) {
          console.warn(`⚠ 쓰이지 않은 패치: ${p.file} — ${p.why}`);
        }
      }
      for (const key of fileStubs.keys()) {
        if (!used.has(key)) {
          console.warn(`⚠ 쓰이지 않은 stub: ${path.relative(PKGS, key)}`);
        }
      }
    });
  },
};

// ── 2-1. 가상 모듈 "virtual:stickers" ────────────────────────────────────
// assets/stickers/index.json 의 순서대로 PNG 를 data URL 로 넣은 배열을 만든다.
// 스티커를 더하려면 tools/make_assets.py 에 그리는 함수만 더하면 된다(여기는 고칠 것이 없다).
const stickersPlugin = {
  name: "virtual-stickers",
  setup(b) {
    b.onResolve({ filter: /^virtual:stickers$/ }, () => ({
      path: "stickers",
      namespace: "virtual",
    }));
    b.onLoad({ filter: /.*/, namespace: "virtual" }, () => {
      const dir = path.join(ROOT, "assets/stickers");
      const list = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
      const items = list.map((s) => ({
        ...s,
        dataURL: `data:image/png;base64,${fs
          .readFileSync(path.join(dir, `${s.name}.png`))
          .toString("base64")}`,
      }));
      return {
        contents: `export default ${JSON.stringify(items)};`,
        loader: "js",
        watchFiles: list.map((s) => path.join(dir, `${s.name}.png`)),
      };
    });
  },
};

// ── 3. SCSS: 원본 scripts/buildPackage.js 의 precompile 과 같은 일 ───────
// @use "./x" 같은 상대 경로를 file:// 절대 경로로 바꿔 sass 가 찾게 한다.
const resolveScss = (importPath, sourceFile) => {
  for (const ext of [".scss", ".css", ""]) {
    const full = path.resolve(path.dirname(sourceFile), importPath + ext);
    if (fs.existsSync(full)) {
      return full;
    }
    const partial = path.join(path.dirname(full), `_${path.basename(full)}`);
    if (fs.existsSync(partial)) {
      return partial;
    }
  }
  return null;
};
const precompile = (source, sourcePath) =>
  source.replace(/(@use|@forward)\s+["'](\.[^"']+)["']/g, (m, dir, imp) => {
    const r = resolveScss(imp, sourcePath);
    return r ? `${dir} "${pathToFileURL(r).href}"` : m;
  });

// ── 4. 번들 ───────────────────────────────────────────────────────────────
const env = {
  MODE: DEV ? "development" : "production",
  DEV,
  PROD: !DEV,
  VITE_APP_ENABLE_TRACKING: "false",
  // 온라인 주소는 모두 비운다. 이 파일은 어떤 서버에도 접속하지 않는다.
  VITE_APP_LIBRARY_URL: "",
  VITE_APP_LIBRARY_BACKEND: "",
  VITE_APP_PLUS_LP: "",
};

const t0 = Date.now();
const result = await build({
  absWorkingDir: ROOT,
  entryPoints: { app: "src/main.tsx" },
  outdir: "out", // write:false 이므로 실제로 쓰이지 않는다(출력 파일 이름을 정할 뿐)
  write: false,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  minify: !DEV,
  legalComments: "none",
  jsx: "automatic",
  metafile: true,
  define: {
    "import.meta.env": JSON.stringify(env),
    "process.env.NODE_ENV": JSON.stringify(env.MODE),
  },
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  plugins: [stickersPlugin, patchPlugin, workspacePlugin, sassPlugin({ precompile })],
  logLevel: "warning",
  logOverride: {
    // 미니맵 워커는 import.meta.url 로 자기 주소를 얻는데, 한 덩어리(IIFE)에는 그것이 없다.
    // 원본이 이때 메인 스레드로 그리도록 짜여 있으므로(검사에서 확인) 의도된 경고다
    "empty-import-meta": "silent",
  },
});

const out = (ext) =>
  result.outputFiles.find((f) => f.path.endsWith(ext))?.text ?? "";
// ── 5. HTML 에 안전하게 끼우기 ────────────────────────────────────────────
// HTML 파서는 <script> 의 내용을 JS 로 읽지 않고 글자로만 훑는다. 이때 문제가 되는 무늬는 둘이다.
//   "</script" : 그 자리에서 스크립트가 끝난다.
//   "<!--"     : "이스케이프" 상태로 들어간다. 그 뒤에 "<script" 가 오면 "이중 이스케이프" 상태가 되고,
//                그 상태에서는 진짜 "</script>" 도 스크립트를 닫지 못해 페이지 전체가 깨진다.
//                (원본에 SVG 주석 "<!-- payload-start -->" 같은 문자열이 있다)
// 두 무늬 모두 esbuild 출력에서는 문자열·정규식·템플릿 안에만 나온다(코드로는 만들지 않는다).
// 그 세 곳 모두에서 "\x3C" 는 "<" 와 같은 뜻이므로 첫 글자만 바꾼다.
// ("<\/script" 같은 방식은 정규식의 u 플래그에서 문법 오류가 될 수 있어 쓰지 않는다)
const escapeForScript = (code) =>
  code.replace(/<(?=\/script|!--)/gi, "\\x3C");
const js = escapeForScript(out(".js"));
// <style> 안에서는 "</style" 만 문제다. CSS 문자열 안에서 "\3C " 는 "<" 다
const css = out(".css").replace(/<(?=\/style)/gi, "\\3C ");
for (const [name, text, bad] of [
  ["JS", js, /<\/script|<!--/i],
  ["CSS", css, /<\/style/i],
]) {
  const m = text.match(bad);
  if (m) {
    throw new Error(`${name} 에 HTML 을 깨뜨리는 무늬가 남음: ${m[0]}`);
  }
}

// 밖을 가리키는 url() 이 CSS 에 남아 있으면 file:// 에서 깨지므로 빌드에서 잡는다
const externalUrl = css.match(/url\((?!["']?data:)[^)]*\)/);
if (externalUrl) {
  throw new Error(`CSS 에 data: 가 아닌 url() 이 남음: ${externalUrl[0]}`);
}

const icon = fs.readFileSync(path.join(ROOT, "assets/icon-32.png"));
// 치환 문자열의 "$&" 같은 특수 무늬를 피하려고 함수로 넘긴다(JS 번들에 "$" 가 많다)
const html = fs
  .readFileSync(path.join(ROOT, "src/index.template.html"), "utf8")
  .replace("/*__CSS__*/", () => css)
  .replace("/*__JS__*/", () => js)
  .replace("__ICON__", () => `data:image/png;base64,${icon.toString("base64")}`);

const target = path.join(ROOT, "release", DEV ? "index.dev.html" : "index.html");
if (CHECK) {
  // gamemaker 의 tools/build_runtime.py --check 와 같은 일: 커밋한 결과물이 소스보다 오래되지 않았는가
  const committed = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
  if (committed !== html) {
    console.error(`✘ ${path.relative(ROOT, target)} 이 지금 소스로 만든 것과 다릅니다. ./build.sh 로 다시 만들어 커밋하세요.`);
    process.exit(1);
  }
  console.log(`✔ ${path.relative(ROOT, target)} 이 소스와 같습니다.`);
  process.exit(0);
}
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, html);

// 무엇이 용량을 차지하는지 요약(--dev 가 아닐 때 압축 후 크기)
const inputs = Object.entries(
  result.metafile.outputs["out/app.js"]?.inputs ?? {},
);
const groups = {};
for (const [file, { bytesInOutput }] of inputs) {
  const m = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  const key = m
    ? `npm:${m[1]}`
    : file.startsWith("vendor/")
    ? "excalidraw 소스"
    : "이 프로젝트(src, assets)";
  groups[key] = (groups[key] ?? 0) + bytesInOutput;
}
const top = Object.entries(groups).sort((a, b) => b[1] - a[1]).slice(0, 8);
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
console.log(`✔ ${path.relative(ROOT, target)}  [esbuild ${bundlerKind}]  ${kb(html.length)}  (JS ${kb(js.length)}, CSS ${kb(css.length)})  ${Date.now() - t0} ms`);
for (const [k, v] of top) {
  console.log(`   ${kb(v).padStart(8)}  ${k}`);
}
