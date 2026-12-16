#!/usr/bin/env bash
# Excalidraw 클론 빌드: release/index.html 을 만든다.
#
#   ./build.sh           배포용(압축)
#   ./build.sh --dev     디버깅용(압축 안 함) → release/index.dev.html
#   ./build.sh --test    빌드한 뒤 검사까지: file:// 브라우저 검사, 그리고 python3 이 있으면
#                        공유 서버 단위 테스트(server/tests)와 서버를 띄운 브라우저 검사(tests/shared.mjs)
#                        (브라우저 검사에는 Playwright 가 전역에 있어야 함)
#
# 폐쇄망에서 돈다. 필요한 것은 Node.js 22 이상뿐이고 네트워크에 접속하지 않는다:
#   - Excalidraw 소스  → vendor/excalidraw/ 에 복사돼 있다
#   - npm 패키지       → vendor/npm/*.tgz 에 보관돼 있고, 아래 1단계가 해시를 확인해 node_modules/ 에 푼다
#   - 번들러           → 네이티브 esbuild(5개 플랫폼), 그 밖에는 esbuild-wasm
# 공유 서버(server/)는 빌드할 것이 없다. Python 3.10 이상 표준 라이브러리로 돈다.
#   - 그림             → assets/ 에 PNG 로 들어 있다
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "✘ Node.js 를 찾지 못했습니다. 22 이상이 필요합니다." >&2
  exit 1
fi
major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$major" -lt 22 ]; then
  echo "✘ Node.js $major 입니다. 22 이상이 필요합니다." >&2
  exit 1
fi

run_test=0
args=()
for a in "$@"; do
  case "$a" in
    --test) run_test=1 ;;
    *) args+=("$a") ;;
  esac
done

# 1. 보관한 패키지를 node_modules/ 에 푼다(잠금 파일이 그대로면 건너뛴다)
node tools/npm_offline.mjs install

# 2. 묶기
node build.mjs "${args[@]+"${args[@]}"}"

# 3. (선택) 검사
if [ "$run_test" -eq 1 ]; then
  node --test tests/limits.test.mjs
  node tests/smoke.mjs
  if command -v python3 >/dev/null 2>&1; then
    echo
    echo "· 공유 서버 단위 테스트"
    (cd server && python3 -m unittest discover -s tests)
    node tests/shared.mjs
  else
    echo "· python3 이 없어 공유 서버 검사는 건너뜁니다"
  fi
fi
