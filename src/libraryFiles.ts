// 라이브러리 미리보기가 그림 파일을 찾는 통로.
//
// 원본의 라이브러리 미리보기(hooks/useLibraryItemSvg.ts)는 파일 없이(files: null) SVG 를 만든다.
// 원본 라이브러리에는 선 도형만 있기 때문이다. 이 클론의 스티커는 그림 도형이라
// 그대로면 빈 칸으로 보인다. 훅은 편집기 인스턴스에 닿을 길이 없으므로,
// main.tsx 가 "지금 편집기가 가진 파일"을 돌려주는 함수를 여기에 걸어 두고
// 패치한 훅이 그것을 부른다(build/patches.mjs).
import type { BinaryFiles } from "@excalidraw/excalidraw/types";

let source: () => BinaryFiles | null = () => null;

export const setLibraryFileSource = (fn: () => BinaryFiles | null) => {
  source = fn;
};

export const getLibraryFiles = () => source();
