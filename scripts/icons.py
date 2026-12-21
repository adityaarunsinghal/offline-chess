# /// script
# requires-python = ">=3.11"
# dependencies = ["Pillow==11.3.0", "aggdraw==1.4.1"]
# ///
"""Draw the circular Offline Chess knight and its mask-safe Android artwork."""
from pathlib import Path

import aggdraw
from PIL import Image, ImageDraw

PUBLIC = Path(__file__).resolve().parent.parent / "public"
SCALE = 4
SIZE = 256 * SCALE
PAPER = "#f3f5f6"
INK = "#152438"
COBALT = "#2355c6"
VERMILION = "#f26743"


def scaled(*coords):
    return tuple(value * SCALE for value in coords)


def draw_badge():
    badge = Image.new("RGBA", (SIZE, SIZE))
    draw = ImageDraw.Draw(badge)
    draw.ellipse(scaled(5, 5, 251, 251), fill=INK, outline=PAPER, width=3 * SCALE)
    draw.ellipse(scaled(16, 16, 240, 240), fill=COBALT)
    # A single colored index on the rim echoes a tournament clock.
    draw.arc(scaled(10, 10, 246, 246), 294, 331, fill=VERMILION, width=10 * SCALE)

    knight = aggdraw.Path()
    knight.moveto(*scaled(76, 174))
    knight.curveto(*scaled(80, 151, 116, 138, 126, 110))
    knight.lineto(*scaled(109, 121))
    knight.curveto(*scaled(104, 133, 96, 141, 88, 137))
    knight.lineto(*scaled(72, 130))
    knight.curveto(*scaled(66, 128, 65, 122, 67, 116))
    knight.lineto(*scaled(88, 87))
    knight.lineto(*scaled(103, 72))
    knight.lineto(*scaled(105, 47))
    knight.lineto(*scaled(122, 63))
    knight.lineto(*scaled(137, 54))
    knight.lineto(*scaled(136, 68))
    knight.curveto(*scaled(163, 72, 182, 92, 188, 125))
    knight.lineto(*scaled(195, 174))
    knight.close()
    ink = aggdraw.Draw(badge)
    ink.path(knight, aggdraw.Brush(PAPER))
    ink.flush()

    draw = ImageDraw.Draw(badge)
    draw.polygon([scaled(95, 93), scaled(109, 87), scaled(103, 98)], fill=INK)
    draw.polygon([scaled(72, 116), scaled(80, 111), scaled(77, 119)], fill=INK)
    # Cut into the mane to keep the curved back readable at launcher size.
    draw.polygon([scaled(150, 79), scaled(170, 94), scaled(178, 119)], fill=COBALT)
    draw.polygon([scaled(75, 182), scaled(197, 182), scaled(200, 193), scaled(72, 193)], fill=PAPER)
    return badge


if __name__ == "__main__":
    folder = PUBLIC / "icons"
    folder.mkdir(exist_ok=True)
    badge = draw_badge()
    for size in (192, 512):
        badge.resize((size, size), Image.Resampling.LANCZOS).save(folder / f"icon-{size}.png", optimize=True)
    # Android can apply its own outer mask. The entire emblem fits the safe circle.
    maskable = Image.new("RGB", (512, 512), PAPER)
    foreground = badge.resize((400, 400), Image.Resampling.LANCZOS)
    maskable.paste(foreground, (56, 56), foreground)
    maskable.save(folder / "maskable.png", optimize=True)
