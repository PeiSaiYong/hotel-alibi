#!/usr/bin/env python3
"""Generate the 1200x630 Hotel Alibi Open Graph / social preview card (public/og-card.png).

Uses only self-hosted visual assets and SIL OFL fonts already shipped in the repo.
Run: python3 scripts/make-og-card.py
"""

from __future__ import annotations

import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
IMG_DIR = ROOT / "src" / "web" / "assets" / "img"
FONT_DIR = ROOT / "src" / "web" / "assets" / "fonts"
PUBLIC_DIR = ROOT / "public"
OUT_PATH = PUBLIC_DIR / "og-card.png"

W, H = 1200, 630


def load_font(filename: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONT_DIR / filename), size)


def draw_tracked(
    draw: ImageDraw.ImageDraw,
    text: str,
    x: float,
    y: float,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, int, int, int],
    tracking: float = 0.0,
) -> float:
    cursor = x
    for ch in text:
        draw.text((cursor, y), ch, font=font, fill=fill)
        cursor += draw.textlength(ch, font=font) + tracking
    return cursor - x


def main() -> None:
    canvas = Image.new("RGBA", (W, H), (11, 5, 6, 255))

    # 1. Background: rainy Hotel Alibi doorway shifted right so neon entrance shines beside copy
    gate = Image.open(IMG_DIR / "gate.webp").convert("RGBA")
    scale = max(W / gate.width, H / gate.height) * 1.06
    gw, gh = int(round(gate.width * scale)), int(round(gate.height * scale))
    gate_resized = gate.resize((gw, gh), Image.Resampling.LANCZOS)
    gx = W - gw + int(round((gw - W) * 0.25))
    gy = (H - gh) // 2
    canvas.alpha_composite(gate_resized, (gx, gy))

    near_path = IMG_DIR / "gate-near.webp"
    if near_path.is_file():
        near = Image.open(near_path).convert("RGBA")
        if near.getextrema()[3][0] < 255:
            ns = max(W / near.width, H / near.height)
            nw, nh = int(round(near.width * ns)), int(round(near.height * ns))
            near_resized = near.resize((nw, nh), Image.Resampling.LANCZOS)
            r, g, b, a = near_resized.split()
            a = a.point(lambda v: int(v * 0.35))
            canvas.alpha_composite(Image.merge("RGBA", (r, g, b, a)), (W - nw, (H - nh) // 2))

    # 2. Smooth cinema vignette: dense oxblood-black on left for text legibility, warm glow on right
    vignette = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    vdraw = ImageDraw.Draw(vignette)
    for x in range(W):
        t = x / (W - 1)
        if t <= 0.38:
            alpha = 248
        elif t <= 0.74:
            u = (t - 0.38) / 0.36
            smooth = u * u * (3.0 - 2.0 * u)
            alpha = int(round(248 * (1.0 - smooth) + 64 * smooth))
        else:
            u = (t - 0.74) / 0.26
            alpha = int(round(64 * (1.0 - u) + 38 * u))
        vdraw.line([(x, 0), (x, H)], fill=(11, 5, 6, alpha))
    canvas = Image.alpha_composite(canvas, vignette)

    floor = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    fdraw = ImageDraw.Draw(floor)
    for y in range(410, H):
        u = (y - 410) / (H - 410)
        alpha = int(round((u ** 1.4) * 230))
        fdraw.line([(0, y), (W, y)], fill=(11, 5, 6, alpha))
    for y in range(0, 110):
        u = 1.0 - (y / 110)
        alpha = int(round((u ** 1.6) * 145))
        fdraw.line([(0, y), (W, y)], fill=(11, 5, 6, alpha))
    canvas = Image.alpha_composite(canvas, floor)

    # 3. Deterministic film grain
    rng = random.Random(20261215)
    grain = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(grain)
    for _ in range(4500):
        px = rng.randrange(0, W)
        py = rng.randrange(0, H)
        ga = rng.randrange(6, 16)
        gdraw.point((px, py), fill=(255, 240, 220, ga))
    canvas = Image.alpha_composite(canvas, grain)

    # 4. Hairline brass inner frame & bottom bar
    draw = ImageDraw.Draw(canvas)
    draw.rectangle([(24, 24), (W - 25, H - 25)], outline=(236, 203, 134, 68), width=1)
    draw.rectangle([(0, H - 6), (W, H)], fill=(199, 154, 76, 255))

    # 5. Wax key seal emblem in top-right corner
    seal_path = PUBLIC_DIR / "apple-touch-icon.png"
    if seal_path.is_file():
        seal_size = 76
        seal = Image.open(seal_path).convert("RGBA").resize((seal_size, seal_size), Image.Resampling.LANCZOS)
        mask = Image.new("L", (seal_size, seal_size), 0)
        ImageDraw.Draw(mask).ellipse((2, 2, seal_size - 3, seal_size - 3), fill=255)
        sx, sy = W - 24 - 28 - seal_size, 48
        canvas.paste(seal, (sx, sy), mask)
        draw.ellipse((sx + 1, sy + 1, sx + seal_size - 2, sy + seal_size - 2), outline=(236, 203, 134, 150), width=2)

    # 6. Editorial typography
    font_kicker = load_font("barlow-condensed-600-latin.woff2", 21)
    font_title = load_font("bodoni-moda-italic-latin.woff2", 112)
    font_body = load_font("newsreader-latin.woff2", 29)
    font_footer = load_font("barlow-condensed-600-latin.woff2", 20)

    left = 68

    # Kicker with crimson REC indicator dot and soft glow
    draw.ellipse((left - 3, 75, left + 15, 93), fill=(220, 38, 38, 110))
    draw.ellipse((left, 78, left + 12, 90), fill=(255, 59, 48, 255))
    draw_tracked(
        draw,
        "REC   ·   FRIDAY, 8:00 PM TO MIDNIGHT   ·   ALIBI.DEVINPEI.COM",
        left + 24,
        71,
        font_kicker,
        (236, 203, 134, 240),
        tracking=2.8,
    )

    # Main masthead title with cinema drop shadow
    for ox, oy, color in [
        (0, 5, (0, 0, 0, 215)),
        (2, 2, (0, 0, 0, 145)),
        (0, 0, (242, 233, 218, 255)),
    ]:
        draw.text((left + ox, 142 + oy), "Hotel Alibi", font=font_title, fill=color)

    # Brass divider bar
    draw.rectangle([(left, 294), (left + 96, 297)], fill=(255, 214, 10, 235))

    # Premise hook
    hook_lines = [
        "Three guests want you fired by midnight.",
        "Interrogate their live AI assistants to uncover",
        "who framed you from Penthouse Suite 909.",
    ]
    hy = 330
    for line in hook_lines:
        draw.text((left, hy + 2), line, font=font_body, fill=(0, 0, 0, 155))
        draw.text((left, hy), line, font=font_body, fill=(238, 228, 212, 244))
        hy += 45

    # Footer strapline
    draw_tracked(
        draw,
        "INTERACTIVE FILM-NOIR MYSTERY   ·   LIVE 5-STAGE QWEN3-14B LORA BENCHMARK",
        left,
        544,
        font_footer,
        (236, 203, 134, 230),
        tracking=2.6,
    )

    rgb = canvas.convert("RGB")
    rgb.save(OUT_PATH, format="PNG", optimize=True)
    size_bytes = OUT_PATH.stat().st_size
    if size_bytes > 480_000:
        pal = rgb.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.FLOYDSTEINBERG)
        pal.save(OUT_PATH, format="PNG", optimize=True)
        size_bytes = OUT_PATH.stat().st_size

    print(f"Wrote {OUT_PATH.relative_to(ROOT)} ({W}x{H}, {size_bytes:,} bytes)")


if __name__ == "__main__":
    main()
