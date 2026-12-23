"""Verify the downloaded weights against the manifest and lay them out the way FASHN VTON expects.

    .venv/Scripts/python.exe verify_weights.py

What it checks: every file in models/modelscope-manifest.json exists, has the listed size and the listed SHA256 (the values ModelScope
reports for its copy). It then hard-links the three files the pipeline needs into models/weights/ (no second copy on disk) and writes
models/SHA256SUMS.txt. The human parser is optional: it is checked only when its folder exists (see README.md).

What it can NOT check: that ModelScope's copy is byte-identical to the author's Hugging Face upload. ModelScope's `systemd` account
synchronised these repositories; the author's own hashes live on Hugging Face, which is not reachable from this machine. Compare
models/SHA256SUMS.txt with the author's hashes once Hugging Face is reachable.
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODELS = HERE / 'models'
# (repo folder, file) -> where it must appear under models/weights
LAYOUT = {
    ('fashn-vton-1.5', 'model.safetensors'): 'model.safetensors',
    ('DWPose', 'yolox_l.onnx'): 'dwpose/yolox_l.onnx',
    ('DWPose', 'dw-ll_ucoco_384.onnx'): 'dwpose/dw-ll_ucoco_384.onnx',
}
OPTIONAL = {'fashn-human-parser'}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(8 * 1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    manifest = json.loads((MODELS / 'modelscope-manifest.json').read_text(encoding='utf-8'))
    failures, lines = 0, []
    absent = {name for name in OPTIONAL if not (MODELS / name).is_dir()}
    for name in sorted(absent):
        print(f'skipped  {name} (only needed for photos of garments worn by a person)')
    for entry in manifest:
        folder = entry['repo'].split('/')[1]
        if folder in absent:
            continue
        path = MODELS / folder / entry['path']
        if not path.is_file():
            print(f'MISSING  {folder}/{entry["path"]}'); failures += 1; continue
        if path.stat().st_size != entry['size']:
            print(f'SIZE     {folder}/{entry["path"]}: {path.stat().st_size} != {entry["size"]}'); failures += 1; continue
        actual = sha256(path)
        if actual != entry['sha256']:
            print(f'SHA256   {folder}/{entry["path"]}: {actual} != {entry["sha256"]}'); failures += 1; continue
        print(f'ok       {folder}/{entry["path"]}  {entry["size"]:>12,} B  {actual[:16]}')
        lines.append(f'{actual}  {folder}/{entry["path"]}')
    if failures:
        print(f'\n{failures} file(s) failed. Re-run the download (curl -C - resumes) and try again.')
        return 1
    (MODELS / 'SHA256SUMS.txt').write_text('\n'.join(sorted(lines, key=lambda l: l.split('  ')[1])) + '\n', encoding='utf-8')
    weights = MODELS / 'weights'
    for (folder, name), target in LAYOUT.items():
        destination = weights / target
        destination.parent.mkdir(parents=True, exist_ok=True)
        if not destination.exists():
            os.link(MODELS / folder / name, destination)
    print(f'\nall {len(lines)} files match the manifest. Layout ready in {weights}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
