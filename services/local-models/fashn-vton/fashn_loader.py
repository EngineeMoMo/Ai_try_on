"""Load FASHN VTON v1.5 from local files only. Shared by the evaluation script and the HTTP service.

The upstream pipeline always builds a human parser (a model that labels body parts) and runs it on both pictures, although it only reads the
answer when the garment photo shows a person wearing the garment. That parser may be used for research or evaluation only, so it is loaded only
in that case. For flat-lay and hanger photos, which is what a wardrobe holds, a small stand-in takes its place: neither the package nor its
weights have to be installed, and the pictures come out identical.

When the parser is needed, upstream would download it from Hugging Face at first use. Its class is wrapped so it loads from a local folder
instead, and the Hugging Face libraries are told to stay offline. Nothing in the upstream source is modified.
"""
from __future__ import annotations

import functools
import os
import sys
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
UPSTREAM_SRC = HERE / 'third-party' / 'fashn-vton-1.5' / 'src'
WEIGHTS_DIR = Path(os.environ.get('YIXU_FASHN_WEIGHTS', HERE / 'models' / 'weights'))
PARSER_DIR = Path(os.environ.get('YIXU_FASHN_PARSER_DIR', HERE / 'models' / 'fashn-human-parser'))
GARMENT_TYPES = ('flat-lay', 'model')

os.environ.setdefault('HF_HUB_OFFLINE', '1')
os.environ.setdefault('TRANSFORMERS_OFFLINE', '1')
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
# Since transformers 5.25 the `kernels` package is always installed with it, and models then default to swapping layers for code fetched from the Hub.
os.environ.setdefault('USE_HUB_KERNELS', 'NO')


class UnreadBodyMap:
    """What the stand-in answers. The pipeline copies it and passes it on without looking inside. Should that ever change, reading it has to fail:
    an empty map would be taken for "no garment here" and would quietly grey out the whole photo."""

    def copy(self) -> UnreadBodyMap:
        return self

    def __array__(self, *args, **kwargs):
        raise RuntimeError('This picture needs the human parser, which was not loaded. Set YIXU_FASHN_GARMENT_TYPE=model (see README.md).')


class StandInParser:
    def __init__(self, **options) -> None:
        pass

    def predict(self, image) -> UnreadBodyMap:
        return UnreadBodyMap()


def stand_in_module() -> types.ModuleType:
    """The names upstream imports from the parser package. The body-part labels stay empty because nothing may be selected with them."""
    module = types.ModuleType('fashn_human_parser')
    module.FashnHumanParser = StandInParser
    module.CATEGORY_TO_BODY_COVERAGE = {'tops': 'upper', 'bottoms': 'lower', 'one-pieces': 'full'}
    module.BODY_COVERAGE_TO_LABELS = {'upper': [], 'lower': [], 'full': []}
    module.IDENTITY_LABELS = []
    module.LABELS_TO_IDS = {}
    return module


def load_pipeline(device: str | None = None, garment_type: str = 'flat-lay'):
    """Return (pipeline, seconds). Raises FileNotFoundError with a plain message if a weight file is missing.

    garment_type must be the kind of garment photo the pipeline will be called with. A process can serve only one kind."""
    if garment_type not in GARMENT_TYPES:
        raise ValueError(f'garment_type must be one of {GARMENT_TYPES}.')
    needed = [WEIGHTS_DIR / 'model.safetensors', WEIGHTS_DIR / 'dwpose' / 'yolox_l.onnx', WEIGHTS_DIR / 'dwpose' / 'dw-ll_ucoco_384.onnx']
    if garment_type == 'model':
        needed.append(PARSER_DIR / 'model.safetensors')
    for path in needed:
        if not path.is_file():
            raise FileNotFoundError(f'Missing weight file: {path}. Run the download and verify_weights.py first.')
    if str(UPSTREAM_SRC) not in sys.path:
        sys.path.insert(0, str(UPSTREAM_SRC))
    if garment_type == 'flat-lay':
        sys.modules['fashn_human_parser'] = stand_in_module()  # must be there before upstream is imported
    import fashn_vton.pipeline as upstream
    if garment_type == 'model':
        import fashn_human_parser
        # The pipeline looks this name up when it builds the parser.
        upstream.FashnHumanParser = functools.partial(fashn_human_parser.FashnHumanParser, model_id=str(PARSER_DIR))

    original_pose = upstream.DWposeDetector

    def cpu_pose(*args, **kwargs):
        kwargs['device'] = 'cpu'
        return original_pose(*args, **kwargs)
    upstream.DWposeDetector = cpu_pose
    started = time.perf_counter()
    pipeline = upstream.TryOnPipeline(weights_dir=str(WEIGHTS_DIR), device=device)
    return pipeline, time.perf_counter() - started
