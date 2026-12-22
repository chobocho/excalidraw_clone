// 크기 한도: 그림 1장 4MB, 캔버스 전체 20MB. 로컬 그림과 공유 게시물에 똑같이 적용한다.
//
//   그림 1장   = 편집기에 들어간 파일(Excalidraw 가 1440px 로 줄인 뒤)의 바이트 수
//   캔버스 전체 = 지우지 않은 도형의 JSON(공백 없음, UTF-8) + 그 도형들이 가리키는 그림 파일(같은 파일은 한 번)
//   지운 도형의 그림, 스티커(모든 클라이언트에 들어 있어 저장·전송하지 않는 그림)는 세지 않는다.
//
// 서버(server/excalidraw_server/service.py)도 같은 값·같은 계산으로 다시 막는다. 둘이 다르면 안 된다:
// 이쪽이 받은 그림을 서버가 거절하면 그 그림은 영영 올라가지 못한다. 그래서 이쪽은 서버보다 넓게 세지 않도록
// (아직 안 올라간 그림까지 센다) 같거나 더 엄격하게 둔다.
//
// 이 파일은 런타임 import 가 없다(타입만). tests/limits.test.mjs 가 Node 로 바로 불러 검사한다.
import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_SCENE_BYTES = 20 * 1024 * 1024;

export type Rejection = { fileId: string; reason: "image" | "scene" };

/** 문자열을 UTF-8 로 썼을 때의 바이트 수. 인코딩 버퍼를 만들지 않는다. O(n) time, O(1) extra space */
const utf8Length = (s: string): number => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) {
      n += 1;
    } else if (c < 0x800) {
      n += 2;
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4; // 서로게이트 쌍 = 4바이트 한 글자
      i++;
    } else {
      n += 3;
    }
  }
  return n;
};

/**
 * data URL 이 담은 파일의 바이트 수(서버에 올라가는 Blob 의 크기와 같다. server.ts 의 dataURLToBlob 참고).
 * base64 는 길이와 끝의 "=" 만 보므로 O(1) 이다. 4MB 그림을 풀지 않고 잰다.
 */
export const dataURLBytes = (dataURL: string): number => {
  if (typeof dataURL !== "string" || !dataURL.startsWith("data:")) {
    return 0;
  }
  const comma = dataURL.indexOf(",");
  if (comma < 0) {
    return 0;
  }
  const n = dataURL.length - comma - 1;
  if (dataURL.slice(5, comma).endsWith(";base64")) {
    const pad = dataURL.endsWith("==") ? 2 : dataURL.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((n * 3) / 4) - pad);
  }
  // 글자 그대로인 것(data:image/svg+xml,<svg…): 퍼센트 인코딩을 푼 UTF-8
  try {
    return utf8Length(decodeURIComponent(dataURL.slice(comma + 1)));
  } catch {
    return n;
  }
};

/** 지우지 않은 도형의 JSON 바이트 수. 직렬화를 한 번 하므로 새 그림이 들어올 때만 부른다 */
export const liveElementsBytes = (elements: readonly ExcalidrawElement[]): number =>
  utf8Length(JSON.stringify(elements.filter((e) => !e.isDeleted)));

/**
 * 새로 들어온 그림이 한도를 넘는지 가른다.
 *
 * "새 그림" = 받아들인 적이 없는 파일 id. 이미 있던 그림(저장소에서 불러온 것, 서버에서 받은 것)은 acceptAll 로
 * 받아들인 것으로 쳐서, 한도를 넘는 옛 그림이라도 지우지 않는다(데이터를 잃지 않는다). 막는 것은 늘리는 쪽뿐이다.
 *
 * 편집기의 onChange(마우스를 움직일 때마다)에서 부르므로, 새 그림이 없으면 도형을 한 번 훑고 끝난다:
 * O(n) time, O(1) extra space. 새 그림이 있을 때만 JSON 직렬화와 파일 크기 합산을 한다.
 */
export class ImageGuard {
  private accepted = new Set<string>();
  private skip: (fileId: string) => boolean;

  /** @param skip 세지 않는 파일 id(스티커) */
  constructor(skip: (fileId: string) => boolean) {
    this.skip = skip;
  }

  /** 이 도형들이 가리키는 그림을 모두 받아들인 것으로 친다(불러오기·서버에서 받은 장면) */
  acceptAll(elements: readonly ExcalidrawElement[]) {
    for (const el of elements) {
      if (el.type === "image" && el.fileId) {
        this.accepted.add(el.fileId);
      }
    }
  }

  /** 새 그림 중 넘는 것. 파일이 아직 편집기에 안 들어온 그림은 들어온 뒤(다음 onChange)에 판단한다 */
  check(elements: readonly ExcalidrawElement[], files: BinaryFiles): Rejection[] {
    let fresh: string[] | null = null;
    for (const el of elements) {
      if (
        el.type === "image" &&
        !el.isDeleted &&
        el.fileId &&
        !this.accepted.has(el.fileId) &&
        !this.skip(el.fileId) &&
        files[el.fileId]
      ) {
        (fresh ??= []).push(el.fileId);
      }
    }
    if (!fresh) {
      return [];
    }

    // 지금 캔버스 크기 = 도형 JSON + 받아들인 그림(지우지 않은 도형이 가리키는 것, 한 번씩)
    let total = liveElementsBytes(elements);
    const counted = new Set<string>();
    for (const el of elements) {
      if (el.type === "image" && !el.isDeleted && el.fileId && this.accepted.has(el.fileId) && !counted.has(el.fileId)) {
        counted.add(el.fileId);
        if (!this.skip(el.fileId) && files[el.fileId]) {
          total += dataURLBytes(files[el.fileId].dataURL);
        }
      }
    }

    // 새 그림은 도형 순서(먼저 놓인 것부터)대로 넣어 보고, 넘는 것만 거절한다
    const rejected: Rejection[] = [];
    for (const id of fresh) {
      if (counted.has(id)) {
        continue; // 같은 파일을 쓰는 그림이 여럿(복제)
      }
      counted.add(id);
      const size = dataURLBytes(files[id].dataURL);
      if (size > MAX_IMAGE_BYTES) {
        rejected.push({ fileId: id, reason: "image" });
      } else if (total + size > MAX_SCENE_BYTES) {
        rejected.push({ fileId: id, reason: "scene" });
      } else {
        total += size;
        this.accepted.add(id);
      }
    }
    return rejected;
  }
}
