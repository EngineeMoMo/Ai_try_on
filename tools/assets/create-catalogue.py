"""
Draw the built-in garments ("内置款式") the app offers for trying on: apps/mobile/src/static/catalog/*.webp.

Every picture is drawn by tools/assets/catalogue (see cloth.py); no photo and no third-party picture is used, so they belong to this project.
Needs numpy, opencv and Pillow, which the local try-on model already brings along:

    services/local-models/fashn-vton/.venv/Scripts/python.exe tools/assets/create-catalogue.py [name ...]

The labels carry the app's logo, read from apps/mobile/src/static/brand/wordmark.svg: run this again after changing the logo, then copy the
pictures to site/assets/garments (tools/site/capture-screenshots.mjs does that).

Prints the average colour of each garment; apps/mobile/src/domain/catalog.ts has it as the garment's colour.
"""
from __future__ import annotations

import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / 'catalogue'))
OUT = Path(__file__).resolve().parents[2] / 'apps/mobile/src/static/catalog'

SHORT = (1.16, .86)  # Upper-body patterns are cut wider and shorter than they are drawn.


def wardrobe() -> dict:
    import pieces as p
    from cloth import knit
    sea, stripe = ('#F1EEE6', '#27385F'), ('#EEF2F7', '#86A3CE')
    return {
        'white-tee': (SHORT, lambda: p.crew('#F1F0EC')),
        # Straight stripes, as on a shirt laid flat: with stripes that curved over the chest the try-on model broke the pattern.
        'breton-tee': (SHORT, lambda: p.crew(sea[0], sleeve='long', print_=p.hstripes(*sea, 54, 18, 250), sleeve_print=p.hstripes(*sea, 54, 18, 36))),
        'stripe-shirt': (SHORT, lambda: p.shirt(stripe[0], print_=p.vstripes(*stripe, 21, 7))),
        'oat-knit': (SHORT, lambda: p.crew('#D8CBB2', fabric=knit(11, 2.0), sleeve='long', hem='rib', folds=1.1, neckrib=30, print_=p.melange('#D8CBB2', .07))),
        'green-hoodie': (SHORT, p.hoodie), 'black-turtleneck': (SHORT, p.turtleneck), 'wine-cardigan': (SHORT, p.cardigan), 'pink-polo': (SHORT, p.polo),
        'straight-jeans': ((1, 1), p.jeans), 'khaki-chinos': ((1, 1), p.chinos), 'charcoal-slacks': ((1, 1), lambda: p.slacks('#4A4E58')), 'grey-joggers': ((1, 1), p.joggers),
        'teal-pleats': ((1.22, .9), p.pleated), 'caramel-skirt': ((1, 1), p.buttoned_skirt), 'denim-shorts': ((1, 1), lambda: p.jeans('#7D9DC4', p.LEG_SHORT, hem=False, seed=8)),
        'navy-tea-dress': ((1, 1), p.tea_dress), 'black-slip-dress': ((1, 1), p.slip_dress), 'red-dress': ((1, 1), p.shift_dress), 'sage-shirt-dress': ((1.08, .95), p.shirt_dress),
        'navy-blazer': ((1.14, .92), p.blazer), 'beige-trench': ((1.08, .96), p.trench), 'cream-puffer': (SHORT, p.puffer),
        'white-sneakers': ((1, 1), p.sneakers), 'brown-boots': ((1, 1), p.boots),
        'canvas-tote': ((1, 1), p.tote), 'caramel-bag': ((1, 1), lambda: p.tote('#A2683A', '#5E3A21', '#4A2C17')),
        'plaid-scarf': ((1, 1), p.scarf), 'mustard-beanie': ((1, 1), p.beanie),
    }


def draw(name: str) -> tuple[str, str, int]:
    from cloth import cut
    from PIL import Image
    pattern, sew = wardrobe()[name]
    cut(*pattern)
    picture = sew().image()
    file = OUT / f'{name}.webp'
    Image.fromarray(picture, 'RGBA').save(file, 'WEBP', quality=74, alpha_quality=80, method=6)
    solid = picture[picture[..., 3] > 250][:, :3].mean(0)
    return name, '#' + ''.join(f'{round(v):02X}' for v in solid), file.stat().st_size


if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    names = sys.argv[1:] or list(wardrobe())
    with ProcessPoolExecutor(12) as pool:
        done = list(pool.map(draw, names))
    for name, colour, size in done:
        print(f'{name:18} {colour} {size / 1024:5.0f} KB')
    print(f'{len(done)} garments, {sum(d[2] for d in done) / 1024:.0f} KB')
