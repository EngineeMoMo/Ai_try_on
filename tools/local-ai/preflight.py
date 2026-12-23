"""Read-only local-photo/Android preflight; does not install or download anything."""
from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
import platform
import shutil
import subprocess
import sys
from urllib.request import urlopen, Request


SOURCES = {
    'fashn_vton_source': 'https://api.github.com/repos/fashn-AI/fashn-vton-1.5/contents/pyproject.toml',
    'fashn_vton_weights_modelscope': 'https://modelscope.cn/api/v1/models/fashn-ai/fashn-vton-1.5',
    'huggingface': 'https://huggingface.co/api/models/fashn-ai/fashn-vton-1.5',
    'pytorch_cuda128': 'https://download.pytorch.org/whl/cu128/torch/',
    'hbuilderx_download': 'https://www.dcloud.io/hbuilderx.html',
}


def command(args: list[str]) -> dict:
    try:
        result = subprocess.run(args, capture_output=True, text=True, timeout=15, shell=False)
        return {'exit_code': result.returncode, 'output': (result.stdout or result.stderr).strip()[:1000]}
    except (OSError, subprocess.SubprocessError) as error:
        return {'available': False, 'error': type(error).__name__}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--network', action='store_true', help='Check four official public URLs; no downloads to disk.')
    parser.add_argument('--output', type=Path, help='Optional report path; existing files are never overwritten.')
    args = parser.parse_args()
    report = {
        'platform': platform.platform(), 'python': platform.python_version(),
        'executables': {name: shutil.which(name) for name in ('java', 'adb', 'gradle', 'ffmpeg', 'ffprobe', 'nvidia-smi')},
        'python_packages': {name: importlib.util.find_spec(name) is not None for name in ('torch', 'torchvision', 'diffusers', 'transformers', 'accelerate', 'huggingface_hub')},
        'gpu': command(['nvidia-smi', '--query-gpu=name,memory.total,driver_version', '--format=csv,noheader']),
        'inference_verified': False,
        'note': 'GPU presence and import availability do not prove a compatible or working model.',
    }
    if args.network:
        report['official_urls'] = {}
        for name, url in SOURCES.items():
            try:
                with urlopen(Request(url, headers={'User-Agent': 'Yixu-Preflight/0.1'}), timeout=10) as response:
                    response.read(1)
                    report['official_urls'][name] = {'url': url, 'status': response.status, 'reachable': True}
            except Exception as error:
                report['official_urls'][name] = {'url': url, 'reachable': False, 'error': type(error).__name__}
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with args.output.open('x', encoding='utf-8') as file:
            file.write(text + '\n')
    print(text)


if __name__ == '__main__':
    main()
