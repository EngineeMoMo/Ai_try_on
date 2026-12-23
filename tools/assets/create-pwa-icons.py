"""Generate the PWA / home-screen icons (a white hanger on the brand indigo). Run when the artwork changes:

    services/api/.venv/Scripts/python.exe tools/assets/create-pwa-icons.py

Pure geometry, no fonts, so the output is identical on every machine.
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[2] / 'apps' / 'mobile' / 'public' / 'icons'
INDIGO, WHITE = (52, 75, 155), (255, 255, 255)
SUPERSAMPLE = 4


def hanger(size: int, scale: float) -> Image.Image:
    """`scale` shrinks the artwork toward the centre; maskable icons need it inside the 80% safe zone."""
    big = size * SUPERSAMPLE
    image = Image.new('RGB', (big, big), INDIGO)
    draw = ImageDraw.Draw(image)

    def point(x: float, y: float) -> tuple[float, float]:
        return (0.5 + (x - 0.5) * scale) * big, (0.5 + (y - 0.5) * scale) * big

    stroke = max(2, round(0.038 * scale * big))
    cx, cy = point(0.5, 0.30)
    radius = 0.10 * scale * big
    draw.arc([cx - radius, cy - radius, cx + radius, cy + radius], start=120, end=420, fill=WHITE, width=stroke)
    neck_top, apex = point(0.5, 0.30 + 0.10 - 0.012), point(0.5, 0.50)
    left, right = point(0.18, 0.70), point(0.82, 0.70)
    for a, b in ((neck_top, apex), (apex, right), (right, left), (left, apex)):
        draw.line([a, b], fill=WHITE, width=stroke)
    for p in (neck_top, apex, left, right):  # Round the joints and line ends.
        draw.ellipse([p[0] - stroke / 2, p[1] - stroke / 2, p[0] + stroke / 2, p[1] + stroke / 2], fill=WHITE)
    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    targets = {'icon-192.png': (192, 1.0), 'icon-512.png': (512, 1.0), 'icon-maskable-512.png': (512, 0.72), 'apple-touch-icon.png': (180, 1.0)}
    for name, (size, scale) in targets.items():
        hanger(size, scale).save(OUT / name, optimize=True)
        print('wrote', OUT / name)


if __name__ == '__main__':
    main()
