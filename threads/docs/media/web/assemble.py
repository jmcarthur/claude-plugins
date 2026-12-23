"""Turns the states run.mjs recorded into GIFs: python3 -I assemble.py [OUT]

For each <layout>/<video>/timeline.json under OUT (default ./out), writes <video>-<layout>.gif into
OUT. Each screenshot shows for its hold. A click glides the pointer from where it was to its target over
the screenshot before the click, then shows the press, whose mark stays and fades over the next second
so that a viewer sees where it landed; on a phone the pointer is a fingertip that appears where it
taps. A caption is a banner of text at the top or bottom, away from what it points at, with an arrow
to that element when it has one. Needs Pillow.
"""

import json
import math
import pathlib
import sys

from PIL import Image, ImageDraw, ImageFont

FPS = 15
GLIDE_MS = 450
PRESS_MS = 250
# How long a press's mark stays after the press, fading out, and how often it redraws as it fades.
LINGER_MS = 1000
FADE_STEP_MS = 125
# Every GIF is scaled to this height, so that a desktop GIF and a phone one line up side by side.
GIF_HEIGHT = 600
# A caption's text height in the GIF, in its pixels, and the fonts to try for it, in order.
CAPTION_PX = {False: 21, True: 15}
CAPTION_FONTS = ["NotoSans-SemiBold.ttf", "DejaVuSans-Bold.ttf", "LiberationSans-Bold.ttf", "Arial Bold.ttf"]
CAPTION_DIRS = ["/usr/share/fonts", "/usr/local/share/fonts", "/Library/Fonts", "/System/Library/Fonts", "C:/Windows/Fonts"]
BANNER = (24, 28, 38, 238)
# How much the page outside a caption's element dims, out of 255.
DIM = 70
# An arrow longer than this share of the height would cross too much of the page; the outline and dimming
# then point the way alone.
ARROW_MAX = 0.3
ACCENT = (250, 176, 5, 255)


def caption_font(px):
    """A bold sans font at the size, from the first of CAPTION_FONTS found, or Pillow's own."""
    for name in CAPTION_FONTS:
        for d in CAPTION_DIRS:
            for path in pathlib.Path(d).rglob(name) if pathlib.Path(d).is_dir() else []:
                try:
                    return ImageFont.truetype(str(path), px)
                except OSError:
                    continue
    return ImageFont.load_default(px)


def wrap(text, font, width):
    """The text broken into lines no wider than the width."""
    lines, line = [], ""
    for word in text.split():
        trial = f"{line} {word}".strip()
        if line and font.getlength(trial) > width:
            lines.append(line)
            line = word
        else:
            line = trial
    return lines + [line] if line else lines


def arrow(scale):
    """The pointer, an arrow with its tip at (0, 0), drawn at the given scale."""
    pts = [(0, 0), (0, 17), (4, 13), (7, 20), (10, 19), (7, 12), (12, 12)]
    size = (int(14 * scale) + 4, int(22 * scale) + 4)
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.polygon([(1 + x * scale, 1 + y * scale) for x, y in pts], fill=(255, 255, 255, 255), outline=(20, 20, 20, 255), width=max(1, round(scale)))
    return img


def ease(t):
    return 0.5 - math.cos(math.pi * t) / 2


class Gif:
    def __init__(self, timeline, folder):
        self.t, self.folder = timeline, folder
        self.touch = timeline["touch"]
        self.scale = timeline["scale"]
        self.frames, self.durations = [], []
        self.cursor = arrow(self.scale)
        h = timeline["viewport"]["height"] * self.scale
        self.size_out = None
        # The press still showing: where it was and how many ms it has left to fade.
        self.mark = None
        self.factor = GIF_HEIGHT / h
        self.font = caption_font(round(CAPTION_PX[self.touch] / self.factor))

    def load(self, name):
        img = Image.open(self.folder / name).convert("RGB")
        return img

    def ring(self, img, at, strength):
        """A press's mark at the point, at full strength 1 and fading toward 0."""
        x, y = at[0] * self.scale, at[1] * self.scale
        over = Image.new("RGBA", img.size, (0, 0, 0, 0))
        if self.touch:
            r = 18 * self.scale
            ImageDraw.Draw(over).ellipse((x - r, y - r, x + r, y + r), fill=(40, 40, 40, round(110 * strength)), outline=(255, 255, 255, round(220 * strength)), width=int(2 * self.scale))
        else:
            r = 11 * self.scale
            ImageDraw.Draw(over).ellipse((x - r, y - r, x + r, y + r), fill=(37, 99, 235, round(60 * strength)), outline=(37, 99, 235, round(230 * strength)), width=int(3 * self.scale))
        return Image.alpha_composite(img.convert("RGBA"), over).convert("RGB")

    def draw(self, base, at, press=False, mark=None):
        img = base.copy()
        if press and at is not None:
            img = self.ring(img, at, 1)
        elif mark is not None:
            img = self.ring(img, *mark)
        if at is None or self.touch:
            return img
        x, y = at[0] * self.scale, at[1] * self.scale
        img.paste(self.cursor, (int(x) - 1, int(y) - 1), self.cursor)
        return img

    def caption(self, img, cap):
        """Draws the caption's banner, and an outline of and an arrow to its element if it has one."""
        img = img.convert("RGBA")
        over = Image.new("RGBA", img.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(over)
        k = self.scale
        box = cap.get("box")
        unit = 1 / self.factor
        pad = round(14 * unit)
        lines = wrap(cap["text"], self.font, img.width - 4 * pad)
        asc, desc = self.font.getmetrics()
        lh = round((asc + desc) * 1.15)
        bh = lh * len(lines) + 2 * pad
        if box is not None:
            x, y, w, h = (v * k for v in box)
            # Dims the page around the element, so that it stands out.
            m0 = round(4 / self.factor)
            hole = Image.new("L", img.size, DIM)
            ImageDraw.Draw(hole).rounded_rectangle((x - m0, y - m0, x + w + m0, y + h + m0), radius=round(6 / self.factor), fill=0)
            over.paste((0, 0, 0, 255), (0, 0, img.width, img.height), hole)
            d = ImageDraw.Draw(over)
        # The banner goes where it covers less of the element, and at the bottom when that is a tie.
        top = False
        if box is not None:
            cover_top = max(0, min(bh, y + h) - max(0, y))
            cover_bottom = max(0, min(img.height, y + h) - max(img.height - bh, y))
            top = cover_top < cover_bottom or (cover_top == cover_bottom and y + h / 2 > img.height / 2)
        by = 0 if top else img.height - bh
        d.rectangle((0, by, img.width, by + bh), fill=BANNER)
        # A stripe on the banner's edge that faces the page.
        stripe = round(3 * unit)
        d.rectangle((0, by + bh - stripe, img.width, by + bh) if top else (0, by, img.width, by + stripe), fill=ACCENT)
        for i, line in enumerate(lines):
            tw = self.font.getlength(line)
            d.text(((img.width - tw) / 2, by + pad + i * lh), line, font=self.font, fill=(255, 255, 255, 255))
        if box is not None:
            m = round(4 * unit)
            lw = max(2, round(3 * unit))
            d.rounded_rectangle((x - m, y - m, x + w + m, y + h + m), radius=round(6 * unit), outline=ACCENT, width=lw)
            # The arrow runs from the banner's edge to the outline's nearest edge, if there is room.
            tx = min(max(x + w / 2, x + 8), x + w - 8)
            sy = by + bh if top else by
            ty = y - m - lw if top else y + h + m + lw
            if 3 * pad < (ty - sy if top else sy - ty) < ARROW_MAX * img.height:
                sx = min(max(tx, 2 * pad), img.width - 2 * pad)
                head = round(12 * unit)
                d.line((sx, sy, tx, ty), fill=ACCENT, width=round(4 * unit))
                ang = math.atan2(ty - sy, tx - sx)
                pts = [(tx, ty)] + [(tx - head * math.cos(ang + s * 0.5), ty - head * math.sin(ang + s * 0.5)) for s in (-1, 1)]
                d.polygon(pts, fill=ACCENT)
        return Image.alpha_composite(img, over).convert("RGB")

    def show(self, base, at, ms, cap=None):
        """Shows the screenshot for ms, fading the last press's mark over it while it lasts, with the
        caption over all, pointer included."""
        over = (lambda img: self.caption(img, cap)) if cap is not None else (lambda img: img)
        while self.mark is not None and ms > 0:
            where, left = self.mark
            step = min(ms, left, FADE_STEP_MS)
            self.add(over(self.draw(base, at, mark=(where, left / LINGER_MS))), step)
            ms -= step
            self.mark = (where, left - step) if left > step else None
        self.add(over(self.draw(base, at)), ms)

    def add(self, img, ms):
        if ms <= 0:
            return
        out = img.resize((round(img.width * self.factor), round(img.height * self.factor)), Image.LANCZOS)
        # Consecutive frames that look the same are one frame held longer.
        if self.frames and out.tobytes() == self.frames[-1].tobytes():
            self.durations[-1] += ms
            return
        self.frames.append(out)
        self.durations.append(ms)

    def build(self):
        prev = None
        for f in self.t["frames"]:
            img = self.load(f["png"])
            move, press, at = f.get("move"), f.get("press"), f.get("pointer")
            if prev is not None and move and not self.touch:
                steps = max(2, round(GLIDE_MS / 1000 * FPS))
                (x0, y0), (x1, y1) = move["from"], move["to"]
                for i in range(1, steps + 1):
                    k = ease(i / steps)
                    self.show(prev, (x0 + (x1 - x0) * k, y0 + (y1 - y0) * k), GLIDE_MS // steps)
            if prev is not None and press:
                self.mark = None
                self.add(self.draw(prev, at, press=True), PRESS_MS)
                if at is not None:
                    self.mark = (at, LINGER_MS)
            self.show(img, at, f["hold"], f.get("caption"))
            prev = img
        return self

    def save(self, path):
        # One palette for the whole GIF, made from a sample of its frames.
        sample = Image.new("RGB", (self.frames[0].width, self.frames[0].height * min(4, len(self.frames))))
        picks = [self.frames[i * (len(self.frames) - 1) // max(1, min(4, len(self.frames)) - 1)] for i in range(min(4, len(self.frames)))]
        for i, f in enumerate(picks):
            sample.paste(f, (0, i * f.height))
        # The captions' own colors cover too few pixels for median cut to keep, so each has a place of its own.
        # The banner lets some of the page through and the accent may lie on a dimmed page, so each has its shades.
        over = lambda color, alpha, under: tuple(round((c * alpha + under * (255 - alpha)) / 255) for c in color[:3])
        own = [ACCENT[:3], over(ACCENT, 255 - DIM, 0), (255, 255, 255)]
        own += [over(BANNER, BANNER[3], under) for under in (250, 180, 100, 20)]
        palette = sample.quantize(colors=255 - len(own), method=Image.Quantize.MEDIANCUT)
        colors = palette.getpalette()[: 3 * (255 - len(own))]
        palette.putpalette(colors + [c for color in own for c in color])
        frames = [f.quantize(palette=palette, dither=Image.Dither.NONE) for f in self.frames]
        # GIF delays are in hundredths of a second.
        durations = [max(20, round(d / 10) * 10) for d in self.durations]
        frames[0].save(path, save_all=True, append_images=frames[1:], duration=durations, loop=0, optimize=False, disposal=1)
        return sum(durations)


def main(argv):
    out = pathlib.Path(next((a for a in argv if not a.startswith("--")), pathlib.Path(__file__).parent / "out"))
    for timeline in sorted(out.glob("*/*/timeline.json")):
        t = json.loads(timeline.read_text())
        layout, video = timeline.parent.parent.name, timeline.parent.name
        target = out / f"{video}-{layout}.gif"
        total = Gif(t, timeline.parent).build().save(target)
        print(f"{target.name}: {total / 1000:.1f}s, {target.stat().st_size // 1024} KiB")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
