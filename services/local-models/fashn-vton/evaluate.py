"""Run FASHN VTON v1.5 on the authors' own example images and record time and GPU memory.

    .venv/Scripts/python.exe evaluate.py            # official sample, three categories
    .venv/Scripts/python.exe evaluate.py --garment path.png --person path.jpg --category bottoms --type flat-lay

Only the upstream repository's example photos are used by default (they ship with the Apache-2.0 code). Nothing leaves this machine.
The upstream example garment is worn by a person, so the default (--type model) needs the human parser (requirements-parser.txt, evaluation use only).
Flat-lay garment photos (--type flat-lay) do not.
Results go to evaluation/ together with a JSON record of timings and peak memory.
"""
from __future__ import annotations

import argparse
import json
import platform
import time
from pathlib import Path

import torch
from PIL import Image

from fashn_loader import HERE, load_pipeline
from garment_page import fill_page

OUT = HERE / 'evaluation'
SAMPLES = HERE / 'third-party' / 'fashn-vton-1.5' / 'examples' / 'data'


def gpu_gb() -> float:
    return torch.cuda.max_memory_allocated() / 1024 ** 3 if torch.cuda.is_available() else 0.0


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--person', type=Path, default=SAMPLES / 'model.webp')
    parser.add_argument('--garment', type=Path, default=SAMPLES / 'garment.webp')
    parser.add_argument('--category', choices=['tops', 'bottoms', 'one-pieces'], default='tops')
    parser.add_argument('--type', choices=['model', 'flat-lay'], default='model', dest='photo_type')
    parser.add_argument('--steps', type=int, default=30)
    parser.add_argument('--device', default=None)
    parser.add_argument('--tag', default='sample')
    parser.add_argument('--repeat', type=int, default=2, help='Runs per case; the first includes warm-up, the rest are steady state.')
    args = parser.parse_args()

    OUT.mkdir(exist_ok=True)
    record = {'torch': torch.__version__, 'cuda': torch.version.cuda, 'gpu': torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
              'python': platform.python_version(), 'steps': args.steps, 'runs': []}
    if torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()
    pipeline, load_seconds = load_pipeline(args.device, args.photo_type)
    record['load_seconds'] = round(load_seconds, 1)
    record['vram_after_load_gb'] = round(gpu_gb(), 2)
    print(f'loaded in {load_seconds:.1f}s on {pipeline.device}; dtype {pipeline.inference_dtype}; VRAM after load {gpu_gb():.2f} GB', flush=True)

    person = Image.open(args.person).convert('RGB')
    garment = Image.open(args.garment).convert('RGB')
    if args.photo_type == 'flat-lay':  # as the service does
        garment = fill_page(garment)
    for run in range(args.repeat):
        if torch.cuda.is_available():
            torch.cuda.reset_peak_memory_stats(); torch.cuda.synchronize()
        started = time.perf_counter()
        result = pipeline(person, garment, category=args.category, garment_photo_type=args.photo_type, num_timesteps=args.steps)
        if torch.cuda.is_available():
            torch.cuda.synchronize()
        seconds = time.perf_counter() - started
        image = result.images[0]
        path = OUT / f'{args.tag}-{args.category}-{args.photo_type}-run{run + 1}.png'
        image.save(path)
        record['runs'].append({'run': run + 1, 'seconds': round(seconds, 2), 'peak_vram_gb': round(gpu_gb(), 2), 'output': path.name, 'size': list(image.size)})
        print(f'run {run + 1}: {seconds:.1f}s, peak VRAM {gpu_gb():.2f} GB, output {image.size} -> {path.name}', flush=True)
    (OUT / f'{args.tag}-{args.category}-{args.photo_type}.json').write_text(json.dumps(record, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
