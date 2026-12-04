#!/usr/bin/env python3
"""Generate dark GTSP artwork for the NSIS installer (BMP, no runtime assets)."""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
ICON = BUILD / "icon.png"
FONT_BD = Path(r"C:\Windows\Fonts\msyhbd.ttc")
FONT_RG = Path(r"C:\Windows\Fonts\msyh.ttc")

CYAN = (57, 230, 255)
MAGENTA = (255, 47, 146)
TEXT = (234, 246, 247)
MUTED = (126, 151, 160)


def font(path, size):
    try:
        return ImageFont.truetype(str(path), size)
    except OSError:
        return ImageFont.load_default()


def gradient(size, top, bottom):
    w, h = size
    img = Image.new("RGB", size)
    px = img.load()
    for y in range(h):
        t = y / max(1, h - 1)
        r = round(top[0] * (1 - t) + bottom[0] * t)
        g = round(top[1] * (1 - t) + bottom[1] * t)
        b = round(top[2] * (1 - t) + bottom[2] * t)
        for x in range(w):
            px[x, y] = (r, g, b)
    return img


def grid(size, step=16, color=(255, 255, 255), alpha=12):
    overlay = Image.new("RGBA", size, (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    w, h = size
    for x in range(0, w, step):
        od.line((x, 0, x, h), fill=(*color, alpha), width=1)
    for y in range(0, h, step):
        od.line((0, y, w, y), fill=(*color, alpha), width=1)
    return overlay


def paste_logo(img, xy, size):
    if not ICON.is_file():
        return
    logo = Image.open(ICON).convert("RGBA").resize((size, size), Image.LANCZOS)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    ring = Image.new("RGBA", (size + 4, size + 4), (0, 0, 0, 0))
    ImageDraw.Draw(ring).ellipse((0, 0, size + 3, size + 3), outline=(*CYAN, 190), width=2)
    img.paste(logo, xy, mask)
    img.alpha_composite(ring, (xy[0] - 2, xy[1] - 2))


def sidebar(path, uninstall=False):
    w, h = 164, 314
    base = gradient((w, h), (7, 13, 18), (3, 6, 9)).convert("RGBA")
    base.alpha_composite(grid((w, h)))
    d = ImageDraw.Draw(base)
    # bottom accent, kept away from the text block
    d.polygon([(0, 314), (w, 292), (w, 314)], fill=(*CYAN, 20))
    d.line([(0, 310), (w, 288)], fill=(*CYAN, 120), width=1)
    d.rectangle((0, 0, w - 1, h - 1), outline=(*CYAN, 38), width=1)
    d.rectangle((0, 0, 3, h), fill=(*CYAN, 200))
    d.rectangle((4, 0, 6, h), fill=(*MAGENTA, 100))
    paste_logo(base, (58, 14), 48)
    d.text((82, 70), "GTSP", font=font(FONT_BD, 26), fill=TEXT, anchor="ma")
    d.text((82, 100), "SIMULATOR", font=font(FONT_RG, 8), fill=CYAN, anchor="ma")
    d.line([(20, 116), (144, 116)], fill=(*CYAN, 60), width=1)
    d.text((82, 128), "卫戍协议模拟器", font=font(FONT_BD, 13), fill=TEXT, anchor="ma")
    d.text((82, 151), "完全免费", font=font(FONT_BD, 17), fill=(*CYAN, 245), anchor="ma")
    d.text((82, 176), "严禁转售、商用", font=font(FONT_BD, 9), fill=(*MAGENTA, 235), anchor="ma")
    d.text((82, 190), "或用于其他用途", font=font(FONT_BD, 9), fill=(*MAGENTA, 235), anchor="ma")
    d.text((82, 210), "仅用于提升游玩体验", font=font(FONT_RG, 8), fill=MUTED, anchor="ma")
    d.text((82, 225), "帮助新玩家快速上手", font=font(FONT_RG, 8), fill=MUTED, anchor="ma")
    d.text((20, 246), "DATA // PRTS WIKI", font=font(FONT_RG, 7), fill=(*CYAN, 170))
    if uninstall:
        d.text((82, 270), "REMOVE // GTSP", font=font(FONT_BD, 8), fill=(*MAGENTA, 220), anchor="ma")
    else:
        d.text((82, 270), "INSTALL // READY", font=font(FONT_BD, 8), fill=(*CYAN, 220), anchor="ma")
    base.convert("RGB").save(path, format="BMP")


def header(path):
    w, h = 150, 57
    img = gradient((w, h), (8, 15, 21), (4, 8, 11)).convert("RGBA")
    img.alpha_composite(grid((w, h), step=12, alpha=8))
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, w - 1, h - 1), outline=(*CYAN, 45), width=1)
    d.rectangle((0, 0, 2, h), fill=(*CYAN, 200))
    paste_logo(img, (9, 12), 33)
    d.text((51, 9), "GTSP", font=font(FONT_BD, 18), fill=TEXT)
    d.text((51, 30), "SIMULATOR", font=font(FONT_RG, 7), fill=CYAN)
    d.text((104, 32), "FREE", font=font(FONT_BD, 8), fill=(*MAGENTA, 220))
    d.text((104, 42), "非官方", font=font(FONT_RG, 7), fill=MUTED)
    img.convert("RGB").save(path, format="BMP")


def main():
    BUILD.mkdir(parents=True, exist_ok=True)
    sidebar(BUILD / "installerSidebar.bmp")
    sidebar(BUILD / "uninstallerSidebar.bmp", uninstall=True)
    header(BUILD / "installerHeader.bmp")
    for name in ("installerSidebar.bmp", "uninstallerSidebar.bmp", "installerHeader.bmp"):
        p = BUILD / name
        print(name, p.stat().st_size, "bytes", Image.open(p).size)


if __name__ == "__main__":
    main()
