# /// script
# requires-python = ">=3.11"
# dependencies = ["Pillow==11.3.0"]
# ///
"""Rebuild the Android and PWA icons from the licensed in-game knight artwork."""
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

PUBLIC = Path(__file__).resolve().parent.parent / "public"
SIZE = 1024
FOREST = (18, 57, 48)
SAGE = (40, 78, 60)


def make_icon(maskable):
    tile = Image.new("RGB", (SIZE, SIZE), FOREST)
    draw = ImageDraw.Draw(tile)
    for y in range(SIZE):
        t = y / (SIZE - 1)
        color = tuple(round((1 - t) * a + t * b) for a, b in zip(SAGE, FOREST))
        draw.line([(0, y), (SIZE, y)], fill=color)
    # An inset rule stays clear of Android's adaptive icon crop.
    inset = 142 if maskable else 60
    draw.rounded_rectangle((inset, inset, SIZE-inset, SIZE-inset),
                           radius=112, outline=(160, 151, 106), width=9)
    from_file = Image.open(PUBLIC / "pieces" / "wn.webp").convert("RGBA")
    piece = from_file.crop(from_file.getchannel("A").getbbox())
    extent = 514 if maskable else 640
    piece = ImageOps.contain(piece, (extent, extent), Image.Resampling.LANCZOS)
    tile.paste(piece, ((SIZE-piece.width)//2, (SIZE-piece.height)//2), piece)
    return tile


if __name__ == "__main__":
    folder = PUBLIC / "icons"
    folder.mkdir(exist_ok=True)
    for output, size, maskable in [("icon-192.png", 192, False),
                                   ("icon-512.png", 512, False),
                                   ("maskable.png", 512, True)]:
        make_icon(maskable).resize((size, size), Image.Resampling.LANCZOS).save(
            folder / output, optimize=True)
