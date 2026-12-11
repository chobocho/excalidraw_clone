// 폐쇄망 빌드용 npm 패키지 보관함.
//
//   node tools/npm_offline.mjs fetch     (인터넷 되는 곳에서) package-lock.json 의 패키지를 vendor/npm/*.tgz 로 받는다(npm pack)
//   node tools/npm_offline.mjs install   (폐쇄망에서) vendor/npm/*.tgz 를 node_modules/ 에 푼다. npm 도, 네트워크도 쓰지 않는다
//
// gamemaker 의 tools/build_runtime.py 가 typescript tgz 를 저장소에 두고 해시를 확인한 뒤 풀어 쓰는 것과 같은 방식이다.
// 여기서는 패키지가 140개쯤이라 목록과 해시를 따로 적지 않고 package-lock.json 을 그대로 믿을 근거로 쓴다:
// 잠금 파일의 "integrity"(SHA-512)와 tgz 의 해시가 다르면 풀지 않는다.
//
// Node.js 표준 모듈만 쓴다(tar 풀기도 직접 한다). 그래야 폐쇄망에서 이 스크립트를 돌리려고
// 또 다른 패키지를 받아야 하는 닭과 달걀 문제가 생기지 않는다.
//
// 받기(fetch)는 "npm pack" 에 맡긴다. Node 의 fetch 는 HTTPS_PROXY 를 따르지 않지만 npm 은
// .npmrc 의 proxy·registry(사내 미러) 설정을 따르므로, 회사망에서도 npm install 이 되는 곳이면 받아진다.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const STORE = path.join(ROOT, "vendor/npm");
const MODULES = path.join(ROOT, "node_modules");
const STAMP = path.join(MODULES, ".offline-stamp");
/** npm pack 한 번에 넘길 패키지 수. Windows 명령줄 길이(8191자) 안에 들게 한다 */
const PACK_CHUNK = 40;
const LOCK = path.join(ROOT, "package-lock.json");

/**
 * 네이티브 esbuild 바이너리를 보관할 플랫폼("<process.platform>-<process.arch>").
 * 번들러는 두 가지를 다 보관한다:
 *   - esbuild (네이티브, Go 로 짠 실행 파일): 빠르고(약 1초) 안정적이지만 운영체제·CPU 마다 파일이 다르다(각 3~4 MB)
 *   - esbuild-wasm (WebAssembly): 어디서나 돌지만 4배쯤 느리고, 자식 프로세스의 표준 출력으로 결과를 넘기다
 *     가끔 실패한다. 아래 목록에 없는 플랫폼에서만 예비로 쓴다(build.mjs 가 다시 시도한다).
 * 다른 플랫폼이 필요하면 여기에 더하고 fetch 를 다시 돌린다.
 */
const NATIVE = ["linux-x64", "linux-arm64", "win32-x64", "darwin-arm64", "darwin-x64"];
const HERE = `${process.platform}-${process.arch}`;

/**
 * 보관하지 않을 패키지: optional 로 표시된 운영체제별 바이너리(fsevents, 목록 밖의 @esbuild/*).
 * 없어도 동작한다.
 */
const skipped = (key, meta) =>
  meta.optional && !NATIVE.some((p) => key === `node_modules/@esbuild/${p}`);

/** 보관은 하지만 이 컴퓨터에는 풀지 않을 패키지: 다른 플랫폼의 esbuild 바이너리 */
const foreign = (p) => p.name.startsWith("@esbuild/") && p.name !== `@esbuild/${HERE}`;

const packages = () => {
  const lock = JSON.parse(fs.readFileSync(LOCK, "utf8"));
  return Object.entries(lock.packages)
    .filter(([key, meta]) => key && !skipped(key, meta))
    .map(([key, meta]) => ({
      dir: key, // 예: node_modules/@radix-ui/react-menu
      name: key.slice(key.lastIndexOf("node_modules/") + 13),
      version: meta.version,
      integrity: meta.integrity,
    }));
};

/** 보관 파일 이름. "@scope/name" 의 "/" 는 파일 이름에 쓸 수 없어 "+" 로 바꾼다. */
const tgzPath = (p) =>
  path.join(STORE, `${p.name.replace("/", "+")}-${p.version}.tgz`);

/**
 * 잠금 파일의 integrity 와 버퍼의 해시를 견준다(Subresource Integrity 형식).
 * "sha512-<base64>" 하나가 보통이지만 공백으로 여러 개가 올 수 있다. 그중 가장 강한 것으로 본다.
 */
const STRENGTH = { sha512: 3, sha384: 2, sha256: 1 };
const verify = (buf, integrity) => {
  const best = integrity
    .split(/\s+/)
    .map((token) => {
      const dash = token.indexOf("-"); // base64 에는 "-" 가 없으므로 첫 "-" 가 경계다
      return { algo: token.slice(0, dash), digest: token.slice(dash + 1) };
    })
    .filter((h) => STRENGTH[h.algo])
    .sort((a, b) => STRENGTH[b.algo] - STRENGTH[a.algo])[0];
  return !!best && crypto.createHash(best.algo).update(buf).digest("base64") === best.digest;
};

// ── tar 풀기 ────────────────────────────────────────────────────────────
// tar 는 512바이트 블록의 나열이다: [헤더 1블록][내용 ceil(size/512)블록] 이 반복되고 0 으로 찬 블록으로 끝난다.
// 헤더에서 쓰는 칸: 이름(0..100), 모드(100..108), 크기(124..136, 8진수 글자), 종류(156), 이름 앞부분(345..500, ustar).
// npm 의 tgz 는 모든 경로가 "package/" 같은 맨 위 폴더 하나 아래에 있으므로 첫 마디를 떼고 dest 아래에 쓴다.
const untar = (tar, dest) => {
  const text = (from, to) => {
    const end = tar.indexOf(0, from);
    return tar.toString("utf8", from, end === -1 || end > to ? to : end);
  };
  let longName = null; // GNU 'L' 또는 pax 'x' 헤더가 알려 준, 다음 파일의 긴 이름
  for (let off = 0; off + 512 <= tar.length; ) {
    if (tar[off] === 0) {
      break; // 끝 표시
    }
    const head = off; // 이 항목의 헤더 블록 시작
    const size = parseInt(text(head + 124, head + 136).trim() || "0", 8);
    const type = String.fromCharCode(tar[head + 156] || 48); // 옛 tar 는 일반 파일을 NUL 로 적는다 → "0"
    const data = tar.subarray(head + 512, head + 512 + size);
    off = head + 512 + Math.ceil(size / 512) * 512; // 다음 헤더로

    if (type === "L") {
      longName = data.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (type === "x") {
      // pax 레코드: "<길이> path=<값>\n"
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString("utf8"));
      longName = m ? m[1] : longName;
      continue;
    }
    const prefix = text(head + 345, head + 500);
    const short = text(head, head + 100);
    const name = longName ?? (prefix ? `${prefix}/${short}` : short);
    longName = null;
    if (type !== "0") {
      continue; // 폴더·링크 등은 건너뛴다(폴더는 파일을 쓸 때 만든다)
    }
    const rel = name.split("/").slice(1).join("/");
    const target = path.resolve(dest, rel);
    // "../" 로 dest 밖에 쓰려는 항목을 막는다(tar 경로 탈출)
    if (!rel || !target.startsWith(path.resolve(dest) + path.sep)) {
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    // 실행 권한(모드 칸 100..108, 8진수)이 있으면 살린다. esbuild 바이너리가 실행 파일이다
    if (parseInt(text(head + 100, head + 108).trim() || "0", 8) & 0o111) {
      fs.chmodSync(target, 0o755);
    }
  }
};

// ── fetch ───────────────────────────────────────────────────────────────
/** npm 을 돌린다. Windows 에서는 npm 이 npm.cmd 라 셸을 거쳐야 한다(Node 18.20.2 부터 .cmd 직접 실행 금지) */
const npm = (args, cwd) =>
  execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "inherit"], // 진행 메시지(stderr)는 그대로 보여 준다
    maxBuffer: 64 << 20,
  });

const fetchAll = () => {
  fs.mkdirSync(STORE, { recursive: true });
  const list = packages();
  const wanted = new Set(list.map((p) => path.basename(tgzPath(p))));
  // 이미 있고 해시가 맞는 것은 건너뛴다
  const missing = list.filter((p) => {
    const file = tgzPath(p);
    return !(fs.existsSync(file) && verify(fs.readFileSync(file), p.integrity));
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "npm-offline-"));
  try {
    for (let i = 0; i < missing.length; i += PACK_CHUNK) {
      const chunk = missing.slice(i, i + PACK_CHUNK);
      // 빈 임시 폴더에서 돌린다: 이 프로젝트의 package.json 을 npm 이 건드리지 않게
      const packed = JSON.parse(
        npm(["pack", "--json", "--pack-destination", tmp, ...chunk.map((p) => `${p.name}@${p.version}`)], tmp),
      );
      for (const p of chunk) {
        const info = packed.find((x) => x.name === p.name && x.version === p.version);
        const buf = info && fs.readFileSync(path.join(tmp, info.filename));
        // 레지스트리(사내 미러 포함)가 준 파일이 잠금 파일에 적힌 것과 같은지 본다
        if (!buf || !verify(buf, p.integrity)) {
          throw new Error(`해시가 잠금 파일과 다름: ${p.name}@${p.version}`);
        }
        fs.writeFileSync(tgzPath(p), buf);
      }
      console.log(`  받음 ${Math.min(i + PACK_CHUNK, missing.length)}/${missing.length}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  // 잠금 파일에서 빠진 옛 tgz 는 지운다
  let removed = 0;
  for (const f of fs.readdirSync(STORE)) {
    if (f.endsWith(".tgz") && !wanted.has(f)) {
      fs.unlinkSync(path.join(STORE, f));
      removed++;
    }
  }
  console.log(`vendor/npm: 패키지 ${list.length}개 (새로 받음 ${missing.length}, 지움 ${removed})`);
};

// ── install ─────────────────────────────────────────────────────────────
const install = () => {
  // 잠금 파일과 플랫폼이 그대로면 다시 풀지 않는다(두 번째 빌드부터는 바로 넘어간다).
  // 플랫폼을 넣는 까닭: 폴더째 다른 운영체제로 옮기면 esbuild 바이너리를 바꿔 풀어야 한다
  const lockHash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(LOCK))
    .update(HERE)
    .digest("hex");
  if (fs.existsSync(STAMP) && fs.readFileSync(STAMP, "utf8") === lockHash) {
    return;
  }
  const list = packages().filter((p) => !foreign(p));
  // 먼저 전부 확인하고 나서 푼다: 하나라도 없거나 깨졌으면 node_modules 를 반쯤 채운 채 멈추지 않는다
  const bufs = list.map((p) => {
    const file = tgzPath(p);
    if (!fs.existsSync(file)) {
      throw new Error(`보관함에 없음: ${path.relative(ROOT, file)}\n인터넷 되는 곳에서 'node tools/npm_offline.mjs fetch' 를 돌려 주세요.`);
    }
    const buf = fs.readFileSync(file);
    if (!verify(buf, p.integrity)) {
      throw new Error(`해시가 잠금 파일과 다름: ${path.relative(ROOT, file)}`);
    }
    return buf;
  });
  fs.rmSync(MODULES, { recursive: true, force: true });
  list.forEach((p, i) => untar(zlib.gunzipSync(bufs[i]), path.join(ROOT, p.dir)));
  fs.writeFileSync(STAMP, lockHash);
  console.log(`node_modules: vendor/npm 에서 패키지 ${list.length}개를 풀었습니다.`);
};

const cmd = process.argv[2];
try {
  if (cmd === "fetch") {
    fetchAll();
  } else if (cmd === "install") {
    install();
  } else {
    console.error("사용법: node tools/npm_offline.mjs fetch | install");
    process.exit(2);
  }
} catch (e) {
  console.error(`✘ ${e.message}`);
  process.exit(1);
}
