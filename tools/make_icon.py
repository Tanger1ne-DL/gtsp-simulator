#!/usr/bin/env python3
"""Generate the GTSP swift icon (PNG + multi-size ICO).

The swift silhouette is derived from the CC0 1.0 PhyloPic image
"Apus apus by Andy Wilson" (build/swift-silhouette.png), recolored and
composited into the project's neon terminal badge.
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
SILHOUETTE = BUILD / "swift-silhouette.png"
S = 1024

BG_TOP = (10, 18, 24)
BG_BOTTOM = (3, 6, 9)
CYAN = (57, 230, 255)
MAGENTA = (255, 47, 146)
ICE = (236, 252, 255)
WING = (127, 231, 250)


def gradient(size, top, bottom):
    w, h = size
    img = Image.new("RGB", size)
    px = img.load()
    for y in range(h):
        t = y / max(1, h - 1)
        px_row = tuple(round(top[i] * (1 - t) + bottom[i] * t) for i in range(3))
        for x in range(w):
            px[x, y] = px_row
    return img


def build_badge():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    bg = gradient((S, S), BG_TOP, BG_BOTTOM).convert("RGBA")
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).ellipse((24, 24, S - 24, S - 24), fill=255)
    img.paste(bg, (0, 0), mask)

    d.ellipse((46, 46, S - 46, S - 46), outline=(*CYAN, 235), width=18)
    d.arc((70, 70, S - 70, S - 70), start=198, end=330, fill=(*MAGENTA, 210), width=10)
    return img


def swift_layer():
    source = Image.open(SILHOUETTE).convert("RGBA")
    alpha = source.getchannel("A")
    bbox = alpha.getbbox()
    if not bbox:
        raise SystemExit("empty swift silhouette")
    alpha = alpha.crop(bbox)

    max_w, max_h = 860, 540
    scale = min(max_w / alpha.width, max_h / alpha.height)
    size = (max(1, round(alpha.width * scale)), max(1, round(alpha.height * scale)))
    alpha = alpha.resize(size, Image.LANCZOS)

    # ice-white leading surface fading into cyan at the wing/tail edges
    colored = gradient(size, ICE, WING).convert("RGBA")
    colored.putalpha(alpha)

    return colored


def main():
    img = build_badge()
    colored = swift_layer()
    x = (S - colored.width) // 2
    y = (S - colored.height) // 2

    # bank the whole swift slightly for a livelier silhouette
    bird = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bird.alpha_composite(colored, (x, y))
    bird = bird.rotate(-7, resample=Image.BICUBIC, center=(S // 2, S // 2))
    img.alpha_composite(bird)

    BUILD.mkdir(parents=True, exist_ok=True)
    img.save(BUILD / "icon.png", "PNG")
    img.save(BUILD / "icon-1024.png", "PNG")
    sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
    img.save(BUILD / "icon.ico", format="ICO", sizes=[(s, s) for s in sizes])
    print("icon.png", img.size, (BUILD / "icon.png").stat().st_size)
    print("icon.ico sizes", sizes)


if __name__ == "__main__":
    main()
