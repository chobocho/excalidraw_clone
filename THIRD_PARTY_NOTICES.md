# 제3자 소프트웨어 고지

`index.html` 에는 아래 소프트웨어가 함께 묶여 있습니다.

| 이름 | 라이선스 | 비고 |
|---|---|---|
| [Excalidraw](https://github.com/excalidraw/excalidraw) | MIT | `vendor/excalidraw/` 에 소스 복사. 전문은 `vendor/excalidraw/LICENSE` |
| react, react-dom, scheduler | MIT | |
| radix-ui (@radix-ui/*), @floating-ui/* | MIT | |
| jotai, jotai-scope, tunnel-rat, zustand | MIT | |
| pako | MIT AND Zlib | |
| pica, image-blob-reduce 와 그 의존성 | MIT | |
| perfect-freehand, nanoid, clsx, fuzzy, tinycolor2 | MIT | |
| lodash.throttle, lodash.debounce | MIT | |
| browser-fs-access | Apache-2.0 | |
| @braintree/sanitize-url, es6-promise-pool | MIT | |
| png-chunk-text, png-chunks-encode, png-chunks-extract 와 그 의존성 | MIT | |
| canvas-roundrect-polyfill | MIT | |

정확한 버전은 `package-lock.json` 에 있습니다.

그림 에셋(`assets/`)은 제3자 저작물이 아닙니다. `tools/make_assets.py` 가
[gamemaker](https://github.com/chobocho/gamemaker) 의 도트 엔진으로 직접 그립니다.

글꼴 파일은 들어 있지 않습니다(시스템 글꼴 사용).
