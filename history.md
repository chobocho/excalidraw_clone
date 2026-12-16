# 작업 기록

### [2026-12-16 04:24] 공유 모드 그림 전송 버그 수정, 그림 4MB·캔버스 20MB 한도
- **기획:** 그림 1장 413·느린 망·받기 실패 시 동기화가 멈추던 문제 수정. 한도는 줄인 뒤 크기, 지운 도형 제외, 로컬 포함
- **TC:** 정상: 4MB·20MB 정확히 허용, 늦게 온 그림 재전송 / 경계·예외: +1바이트 거절, 413·23초 지연·받기 끊김, 줄이는 저장 허용
- **개발:** src/limits.ts, src/sharedSession.ts, src/server.ts, src/main.tsx, server/excalidraw_server/service.py, http.py 외 테스트·문서
- **검증:** limits 15 passed, server 219 ran(PG 69 skip) OK, smoke·shared 브라우저 검사 모두 통과
- **비고:** 사내 프록시 본문 제한은 25MB 이상 필요. 브라우저 검사는 Playwright 가 있어야 돈다
