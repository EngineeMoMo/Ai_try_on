"""
Fetch the model that makes the pictures of the built-in garments and of the sample models: Z-Image-Turbo by Tongyi-MAI (Alibaba),
Apache-2.0, from its publisher's own hub (https://modelscope.cn/models/Tongyi-MAI/Z-Image-Turbo) into .cache/imagegen/Z-Image-Turbo.

About 33 GB. Every file is checked against the SHA-256 the hub lists for it. Large files come in pieces over several connections; a piece
that stalls is asked for again, and a run that was interrupted goes on where it stopped:

    python tools/assets/fetch-image-model.py

Only the standard library is used. Nothing of this is part of the app: delete .cache/imagegen when the pictures are made.
"""
from __future__ import annotations

import hashlib
import json
import shutil
import sys
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

MODEL = 'Tongyi-MAI/Z-Image-Turbo'
HUB = 'https://modelscope.cn'
OUT = Path(__file__).resolve().parents[2] / '.cache/imagegen/Z-Image-Turbo'
PIECE = 64 * 1024 * 1024
LINES = 8
SKIP = ('assets/', '.gitattributes')  # The model card's own illustrations are not needed to run it.


def ask(url: str, start: int | None = None, end: int | None = None):
    headers = {} if start is None else {'Range': f'bytes={start}-{end}'}
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60)


def listing() -> list[dict]:
    with ask(f'{HUB}/api/v1/models/{MODEL}/repo/files?Revision=master&Recursive=true') as answer:
        files = json.load(answer)['Data']['Files']
    return sorted((f for f in files if f.get('Type') != 'tree' and not f['Path'].startswith(SKIP)), key=lambda f: f['Size'])


def digest(path: Path) -> str:
    sha = hashlib.sha256()
    with open(path, 'rb') as file:
        for block in iter(lambda: file.read(8 << 20), b''):
            sha.update(block)
    return sha.hexdigest()


def piece(url: str, part: Path, start: int, end: int) -> None:
    """One stretch of a file. Whatever is there already is kept and the rest is asked for."""
    wanted = end - start + 1
    for attempt in range(60):
        have = part.stat().st_size if part.exists() else 0
        if have == wanted:
            return
        if have > wanted:
            part.unlink()
            have = 0
        try:
            with ask(url, start + have, end) as answer:
                # A small file is sent whole whatever stretch was asked for: that is this piece when it begins at the beginning.
                if answer.status == 200 and start == 0:
                    have = 0
                elif answer.status != 206:
                    raise OSError(f'HTTP {answer.status}')
                with open(part, 'ab' if have else 'wb') as out:
                    left = wanted - have
                    while left:
                        block = answer.read(min(1 << 20, left))
                        if not block:
                            break
                        out.write(block)
                        left -= len(block)
        except Exception:  # A stalled or broken connection: wait a little and go on from where it stopped.
            time.sleep(min(30, 2 + attempt * 2))
    raise OSError(f'{part}: gave up after many attempts')


def fetch(file: dict) -> str:
    path, size, sha = file['Path'], file['Size'], file['Sha256']
    target = OUT / path
    if target.exists() and target.stat().st_size == size and digest(target) == sha:
        return 'already there'
    target.parent.mkdir(parents=True, exist_ok=True)
    parts = target.with_name(target.name + '.parts')
    parts.mkdir(exist_ok=True)
    url = f'{HUB}/models/{MODEL}/resolve/master/{path}'
    spans = [(index, start, min(start + PIECE, size) - 1) for index, start in enumerate(range(0, size, PIECE))]
    with ThreadPoolExecutor(LINES) as pool:
        list(pool.map(lambda span: piece(url, parts / f'{span[0]:05d}', span[1], span[2]), spans))
    whole, joined = hashlib.sha256(), target.with_name(target.name + '.tmp')
    with open(joined, 'wb') as out:
        for index, _, _ in spans:
            with open(parts / f'{index:05d}', 'rb') as part:
                for block in iter(lambda: part.read(8 << 20), b''):
                    whole.update(block)
                    out.write(block)
    shutil.rmtree(parts)
    if whole.hexdigest() != sha:
        joined.unlink()
        raise SystemExit(f'{path}: the checksum is not the one the hub lists. Nothing of it was kept; run this again.')
    joined.replace(target)
    return 'fetched'


def report(total: int, stop: threading.Event) -> None:
    while not stop.wait(60):
        there = 0
        for file in OUT.rglob('*'):
            try:  # Pieces are joined and removed while this counts them.
                there += file.stat().st_size if file.is_file() and not file.name.endswith('.tmp') else 0
            except OSError:
                pass
        print(f'  {there / 1e9:.1f} of {total / 1e9:.1f} GB', flush=True)


def main() -> None:
    files = listing()
    total = sum(f['Size'] for f in files)
    print(f'{MODEL}: {len(files)} files, {total / 1e9:.1f} GB, into {OUT}', flush=True)
    stop = threading.Event()
    threading.Thread(target=report, args=(total, stop), daemon=True).start()
    try:
        for file in files:
            print(f"{file['Path']} ({file['Size']:,} bytes): {fetch(file)}", flush=True)
    finally:
        stop.set()
    print('All files are there and match their checksums.')


if __name__ == '__main__':
    sys.exit(main())
