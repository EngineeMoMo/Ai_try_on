"""The patterns of the garments: outlines, seams, folds and trimmings, in drawing units of a 900 x 1200 sheet."""
from __future__ import annotations

from cloth import *

SL_SHORT = 'M240,196 C190,222 146,310 108,398 L212,448 C232,424 246,398 250,372 C266,322 262,250 240,196 Z'
SL_LONG = 'M240,196 C188,226 158,330 136,470 C122,580 106,690 96,800 L182,822 C200,700 226,560 250,372 C266,322 262,250 240,196 Z'


def rot(angle, cx=0., cy=0.):
    a = math.radians(angle); c, s = math.cos(a), math.sin(a)
    return (XX - cx) * c + (YY - cy) * s, -(XX - cx) * s + (YY - cy) * c


def jersey(seed=5, amp=.22): n = noise(seed, 3.6, 5.2, 2) * amp; return lambda x, y: n
def melange(color, amount=.10, seed=21):
    n = noise(seed, 3.4, 11, 2) * amount; c = rgb(color)
    return lambda x, y: np.clip(c * (1 + n[..., None]), 0, 1)


def hstripes(ground, stripe, period=46, width=17, y0=0, sag=0.):
    a, b = rgb(ground), rgb(stripe)
    def f(x, y):
        v = (y - y0 + sag * ((XX - 450) / 220) ** 2) % period
        m = np.clip(np.minimum(v, width - v) * S * .9 + .5, 0, 1)
        return a * (1 - m[..., None]) + b * m[..., None]
    return f


def vstripes(ground, stripe, period=22, width=6):
    a, b = rgb(ground), rgb(stripe)
    def f(x, y):
        v = x % period; m = np.clip(np.minimum(v, width - v) * S * .8 + .5, 0, 1) * .85
        return a * (1 - m[..., None]) + b * m[..., None]
    return f


def body_folds(k=1., hem=930):
    return (both('M256,376 C290,386 330,374 380,338', 24, 10 * k, lean=.7) + both('M254,398 C286,434 330,456 396,462', 20, 7 * k, lean=.6)
            + both(f'M264,{hem} C270,{hem-110} 292,700 302,560', 26, 8 * k, lean=.9) + fold(f'M428,{hem+12} C422,{hem-90} 446,760 428,610', 32, 7 * k, lean=.8)
            + fold(f'M566,{hem+8} C560,{hem-80} 532,790 546,680', 26, 8 * k, lean=-.8) + fold('M330,640 C360,600 372,540 366,470', 24, 4 * k, lean=.8) + fold('M520,600 C500,560 512,500 548,460', 24, 4 * k, lean=-.7))


def sleeve_folds_long(k=1.):
    return (both('M222,430 C200,452 170,466 142,470', 20, 11 * k, lean=.0) + both('M226,470 C196,500 166,506 132,512', 17, 9 * k) + both('M214,540 C190,548 160,560 126,556', 16, 7 * k)
            + both('M236,392 C222,340 226,290 238,240', 18, 7 * k, lean=.7) + both('M186,760 C160,742 130,748 104,744', 16, 8 * k) + both('M190,716 C166,700 140,704 112,700', 15, 6 * k) + both('M176,300 C160,400 146,500 130,640', 20, 6 * k, lean=.8))


def crew(color, fabric=None, print_=None, sleeve='short', hem='plain', wrinkle=7, neck_drop=0, folds=1., neckrib=None, volume=46, seed=3, gloss=0., sleeve_print=None, hem_y=926, k=1.15):
    g = Garment(seed); fabric = fabric or jersey(seed)
    side = tuple(rgb(color) * .70)
    g.part(path('M372,150 Q450,190 528,150 L528,186 Q450,262 372,186 Z'), side, fabric, volume=0, edge=2, drop=0)
    label(g, 450, 196)
    sl = path(SL_SHORT if sleeve == 'short' else SL_LONG)
    f = (both('M214,440 C216,400 232,350 252,300', 16, 7 * folds, lean=.9) + both('M160,404 C176,372 196,340 220,300', 14, 5 * folds, lean=.9)) if sleeve == 'short' else sleeve_folds_long(folds)
    for i, p in enumerate((sl, flip(sl))):
        ang = (24 if sleeve == 'short' else 9) * (1 if i == 0 else -1)
        g.part(p, color, fabric, height=f, volume=volume * .72, wrinkle=wrinkle * .7, wsize=(110, 170), drop=0, rim=.8, print_=(sleeve_print or print_), warp=rot(ang, 450, 200) if (print_ or fabric.__name__ != '<lambda>') else None, gloss=gloss, k=k, seed=i)
    bottom = hem_y if hem == 'plain' else hem_y - 34
    body = path(f'M450,{214+neck_drop} C408,{214+neck_drop} 380,190 372,150 L240,196 C262,250 266,322 250,372 C252,480 256,560 250,660 C246,760 242,850 {240 if hem=="plain" else 246},{bottom} Q345,{bottom+24} 450,{bottom+24}', mirror=True)
    g.part(body, color, fabric, height=body_folds(folds, bottom), volume=volume, wrinkle=wrinkle, wsize=(190, 420), drop=7, dark=.13, rim=.8, print_=print_, gloss=gloss, k=k)
    ribh = neckrib if neckrib is not None else 23
    neck = np.concatenate([path(f'M372,150 C380,190 408,{214+neck_drop} 450,{214+neck_drop} C492,{214+neck_drop} 520,190 528,150'), path(f'M{528+ribh*.86},{150+ribh*.36} C{528+ribh*.5},{204+ribh*.4} 500,{214+neck_drop+ribh} 450,{214+neck_drop+ribh} C400,{214+neck_drop+ribh} {372-ribh*.5},{204+ribh*.4} {372-ribh*.86},{150+ribh*.36}')])
    a = np.arctan2(YY - 110, XX - 450)
    g.part(neck, color, None, height=(1.5 if hem == 'plain' else 2.6) * np.abs(np.sin(a * (64 if hem == 'plain' else 40))) ** .8, volume=0, edge=4, round_=5, drop=5, dark=.16, rim=.7,
           contrast=.45 if min(rgb(color)) > .8 else 1.)  # deep ribs on white cloth read as a grey trim
    if hem == 'plain':
        for y in (17, 23): g.seam(path(f'M240,{bottom-y} Q345,{bottom+24-y} 450,{bottom+24-y} Q555,{bottom+24-y} 660,{bottom-y}'), .14, 1.1)
        q = 'M114,384 L218,434' if sleeve == 'short' else 'M99,776 L186,798'
        g.seam(path(q), .15, 1.1); g.seam(flip(path(q)), .15, 1.1)
    else:
        band = path(f'M450,{bottom+20} Q340,{bottom+20} 244,{bottom-4} L256,{bottom+56} Q345,{bottom+76} 450,{bottom+76}', mirror=True)
        g.part(band, color, rib(9, 3.2), volume=10, edge=6, round_=6, drop=5, dark=.2)
        cuff = path('M94,792 L186,816 L178,880 L90,860 Z')
        for i, p in enumerate((cuff, flip(cuff))): g.part(p, color, rib(8, 3), volume=8, edge=5, round_=6, drop=5, dark=.2, warp=rot(8 if i == 0 else -8))
    return g


def logo_on(g, x, y, h, ink=None, strength=1., word=True):
    """The app's logo, `h` high around this place: both characters or only 衣, in its own colours or in one `ink`."""
    rows = [(colour, row) for colour, row in logo() if word or row[:, 0].max() < 1010]
    everything = np.concatenate([row for _, row in rows]); lo, hi = everything.min(0), everything.max(0); sc = h / (hi - lo)[1]
    for colour in dict.fromkeys(colour for colour, _ in rows):
        m = np.maximum.reduce([fill((row - (lo + hi) / 2) * sc + np.array([x, y], np.float32)) for c, row in rows if c == colour]) * strength
        g.color = g.color * (1 - m[..., None]) + rgb(ink or colour) * m[..., None]


def label(g, x, y, w=46, h=21):
    """A woven neck label with the logo of the app."""
    x, y = place(x, y)
    o = np.array([[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]], np.float32)
    g.part(o, '#F3F1EC', None, volume=0, edge=.5, round_=1.5, drop=2, dark=.2)
    logo_on(g, x, y, h * .62)


def shirt(color, fabric=None, print_=None, pocket=True, buttons='#F4F2EC', long_=True, body_len=930, belt=False, seed=7, gloss=0., folds=1., wrinkle=9, shade_in=.74, soft=False):
    g = Garment(seed); fabric = fabric or jersey(seed, .3)
    inside = tuple(rgb(color) * shade_in)
    g.part(path('M380,122 Q450,146 520,122 L530,190 L450,290 L370,190 Z'), inside, fabric, volume=0, edge=2, drop=0)
    label(g, 450, 172)
    sl = path(SL_LONG if long_ else SL_SHORT)
    f = sleeve_folds_long(folds) if long_ else (both('M214,440 C216,400 232,350 252,300', 16, 7 * folds, lean=.9) + both('M160,404 C176,372 196,340 220,300', 14, 5 * folds, lean=.9))
    for i, p in enumerate((sl, flip(sl))):
        g.part(p, color, fabric, height=f, volume=34, wrinkle=wrinkle * .7, wsize=(90, 150), drop=0, rim=.8, print_=print_, warp=rot(9 if i == 0 else -9, 450, 200), gloss=gloss, seed=i)
        if long_:
            c = path('M93,790 L184,814 L176,872 L88,850 Z'); c = c if i == 0 else flip(c)
            g.part(c, color, fabric, volume=8, edge=6, round_=5, drop=6, dark=.22, print_=print_, warp=rot(9 if i == 0 else -9, 450, 200), gloss=gloss)
            e = path('M92,802 L182,826'); e2 = path('M89,842 L178,864')
            for q in (e, e2): g.seam(q if i == 0 else flip(q), .16, 1.1)
            g.button(*( (164, 846) if i == 0 else (736, 846)), 6.5, buttons)
    b = body_len
    half = f'M450,236 L372,146 L240,196 C262,250 266,322 250,372 C252,480 256,560 250,660 C246,740 240,800 240,{b-70} C262,{b-10} 340,{b+16} 450,{b+18}' if not belt else f'M450,236 L372,146 L240,196 C262,250 266,322 250,372 C256,460 272,540 276,600 C250,740 206,900 184,{b} Q320,{b+30} 450,{b+30}'
    body = path(half, mirror=True)
    fo = body_folds(folds, b - 20) if not belt else skirt_folds(276, 600, 184, b, 1.)
    g.part(body, color, fabric, height=fo, volume=44, wrinkle=wrinkle, wsize=(170, 360), drop=7, dark=.14, rim=.8, print_=print_, gloss=gloss)
    pl = path(f'M432,238 L468,238 L468,{b+17} L432,{b+17} Z') if not belt else path(f'M432,238 L468,238 L468,{b+29} L432,{b+29} Z')
    g.part(pl, color, fabric, height=fo, volume=12, edge=3, round_=3, drop=4, dark=.18, print_=print_, rim=.6, gloss=gloss, wrinkle=3)
    for x in (438, 462): g.seam(path(f'M{x},240 L{x},{b+14}'), .12, 1.)
    step = 96
    for y in range(292, b - 20, step):
        if not (belt and 560 < y < 650): g.button(450, y, 7.5, buttons)
    if pocket:
        k = path('M512,372 L606,372 L606,470 L559,498 L512,470 Z')
        g.part(k, color, fabric, volume=8, edge=3, round_=3, drop=4, dark=.18, print_=print_, rim=.7); g.seam(path('M512,390 L606,390'), .18, 1.2)
    if not belt: g.seam(path(f'M242,{b-82} C264,{b-22} 340,{b+4} 450,{b+6} C560,{b+4} 636,{b-22} 658,{b-82}'), .13, 1.1)
    # collar: the stand, then one leaf on each side
    leaf = path('M384,112 C372,128 364,148 360,170 L394,280 C420,262 440,246 450,226 C424,204 400,170 396,128 Z')
    for p in (leaf, flip(leaf)):
        g.part(p, color, fabric, volume=16, edge=7, round_=7, drop=9, dark=.26, print_=print_, warp=rot(28 if p is leaf else -28, 450, 200), gloss=gloss)
    for q in ('M370,172 L400,266 C420,252 436,240 443,227',): g.seam(path(q), .14, 1.1); g.seam(flip(path(q)), .14, 1.1)
    g.button(450, 246, 7, buttons)
    return g


def skirt_folds(wx, wy, hx, hy, amp=1., n=5, seed=4, w=34):
    """Folds that fall from a waist and open towards the hem."""
    r = np.random.default_rng(seed); out = np.zeros((PH, PW), np.float32)
    for i in range(n):
        t = (i + .5 + r.uniform(-.22, .22)) / n * 2 - 1
        xw, xh = 450 + t * (450 - wx) * .92, 450 + t * (450 - hx) * .95; top = wy + r.uniform(10, 150)
        out += fold(f'M{xh:.0f},{hy+16} C{xh*.86+xw*.14:.0f},{hy*.72+wy*.28:.0f} {xw*.6+xh*.4:.0f},{hy*.4+wy*.6:.0f} {xw:.0f},{top:.0f}', w * r.uniform(.8, 1.25), 13 * amp * r.uniform(.7, 1.2), lean=.85 * (1 if t > 0 else -1) * -1)
    return out


def hoodie(color='#3F5B4E'):
    g = crew(color, fabric=jersey(4, .42), sleeve='long', hem='rib', wrinkle=9, folds=1.25, volume=54, seed=9, k=1.1, print_=melange(color, .06))
    hood = path('M450,258 C404,246 366,214 350,168 C338,104 376,40 450,38', mirror=True)
    g.part(hood, color, jersey(4, .42), height=both('M366,190 C360,130 388,80 440,62', 20, 9, lean=.8) + both('M398,232 C378,206 366,176 366,140', 14, 6, lean=.8), volume=40, wrinkle=6, wsize=(90, 120), drop=12, dark=.34)
    hole = path('M450,232 C424,220 402,192 398,154 C394,108 416,78 450,76', mirror=True)
    g.part(hole, tuple(rgb(color) * .52), jersey(4, .4), height=both('M412,190 C404,150 416,110 440,94', 20, 5), volume=-26, edge=1, drop=0, rim=1.6)
    g.seam(path('M450,244 C416,232 392,198 388,154 C384,102 412,66 450,64 C488,66 516,102 512,154 C508,198 484,232 450,244'), .22, 1.4)
    pk = path('M316,676 L584,676 L634,806 L626,862 L274,862 L266,806 Z')
    g.part(pk, color, jersey(4, .42), height=both('M330,850 C340,800 360,760 380,700', 24, 7, lean=.8), volume=24, edge=6, drop=9, dark=.3, wrinkle=6, wsize=(120, 90))
    for q in ('M328,688 L278,806', 'M326,688 L574,688'): g.seam(path(q), .2, 1.3)
    g.seam(flip(path('M328,688 L278,806')), .2, 1.3)
    for x, e in ((424, 414), (476, 488)):
        p = path(f'M{x},238 C{x-6 if x<450 else x+6},290 {e},330 {e},392')
        m = line(p, 7); g.darken(blur(np.roll(m, 5, 1), 4) * g.alpha, .35)
        tone = .86 + .14 * np.sin((YY + XX * .6) * 1.1)
        g.color = g.color * (1 - m[..., None]) + (rgb('#E8E6DE') * tone[..., None]) * m[..., None]
        t = line(path(f'M{e},380 L{e},400'), 8); g.color = g.color * (1 - t[..., None]) + rgb('#C9C5B8') * t[..., None]
        ey = np.clip((6.5 - np.hypot(XX - x, YY - 238)) * S + .5, 0, 1); g.color = g.color * (1 - ey[..., None]) + rgb('#B9B4A6') * ey[..., None]
    return g


def turtleneck(color='#2B2D34'):
    g = crew(color, fabric=rib(8, 1.5), sleeve='long', hem='plain', wrinkle=7, folds=1.05, volume=48, seed=6, k=1.2, neckrib=10)
    c = path('M450,102 Q410,100 380,88 C376,120 372,150 362,184 Q400,214 450,216', mirror=True)
    g.part(c, color, rib(7, 2.6), height=fold('M370,150 Q450,178 530,150', 14, 9, lean=0), volume=22, edge=7, drop=9, dark=.34)
    g.part(path('M381,88 Q450,122 519,88 Q450,74 381,88 Z'), tuple(rgb(color) * .55), None, volume=0, edge=2, drop=0)
    return g


def cardigan(color='#7E2F40', buttons='#E8DFCF'):
    g = Garment(8); fb = knit(10, 1.9); inside = tuple(rgb(color) * .62)
    g.part(path('M370,150 Q450,184 530,150 L540,260 L450,470 L360,260 Z'), inside, fb, volume=0, edge=2, drop=0)
    label(g, 450, 196)
    sl = path(SL_LONG)
    for i, p in enumerate((sl, flip(sl))):
        g.part(p, color, fb, height=sleeve_folds_long(1.2), volume=38, wrinkle=6, wsize=(100, 160), drop=0, rim=.8, warp=rot(9 if i == 0 else -9, 450, 200))
        c = path('M94,792 L186,816 L178,884 L90,862 Z'); g.part(c if i == 0 else flip(c), color, rib(9, 3.2), volume=8, edge=5, drop=5, dark=.2, warp=rot(8 if i == 0 else -8))
    left = path('M450,470 L366,196 L372,150 L240,196 C262,250 266,322 250,372 C252,480 256,560 250,660 C246,760 246,820 246,892 Q345,916 450,916 Z')
    for p in (left, flip(left)): g.part(p, color, fb, height=body_folds(.9, 892), volume=44, wrinkle=6, wsize=(180, 380), drop=6, dark=.14, rim=.8)
    band = path('M450,912 Q340,912 244,888 L256,948 Q345,968 450,968', mirror=True); g.part(band, color, rib(9, 3.2), volume=10, edge=6, drop=5, dark=.2)
    for s in (1, 0):
        b = path('M372,148 C366,200 372,240 392,300 C412,360 434,410 434,470 L434,968 L466,968 L466,462 C462,404 440,352 420,296 C402,246 394,200 398,154 Z')
        b = flip(b) if s else b
        g.part(b, color, rib(6, 2.2), volume=8, edge=5, drop=6, dark=.22, warp=(YY, XX))
    for y in range(520, 960, 86): g.button(450, y, 10, buttons)
    return g


def polo(color='#E7C9C8'):
    g = crew(color, fabric=plain(5.2, .55), sleeve='short', hem='plain', wrinkle=7, seed=12, neckrib=4)
    v = path('M416,196 L484,196 L470,356 L430,356 Z'); g.part(path('M400,150 L500,150 L452,300 Z'), tuple(rgb(color) * .68), None, volume=0, edge=1, drop=0)
    pl = path('M434,214 L472,214 L472,372 L434,372 Z'); g.part(pl, color, plain(5.2, .5), volume=8, edge=4, drop=6, dark=.22)
    for y in (276, 340): g.button(453, y, 7, '#F6F1EC')
    leaf = path('M382,124 C368,140 360,160 358,182 L392,272 C418,256 440,240 452,222 C426,204 402,174 396,138 Z')
    for p in (leaf, flip(leaf)): g.part(p, color, rib(5, 1.2), volume=14, edge=6, drop=8, dark=.24, warp=rot(28 if p is leaf else -28))
    for i in (0, 1):
        c = path('M106,392 L214,444 L206,464 L98,412 Z'); g.part(c if i == 0 else flip(c), color, rib(5, 1.6), volume=4, edge=3, drop=4, dark=.18, warp=rot(-26 if i == 0 else 26))
    return g



BLACK = '#2B2C33'


# ---- bottoms ----
def denim(color, fade=.18, seed=11):
    a, b = noise(seed, 60, 420, 3) * .5 + noise(seed + 1, 2.2, 26, 2) * .5, rgb(color)
    def f(x, y):
        k = np.exp(-(((XX - 330) / 60) ** 2 + ((YY - 520) / 190) ** 2)) + np.exp(-(((XX - 570) / 60) ** 2 + ((YY - 520) / 190) ** 2))
        return np.clip(b * (1 + a * .10 + k * fade)[..., None] + (k * fade * .18)[..., None], 0, 1)
    return f


LEG_WIDE = 'M300,150 C286,250 262,330 254,430 C244,600 236,800 226,1090 L396,1100 C404,900 424,640 446,440 L452,150 Z'
LEG_SLIM = 'M300,150 C284,250 264,330 260,430 C258,600 264,850 272,1094 L396,1100 C404,900 426,640 447,440 L452,150 Z'
LEG_PRESSED = 'M300,150 C284,250 260,330 252,430 C246,600 246,850 246,1094 L402,1100 C408,900 426,640 447,440 L452,150 Z'
LEG_TAPER = 'M296,150 C278,250 250,330 246,430 C246,620 268,860 288,1030 L390,1036 C402,900 426,640 447,452 L452,150 Z'
LEG_SHORT = 'M300,150 C286,240 262,330 250,420 C242,480 236,520 230,566 L436,584 C442,540 446,500 447,440 L452,150 Z'


def leg_folds(k=1.):
    return (fold('M446,430 C400,424 350,400 300,372', 20, 10 * k) + fold('M440,452 C400,470 350,476 292,462', 18, 8 * k) + fold('M432,480 C396,520 350,540 280,540', 18, 5 * k)
            + fold('M250,700 C290,690 340,700 404,680', 20, 5 * k) + fold('M246,740 C300,752 350,744 408,732', 18, 5 * k) + fold('M232,1040 C280,1022 340,1040 396,1024', 16, 6 * k) + fold('M318,1080 C324,900 336,700 344,480', 30, 7 * k))


def trousers(color, leg=LEG_SLIM, fabric=None, print_=None, folds=1., seed=5, crease=0., wrinkle=6, waist=True):
    g = Garment(seed); fabric = fabric or twill(2.6, .3)
    g.part(path('M306,96 Q450,124 594,96 L594,130 Q450,160 306,130 Z'), tuple(rgb(color) * .55), None, volume=0, edge=2, drop=0)
    f = leg_folds(folds)
    if crease: f = f + crease * np.exp(-np.abs(XX - (346 - (YY - 200) * .022)) / 7) * np.clip((YY - 210) / 160, 0, 1)
    for p, h in ((path(leg), f), (flip(path(leg)), f[:, ::-1])): g.part(p, color, fabric, height=h, volume=50, wrinkle=wrinkle, wsize=(90, 220), print_=print_, drop=6, dark=.28)
    g.seam(path('M450,190 C452,280 452,360 448,440'), .5, 2.)
    if waist: g.part(path('M304,92 Q450,120 596,92 L601,146 Q450,176 299,146 Z'), color, fabric, volume=0, edge=5, print_=print_, drop=6, dark=.32)
    return g


def loops(g, color, fabric, print_=None, xs=(340, 560)):
    for x in xs: g.part(path(f'M{x-8},94 L{x+8},94 L{x+8},164 L{x-8},164 Z'), color, fabric, volume=0, edge=4, print_=print_, drop=4, dark=.28)


def jeans(color='#40608C', leg=LEG_WIDE, hem=True, seed=5):
    dn, pr = twill(3.4, .5), denim(color, seed=seed * 7); g = trousers(color, leg, dn, pr, seed=seed); T = '#D6A25C'
    for d in (6, 47): g.stitch(path(f'M{304-d*.1},{92+d} Q450,{120+d} {596+d*.1},{92+d}'), T)
    loops(g, color, dn, pr)
    fly = path('M470,180 C474,260 470,330 452,372'); g.stitch(fly, T); g.stitch(fly + np.array([7, 0], np.float32), T)
    for s in (0, 1):
        m = (lambda q: flip(q)) if s else (lambda q: q); z = -1 if s else 1
        q = m(path('M304,164 C318,232 344,258 392,258 C402,258 408,212 410,172')); g.seam(q, .5, 2.4); g.stitch(q + np.array([-4 * z, 6], np.float32), T)
        o = path('M290,240 C274,330 262,400 258,470 C246,660 240,860 230,1080') if hem else path('M290,240 C274,330 262,400 248,470 L238,560'); g.seam(m(o), .30, 1.6)
        if hem:
            h = m(path('M228,1068 L396,1078')); g.stitch(h, T); g.seam(h + np.array([0, 3], np.float32), .25, 1.4)
            g.stitch(m(path('M440,470 C424,660 408,900 402,1090')) + np.array([-7 * z, 0], np.float32), T, strength=.7)
        else:
            c = path('M232,540 L438,558 L434,600 L226,580 Z'); g.part(m(c), tuple(np.clip(rgb(color) * 1.35 + .10, 0, 1)), dn, volume=6, edge=6, drop=7, dark=.32)
            g.stitch(m(path('M230,570 L435,589')), T, strength=.7)
    g.button(451, 130, 11, '#B98A4E', holes=False)
    return g


def chinos(color='#BCA47C'):
    fb = twill(2.6, .3); g = trousers(color, LEG_SLIM, fb, folds=.95, seed=14, crease=3.5)
    loops(g, color, fb)
    g.seam(path('M470,176 C474,250 470,320 452,360'), .3, 1.3)
    for s in (0, 1):
        q = path('M338,160 C326,200 312,240 294,276'); q = flip(q) if s else q; g.seam(q, .5, 2.2); g.seam(q + np.array([7 if not s else -7, 2], np.float32), .22, 1.1)
        o = path('M290,250 C274,330 264,400 262,470 C262,660 268,860 276,1080'); g.seam(flip(o) if s else o, .28, 1.5)
        h = path('M273,1066 L397,1072'); g.seam(flip(h) if s else h, .2, 1.2)
    g.button(451, 130, 9, '#7C6545')
    return g


def slacks(color=BLACK):
    fb = twill(2.2, .18); g = trousers(color, LEG_PRESSED, fb, folds=.6, seed=16, crease=9, wrinkle=4)
    for s in (0, 1):
        q = path('M330,156 C320,200 308,240 292,280'); g.seam(flip(q) if s else q, .55, 2.)
        for x in (372, 396):
            t = path(f'M{x},164 C{x-4},210 {x-8},250 {x-12},300'); g.seam(flip(t) if s else t, .5, 1.8)
    loops(g, color, fb, xs=(326, 574)); g.seam(path('M468,172 C472,250 468,320 452,360'), .4, 1.3); g.button(451, 129, 7, '#15161A')
    return g


def joggers(color='#A3A7AC'):
    fb, pr = jersey(17, .5), melange(color, .16, 31); g = trousers(color, LEG_TAPER, fb, pr, folds=1.15, seed=17, wrinkle=9, waist=False)
    g.part(path('M304,86 Q450,112 596,86 L604,166 Q450,196 296,166 Z'), color, rib(8, 3), volume=10, edge=6, drop=7, dark=.26, print_=pr)
    for i in (0, 1):
        c = path('M284,1016 L392,1024 L386,1104 L296,1098 Z'); g.part(flip(c) if i else c, color, rib(8, 3), volume=8, edge=6, drop=5, dark=.24, print_=pr)
        q = path('M300,186 C300,240 292,280 272,316'); g.seam(flip(q) if i else q, .5, 2.6)
    for x, e, l in ((434, 420, 330), (466, 476, 300)):
        p = path(f'M{x},142 C{x-2},200 {e},250 {e},{l}'); m = line(p, 7); g.darken(blur(np.roll(m, 5, 1), 4) * g.alpha, .32)
        tone = .88 + .12 * np.sin((YY + XX * .6) * 1.1); g.color = g.color * (1 - m[..., None]) + (rgb('#F2F1EC') * tone[..., None]) * m[..., None]
    return g


def pleated(color='#2F6270'):
    g = Garment(18); half = np.interp(YY, [150, 980], [118, 268]); u = (XX - 450) / half
    saw = (u * 8.5 + .15) % 1; h = blur((saw ** 1.15 * 17 - 8).astype(np.float32), 1.1)
    g.part(path('M336,128 Q450,150 564,128 L564,160 L336,160 Z'), tuple(rgb(color) * .55), None, volume=0, edge=1, drop=0)
    g.part(path('M334,168 C318,360 246,760 186,972 Q320,1006 450,1006', mirror=True), color, jersey(18, .2), height=h * np.clip((YY - 150) / 90, .15, 1), volume=30, wrinkle=4, wsize=(200, 500), drop=0, gloss=.10, k=1.3)
    g.part(path('M334,124 Q450,146 566,124 L570,178 Q450,200 330,178 Z'), color, jersey(18, .2), volume=8, edge=6, drop=8, dark=.32)
    return g


def buttoned_skirt(color='#A46B3C'):
    g = Garment(19); fb = jersey(19, .5); pr = melange(color, .10, 44)
    g.part(path('M326,196 Q450,218 574,196 L574,230 L326,230 Z'), tuple(rgb(color) * .5), None, volume=0, edge=1, drop=0)
    g.part(path('M326,236 C310,400 262,640 236,800 Q340,828 450,828', mirror=True), color, fb, height=skirt_folds(326, 236, 236, 820, .8, 5, 9), volume=46, wrinkle=7, wsize=(160, 260), drop=0, print_=pr)
    g.part(path('M432,230 L468,230 L468,827 L432,827 Z'), color, fb, volume=10, edge=4, drop=6, dark=.25, print_=pr)
    for x in (438, 462): g.seam(path(f'M{x},232 L{x},824'), .2, 1.1)
    for s in (0, 1):
        k = path('M306,420 L402,414 L400,540 L352,556 L290,546 Z'); g.part(flip(k) if s else k, color, fb, volume=10, edge=5, drop=6, dark=.28, print_=pr); q = path('M303,440 L402,433'); g.seam(flip(q) if s else q, .28, 1.3)
    g.seam(path('M242,780 Q340,806 450,806 Q560,806 658,780'), .22, 1.2)
    g.part(path('M324,190 Q450,212 576,190 L581,248 Q450,272 319,248 Z'), color, fb, volume=8, edge=6, drop=7, dark=.3, print_=pr)
    for y in (240, 330, 430, 530, 630, 730): g.button(450, y, 10, '#5B3A20')
    return g


# ---- dresses ----
def blossoms(ground, petals, heart, leaf, seed=3, n=230, size=13):
    r = np.random.default_rng(seed); img = np.zeros((PH, PW, 3), np.float32) + rgb(ground); done = []
    for _ in range(9000):
        x, y = r.uniform(120, 780), r.uniform(100, 1150)
        if any((x - a) ** 2 + (y - b) ** 2 < (size * 2.75) ** 2 for a, b in done): continue
        done.append((x, y)); t = r.uniform(0, 6.28); s = size * r.uniform(.62, 1.1); c = rgb(petals[r.integers(len(petals))])
        P = lambda dx, dy: (int((x + dx) * S * 16), int((y + dy) * S * 16))
        for a in (t + 2.4, t + 3.5): cv2.ellipse(img, P(math.cos(a) * s * 1.35, math.sin(a) * s * 1.35), (int(s * .55 * S * 16), int(s * .22 * S * 16)), math.degrees(a), 0, 360, tuple(float(v) for v in rgb(leaf)), -1, cv2.LINE_AA, 4)
        for i in range(5):
            a = t + i * 1.2566; cv2.ellipse(img, P(math.cos(a) * s * .5, math.sin(a) * s * .5), (int(s * .48 * S * 16), int(s * .36 * S * 16)), math.degrees(a), 0, 360, tuple(float(v) for v in c * (1 - .05 * (i % 2))), -1, cv2.LINE_AA, 4)
        cv2.circle(img, P(0, 0), int(s * .22 * S * 16), tuple(float(v) for v in rgb(heart)), -1, cv2.LINE_AA, 4)
        if len(done) >= n: break
    return lambda x, y: img


def tea_dress():
    g = Garment(20); c = '#2C3E63'; pr = blossoms(c, ('#F1E3D3', '#E9B9A8', '#DDE4EC'), '#E2A93B', '#7F9A86'); fb = jersey(20, .25)
    g.part(path('M374,142 Q450,170 526,142 L540,260 L480,390 L420,390 L360,260 Z'), tuple(rgb(c) * .55), None, volume=0, edge=1, drop=0); label(g, 450, 180)
    sl = path('M296,164 C244,184 200,250 178,330 C210,352 250,362 286,359 C292,338 300,322 316,306 L332,250 L326,170 Z')
    f = both('M196,336 C214,290 250,220 290,190', 18, 8, lean=.8) + both('M240,350 C250,300 270,250 296,220', 16, 7, lean=.8)
    for i, p in enumerate((sl, flip(sl))): g.part(p, c, fb, height=f, volume=30, wrinkle=6, wsize=(80, 120), drop=0, print_=pr, seed=i)
    sk = path('M326,470 C300,640 236,880 190,1070 Q320,1110 450,1110', mirror=True)
    g.part(sk, c, fb, height=skirt_folds(326, 470, 190, 1090, 1.35, 8, 6, 30), volume=46, wrinkle=7, wsize=(120, 420), drop=0, print_=pr)
    left = path('M450,372 L374,142 L296,164 C308,210 312,262 304,300 C308,370 322,430 324,484 Q390,496 468,496 L468,372 Z')
    f = both('M330,470 C350,420 380,390 430,370', 18, 8, lean=.7) + both('M312,300 C340,310 370,300 392,280', 18, 7, lean=.7)
    for p in (left, flip(left)): g.part(p, c, fb, height=f, volume=40, wrinkle=5, wsize=(120, 200), drop=7, dark=.26, print_=pr)
    for q in ('M374,142 L450,372',): g.seam(path(q) + np.array([-7, 2], np.float32), .25, 1.2); g.seam(flip(path(q)) + np.array([7, 2], np.float32), .25, 1.2)
    g.part(path('M322,470 Q450,490 578,470 L580,512 Q450,532 320,512 Z'), c, fb, volume=8, edge=6, drop=8, dark=.34, print_=pr)
    return g


def slip_dress(color='#26272E'):
    g = Garment(21); fb = jersey(21, .12)
    for s in (0, 1):
        q = path('M364,268 C356,206 364,150 384,96'); q = flip(q) if s else q; m = line(q, 11); g.alpha = np.maximum(g.alpha, m); g.color = g.color * (1 - m[..., None]) + rgb(color) * 1.25 * m[..., None]
    g.part(path('M356,262 Q450,310 544,262 L540,330 L360,330 Z'), tuple(rgb(color) * .6), None, volume=0, edge=1, drop=0)
    body = path('M450,322 C420,316 384,286 362,252 C346,276 326,296 306,312 C318,390 330,440 332,500 C312,680 268,900 246,1072 Q340,1104 450,1104', mirror=True)
    f = (both('M330,500 C370,520 410,560 440,640', 26, 9, lean=.7) + both('M336,470 C370,470 410,450 440,420', 22, 9, lean=.6) + fold('M300,1080 C330,900 350,760 346,600', 34, 12, lean=.8) + fold('M430,1096 C440,960 420,800 440,660', 36, 11, lean=.8)
         + fold('M560,1090 C540,920 560,780 540,620', 34, 12, lean=-.8) + both('M330,330 C360,360 400,370 440,350', 22, 9, lean=.6))
    g.part(body, color, fb, height=f, volume=50, wrinkle=7, wsize=(150, 320), drop=0, gloss=.30, k=1.1)
    g.seam(path('M446,328 C418,322 384,294 364,264'), .3, 1.2); g.seam(flip(path('M446,328 C418,322 384,294 364,264')), .3, 1.2)
    return g


def shift_dress(color='#B23A3F'):
    g = Garment(22); fb = twill(2.4, .2)
    g.part(path('M350,136 Q450,170 550,136 L540,218 L360,218 Z'), tuple(rgb(color) * .55), None, volume=0, edge=1, drop=0); label(g, 450, 172)
    body = path('M450,206 C410,204 372,176 350,134 L292,152 C312,210 318,270 292,336 C304,400 322,450 326,510 C300,660 246,850 214,1000 Q330,1034 450,1034', mirror=True)
    f = skirt_folds(326, 520, 214, 1010, 1.1, 6, 12, 34) + both('M330,510 C356,470 392,440 436,430', 20, 7, lean=.7) + both('M306,340 C340,350 372,340 396,312', 20, 7, lean=.7)
    g.part(body, color, fb, height=f, volume=52, wrinkle=6, wsize=(160, 360), drop=0)
    g.seam(path('M326,512 Q450,530 574,512'), .42, 1.8)
    for s in (0, 1):
        q = path('M344,512 C352,440 356,380 340,312'); g.seam(flip(q) if s else q, .26, 1.4)
    n = path('M450,214 C406,212 366,184 342,138'); g.seam(n, .22, 1.2); g.seam(flip(n), .22, 1.2)
    g.seam(path('M221,982 Q330,1014 450,1014 Q570,1014 679,982'), .2, 1.2)
    return g


def shirt_dress(color='#7E9077'):
    g = shirt(color, fabric=twill(2.8, .3), pocket=False, buttons='#E9E3D2', long_=True, body_len=1084, belt=True, seed=23)
    b = tuple(rgb(color) * .82)
    g.part(path('M270,560 Q450,584 630,560 L634,610 Q450,636 266,610 Z'), b, twill(2.8, .3), volume=8, edge=6, drop=9, dark=.36)
    for q in ('M446,592 C420,640 400,700 392,770 L420,778 C432,716 446,660 466,610 Z', 'M456,596 C470,650 484,700 508,752 L534,738 C512,690 500,640 484,598 Z'): g.part(path(q), b, twill(2.8, .3), volume=6, edge=5, drop=7, dark=.3)
    g.part(path('M430,566 L486,568 L488,622 L428,620 Z'), b, twill(2.8, .3), volume=10, edge=8, drop=6, dark=.34)
    return g


# ---- outerwear ----
def lapels(g, color, fabric, notch=(250, 236), low=(450, 470), gloss=0.):
    """A turned collar with notched lapels."""
    x, y = low
    lap = path(f'M372,142 C352,190 340,240 330,262 L372,288 L352,316 C378,372 412,424 {x},{y} C440,380 410,260 396,150 Z'); col = path('M392,112 C364,120 344,150 326,190 C318,216 312,238 306,254 L362,286 C378,240 396,196 414,164 Z')
    for p in (lap, flip(lap)): g.part(p, color, fabric, volume=12, edge=6, drop=10, dark=.32, gloss=gloss, warp=rot(18 if p is lap else -18, 450, 200))
    for p in (col, flip(col)): g.part(p, color, fabric, volume=12, edge=6, drop=9, dark=.32, gloss=gloss, warp=rot(28 if p is col else -28, 450, 200))


def sleeves(g, color, fabric, folds=1., volume=40, **k):
    """Long sleeves whose upper end lies under the body that is laid on top of them."""
    sl = path(SL_LONG.replace('C266,322 262,250 240,196 Z', 'C282,330 284,260 262,196 Z')); f = sleeve_folds_long(folds)
    for i, p in enumerate((sl, flip(sl))): g.part(p, color, fabric, height=f, volume=volume, wrinkle=7, wsize=(90, 150), drop=0, rim=.8, warp=rot(9 if i == 0 else -9, 450, 200), seed=i, **k)


def blazer(color='#2C3853', lining='#8A93A8'):
    g = Garment(24); fb = twill(2.4, .24)
    g.part(path('M366,140 Q450,176 534,140 L560,300 L500,860 L400,860 L340,300 Z'), lining, jersey(24, .2), volume=0, edge=1, drop=0); label(g, 450, 184)
    sleeves(g, color, fb, .8)
    a = path('M452,470 L366,150 L372,140 L240,190 C262,250 268,322 252,372 C260,450 270,520 268,590 C254,700 246,800 244,884 C300,900 380,900 410,884 C446,850 462,740 466,600 Z')
    f = both('M256,376 C290,386 330,374 380,338', 22, 8, lean=.7) + both('M266,600 C300,592 360,596 440,560', 22, 7, lean=.3) + both('M262,880 C270,780 292,700 300,620', 24, 6, lean=.8)
    for p in (flip(a), a): g.part(p, color, fb, height=f, volume=46, wrinkle=4, wsize=(180, 340), drop=9, dark=.34)
    for s in (0, 1):
        q = path('M330,620 C336,520 338,430 330,330'); g.seam(flip(q) if s else q, .24, 1.3)
        k = path('M278,656 L400,664 L400,706 Q340,712 276,700 Z'); g.part(flip(k) if s else k, color, fb, volume=6, edge=4, drop=6, dark=.32)
        for y in (748, 768, 788): g.button(172 if not s else 728, y, 6, '#1B2233')
    w = path('M520,410 L600,398 L602,418 L522,430 Z'); g.part(w, color, fb, volume=3, edge=3, drop=4, dark=.25)
    lapels(g, color, fb, low=(452, 500))
    for y in (546, 640): g.button(446, y, 10, '#1B2233')
    return g


def trench(color='#C3A57A'):
    g = Garment(25); fb = twill(2.6, .28)
    g.part(path('M366,140 Q450,176 534,140 L560,300 L450,520 L340,300 Z'), tuple(rgb(color) * .55), fb, volume=0, edge=1, drop=0); label(g, 450, 184)
    sleeves(g, color, fb, 1.)
    body = 'M452,430 L366,150 L372,140 L240,190 C262,250 268,322 252,372 C260,450 272,520 274,582 C256,740 224,960 206,1116 Q330,1146 {0},1146 L{0},560 Z'
    f = skirt_folds(274, 600, 206, 1130, 1.1, 6, 15, 36) + both('M256,376 C290,386 330,374 380,338', 22, 8, lean=.7) + both('M280,560 C300,500 330,470 380,450', 20, 8, lean=.7)
    g.part(path(body.format(480)), color, fb, height=f, volume=48, wrinkle=7, wsize=(150, 380), drop=8, dark=.28); g.part(flip(path(body.format(540))), color, fb, height=f, volume=48, wrinkle=7, wsize=(150, 380), drop=9, dark=.34)
    flap = path('M534,150 L660,190 C640,250 634,300 646,352 C600,392 548,392 500,372 Z'); g.part(flap, color, fb, volume=14, edge=5, drop=8, dark=.28)
    lapels(g, color, fb, low=(440, 452))
    for s in (0, 1):
        e = path('M250,192 L360,150 L366,172 L262,216 Z'); g.part(flip(e) if s else e, color, fb, volume=6, edge=4, drop=6, dark=.3); g.button(342 if not s else 558, 170, 6, '#6B4B2A')
        k = path('M300,690 L336,684 L352,812 L314,820 Z'); g.part(flip(k) if s else k, color, fb, volume=6, edge=4, drop=6, dark=.3)
        c = path('M92,742 L192,770 L188,794 L90,766 Z'); g.part(flip(c) if s else c, tuple(rgb(color) * .94), fb, volume=5, edge=4, drop=5, dark=.28)
    for y in (470, 660, 770):
        for x in (384, 498): g.button(x, y, 10, '#6B4B2A')
    g.part(path('M266,556 Q450,584 634,556 L638,608 Q450,636 262,608 Z'), tuple(rgb(color) * .94), fb, volume=8, edge=6, drop=9, dark=.36)
    g.part(path('M452,592 C440,650 446,720 432,800 L468,806 C478,720 478,660 488,606 Z'), tuple(rgb(color) * .94), fb, volume=6, edge=5, drop=8, dark=.32)
    o, i = path('M420,556 L494,560 L496,622 L418,618 Z'), path('M434,570 L480,573 L482,608 L432,605 Z')
    g.part(o, '#5B3F25', None, volume=6, edge=6, drop=6, dark=.36); g.part(i, tuple(rgb(color) * .94), fb, volume=2, edge=1, drop=0)
    return g


def puffer(color='#D9D3C4'):
    g = Garment(26); fb = jersey(26, .14); per = 74
    def quilt(y): return 17 * (np.abs(np.sin(np.pi * y / per)) ** .7) + 4.5 * noise(61, 20, 60, 2) * (1 - np.abs(np.sin(np.pi * y / per))) ** .5 + 3 * noise(62, 40, 40, 2)
    col = path('M450,240 C404,238 366,216 346,176 C344,140 352,104 364,80 Q450,112 536,80 C548,104 556,140 554,176 C534,216 496,238 450,240 Z')
    sl = path('M240,196 C176,226 136,330 112,470 C98,590 84,700 78,806 L196,830 C212,700 236,560 256,380 C272,322 262,250 240,196 Z')
    for i, p in enumerate((sl, flip(sl))):
        x, y = rot(9 if i == 0 else -9, 450, 200); g.part(p, color, fb, height=quilt(y + 20), volume=52, edge=10, round_=12, wrinkle=5, wsize=(70, 60), drop=0, gloss=.05, k=.95, hollow=.7, seed=i)
        c = path('M84,804 L194,826 L190,856 L82,834 Z'); g.part(flip(c) if i else c, tuple(rgb(color) * .9), rib(8, 2.4), volume=6, edge=5, drop=5, dark=.24)
    h = quilt(YY + 24)
    left = path('M450,206 L372,146 L240,190 C262,250 268,322 250,372 C246,520 238,740 236,900 Q340,926 450,926 Z')
    for p in (left, flip(left)): g.part(p, color, fb, height=h, volume=52, edge=10, round_=12, wrinkle=5, wsize=(90, 60), drop=8, dark=.2, gloss=.05, k=.95, hollow=.7)
    g.part(path('M450,222 Q340,214 330,150 L352,86 Q450,122 548,86 L570,150 Q560,214 450,222 Z'), color, fb, height=quilt(YY * .9 + 60) * .8, volume=40, edge=9, round_=11, drop=11, dark=.3, gloss=.05, k=.95, hollow=.7)
    g.part(path('M370,92 Q450,124 530,92 Q450,76 370,92 Z'), tuple(rgb(color) * .5), None, volume=0, edge=1, drop=0)
    m = line(path('M450,112 L450,924'), 13); g.darken(blur(m, 5), .3); tone = .5 + .2 * np.sin(YY * 1.9); g.color = g.color * (1 - m[..., None]) + (rgb('#8B8D90') * (tone + .4)[..., None]) * m[..., None]
    t = path('M443,206 L457,206 L459,252 L441,252 Z'); g.part(t, '#6E7073', None, volume=4, edge=4, drop=5, dark=.35)
    g.part(path('M450,914 Q340,914 237,888 L240,926 Q340,952 450,952', mirror=True), tuple(rgb(color) * .92), fb, volume=8, edge=6, drop=6, dark=.24)
    return g


# ---- shoes, bag, accessories ----
def shift(p, dx, dy, k=1.): q = p.copy(); q[:, 0] = 450 + (q[:, 0] - 450) * k + dx; q[:, 1] = 620 + (q[:, 1] - 620) * k + dy; return q


def sneakers(color='#F3F2EE', tab='#2B6E54'):
    g = Garment(27); fb = jersey(27, .14)
    for dx, dy, dim in ((70, -190, .93), (-10, 60, 1.)):
        q = lambda d: shift(path(d), dx, dy)
        c = tuple(rgb(color) * dim)
        g.part(q('M440,470 C470,420 560,420 640,440 C690,452 700,480 690,520 L470,540 Z'), tuple(rgb(color) * .62), None, volume=0, edge=2, drop=0)
        g.part(q('M128,694 C122,658 146,650 190,654 L716,642 C754,640 778,644 782,668 C784,696 774,706 748,708 L180,718 C146,718 132,714 128,694 Z'), tuple(rgb('#ECE9E1') * dim), None, volume=20, edge=9, round_=9, drop=0)
        up = q('M142,668 C130,602 158,560 226,548 C304,536 366,494 412,440 C424,428 440,432 448,446 C476,492 560,520 640,486 C676,470 700,440 706,430 C736,436 752,470 758,520 C764,580 764,630 760,654 L190,668 Z')
        g.part(up, c, fb, height=blur(line(q('M260,640 C330,600 380,560 420,500'), 26), 14) * 6, volume=70, edge=10, round_=12, drop=10, dark=.3, wrinkle=4, wsize=(90, 60))
        g.part(q('M142,668 C130,602 158,560 226,548 C282,566 306,616 302,664 Z'), c, fb, volume=34, edge=7, round_=8, drop=6, dark=.2); 
        stay = q('M262,560 C330,530 378,486 420,432 L460,470 C436,520 400,566 352,604 C322,596 288,580 262,560 Z'); g.part(stay, c, fb, volume=16, edge=6, drop=6, dark=.22)
        g.part(q('M706,430 C736,436 752,470 758,520 C764,580 764,630 760,658 L692,660 C690,600 684,540 660,480 C684,466 698,446 706,430 Z'), tuple(rgb(tab) * dim), fb, volume=20, edge=6, drop=6, dark=.22)
        for s in (q('M308,664 C312,612 290,570 244,550'), q('M688,656 C686,600 678,540 654,488'), q('M440,470 C480,520 580,540 660,494')): g.seam(s, .22, 1.3); g.seam(s + np.array([5, 1], np.float32), .16, 1.1)
        g.seam(q('M136,680 C300,686 600,674 780,660'), .22, 1.6)
        for i in range(5):
            t = i / 4; x0, y0, x1, y1 = 292 + t * 122, 566 - t * 104, 346 + t * 104, 588 - t * 92
            ln = q(f'M{x0:.0f},{y0:.0f} Q{(x0+x1)/2+6:.0f},{(y0+y1)/2-16:.0f} {x1:.0f},{y1:.0f}'); m = line(ln, 11); g.darken(blur(np.roll(m, 6, 0), 3) * g.alpha, .3); g.color = g.color * (1 - m[..., None]) + rgb('#FBFAF6') * dim * m[..., None]
    return g


def boots(color='#6A4227'):
    g = Garment(28); fb = jersey(28, .3); pr = melange(color, .12, 52)
    for dx, dy, dim in ((96, -120, .86), (-20, 40, 1.)):
        q = lambda d: shift(path(d), dx, dy)
        c = tuple(rgb(color) * dim); p2 = lambda x, y, dim=dim: pr(x, y) * dim
        g.part(q('M130,900 C126,872 150,866 190,868 L520,872 L540,862 L732,862 L734,930 L560,934 L540,902 L180,912 C146,912 132,912 130,900 Z'), tuple(rgb('#2A211C') * (dim + .1)), None, volume=10, edge=7, drop=0)
        g.part(q('M448,398 Q580,372 716,398 L708,430 L456,430 Z'), tuple(rgb(color) * .4), None, volume=0, edge=1, drop=0)
        up = q('M450,400 Q580,424 716,400 C712,520 716,620 728,720 C738,790 740,830 734,866 L166,876 C126,872 122,812 150,780 C186,742 262,738 330,712 C400,686 440,650 448,596 C454,540 452,470 450,400 Z')
        f = blur(line(q('M440,640 C480,690 540,710 600,704'), 24), 13) * 10 + blur(line(q('M420,690 C470,740 540,756 610,744'), 22), 12) * 8
        g.part(up, c, fb, height=f, volume=84, edge=11, round_=14, drop=10, dark=.3, wrinkle=6, wsize=(80, 80), print_=p2, gloss=.16)
        g.part(q('M540,424 Q590,430 640,420 C644,500 636,580 606,650 C572,600 546,520 540,424 Z'), tuple(rgb('#35241A') * dim), rib(6, 2.4), volume=8, edge=5, drop=5, dark=.2)
        g.part(q('M682,376 L708,374 L706,436 L686,438 Z'), tuple(rgb('#35241A') * dim), rib(5, 1.4), volume=4, edge=4, drop=6, dark=.3)
        g.seam(q('M150,846 C300,858 560,850 734,838'), .14, 1.3)
    g.mend()
    return g


def tote(color='#DCD2BD', leather='#8B5A34', stamp='#2A2622'):
    g = Garment(29); fb = plain(5, .7); pr = melange(color, .07, 63)
    for d, dim in (('M300,560 C300,300 340,190 450,190 C560,190 600,300 600,560', .72), ('M322,590 C322,350 360,250 450,250 C540,250 578,350 578,590', 1.)):
        m = line(path(d), 26); solid = (m > .5).astype(np.uint8); d2 = cv2.distanceTransform(solid, cv2.DIST_L2, 5) / S
        if dim == 1.:
            g.part(path('M206,486 Q450,506 694,486 L734,986 Q450,1024 166,986 Z'), color, fb, height=both('M230,520 C260,640 250,760 226,900', 30, 9, lean=.8) + fold('M430,540 C450,680 420,800 440,940', 36, 8, lean=.8) + both('M190,960 C250,930 300,940 340,980', 26, 8), volume=60, edge=7, wrinkle=8, wsize=(120, 260), drop=0, print_=pr)
        sh, sp = g.shade(12 * (1 - np.exp(-d2 / 6)) * m, .2); c = rgb(leather) * dim * sh[..., None] + sp[..., None]
        g.darken(blur(np.roll(m, (8, 6), (0, 1)), 6) * g.alpha * (1 - m), .34 if dim == 1. else 0); g.color = g.color * (1 - m[..., None]) + np.clip(c, 0, 1) * m[..., None]; g.alpha = np.maximum(g.alpha, m)
        if dim != 1.: g.part(path('M212,482 Q450,470 688,482 L690,520 L210,520 Z'), tuple(rgb(color) * .55), None, volume=0, edge=1, drop=0)
    g.seam(path('M208,524 Q450,544 692,524'), .26, 1.4)
    g.part(path('M172,902 Q450,938 728,902 L734,986 Q450,1024 166,986 Z'), leather, jersey(29, .3), volume=16, edge=6, drop=6, dark=.26, gloss=.12)
    for x in (322, 578):
        k = path(f'M{x-20},566 L{x+20},566 L{x+20},640 L{x},656 L{x-20},640 Z'); g.part(k, leather, jersey(29, .3), volume=8, edge=5, drop=6, dark=.3, gloss=.12); g.stitch(path(f'M{x-13},574 L{x-13},634 L{x},645 L{x+13},634 L{x+13},574'), '#E3C08E', gap=7, length=4.6, width=1.4)
    logo_on(g, *place(450, 712), 34, ink=stamp, strength=.92)
    return g


def tartan(ground, bands, period=150):
    def f(x, y):
        out = np.zeros((PH, PW, 3), np.float32) + rgb(ground)
        for off, w, c, k in bands:
            for v in (x, y):
                t = (v - off) % period; m = np.clip(np.minimum(t, w - t) * S * .7 + .5, 0, 1) * k; out = out * (1 - m[..., None]) + rgb(c) * m[..., None]
        return out
    return f


def scarf(c='#8F9AA6'):
    g = Garment(30)
    pr = tartan(c, ((0, 46, '#2F3F5C', .62), (70, 10, '#F0EBDF', .8), (92, 10, '#F0EBDF', .8), (122, 5, '#B3293D', .9))); fb = twill(3.4, .7)
    def fringe(p0, p1, n=17, l=58):
        for i in range(n):
            t = i / (n - 1); x, y = p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t; w = (i % 3 - 1) * 3
            m = line(np.array([[x, y - 6], [x + w * .5, y + l * .5], [x + w, y + l + (i % 2) * 5]], np.float32), 6.5); g.alpha = np.maximum(g.alpha, m); g.color = g.color * (1 - m[..., None]) + rgb(('#2F3F5C', c, c, '#E9E3D6')[i % 4]) * (.86 + .1 * (i % 2)) * m[..., None]
    fringe((474, 900), (628, 884)); g.part(path('M438,330 L560,320 C580,520 610,720 632,884 L472,902 C462,720 446,520 438,330 Z'), c, fb, height=fold('M500,360 C520,540 540,720 556,880', 34, 10, lean=.8) + fold('M470,360 C480,540 500,720 512,890', 24, 6, lean=.8), volume=40, wrinkle=8, wsize=(90, 200), drop=0, print_=pr, warp=rot(6, 450, 300))
    fringe((286, 1010), (452, 1022)); g.part(path('M352,330 L492,336 C484,560 470,800 452,1022 L284,1010 C310,780 336,560 352,330 Z'), c, fb, height=fold('M420,360 C410,580 390,800 372,1006', 36, 10, lean=.8) + fold('M460,360 C452,580 440,800 420,1010', 24, 6, lean=-.8), volume=40, wrinkle=8, wsize=(90, 200), drop=12, dark=.34, print_=pr, warp=rot(-6, 450, 300))
    g.part(path('M300,210 C330,150 570,150 600,210 L560,262 C520,222 380,222 340,262 Z'), tuple(rgb(c) * .7), fb, volume=16, edge=5, drop=0, print_=lambda x, y: pr(x, y) * .72, warp=rot(0))
    g.part(path('M286,196 C262,268 300,360 380,392 C430,408 500,404 540,386 C606,352 636,270 614,196 C596,250 540,300 450,302 C360,300 304,250 286,196 Z'), c, fb, height=both('M300,240 C330,310 380,340 440,346', 24, 10, lean=.6) + fold('M330,340 C400,380 500,380 570,330', 20, 8), volume=46, wrinkle=7, wsize=(110, 90), drop=14, dark=.38, print_=pr, warp=rot(12, 450, 300))
    return g


def beanie(color='#C98F2B'):
    g = Garment(31); a = np.arctan2(XX - 450, 1050 - YY); fb = lambda x, y: 4.4 * np.abs(np.sin(a * 62)) ** .7 * (.8 + .2 * np.sin(YY * .55))
    g.part(path('M250,640 C236,430 318,262 450,258', mirror=True), color, fb, height=both('M330,420 C350,350 390,300 440,280', 30, 9, lean=.7) + fold('M420,600 C410,500 430,400 450,300', 34, 7, lean=.8), volume=90, edge=9, round_=12, wrinkle=8, wsize=(120, 120), drop=0, k=1.05)
    b = np.arctan2(XX - 450, 1500 - YY); g.part(path('M232,600 C300,646 600,646 668,600 C672,650 668,704 660,752 C590,804 310,804 240,752 C232,704 228,650 232,600 Z'), color, lambda x, y: 5 * np.abs(np.sin(b * 100)) ** .7, volume=50, edge=10, round_=10, drop=12, dark=.36, wrinkle=5, wsize=(120, 90), k=1.05)
    label(g, 540, 712, 62, 40)
    return g
