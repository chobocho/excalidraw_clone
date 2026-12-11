// 기본 스티커 라이브러리: gamemaker 로 그린 도트 그림 16종(tools/make_assets.py).
// "virtual:stickers" 는 build.mjs 가 assets/stickers/ 를 읽어 만드는 가상 모듈이다.
import stickers from "virtual:stickers";

import { restoreLibraryItems } from "@excalidraw/excalidraw";

import type {
  BinaryFileData,
  LibraryItems,
} from "@excalidraw/excalidraw/types";

/** 캔버스에 놓일 때의 한 변(장면 단위). 원본 128 픽셀의 절반이라 2배 확대까지 또렷하다. */
const SIZE = 64;

/** 파일 id 는 이름에서 정한다. 실행할 때마다 같아야 저장된 장면이 다시 열렸을 때 그림을 찾는다. */
const fileId = (name: string) => `clone-sticker-${name}`;

export const isStickerFileId = (id: string) => id.startsWith("clone-sticker-");

/** 스티커 그림 파일. 시작할 때마다 편집기에 넣으므로 IndexedDB 에는 저장하지 않는다. */
export const stickerFiles = (): BinaryFileData[] =>
  stickers.map(
    (s) =>
      ({
        id: fileId(s.name),
        dataURL: s.dataURL,
        mimeType: "image/png",
        created: 0,
      } as BinaryFileData),
  );

/** 라이브러리 항목. 항목마다 그림 도형 하나가 들어 있다. */
export const stickerLibrary = (lang: string): LibraryItems =>
  restoreLibraryItems(
    stickers.map((s) => ({
      id: `clone-sticker-${s.name}`,
      status: "published" as const,
      created: 0,
      name: lang.startsWith("ko") ? s.ko : s.en,
      elements: [
        {
          type: "image",
          id: `clone-sticker-el-${s.name}`,
          x: 0,
          y: 0,
          width: SIZE,
          height: SIZE,
          fileId: fileId(s.name),
          status: "saved",
          scale: [1, 1],
        },
      ],
    })) as any,
    "published",
  );
