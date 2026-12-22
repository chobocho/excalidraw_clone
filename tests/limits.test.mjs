// 크기 한도(src/limits.ts)의 단위 검사. 브라우저 없이 Node 로 돈다.
//
//   node --test tests/limits.test.mjs
//
// limits.ts 는 런타임 import 가 없는 순수 모듈이라, Node 의 타입 지우기(22.18+/23.6+)로 그대로 불러온다.
// 한도 값과 계산은 서버(server/excalidraw_server/service.py)와 같아야 한다: 클라이언트가 받은 그림을 서버가 거절하면
// 올리기를 끝없이 되풀이하게 된다.
import assert from "node:assert/strict";
import { test } from "node:test";

import { dataURLBytes, ImageGuard, liveElementsBytes, MAX_IMAGE_BYTES, MAX_SCENE_BYTES } from "../src/limits.ts";

const MB = 1024 * 1024;

/** 풀면 정확히 n 바이트가 되는 base64 data URL(내용은 아무래도 좋다: 길이만 본다) */
const dataURL = (n) => {
  const full = Math.floor(n / 3) * 4;
  const rest = n % 3;
  const tail = rest === 0 ? "" : rest === 1 ? "AA==" : "AAA=";
  return "data:image/png;base64," + "A".repeat(full) + tail;
};
const file = (id, n) => ({ id, mimeType: "image/png", dataURL: dataURL(n), created: 0 });
const img = (id, fileId, extra = {}) => ({ id, type: "image", fileId, version: 1, versionNonce: 1, isDeleted: false, ...extra });
const rect = (id, extra = {}) => ({ id, type: "rectangle", version: 1, versionNonce: 1, isDeleted: false, ...extra });
const filesOf = (...fs) => Object.fromEntries(fs.map((f) => [f.id, f]));
const noSticker = () => false;

test("한도 값은 4MB, 20MB", () => {
  assert.equal(MAX_IMAGE_BYTES, 4 * MB);
  assert.equal(MAX_SCENE_BYTES, 20 * MB);
});

test("dataURLBytes: base64 는 풀었을 때의 바이트 수(패딩 0·1·2개)", () => {
  for (const n of [0, 1, 2, 3, 4, 5, 1000, 4 * MB, 4 * MB + 1]) {
    assert.equal(dataURLBytes(dataURL(n)), n, `n=${n}`);
  }
});

test("dataURLBytes: 글자 그대로인 data URL(SVG)은 퍼센트 인코딩을 푼 UTF-8 바이트 수", () => {
  assert.equal(dataURLBytes("data:image/svg+xml,%3Csvg%3E"), "<svg>".length);
  assert.equal(dataURLBytes("data:image/svg+xml,%EA%B0%80"), 3); // "가"
  assert.equal(dataURLBytes("data:image/svg+xml,<svg>가</svg>"), 14); // 인코딩 안 된 한글도 UTF-8 로 센다
});

test("dataURLBytes: 깨진 값은 0(던지지 않는다)", () => {
  assert.equal(dataURLBytes(""), 0);
  assert.equal(dataURLBytes("not a data url"), 0);
  assert.equal(dataURLBytes(undefined), 0);
});

test("liveElementsBytes: 지우지 않은 도형의 공백 없는 JSON, UTF-8 바이트", () => {
  const els = [rect("a", { text: "가나" }), rect("b", { isDeleted: true })];
  const expected = Buffer.byteLength(JSON.stringify([els[0]]), "utf8");
  assert.equal(liveElementsBytes(els), expected);
  assert.equal(liveElementsBytes([]), 2); // "[]"
});

test("새 그림이 없으면 아무것도 거절하지 않는다", () => {
  const g = new ImageGuard(noSticker);
  assert.deepEqual(g.check([rect("a")], {}), []);
});

test("그림 한 장: 정확히 4MB 는 되고 4MB+1 은 거절(image)", () => {
  const g = new ImageGuard(noSticker);
  assert.deepEqual(g.check([img("i1", "f1")], filesOf(file("f1", 4 * MB))), []);
  const r = g.check([img("i1", "f1"), img("i2", "f2")], filesOf(file("f1", 4 * MB), file("f2", 4 * MB + 1)));
  assert.deepEqual(r, [{ fileId: "f2", reason: "image" }]);
});

test("캔버스 전체: 도형 JSON + 그림 합이 정확히 20MB 면 되고, 1바이트 넘으면 거절(scene)", () => {
  const els = [img("i1", "f1"), img("i2", "f2"), img("i3", "f3"), img("i4", "f4"), img("i5", "f5"), img("i6", "f6")];
  const json = liveElementsBytes(els);
  const lastFits = 4 * MB - json; // 앞의 넉 장(16MB) + 이것 + 도형 JSON = 정확히 20MB
  const files = filesOf(file("f1", 4 * MB), file("f2", 4 * MB), file("f3", 4 * MB), file("f4", 4 * MB), file("f5", lastFits), file("f6", 1));
  const g = new ImageGuard(noSticker);
  assert.deepEqual(g.check(els, files), [{ fileId: "f6", reason: "scene" }]);

  // 도형이 다섯 개면 JSON 이 짧아지므로 경계도 그에 맞춰 다시 잰다
  const five = els.slice(0, 5);
  const g2 = new ImageGuard(noSticker);
  const exact = 4 * MB - liveElementsBytes(five);
  assert.deepEqual(g2.check(five, { ...files, f5: file("f5", exact) }), []);
  const g3 = new ImageGuard(noSticker);
  assert.deepEqual(g3.check(five, { ...files, f5: file("f5", exact + 1) }), [{ fileId: "f5", reason: "scene" }]);
});

test("지운 그림은 세지 않는다", () => {
  const g = new ImageGuard(noSticker);
  const files = filesOf(file("f1", 4 * MB), file("f2", 4 * MB), file("f3", 4 * MB), file("f4", 4 * MB), file("f5", 4 * MB), file("f6", 3 * MB));
  const els = [1, 2, 3, 4, 5].map((i) => img(`i${i}`, `f${i}`));
  g.check(els, files); // 다섯 장 중 마지막은 JSON 때문에 넘는다 → 거절
  // 한 장을 지우고 새 그림을 넣으면 들어간다
  els[0] = img("i1", "f1", { isDeleted: true });
  assert.deepEqual(g.check([...els, img("i6", "f6")], files), []);
});

test("같은 파일을 쓰는 그림 여러 개(복제)는 한 번만 센다", () => {
  const g = new ImageGuard(noSticker);
  const els = [img("i1", "f1"), img("i2", "f1"), img("i3", "f1"), img("i4", "f1"), img("i5", "f1"), img("i6", "f1")];
  assert.deepEqual(g.check(els, filesOf(file("f1", 4 * MB))), []);
});

test("스티커(모든 클라이언트에 들어 있는 그림)는 세지도 거절하지도 않는다", () => {
  const g = new ImageGuard((id) => id.startsWith("clone-sticker-"));
  const els = [img("s", "clone-sticker-cat")];
  assert.deepEqual(g.check(els, filesOf(file("clone-sticker-cat", 30 * MB))), []);
});

test("파일이 아직 안 들어온 그림은 건너뛰고, 들어온 뒤에 판단한다", () => {
  const g = new ImageGuard(noSticker);
  const els = [img("i1", "f1")];
  assert.deepEqual(g.check(els, {}), []);
  assert.deepEqual(g.check(els, filesOf(file("f1", 4 * MB + 1))), [{ fileId: "f1", reason: "image" }]);
});

test("acceptAll: 불러오거나 서버에서 받은 그림은 이미 있던 것이라 거절하지 않는다(데이터를 지우지 않는다)", () => {
  const g = new ImageGuard(noSticker);
  const els = [img("i1", "f1"), img("i2", "f2"), img("i3", "f3"), img("i4", "f4"), img("i5", "f5"), img("i6", "f6")];
  g.acceptAll(els);
  const files = filesOf(...els.map((e) => file(e.fileId, 4 * MB)));
  assert.deepEqual(g.check(els, files), []); // 24MB 지만 원래 있던 것
  // 그 위에 새 그림은 넣을 수 없다
  assert.deepEqual(g.check([...els, img("i7", "f7")], { ...files, ...filesOf(file("f7", 10)) }), [{ fileId: "f7", reason: "scene" }]);
});

test("받아들인 그림은 다음 검사에서 다시 판단하지 않는다(새 그림이 없으면 싸다)", () => {
  const g = new ImageGuard(noSticker);
  const els = [img("i1", "f1")];
  assert.deepEqual(g.check(els, filesOf(file("f1", 10))), []);
  // 파일 내용이 바뀌어 보여도(같은 id) 이미 받아들였다
  assert.deepEqual(g.check(els, filesOf(file("f1", 30 * MB))), []);
});

test("거절된 그림 파일은 받아들인 것에 넣지 않는다(다시 넣어도 다시 거절)", () => {
  const g = new ImageGuard(noSticker);
  const files = filesOf(file("f1", 4 * MB + 1));
  assert.equal(g.check([img("i1", "f1")], files).length, 1);
  assert.equal(g.check([img("i2", "f1")], files).length, 1);
});
