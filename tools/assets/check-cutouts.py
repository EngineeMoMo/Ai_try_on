"""Marks what the cut-outs of the built-in pieces kept of their photo's backdrop.

    .cache/imagegen/venv/Scripts/python.exe tools/assets/check-cutouts.py [name ...] [--from DIR] [--to DIR]

For every piece in --from (default apps/mobile/src/static/catalog) it takes <name>-photo.webp and <name>-cut.webp and
finds the kept pixels of the cut-out that have the colour of the photo's backdrop, also where the backdrop lies in
shadow. It prints them as connected patches and writes <to>/<name>.png (default .cache/imagegen/check) with three views
side by side: the cut-out on magenta, the same with the patches in green, the cut-out on dark grey.

It only points at places to look at:
- cloth of the backdrop's colour is marked as well (grey joggers on a grey backdrop), so a patch is not a fault by itself;
- a leftover thinner than a few pixels, or one that took on the cloth's colour, is not listed.
So look at every picture at full size on both colours, and zoom into what looks odd. Looking at small pictures side by
side is not enough: a pale backdrop next to pale cloth cannot be seen that way.

Needs numpy and Pillow; the environment of generate-pictures.py has both.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
HUE = 7        # how far from the backdrop a pixel may be in colour (Lab a, b) and still count as backdrop
DARKER = 50    # the backdrop in shadow: this much darker than the backdrop at the picture's border (Lab L)
LIGHTER = 8
SMALL = 30     # patches with fewer pixels are not listed
LOUD, DARK, MARK = (255, 0, 255), (37, 37, 37), (0, 255, 0)


def lab(rgb):
    v = rgb.astype(np.float64) / 255
    v = np.where(v > 0.04045, ((v + 0.055) / 1.055) ** 2.4, v / 12.92)
    m = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]])
    xyz = v @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def backdrop(photo):
    """The colour of the photo's border: the median of a ring along its four sides."""
    height, width = photo.shape[:2]
    ring = max(8, round(min(height, width) * 0.04))
    border = np.concatenate([photo[:ring].reshape(-1, 3), photo[-ring:].reshape(-1, 3), photo[:, :ring].reshape(-1, 3), photo[:, -ring:].reshape(-1, 3)])
    return np.median(lab(border), axis=0)


def patches(like, kept, light):
    """Connected groups of marked pixels: (pixels, left, top, right, bottom, pixels on the cut-out's outline, mean lightness), largest first."""
    height, width = like.shape
    seen, found, mark = np.zeros_like(like), [], np.zeros_like(like)
    for top, left in zip(*np.nonzero(like)):
        if seen[top, left]:
            continue
        seen[top, left] = True
        todo, cells = [(top, left)], []
        while todo:
            y, x = todo.pop()
            cells.append((y, x))
            for yy, xx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= yy < height and 0 <= xx < width and like[yy, xx] and not seen[yy, xx]:
                    seen[yy, xx] = True
                    todo.append((yy, xx))
        if len(cells) < SMALL:
            continue
        ys, xs = np.array(cells).T
        outline = sum(1 for y, x in cells if y in (0, height - 1) or x in (0, width - 1) or not (kept[y - 1, x] and kept[y + 1, x] and kept[y, x - 1] and kept[y, x + 1]))
        mark[ys, xs] = True
        found.append((len(cells), int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()), outline, round(float(light[ys, xs].mean()), 1)))
    return sorted(found, reverse=True), mark


def over(cut, colour):
    alpha = cut[..., 3:4].astype(np.float64) / 255
    return (cut[..., :3] * alpha + np.array(colour) * (1 - alpha)).astype(np.uint8)


def main(arguments):
    options, names = {'--from': ROOT / 'apps/mobile/src/static/catalog', '--to': ROOT / '.cache/imagegen/check'}, []
    while arguments:
        one = arguments.pop(0)
        if one in options:
            if not arguments:
                raise SystemExit(f'{one} needs a folder.')
            options[one] = Path(arguments.pop(0)).resolve()
        elif one.startswith('--'):
            raise SystemExit(f'Unknown option {one}. Usage: check-cutouts.py [name ...] [--from DIR] [--to DIR]')
        else:
            names.append(one)
    source, target = options['--from'], options['--to']
    names = names or sorted(path.name[:-len('-cut.webp')] for path in source.glob('*-cut.webp'))
    if not names:
        raise SystemExit(f'No cut-outs in {source}.')
    target.mkdir(parents=True, exist_ok=True)
    for name in names:
        photo, cut = source / f'{name}-photo.webp', source / f'{name}-cut.webp'
        if not photo.is_file() or not cut.is_file():
            raise SystemExit(f'{name}: {photo.name} or {cut.name} is not in {source}.')
        l0, a0, b0 = backdrop(np.asarray(Image.open(photo).convert('RGB')))
        pixels = np.asarray(Image.open(cut).convert('RGBA'))
        kept, colour = pixels[..., 3] >= 128, lab(pixels[..., :3])
        like = kept & (np.hypot(colour[..., 1] - a0, colour[..., 2] - b0) <= HUE) & (colour[..., 0] >= l0 - DARKER) & (colour[..., 0] <= l0 + LIGHTER)
        found, mark = patches(like, kept, colour[..., 0])
        height, width = like.shape
        print(f'{name}: {width}x{height}, backdrop L {l0:.0f} a {a0:.1f} b {b0:.1f}; backdrop-coloured {int(like.sum())} px = {like.sum() / max(1, kept.sum()):.1%} of the cut-out; patches of {SMALL}+ px: {len(found)}')
        for size, left, top, right, bottom, outline, light in found[:8]:
            print(f'    {size:6d} px  box {left},{top}-{right},{bottom}  on the outline {outline}  L {light}')
        loud = over(pixels, LOUD)
        marked = loud.copy()
        marked[mark] = MARK
        gap = np.full((height, 12, 3), 255, np.uint8)
        Image.fromarray(np.concatenate([loud, gap, marked, gap, over(pixels, DARK)], axis=1)).save(target / f'{name}.png')
    print(f'{len(names)} pictures written to {target}')


if __name__ == '__main__':
    main(sys.argv[1:])
