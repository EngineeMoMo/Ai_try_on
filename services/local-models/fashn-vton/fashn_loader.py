"""Load FASHN VTON v1.5 from local files only. Shared by the evaluation script and the HTTP service.

The upstream pipeline builds `FashnHumanParser()` with its default Hugging Face model id, which would download from the internet at first
use. Here the parser class is wrapped so it loads from a local folder instead, and the Hugging Face libraries are told to stay offline.
Nothing in the upstream source is modified.
"""
from __future__ import annotations

import functools
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
UPSTREAM_SRC = HERE / 'third-party' / 'fashn-vton-1.5' / 'src'
WEIGHTS_DIR = Path(os.environ.get('YIXU_FASHN_WEIGHTS', HERE / 'models' / 'weights'))
PARSER_DIR = Path(os.environ.get('YIXU_FASHN_PARSER_DIR', HERE / 'models' / 'fashn-human-parser'))

os.environ.setdefault('HF_HUB_OFFLINE', '1')
os.environ.setdefault('TRANSFORMERS_OFFLINE', '1')
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')


def load_pipeline(device: str | None = None):
    """Return (pipeline, seconds). Raises FileNotFoundError with a plain message if a weight file is missing."""
    for needed in (WEIGHTS_DIR / 'model.safetensors', WEIGHTS_DIR / 'dwpose' / 'yolox_l.onnx', WEIGHTS_DIR / 'dwpose' / 'dw-ll_ucoco_384.onnx', PARSER_DIR / 'model.safetensors'):
        if not needed.is_file():
            raise FileNotFoundError(f'Missing weight file: {needed}. Run the download and verify_weights.py first.')
    if str(UPSTREAM_SRC) not in sys.path:
        sys.path.insert(0, str(UPSTREAM_SRC))
    import fashn_vton.pipeline as upstream
    import fashn_human_parser

    local_parser = functools.partial(fashn_human_parser.FashnHumanParser, model_id=str(PARSER_DIR))
    upstream.FashnHumanParser = local_parser  # the pipeline looks this name up when it builds the parser

    original_pose = upstream.DWposeDetector

    def cpu_pose(*args, **kwargs):
        kwargs['device'] = 'cpu'
        return original_pose(*args, **kwargs)
    upstream.DWposeDetector = cpu_pose
    started = time.perf_counter()
    pipeline = upstream.TryOnPipeline(weights_dir=str(WEIGHTS_DIR), device=device)
    return pipeline, time.perf_counter() - started
