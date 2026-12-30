"""
Make the pictures that ship with the app: the built-in garments and the sample models. They are generated on this computer by
Z-Image-Turbo (Tongyi-MAI, Apache-2.0; tools/assets/fetch-image-model.py fetches it). No photo of anybody's product and of no real
person is used, so the pictures belong to this project.

    .cache/imagegen/venv/Scripts/python.exe tools/assets/generate-pictures.py <set> [name ...] [--seeds 1,2,3] [--out DIR] [--chosen]

`set` is one of the lists in tools/assets/pictures.py, where what is said to the model for each picture is written down. Writes
<out>/<name>-<seed>.png; without --out that is .cache/imagegen/out/<set>. With --sheet, a sheet of all of them side by side as well.
With --chosen, only the seed that was chosen for the app (the first one of each picture), as .cache/imagegen/chosen/<set>/<name>.png,
which is where tools/assets/prepare-pictures.mjs reads from.

Needs a graphics card with about 13 GB of memory, torch with CUDA, and diffusers 0.43 with accelerate (docs/pictures.md says how the
environment is set up). The words are read first and the picture model is loaded afterwards, so that the two never lie in memory together.
"""
from __future__ import annotations

import argparse
import gc
import importlib.util
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODEL = ROOT / '.cache/imagegen/Z-Image-Turbo'
STEPS = 9  # Eight passes through the model, as its makers recommend for the Turbo weights.


def lists() -> dict:
    spec = importlib.util.spec_from_file_location('pictures', Path(__file__).with_name('pictures.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.SETS


def sheet(files: list[Path], target: Path, across: int = 4, side: int = 384) -> None:
    from PIL import Image, ImageDraw
    tiles = [Image.open(file).convert('RGB') for file in files]
    cell = (side, max(round(side * tile.height / tile.width) for tile in tiles) + 18)
    page = Image.new('RGB', (cell[0] * min(across, len(tiles)), cell[1] * -(-len(tiles) // across)), 'white')
    for index, (tile, file) in enumerate(zip(tiles, files)):
        small = tile.resize((side, round(side * tile.height / tile.width)), Image.LANCZOS)
        left, top = (index % across) * cell[0], (index // across) * cell[1]
        page.paste(small, (left, top + 18))
        ImageDraw.Draw(page).text((left + 4, top + 3), file.stem, fill='black')
    page.save(target, quality=88)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('set')
    parser.add_argument('names', nargs='*')
    parser.add_argument('--seeds', default='')
    parser.add_argument('--out', default='')
    parser.add_argument('--sheet', action='store_true')
    parser.add_argument('--again', action='store_true', help='make pictures again that are there already')
    parser.add_argument('--chosen', action='store_true', help='only the seed chosen for the app, as <name>.png')
    args = parser.parse_args()
    pictures = lists()[args.set]
    wanted = {name: pictures[name] for name in (args.names or pictures)}
    out = Path(args.out) if args.out else ROOT / '.cache/imagegen' / ('chosen' if args.chosen else 'out') / args.set
    out.mkdir(parents=True, exist_ok=True)

    import torch
    from diffusers import ZImagePipeline

    started = time.time()
    reader = ZImagePipeline.from_pretrained(MODEL, transformer=None, vae=None, torch_dtype=torch.bfloat16)
    reader.text_encoder.to('cuda')
    words = {}
    with torch.no_grad():
        for name, picture in wanted.items():
            read, _ = reader.encode_prompt(picture['prompt'], device='cuda', do_classifier_free_guidance=False)
            words[name] = [part.cpu() for part in read]
    del reader
    gc.collect()
    torch.cuda.empty_cache()
    print(f'read {len(words)} descriptions in {time.time() - started:.0f} s', flush=True)

    started = time.time()
    painter = ZImagePipeline.from_pretrained(MODEL, text_encoder=None, tokenizer=None, torch_dtype=torch.bfloat16)
    # Kept as 8-bit floats and widened layer by layer while it works: half the memory, so that a card with 16 GB that is also showing the
    # desktop does not run out and start to swap, which makes every picture take minutes.
    painter.transformer.enable_layerwise_casting(storage_dtype=torch.float8_e4m3fn, compute_dtype=torch.bfloat16)
    painter.to('cuda')
    painter.vae.enable_tiling()
    print(f'picture model loaded in {time.time() - started:.0f} s', flush=True)
    made = []
    for name, picture in wanted.items():
        seeds = [int(seed) for seed in args.seeds.split(',')] if args.seeds else picture.get('seeds', [1])
        width, height = picture.get('size', (864, 1152))
        for seed in seeds[:1] if args.chosen else seeds:
            target = out / (f'{name}.png' if args.chosen else f'{name}-{seed}.png')
            made.append(target)
            if target.exists() and not args.again:
                continue
            started = time.time()
            image = painter(prompt_embeds=[part.to('cuda') for part in words[name]], width=width, height=height, num_inference_steps=STEPS,
                            guidance_scale=0.0, generator=torch.Generator('cuda').manual_seed(seed)).images[0]
            image.save(target)
            print(f'{target.name}  {time.time() - started:.1f} s', flush=True)
    if args.sheet:
        sheet(made, out / 'sheet.jpg')
        print(out / 'sheet.jpg')


if __name__ == '__main__':
    sys.exit(main())
