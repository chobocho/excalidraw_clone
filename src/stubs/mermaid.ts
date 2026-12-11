// @excalidraw/mermaid-to-excalidraw 를 대신한다. 이 클론에는 Mermaid 변환 기능이 없다.
// 붙여넣은 글이 Mermaid 문법처럼 보일 때 원본이 이 모듈을 부르는데,
// 오류를 던지면 원본의 catch 가 받아 일반 글자로 붙여넣는다.
const unsupported = () => {
  throw new Error("Mermaid 변환은 이 빌드에 들어 있지 않습니다.");
};

export const parseMermaidToExcalidraw = unsupported;
export const mermaidToExcalidraw = unsupported;
export const DEFAULT_FONT_SIZE = 20;
export default { parseMermaidToExcalidraw, mermaidToExcalidraw };
