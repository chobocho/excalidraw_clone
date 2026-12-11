declare module "virtual:stickers" {
  const stickers: ReadonlyArray<{
    name: string;
    ko: string;
    en: string;
    dataURL: string;
  }>;
  export default stickers;
}
declare module "*.png" {
  const dataURL: string;
  export default dataURL;
}
