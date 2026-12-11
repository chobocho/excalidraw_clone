// subset/subset-main.ts 를 대신한다.
// 원본: woff2 글꼴에서 쓰인 글자만 잘라 data URL 로 돌려준다(SVG 내보내기에 글꼴을 넣을 때).
// 여기서는 내장 글꼴이 모두 시스템 글꼴이라 불릴 일이 없다. 혹시 불려도 조용히 넘어가도록
// 빈 문자열을 돌려준다(호출한 쪽은 이를 "넣을 글꼴 없음"으로 다룬다).
export const subsetWoff2GlyphsByCodepoints = async (
  _arrayBuffer: ArrayBuffer,
  _codePoints: Array<number>,
): Promise<string> => "";
