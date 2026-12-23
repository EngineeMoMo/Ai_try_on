from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import httpx
from packaging.version import Version

ROOT = Path(__file__).resolve().parents[1]
LOCKS = ('services/api/requirements.lock', 'services/local-models/fashn-vton/requirements.txt', 'services/local-models/fashn-vton/requirements-parser.txt', 'services/local-models/fashn-vton/requirements-gpu.txt')


def inventory(paths: list[Path]) -> list[dict]:
    packages = {}
    for path in paths:
        for line in path.read_text(encoding='utf-8').splitlines():
            line = line.strip()
            if not line or line.startswith(('#', '--index-url ', '--extra-index-url ')):
                continue
            match = re.fullmatch(r'([A-Za-z0-9_.-]+)==([^\s;]+)', line)
            if match is None:
                raise ValueError(f'Expected a pinned dependency in {path.name}: {line}')
            name, installed = match.groups()
            name = re.sub(r'[-_.]+', '-', name).lower()
            version = Version(installed).public
            package = packages.setdefault((name, version), {'name': name, 'version': version, 'locks': []})
            package['locks'].append(path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT) else path.name)
    return sorted(packages.values(), key=lambda package: (package['name'], package['version']))


def audit(packages: list[dict]) -> dict:
    affected = []
    with httpx.Client(timeout=35, trust_env=False) as client:
        for offset in range(0, len(packages), 100):
            batch = packages[offset:offset + 100]
            queries = [{'package': {'ecosystem': 'PyPI', 'name': package['name']}, 'version': package['version']} for package in batch]
            response = client.post('https://api.osv.dev/v1/querybatch', json={'queries': queries})
            response.raise_for_status()
            results = response.json()['results']
            if len(results) != len(batch):
                raise RuntimeError('OSV returned an incomplete batch; audit did not complete.')
            for package, query, result in zip(batch, queries, results):
                if not result.get('vulns'):
                    continue
                detail = client.post('https://api.osv.dev/v1/query', json=query)
                detail.raise_for_status()
                advisories = [record for record in detail.json().get('vulns', []) if not record.get('withdrawn')]
                if advisories:
                    affected.append({**package, 'advisories': advisories})
    return {'source': 'https://api.osv.dev/v1/querybatch', 'packages_checked': len(packages), 'inventory': packages, 'affected_packages': affected, 'scope': 'Pinned Python packages; excludes model weights, drivers, operating system, and untracked source checkouts.'}


def main() -> int:
    parser = argparse.ArgumentParser(description='Audit pinned API and local-model Python dependencies against OSV.')
    parser.add_argument('locks', nargs='*', type=Path)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    report = audit(inventory(args.locks or [ROOT / name for name in LOCKS]))
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(text + '\n', encoding='utf-8')
        print(json.dumps({'packages_checked': report['packages_checked'], 'affected_packages': len(report['affected_packages']), 'report': str(args.output)}))
    else:
        print(text)
    return int(bool(report['affected_packages']))


if __name__ == '__main__':
    raise SystemExit(main())
