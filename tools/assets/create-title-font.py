"""
Make the title typeface: Noto Serif SC (semibold) cut down to the characters the app and the website really use in their titles, so it
stays small.

    services/local-models/fashn-vton/.venv/Scripts/python.exe tools/assets/create-title-font.py [path to NotoSerifSC-VF.ttf]

Run it after changing a title: `npm test` fails when a title uses a character that is missing here. Needs fontTools, which the local try-on
model already brings along. The source font is part of Windows 11; elsewhere take it from https://fonts.google.com/noto/specimen/Noto+Serif+SC.
It is licensed under the SIL Open Font License 1.1, which asks a changed version to keep the licence (OFL.txt, next to the result).
"""
from __future__ import annotations

import re
import sys
from pathlib import Path
from shutil import copyfile
from string import ascii_letters

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parents[2]
SRC, OUT = ROOT / 'apps/mobile/src', ROOT / 'apps/mobile/src/static/fonts'
SITE = ROOT / 'site'
FAMILY = 'Yixu Title'
ALWAYS = '0123456789.,:%+-/（）()，。？！：、“”《》…—年月日周一二三四五六星期春夏秋冬季件套次元¥￥ ' + ascii_letters
"""Where titles are written: class="title …" and "empty-title", the title of a sheet, and TITLE_TEXTS in the scripts."""
PATTERNS = (r'class="(?:[\w-]+ )*(?:title|empty-title|modal-title|look-title|canvas-title)(?: [\w-]+)*"[^>]*>(.*?)</(?:text|view)>', r'<ModalSheet\b[^>]*?\btitle="([^"]*)"', r':title="([^"]*)"')


def title_characters() -> str:
    found: set[str] = set(ALWAYS)
    for file in sorted(SRC.rglob('*.vue')):
        text = file.read_text('utf8')
        for pattern in PATTERNS:
            for match in re.findall(pattern, text, re.S):
                found.update(c for c in match if ord(c) >= 0x2E80 or c in ALWAYS)
    return ''.join(sorted(found))


def site_characters() -> str:
    found: set[str] = set(ALWAYS)
    for file in (SITE / 'index.html', SITE / 'manual/index.html'):
        for match in re.findall(r'<h[12]\b[^>]*>(.*?)</h[12]>', file.read_text('utf8'), re.S):
            found.update(c for c in match if ord(c) >= 0x2E80)
    return ''.join(sorted(found))


def cut(source: Path, characters: str, out: Path) -> None:
    font = instantiateVariableFont(TTFont(source), {'wght': 600})
    options = subset.Options(layout_features=['kern', 'palt', 'locl', 'ccmp'], name_IDs=[0, 1, 2, 3, 4, 5, 6, 13, 14], notdef_outline=True, hinting=False)
    cutter = subset.Subsetter(options)
    cutter.populate(text=characters)
    cutter.subset(font)
    for record in font['name'].names:
        if record.nameID in (1, 4, 16):
            record.string = FAMILY
        elif record.nameID == 6:
            record.string = 'YixuTitle-SemiBold'
        elif record.nameID == 3:
            record.string = 'YixuTitle; cut from Noto Serif SC 2.02'
    font.flavor = 'woff'
    out.mkdir(parents=True, exist_ok=True)
    font.save(out / 'yixu-title.woff')
    (out / 'yixu-title.txt').write_text(characters + '\n', 'utf8', newline='\n')
    print(f'{out.relative_to(ROOT)}: {len(characters)} characters, {(out / "yixu-title.woff").stat().st_size / 1024:.0f} KB')


def main() -> None:
    source = Path(sys.argv[1] if len(sys.argv) > 1 else 'C:/Windows/Fonts/NotoSerifSC-VF.ttf')
    cut(source, title_characters(), OUT)
    cut(source, site_characters(), SITE / 'assets/fonts')
    copyfile(OUT / 'OFL.txt', SITE / 'assets/fonts/OFL.txt')


if __name__ == '__main__':
    main()
