"""verify_weights.py: the human parser may be absent, but a parser folder that is there must be complete and correct."""
from __future__ import annotations

import hashlib
import json

import pytest

import verify_weights


@pytest.fixture
def models(tmp_path, monkeypatch):
    content = {'fashn-ai/fashn-vton-1.5': ['model.safetensors'], 'fashn-ai/DWPose': ['yolox_l.onnx', 'dw-ll_ucoco_384.onnx'], 'fashn-ai/fashn-human-parser': ['model.safetensors']}
    manifest = []
    for repo, names in content.items():
        folder = tmp_path / repo.split('/')[1]
        folder.mkdir()
        for name in names:
            data = f'{repo}/{name}'.encode()
            (folder / name).write_bytes(data)
            manifest.append({'repo': repo, 'path': name, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
    (tmp_path / 'modelscope-manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
    monkeypatch.setattr(verify_weights, 'MODELS', tmp_path)
    return tmp_path


def test_everything_present_is_checked(models):
    assert verify_weights.main() == 0
    assert 'fashn-human-parser/model.safetensors' in (models / 'SHA256SUMS.txt').read_text(encoding='utf-8')
    assert (models / 'weights' / 'dwpose' / 'yolox_l.onnx').is_file()


def test_absent_parser_is_skipped(models, capsys):
    (models / 'fashn-human-parser' / 'model.safetensors').unlink()
    (models / 'fashn-human-parser').rmdir()
    assert verify_weights.main() == 0
    assert 'skipped  fashn-human-parser' in capsys.readouterr().out


@pytest.mark.parametrize('folder', ['fashn-human-parser', 'fashn-vton-1.5'])
def test_a_damaged_file_still_fails(models, folder):
    (models / folder / 'model.safetensors').write_bytes(b'damaged')
    assert verify_weights.main() == 1


def test_the_try_on_model_itself_is_never_optional(models):
    (models / 'fashn-vton-1.5' / 'model.safetensors').unlink()
    (models / 'fashn-vton-1.5').rmdir()
    assert verify_weights.main() == 1
