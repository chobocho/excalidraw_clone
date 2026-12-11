"""이 프로젝트의 그림 에셋을 gamemaker 의 도트 엔진으로 그린다.

Excalidraw 원본에 없는 그림(앱 아이콘, 환영 화면 로고, 기본 스티커 라이브러리)만 여기서 만든다.
외부 그림 파일이나 제3자 저작물을 쓰지 않고 코드로 직접 찍으므로 언제 실행해도 같은 PNG 가 나온다.

    python tools/make_assets.py                    # ../gamemaker 를 찾는다
    GAMEMAKER_DIR=/path/to/gamemaker python tools/make_assets.py

만드는 파일(assets/):
    icon-32.png              파비콘 (32×32)
    logo.png                 환영 화면 로고 (128×128, 32칸 격자를 4배 최근접 확대)
    stickers/<이름>.png      스티커 16종 (128×128)
    stickers/index.json      스티커 목록(이름, 한글·영문 라벨) — 빌드가 읽는다

도트는 32칸 격자에 그리고 정수 배율로만 키운다. 캔버스에서 다시 확대돼도
원본이 128픽셀이라 가장자리가 흐려지지 않는다.
"""
import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GM = os.environ.get("GAMEMAKER_DIR") or os.path.join(os.path.dirname(ROOT), "gamemaker")
if not os.path.isdir(os.path.join(GM, "gamemaker", "core")):
    sys.exit(f"gamemaker 저장소를 찾지 못했습니다: {GM}\nGAMEMAKER_DIR 환경 변수로 위치를 알려 주세요.")
sys.path.insert(0, GM)

from gamemaker.core import png  # noqa: E402
from gamemaker.core.pixelart import Canvas, image_from_rows, ramp, resize_rows, rgb, rows_of  # noqa: E402

G = 32  # 논리 격자 한 변

# 색: Excalidraw 기본 팔레트(open-color)와 어울리게 고르고, ramp() 로 명암 5단계를 만든다.
# ramp 는 어두운 쪽을 보라·파랑으로, 밝은 쪽을 노랑으로 조금씩 돌린다(색상 이동).
INK = rgb(30, 30, 30)
WHITE = rgb(255, 255, 255)
PAPER = ramp(rgb(241, 243, 245))
RED = ramp(rgb(224, 49, 49))
YELLOW = ramp(rgb(250, 176, 5))
GREEN = ramp(rgb(47, 158, 68))
BLUE = ramp(rgb(25, 113, 194))
VIOLET = ramp(rgb(132, 94, 247))
GRAY = ramp(rgb(134, 142, 150))
WOOD = ramp(rgb(232, 170, 92))
PINK = ramp(rgb(240, 140, 160))
ORANGE = ramp(rgb(247, 103, 7))


def shaded_poly(c, pts, r):
    """다각형을 채우고 위 두 줄은 밝게, 아래 두 줄은 어둡게 칠한다(위에서 빛이 드는 납작한 덩어리)."""
    c.poly(pts, r[2])
    ys = [p[1] for p in pts]
    top, bottom = int(min(ys)), int(max(ys))
    with c.clipped(c.poly_mask(pts)):
        c.rect(0, top, G, 2, r[3])
        c.rect(0, bottom - 1, G, 2, r[1])


def finish(c):
    """잉크 색 외곽선을 한 픽셀 두른다. 손그림 도형 옆에 놓아도 묻히지 않는다."""
    c.outline(INK)
    return c


# ------------------------------------------------------------------ 앱 아이콘 / 로고

def draw_pencil(c, shadow=True):
    """오른쪽 위에서 왼쪽 아래로 누운 연필과, 그 끝에서 나온 손그림 물결선."""
    # 물결선: 연필심에서 오른쪽으로 이어지는 사인 곡선
    for x in range(8, 29):
        y = 26 + round(1.6 * math.sin((x - 8) * 0.75))
        c.rect(x, y, 1, 2, BLUE[2])
    # 연필: 45도 기울어진 띠. 픽셀 (x, y) 를 축 방향 t 와 두께 방향 s 로 돌려서 판정한다.
    # (t, s) 를 정수로 돌며 찍으면 x + y 의 홀짝이 한쪽만 나와 체크무늬 구멍이 생기므로
    # 거꾸로 모든 픽셀을 훑으며 회전 좌표를 구한다(역변환 표본화).
    for y in range(G):
        for x in range(G):
            u, v = x - 7, 24 - y
            t, s = (u + v) / 2.0, (u - v) / 2.0
            if t < 0 or t >= 20:
                continue
            if t < 4:                                   # 깎은 끝: 자루 쪽으로 갈수록 넓어진다
                if abs(s) <= t * 0.8:
                    c.set(x, y, INK if t < 1.5 else WOOD[3] if s < 0 else WOOD[2])
            elif abs(s) <= 3:
                r = YELLOW if t < 15 else GRAY if t < 17 else PINK   # 자루, 쇠 테, 지우개
                c.set(x, y, r[3] if s < -1 else r[2] if s < 1.5 else r[1])
    return c


def make_icon():
    c = Canvas(G, G)
    # 둥근 모서리 종이
    c.rect(2, 1, 28, 30, PAPER[3])
    for x, y in ((2, 1), (29, 1), (2, 30), (29, 30)):
        c.clear(x, y)
    c.rect(2, 29, 28, 2, PAPER[1])
    draw_pencil(c)
    return finish(c)


# ------------------------------------------------------------------ 스티커

def star(c):
    pts = []
    for i in range(10):
        a = -math.pi / 2 + i * math.pi / 5
        rad = 13 if i % 2 == 0 else 5.5
        pts.append((16 + rad * math.cos(a), 16.5 + rad * math.sin(a)))
    shaded_poly(c, pts, YELLOW)


def heart(c):
    c.ball(10.5, 12, 6.5, 6.5, RED)
    c.ball(21.5, 12, 6.5, 6.5, RED)
    c.poly([(4.5, 14), (27.5, 14), (16, 28)], RED[2])
    c.rect(8, 9, 3, 2, RED[4])          # 반짝임


def check(c):
    c.ellipse(16, 16, 13, 13, GREEN[2])
    c.ellipse(16, 15, 12, 11, GREEN[3])
    c.ellipse(16, 16, 11, 11, GREEN[2])
    c.line(9, 16, 14, 21, WHITE, 3)
    c.line(14, 21, 23, 11, WHITE, 3)


def cross(c):
    c.ellipse(16, 16, 13, 13, RED[2])
    c.ellipse(16, 15, 12, 11, RED[3])
    c.ellipse(16, 16, 11, 11, RED[2])
    c.line(10, 10, 21, 21, WHITE, 3)
    c.line(21, 10, 10, 21, WHITE, 3)


def bulb(c):
    c.ball(16, 12, 9, 9, YELLOW)                 # 유리
    c.rect(12, 18, 8, 4, YELLOW[1])              # 목
    c.rect(12, 22, 8, 2, GRAY[3])                # 소켓
    c.rect(12, 24, 8, 2, GRAY[1])
    c.rect(14, 26, 4, 2, GRAY[0])
    c.line(14, 17, 14, 12, ORANGE[2])            # 필라멘트
    c.line(18, 17, 18, 12, ORANGE[2])
    c.line(14, 12, 18, 12, ORANGE[2])
    c.rect(11, 7, 2, 3, WHITE)                   # 반짝임


def warning(c):
    shaded_poly(c, [(16, 3), (30, 28), (2, 28)], YELLOW)
    c.rect(15, 11, 3, 9, INK)
    c.rect(15, 22, 3, 3, INK)


def pin(c):
    c.ball(16, 11, 8, 8, RED)                    # 머리
    c.poly([(11, 16), (21, 16), (16, 29)], RED[1])
    c.ellipse(16, 11, 3, 3, WHITE)


def flag(c):
    c.rect(7, 3, 2, 27, GRAY[1])                 # 깃대
    c.rect(7, 3, 1, 27, GRAY[3])
    shaded_poly(c, [(9, 4), (26, 7), (22, 11), (26, 15), (9, 18)], BLUE)


def person(c):
    c.ball(16, 9, 6, 6, WOOD)                    # 머리
    c.poly([(5, 29), (7, 20), (12, 17), (20, 17), (25, 20), (27, 29)], VIOLET[2])  # 어깨
    c.rect(6, 27, 20, 2, VIOLET[1])
    c.rect(11, 17, 10, 1, VIOLET[3])


def cloud(c):
    for cx, cy, rx, ry in ((11, 18, 7, 6), (18, 14, 8, 8), (24, 19, 6, 5)):
        c.ellipse(cx, cy, rx, ry, PAPER[3])
    c.rect(8, 20, 19, 5, PAPER[3])
    c.rect(7, 23, 22, 2, PAPER[1])               # 바닥 그늘
    c.rect(14, 9, 5, 1, WHITE)                   # 윗면 반짝임


def database(c):
    for i, y in enumerate((20, 13, 6)):          # 아래 원반부터 쌓는다
        c.rect(6, y, 20, 6, BLUE[2])
        c.rect(6, y, 3, 6, BLUE[3])
        c.rect(23, y, 3, 6, BLUE[1])
        c.ellipse(16, y + 6, 10, 3, BLUE[1])
        c.ellipse(16, y, 10, 3, BLUE[4] if i == 2 else BLUE[3])


def gear(c):
    for i in range(8):                           # 톱니 8개
        a = i * math.pi / 4
        cx, cy = 16 + 11 * math.cos(a), 16 + 11 * math.sin(a)
        c.rect(round(cx) - 2, round(cy) - 2, 5, 5, GRAY[1])
    c.ball(16, 16, 10, 10, GRAY)
    c.ellipse(16, 16, 4, 4, INK)
    c.ellipse(16, 16, 3, 3, PAPER[3])


def lock(c):
    c.ellipse(16, 12, 8, 8, GRAY[2])             # 고리: 큰 원에서 작은 원과 아래쪽을 지운다
    for y in range(4, 21):
        for x in range(8, 25):
            dx, dy = x + 0.5 - 16, y + 0.5 - 12
            if dx * dx + dy * dy <= 25:
                c.clear(x, y)
    c.box(6, 14, 20, 15, YELLOW)
    c.ellipse(16, 20, 2.5, 2.5, INK)
    c.rect(15, 21, 2, 5, INK)


def clock(c):
    c.ellipse(16, 16, 13, 13, BLUE[1])
    c.ellipse(16, 16, 11, 11, PAPER[4])
    c.ellipse(16.5, 17, 10, 10, PAPER[3])
    for i in range(4):                           # 눈금 12·3·6·9
        a = i * math.pi / 2
        c.rect(round(15.5 + 9 * math.cos(a)), round(15.5 + 9 * math.sin(a)), 2, 2, GRAY[1])
    c.line(16, 16, 16, 9, INK, 2)                # 분침
    c.line(16, 16, 21, 18, INK, 2)               # 시침
    c.rect(15, 15, 2, 2, RED[2])


def document(c):
    c.poly([(7, 3), (20, 3), (26, 9), (26, 29), (7, 29)], PAPER[3])
    c.rect(7, 27, 19, 2, PAPER[1])
    c.poly([(20, 3), (26, 9), (20, 9)], PAPER[1])          # 접힌 귀
    for i, w in enumerate((9, 14, 14, 11)):
        c.rect(10, 12 + i * 4, w, 2, BLUE[2] if i == 0 else GRAY[2])


def rocket(c):
    c.poly([(16, 2), (22, 10), (22, 22), (10, 22), (10, 10)], PAPER[3])   # 동체
    c.rect(19, 10, 3, 12, PAPER[1])
    c.poly([(16, 2), (20, 8), (12, 8)], RED[2])                          # 머리
    c.poly([(10, 16), (5, 24), (10, 22)], RED[2])                         # 날개
    c.poly([(22, 16), (27, 24), (22, 22)], RED[1])
    c.ellipse(16, 14, 3, 3, BLUE[2])                                      # 창
    c.rect(15, 12, 1, 1, WHITE)
    c.poly([(12, 23), (20, 23), (16, 30)], ORANGE[2])                     # 불꽃
    c.poly([(14, 23), (18, 23), (16, 27)], YELLOW[3])


STICKERS = [
    # (파일 이름, 그리는 함수, 한글 이름, 영문 이름)
    ("star", star, "별", "Star"),
    ("heart", heart, "하트", "Heart"),
    ("check", check, "확인", "Check"),
    ("cross", cross, "취소", "Cross"),
    ("bulb", bulb, "아이디어", "Idea"),
    ("warning", warning, "주의", "Warning"),
    ("pin", pin, "핀", "Pin"),
    ("flag", flag, "깃발", "Flag"),
    ("person", person, "사람", "Person"),
    ("cloud", cloud, "구름", "Cloud"),
    ("database", database, "데이터베이스", "Database"),
    ("gear", gear, "설정", "Gear"),
    ("lock", lock, "자물쇠", "Lock"),
    ("clock", clock, "시계", "Clock"),
    ("document", document, "문서", "Document"),
    ("rocket", rocket, "로켓", "Rocket"),
]


def save(canvas, path, scale):
    """정수 배율 최근접 확대로 PNG 저장. gamemaker 의 공개 함수(resize_rows, png.encode)만 쓴다."""
    img = image_from_rows(resize_rows(rows_of(canvas), canvas.w, canvas.w * scale))
    with open(path, "wb") as f:
        f.write(png.encode(img))


def main():
    out = os.path.join(ROOT, "assets")
    os.makedirs(os.path.join(out, "stickers"), exist_ok=True)
    icon = make_icon()
    save(icon, os.path.join(out, "icon-32.png"), 1)
    save(icon, os.path.join(out, "logo.png"), 4)
    index, canvases = [], []
    for name, fn, ko, en in STICKERS:
        c = Canvas(G, G)
        fn(c)
        finish(c)
        canvases.append(c)
        save(c, os.path.join(out, "stickers", f"{name}.png"), 4)
        index.append({"name": name, "ko": ko, "en": en})
    with open(os.path.join(out, "stickers", "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=2)
        f.write("\n")
    # 한눈에 검토할 시트(저장소에는 넣지 않는다): 아이콘 + 스티커를 6열로
    cells = [icon] + canvases
    cols = 6
    rows_n = (len(cells) + cols - 1) // cols
    sheet = Canvas(cols * (G + 2), rows_n * (G + 2))
    sheet.fill(rgb(255, 255, 255))
    for i, cell in enumerate(cells):
        sheet.blit(cell, (i % cols) * (G + 2) + 1, (i // cols) * (G + 2) + 1)
    os.makedirs(os.path.join(ROOT, "tools", ".cache"), exist_ok=True)
    # 시트는 정사각이 아니므로 확대를 직접 한다(resize_rows 는 한 변 기준이라 가로세로 비율이 같아야 한다)
    big = [[p for p in row for _ in range(6)] for row in rows_of(sheet) for _ in range(6)]
    with open(os.path.join(ROOT, "tools", ".cache", "sheet.png"), "wb") as f:
        f.write(png.encode(image_from_rows(big)))
    print(f"그림 {len(index) + 2}장을 {out} 에 만들었습니다.")


if __name__ == "__main__":
    main()
