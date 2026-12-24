"""
A small cloth renderer. A garment is cut from outlines like a paper pattern, laid down part by part and lit from the upper left:
every part is a height map (its bulge, its folds, the weave), and the light on that height map is what makes it look like cloth.
Everything is computed here; no photo and no picture from anywhere else is involved.
"""
from __future__ import annotations

import math
import re
from functools import cache
from pathlib import Path

import cv2
import numpy as np

W, H, S = 900, 1200, 1.5            # drawing units, and working pixels per unit
PW, PH = int(W * S), int(H * S)
LIGHT = np.array([-0.42, -0.60, 0.68]); LIGHT = LIGHT / np.linalg.norm(LIGHT)
YY, XX = np.mgrid[0:PH, 0:PW].astype(np.float32); XX /= S; YY /= S
CUT = [1., 1., 150.]                # how wide and how long the pattern is cut: x around the middle, y from the shoulder


def cut(wide=1., long=1., top=150.): CUT[:] = [wide, long, top]
def place(x, y): return 450 + (x - 450) * CUT[0], CUT[2] + (y - CUT[2]) * CUT[1]


def rgb(hex_: str) -> np.ndarray:
    return np.array([int(hex_[i:i + 2], 16) for i in (1, 3, 5)], np.float32) / 255


def path(d: str, mirror: bool = False, raw: bool = False) -> np.ndarray:
    """Points along an SVG-like path (absolute M L C Q Z). `mirror` adds the right half to a left half drawn from the middle top to the middle bottom."""
    pts, cur = [], None
    for cmd, body in re.findall(r'([MLCQZ])([^MLCQZ]*)', d):
        n = [float(v) for v in re.findall(r'-?\d+\.?\d*', body)]
        if cmd == 'M': cur = np.array(n[:2]); pts.append(cur); n = n[2:]; cmd = 'L'
        if cmd == 'L':
            for i in range(0, len(n), 2): cur = np.array(n[i:i + 2]); pts.append(cur)
        elif cmd in 'CQ':
            k = 6 if cmd == 'C' else 4
            for i in range(0, len(n), k):
                p = [cur] + [np.array(n[i + j:i + j + 2]) for j in range(0, k, 2)]
                for t in np.linspace(0, 1, 26)[1:]:
                    if cmd == 'C': q = (1-t)**3*p[0] + 3*(1-t)**2*t*p[1] + 3*(1-t)*t*t*p[2] + t**3*p[3]
                    else: q = (1-t)**2*p[0] + 2*(1-t)*t*p[1] + t*t*p[2]
                    pts.append(q)
                cur = p[-1]
    a = np.array(pts, np.float32)
    if not raw: a[:, 0], a[:, 1] = place(a[:, 0], a[:, 1])
    if mirror: a = np.concatenate([a, flip(a)[::-1]])
    return a


def flip(p: np.ndarray) -> np.ndarray:
    q = p.copy(); q[:, 0] = W - q[:, 0]; return q


def strokes(d: str) -> list[np.ndarray]:
    """The closed outlines in the path of an SVG file (absolute M L H V Q A Z), each as a row of points."""
    out: list[list[np.ndarray]] = []
    for cmd, body in re.findall(r'([MLHVQAZ])([^MLHVQAZ]*)', d):
        n = [float(v) for v in re.findall(r'-?\d+\.?\d*', body)]
        if cmd == 'M': out.append([np.array(n)])
        if cmd in 'MZ': continue
        row = out[-1]; p = row[-1]
        if cmd == 'L': row.append(np.array(n))
        elif cmd == 'H': row.append(np.array([n[0], p[1]]))
        elif cmd == 'V': row.append(np.array([p[0], n[0]]))
        elif cmd == 'Q': row += [(1-t)**2 * p + 2*(1-t)*t * np.array(n[:2]) + t*t * np.array(n[2:]) for t in np.linspace(0, 1, 26)[1:]]
        else: # A circular arc: around its middle, the way `sweep` says.
            r, large, sweep, q = n[0], n[3], n[4], np.array(n[5:]); half = (q - p) / 2; far = float(np.hypot(*half))
            c = (p + q) / 2 + math.sqrt(max(0., r * r - far * far)) / far * (1 if large != sweep else -1) * np.array([-half[1], half[0]])
            a, b = (math.atan2(*(v - c)[::-1]) for v in (p, q)); b += 2 * math.pi * ((sweep == 1 and b < a) - (sweep == 0 and b > a))
            row += [c + max(r, far) * np.array([math.cos(t), math.sin(t)]) for t in np.linspace(a, b, 40)[1:]]
    return [np.array(row, np.float32) for row in out]


@cache
def logo() -> list[tuple[str, np.ndarray]]:
    """The strokes of the app's logo with their colours, read from the file the app shows, so the labels in the clothes always carry the current one."""
    svg = (Path(__file__).resolve().parents[3] / 'apps/mobile/src/static/brand/wordmark.svg').read_text(encoding='utf-8')
    found = []
    for attributes in re.findall(r'<path ([^>]*)/>', svg):
        colour, d = re.search(r'fill="(#\w+)"', attributes)[1], re.search(r'\bd="([^"]+)"', attributes)[1]
        across = re.search(r'translate\((\d+)\)', attributes)
        found += [(colour, row + np.array([float(across[1]) if across else 0., 0.], np.float32)) for row in strokes(d)]
    return found


def fill(points: np.ndarray) -> np.ndarray:
    m = np.zeros((PH, PW), np.uint8)
    cv2.fillPoly(m, [np.round(points * S * 16).astype(np.int32)], 255, cv2.LINE_AA, 4)
    return m.astype(np.float32) / 255


def blur(a: np.ndarray, r: float, ry: float | None = None) -> np.ndarray:
    return cv2.GaussianBlur(a, (0, 0), max(.3, r * S), sigmaY=max(.3, (ry if ry is not None else r) * S))


def line(points: np.ndarray, width: float, soft: float = 0) -> np.ndarray:
    m = np.zeros((PH, PW), np.uint8)
    cv2.polylines(m, [np.round(points * S * 16).astype(np.int32)], False, 255, max(1, int(round(width * S))), cv2.LINE_AA, 4)
    a = m.astype(np.float32) / 255
    return blur(a, soft) if soft else a


def noise(seed: int, sx: float, sy: float, octaves: int = 3) -> np.ndarray:
    """Smooth noise in -1..1 with separate feature sizes (in units) across and along."""
    r, out, amp = np.random.default_rng(seed), np.zeros((PH, PW), np.float32), 1.
    for o in range(octaves):
        gw, gh = max(3, int(W / sx * 2**o) + 3), max(3, int(H / sy * 2**o) + 3)
        out += amp * cv2.resize(r.standard_normal((gh, gw)).astype(np.float32), (PW, PH), interpolation=cv2.INTER_CUBIC)
        amp *= .5
    return out / (np.abs(out).max() + 1e-6)


# ---- fabrics: a fine height pattern (what you feel) ----
def twill(size=3.2, amp=.5): return lambda x, y: amp * np.sin((x + y * 1.7) * 2 * np.pi / size) * (0.75 + .25 * np.sin((x - y * .4) * 2 * np.pi / (size * 1.6)))
def plain(size=2.8, amp=.35): return lambda x, y: amp * (np.sin(x * 2 * np.pi / size) * np.sin(y * 2 * np.pi / size))
def rib(size=7, amp=2.2): return lambda x, y: amp * np.abs(np.sin(x * np.pi / size)) ** .7
def knit(size=9, amp=2.0):
    def f(x, y):
        u = (x / size) % 1; v = (y / (size * .82) + np.abs(u - .5) * 1.5) % 1
        return amp * (np.sin(u * 2 * np.pi - np.pi / 2) * .5 + .5) ** .55 * (.55 + .45 * np.sin(v * 2 * np.pi))
    return f
def smooth(): return lambda x, y: np.zeros_like(x)


class Garment:
    def __init__(self, seed=1):
        self.color = np.zeros((PH, PW, 3), np.float32); self.alpha = np.zeros((PH, PW), np.float32); self.seed = seed

    def shade(self, height, gloss=0., k=1.):
        gx = cv2.Sobel(height, cv2.CV_32F, 1, 0, ksize=3) / 8 * k; gy = cv2.Sobel(height, cv2.CV_32F, 0, 1, ksize=3) / 8 * k
        inv = 1 / np.sqrt(gx * gx + gy * gy + 1)
        d = (-gx * LIGHT[0] - gy * LIGHT[1] + LIGHT[2]) * inv
        sh = np.clip(d, 0, None) / LIGHT[2]                      # 1.0 on a flat, level piece of cloth
        hv = np.array([LIGHT[0], LIGHT[1], LIGHT[2] + 1]); hv /= np.linalg.norm(hv)
        sp = np.clip((-gx * hv[0] - gy * hv[1] + hv[2]) * inv, 0, 1) ** 42
        return sh, sp * gloss

    def part(self, outline, color, fabric=None, height=None, volume=34, edge=5, round_=7, wrinkle=0., wsize=(70, 260), print_=None, gloss=0., drop=9, dark=.30, contrast=1., seed=0, warp=None, k=1.15, rim=1., hollow=1.):
        """One piece of cloth laid on top of what is there already."""
        m = fill(outline) if isinstance(outline, np.ndarray) and outline.ndim == 2 and outline.shape[1] == 2 else outline
        solid = (m > .5).astype(np.uint8)
        d = cv2.distanceTransform(solid, cv2.DIST_L2, 5) / S
        h = edge * (1 - np.exp(-d / round_)) + volume * blur(m, 46) * 1.0
        if wrinkle: h = h + wrinkle * noise(self.seed * 97 + seed, *wsize)
        if height is not None: h = h + height
        x, y = (XX, YY) if warp is None else warp
        if fabric is not None: h = h + fabric(x, y)
        sh, sp = self.shade(h, gloss, k)
        sh = 1 + (sh - 1) * contrast
        sh = sh * (1 - (np.exp(-d / 4.5) * .13 + np.exp(-d / 22) * .06) * rim)          # cloth turns away from the light at its edge
        big = h if fabric is None else h - fabric(x, y)
        sh = sh * (1 - np.clip((blur(big, 13) - big) / 9, 0, 1) * .34 * hollow)        # light does not reach into the hollows
        base = np.broadcast_to(rgb(color) if isinstance(color, str) else color, (PH, PW, 3)) if print_ is None else print_(x, y)
        lit = base * sh[..., None] ** np.array([1.0, .985, .955], np.float32) + sp[..., None]
        if drop: # soft shadow on the cloth below
            sdw = blur(np.roll(m, (int(drop * .55 * S), int(drop * .25 * S)), (0, 1)), drop) * dark
            self.color *= (1 - sdw * (1 - m) * (self.alpha > 0))[..., None]
        self.color = self.color * (1 - m[..., None]) + np.clip(lit, 0, 1) * m[..., None]
        self.alpha = np.maximum(self.alpha, m)
        return m

    def seam(self, points, strength=.35, width=1.6, inside=None):
        """A sewn line: a dark groove with a lit lower lip."""
        m = line(points, width, .5) * (self.alpha if inside is None else inside)
        lo = line(points + np.array([.9, 1.5], np.float32), width, .7) * (self.alpha if inside is None else inside)
        self.color *= (1 - m * strength)[..., None]; self.color += (lo * strength * .22)[..., None] * self.color

    def stitch(self, points, color, gap=9., length=6., width=1.7, strength=.95):
        p = np.asarray(points, np.float32); seg = np.linalg.norm(np.diff(p, axis=0), axis=1); s = np.concatenate([[0], np.cumsum(seg)])
        m = np.zeros((PH, PW), np.uint8)
        for a in np.arange(0, s[-1] - length, gap):
            q = [[np.interp(v, s, p[:, 0]), np.interp(v, s, p[:, 1])] for v in (a, a + length / 2, a + length)]
            cv2.polylines(m, [np.round(np.array(q) * S * 16).astype(np.int32)], False, 255, max(1, round(width * S)), cv2.LINE_AA, 4)
        m = m.astype(np.float32) / 255 * self.alpha
        self.color *= (1 - blur(np.roll(m, 2, 0), .9) * .28)[..., None]
        self.color = self.color * (1 - (m * strength)[..., None]) + rgb(color) * (m * strength)[..., None]

    def button(self, x, y, r=9, color='#F2EFE8', holes=True):
        x, y = place(x, y)
        d = np.hypot(XX - x, YY - y); m = np.clip((r - d) * S + .5, 0, 1)
        sdw = np.clip(1 - np.hypot(XX - x - 1.6, YY - y - 2.6) / (r * 1.45), 0, 1) ** .8 * .42
        self.color *= (1 - sdw * self.alpha * (1 - m))[..., None]
        tone = 1 + ((x - XX) + (y - YY)) / r * .10; ring = np.exp(-((d - r * .74) / 1.2) ** 2) * .14
        c = rgb(color) * (tone - ring)[..., None]
        if holes:
            for dx, dy in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
                c *= (1 - np.clip((r * .15 - np.hypot(XX - x - dx * r * .26, YY - y - dy * r * .26)) * S + .5, 0, 1) * .6)[..., None]
        self.color = self.color * (1 - m[..., None]) + np.clip(c, 0, 1) * m[..., None]

    def darken(self, mask, amount): self.color *= (1 - mask * amount)[..., None]

    def mend(self, largest=400):
        """Closes small gaps between two pieces of cloth with cloth in the shade. The ground would shine through them, and a try-on model copies that as a white line."""
        n, area, stats, _ = cv2.connectedComponentsWithStats((self.alpha < .98).astype(np.uint8), connectivity=4)
        gap = np.zeros(self.alpha.shape, np.uint8)
        for i in range(1, n):
            if i != area[0, 0] and stats[i, cv2.CC_STAT_AREA] < largest * S * S: gap[area == i] = 1
        gap = cv2.dilate(gap, np.ones((5, 5), np.uint8))
        cloth = cv2.inpaint((np.clip(self.color, 0, 1) * 255).astype(np.uint8), gap, 3, cv2.INPAINT_TELEA).astype(np.float32) / 255
        self.color = np.where(gap[..., None] > 0, cloth * .8, self.color); self.alpha = np.maximum(self.alpha, gap)

    def image(self, longest=960, widest=760, margin=6) -> np.ndarray:
        """The finished piece as RGBA, cropped to its outline: whoever shows it decides how much air it gets."""
        a = self.alpha[..., None]
        out = np.concatenate([np.clip(self.color, 0, 1) * a, a], 2)
        ys, xs = np.where(self.alpha > .02)
        out = np.clip(out[ys.min():ys.max() + 1, xs.min():xs.max() + 1], 0, 1)
        h, w = out.shape[:2]
        k = min(1, longest / h, widest / w)
        out = cv2.resize(out, (round(w * k), round(h * k)), interpolation=cv2.INTER_AREA)
        out = cv2.copyMakeBorder(out, margin, margin, margin, margin, cv2.BORDER_CONSTANT, value=(0, 0, 0, 0))
        colour = out[..., :3] / np.maximum(out[..., 3:], 1e-4)
        return (np.concatenate([np.clip(colour, 0, 1), out[..., 3:]], 2) * 255 + .5).astype(np.uint8)


def fold(points, width, amp, soft=None, lean=0.0):
    """A ridge along a line; `lean` puts a valley beside it, which is what makes it read as a fold and not as a tube."""
    p = path(points) if isinstance(points, str) else np.asarray(points, np.float32)
    n = len(p); a = np.zeros((PH, PW), np.float32)
    for i in range(0, n - 1): # thin at both ends, full in the middle
        t = (i + .5) / (n - 1); w = math.sin(math.pi * min(1, t * 1.15 + .08)) ** .7
        cv2.line(a, tuple(int(v) for v in np.round(p[i] * S * 16)), tuple(int(v) for v in np.round(p[i + 1] * S * 16)), float(w), max(1, int(width * S * (.5 + .5 * w))), cv2.LINE_AA, 4)
    r = blur(a, soft or width * .55)
    if lean: r = r - .8 * np.roll(blur(a, (soft or width * .55) * 1.15), int(width * lean * S), 1)
    return r * amp


def both(points, *a, **k):
    p = path(points) if isinstance(points, str) else points
    lean = k.pop('lean', 0)
    return fold(p, *a, lean=lean, **k) + fold(flip(p), *a, lean=-lean, **k)
