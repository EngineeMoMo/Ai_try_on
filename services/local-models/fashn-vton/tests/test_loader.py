"""The model loader, with a stand-in for the upstream package (no GPU, no weights, no torch).

The human parser may be used for research or evaluation only, so the default mode must neither need nor load it.
"""
from __future__ import annotations

import sys

import pytest

import fashn_loader
import server

UPSTREAM = '''
from fashn_human_parser import BODY_COVERAGE_TO_LABELS, CATEGORY_TO_BODY_COVERAGE, FashnHumanParser, IDENTITY_LABELS, LABELS_TO_IDS

class DWposeDetector:
    def __init__(self, checkpoints_dir=None, device=None):
        self.device = device

class TryOnPipeline:
    def __init__(self, weights_dir, device=None):
        self.device = device
        self.pose_model = DWposeDetector(checkpoints_dir=weights_dir, device='cuda:0')
        self.hp_model = FashnHumanParser(device='cuda')
        self.coverage = {category: BODY_COVERAGE_TO_LABELS.get(CATEGORY_TO_BODY_COVERAGE.get(category)) for category in ('tops', 'bottoms', 'one-pieces')}
'''
REAL_PARSER = '''
BODY_COVERAGE_TO_LABELS, CATEGORY_TO_BODY_COVERAGE, IDENTITY_LABELS, LABELS_TO_IDS = {}, {}, [], {}

class FashnHumanParser:
    def __init__(self, model_id=None, device=None):
        self.model_id, self.device = model_id, device
'''


@pytest.fixture
def upstream(tmp_path, monkeypatch):
    """A folder that looks like a checkout with weights but without the human parser."""
    source, weights = tmp_path / 'src', tmp_path / 'weights'
    (source / 'fashn_vton').mkdir(parents=True)
    (source / 'fashn_vton' / '__init__.py').write_text('')
    (source / 'fashn_vton' / 'pipeline.py').write_text(UPSTREAM)
    (weights / 'dwpose').mkdir(parents=True)
    for name in ('model.safetensors', 'dwpose/yolox_l.onnx', 'dwpose/dw-ll_ucoco_384.onnx'):
        (weights / name).write_bytes(b'x')
    monkeypatch.setattr(fashn_loader, 'UPSTREAM_SRC', source)
    monkeypatch.setattr(fashn_loader, 'WEIGHTS_DIR', weights)
    monkeypatch.setattr(fashn_loader, 'PARSER_DIR', tmp_path / 'parser')
    monkeypatch.setattr(sys, 'path', list(sys.path))
    for name in ('fashn_vton', 'fashn_vton.pipeline', 'fashn_human_parser'):
        monkeypatch.delitem(sys.modules, name, raising=False)
    yield tmp_path
    for name in ('fashn_vton', 'fashn_vton.pipeline', 'fashn_human_parser'):
        sys.modules.pop(name, None)


def install_real_parser(folder, weights=True):
    (folder / 'src' / 'fashn_human_parser.py').write_text(REAL_PARSER)
    if weights:
        (folder / 'parser').mkdir()
        (folder / 'parser' / 'model.safetensors').write_bytes(b'x')


def test_default_mode_needs_neither_the_parser_package_nor_its_weights(upstream):
    pipeline, seconds = fashn_loader.load_pipeline('cpu')
    assert isinstance(pipeline.hp_model, fashn_loader.StandInParser)
    assert set(pipeline.coverage) == set(server.CATEGORIES) and all(labels == [] for labels in pipeline.coverage.values())
    assert pipeline.pose_model.device == 'cpu' and seconds >= 0


def test_default_mode_does_not_load_the_parser_even_when_it_is_installed(upstream):
    install_real_parser(upstream)
    pipeline, _ = fashn_loader.load_pipeline()
    assert isinstance(pipeline.hp_model, fashn_loader.StandInParser)
    assert getattr(sys.modules['fashn_human_parser'], '__file__', None) is None


def test_reading_the_answer_of_the_stand_in_fails_instead_of_blanking_the_photo():
    answer = fashn_loader.StandInParser(device='cpu').predict(object())
    assert answer.copy() is answer
    with pytest.raises(RuntimeError, match='YIXU_FASHN_GARMENT_TYPE=model'):
        answer.__array__()
    assert not hasattr(answer, 'shape')


def test_worn_garment_photos_use_the_real_parser_from_the_local_folder(upstream):
    install_real_parser(upstream)
    pipeline, _ = fashn_loader.load_pipeline(garment_type='model')
    assert pipeline.hp_model.model_id == str(upstream / 'parser') and pipeline.hp_model.device == 'cuda'


def test_worn_garment_photos_without_the_parser_say_which_file_is_missing(upstream):
    install_real_parser(upstream, weights=False)
    with pytest.raises(FileNotFoundError, match='parser'):
        fashn_loader.load_pipeline(garment_type='model')


def test_unknown_kind_of_garment_photo_is_refused(upstream):
    with pytest.raises(ValueError, match='garment_type'):
        fashn_loader.load_pipeline(garment_type='hanger')


@pytest.mark.parametrize('garment_type', ['flat-lay', 'model'])
def test_service_loads_the_pipeline_for_the_kind_of_photo_it_will_send(monkeypatch, garment_type):
    asked = []

    class Loaded:
        device = 'cpu'
    monkeypatch.setattr(server, 'GARMENT_TYPE', garment_type)
    monkeypatch.setattr(fashn_loader, 'load_pipeline', lambda *args, **kwargs: asked.append(kwargs) or (Loaded(), 0.1))
    engine = server.Engine()
    engine._load()
    assert engine.ready and asked == [{'garment_type': garment_type}]
