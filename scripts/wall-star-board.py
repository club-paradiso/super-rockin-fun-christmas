"""Rebuild the star-of-peace 2.4:1 board cut, right-aligned so the cross stays (left = 778)."""
import sys
from PIL import Image, ImageFilter, ImageChops
import numpy as np
Image.MAX_IMAGE_PIXELS = None
themes, raw_path, out = sys.argv[1], sys.argv[2], sys.argv[3]
OW, OH = 2048, 682
FULL_W, H = 3874, 1290          # original at board height
OLD_LEFT, NEW_LEFT, W = 200, 778, 3096
S = H / 1279                    # board px per canvas px (canvas: 3840 x 1279, base cut top 60)
raw = Image.open(raw_path).convert("RGB")
base2 = Image.open(f"{themes}/star-of-peace@2x.jpg").convert("RGB")   # 7680 x 2160

def build(d):
    fw, fh = FULL_W * d, H * d
    # C: the Figma original, enlarged (only the two right-hand corners end up visible).
    c = raw.resize((fw, fh), Image.LANCZOS)
    c = c.filter(ImageFilter.UnsharpMask(radius=1.2 * d, percent=60, threshold=2))
    canvas = c.copy()
    # B: the theme's own 2x picture (pegs painted out), rows 60..1140 of the canvas.
    r0 = int(np.ceil(60 * S * d)) + 1
    r1 = int(np.floor(1140 * S * d)) - 1
    box = (0.0, (r0 / d / S - 60) * 2, 7680.0, (r1 / d / S - 60) * 2)
    b = base2.resize((fw, r1 - r0), Image.LANCZOS, box=box)
    # feather B's top and bottom edges into C over 20*d px
    f = 20 * d
    mask = np.ones((r1 - r0, fw), np.float32)
    ramp = np.linspace(0, 1, f, dtype=np.float32)
    mask[:f, :] *= ramp[:, None]
    mask[-f:, :] *= ramp[::-1][:, None]
    canvas.paste(b, (0, r0), Image.fromarray((mask * 255).astype(np.uint8)))
    # A: the old board cut (full height), x 200..3296 of the canvas, feathered on its right edge.
    a = Image.open(f"{themes}/star-of-peace.board{'@2x' if d == 2 else ''}.jpg").convert("RGB")
    am = np.ones((fh, W * d), np.float32)
    g = 40 * d
    am[:, -g:] *= np.linspace(1, 0, g, dtype=np.float32)[None, :]
    canvas.paste(a, (OLD_LEFT * d, 0), Image.fromarray((am * 255).astype(np.uint8)))
    return canvas.crop((NEW_LEFT * d, 0, (NEW_LEFT + W) * d, fh))

for d in (1, 2):
    im = build(d)
    name = f"{out}/star-of-peace.board{'@2x' if d == 2 else ''}.jpg"
    im.save(name, quality=88, subsampling=0, optimize=True)
    print(name, im.size)
