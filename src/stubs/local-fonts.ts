// 글꼴 묶음 모듈(fonts/<이름>/index.ts) 8개를 대신한다.
// 원본은 .woff2 파일 주소 목록을 내보내지만, 여기서는 모두 "local:" 하나로 둔다.
// "local:" 은 원본이 Helvetica 에 쓰는 표시로, 내려받을 파일이 없고 시스템 글꼴을 쓴다는 뜻이다.
import { LOCAL_FONT_PROTOCOL } from "@excalidraw/common";

const LOCAL = [{ uri: LOCAL_FONT_PROTOCOL }];

export const ExcalifontFontFaces = LOCAL;
export const VirgilFontFaces = LOCAL;
export const CascadiaFontFaces = LOCAL;
export const ComicShannsFontFaces = LOCAL;
export const LiberationFontFaces = LOCAL;
export const LilitaFontFaces = LOCAL;
export const NunitoFontFaces = LOCAL;
export const XiaolaiFontFaces = LOCAL;
