"""Generate the bundled friend and Moments covers with synthetic tool illustrations."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[1] / 'images' / 'share'
FONT = r'C:\Windows\Fonts\msyh.ttc'
BOLD = r'C:\Windows\Fonts\msyhbd.ttc'
INK = '#20352D'
SECONDARY = '#425B52'
PALE = '#EAF2ED'
LINE = '#B4CCC0'
ACCENT = '#3F7E6B'
BLUE = '#627F9C'
SAND = '#B58855'
WHITE = '#FFFFFF'

CARDS = {
    'default': ('班级工具站', '课表、通知与班级协作', 'home'),
    'index': ('班级工作台', '当日课程和待办', 'home'),
    'tt': ('班级课表', '周课表与上课时间', 'calendar'),
    'nt': ('班级通知', '时间、地点和截止', 'notice'),
    'hw': ('班级作业', '作业与截止日期', 'list'),
    'task': ('班级任务', '清单和步骤进度', 'list'),
    'draw': ('抽签结果', '抽签号牌与存证', 'tiles'),
    'group': ('分组结果', '分组及成员', 'group'),
    'ft': ('大学体测', '项目、评分与等级', 'fit'),
    'fttable': ('体测国标表', '分值与成绩对照', 'table'),
    'bz': ('班级名单', '成员与职务', 'roster'),
    'roll': ('点名统计', '本轮出勤状态', 'roll'),
    'map': ('旗山校区地图', '建筑、教室与路线', 'map'),
}


def illustrate(draw, kind, top):
    def box(x, y, w, h, color=PALE, outline=None, radius=9):
        draw.rounded_rectangle((x, top + y, x + w, top + y + h),
                               radius=radius, fill=color, outline=outline, width=2)

    def line(points, color, width=3):
        draw.line([(x, top + y) for x, y in points], fill=color, width=width, joint='curve')

    if kind in ('home', 'calendar', 'table', 'tiles'):
        cols, rows = {'home': (2, 2), 'calendar': (5, 3), 'table': (3, 3), 'tiles': (4, 2)}[kind]
        gap = 9
        cell_w = (380 - (cols - 1) * gap) // cols
        cell_h = (125 - (rows - 1) * gap) // rows
        for row in range(rows):
            for col in range(cols):
                box(60 + col * (cell_w + gap), 17 + row * (cell_h + gap), cell_w, cell_h,
                    PALE, LINE)
        if kind == 'home':
            for col, row, color in [(0, 0, ACCENT), (1, 0, BLUE), (0, 1, SAND), (1, 1, ACCENT)]:
                x, y = 78 + col * (cell_w + gap), 35 + row * (cell_h + gap)
                box(x, y, 16, 16, color)
                box(x + 27, y + 5, 92, 6, LINE)
        return

    if kind in ('group', 'roster'):
        for i in range(3):
            x = 60 + i * 127
            box(x, 22, 116, 112, PALE, LINE)
            if kind == 'group':
                for n in range(4):
                    box(x + 22 + n % 2 * 38, 39 + n // 2 * 38, 30, 27, [ACCENT, BLUE, SAND][i])
            else:
                box(x + 45, 42, 26, 26, [ACCENT, BLUE, SAND][i], radius=13)
                box(x + 30, 76, 56, 35, WHITE, LINE)
        return

    if kind == 'map':
        for x, y, w, h in [(68, 22, 79, 34), (180, 24, 70, 30), (341, 26, 85, 36),
                           (113, 95, 78, 36), (223, 111, 96, 25), (358, 98, 52, 35)]:
            box(x, y, w, h, PALE, LINE)
        line([(68, 77), (199, 77), (250, 83), (302, 83), (333, 48)], ACCENT, 5)
        box(319, 33, 27, 27, ACCENT, radius=14)
        box(328, 42, 9, 9, WHITE, radius=5)
        return

    if kind in ('list', 'notice', 'fit'):
        for i in range(3):
            y = 19 + i * 45
            box(60, y, 380, 36, PALE)
            box(73, y + 10, 16, 16, [ACCENT, BLUE, SAND][i], radius=4)
            box(104, y + 15, 143, 6, LINE)
            box(331, y + 10, 95, 17, WHITE, LINE)
        return

    for i, color in enumerate((ACCENT, SAND, BLUE)):
        x = 60 + i * 127
        box(x, 25, 116, 67, PALE, LINE)
        box(x + 13, 41, 20, 20, color)
        box(x + 14, 72, 73, 6, LINE)
        box(x, 107, 115, 13, color)


def build(name, title, subtitle, kind, square=False):
    height = 500 if square else 400
    top = 169 + (height - 400) // 2
    image = Image.new('RGB', (500, height), PALE)
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((14, 14, 486, height - 14), radius=24, fill=WHITE)
    draw.rounded_rectangle((30, 38, 36, 62), radius=3, fill=ACCENT)
    draw.text((47, 36), '班级工具站', font=ImageFont.truetype(BOLD, 19), fill=SECONDARY)
    draw.text((30, 77), title, font=ImageFont.truetype(BOLD, 39), fill=INK)
    draw.text((32, 133), subtitle, font=ImageFont.truetype(FONT, 21), fill=SECONDARY)
    draw.rounded_rectangle((30, top, 470, top + 160), radius=18, fill='#F4F8F5')
    illustrate(draw, kind, top)
    draw.line((32, height - 49, 468, height - 49), fill=LINE)
    draw.text((32, height - 38), '打开小程序查看', font=ImageFont.truetype(FONT, 16), fill=SECONDARY)
    folder = OUT / 'timeline' if square else OUT
    folder.mkdir(parents=True, exist_ok=True)
    image.quantize(colors=96, dither=Image.Dither.NONE).save(folder / (name + '.png'), optimize=True)


if __name__ == '__main__':
    for name, card in CARDS.items():
        build(name, *card)
        build(name, *card, square=True)
