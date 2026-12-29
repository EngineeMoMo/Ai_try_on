from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path

import httpx
from packaging.version import Version

ROOT = Path(__file__).resolve().parents[1]
LOCKS = ('services/api/requirements.lock', 'services/local-models/fashn-vton/requirements.txt', 'services/local-models/fashn-vton/requirements-parser.txt', 'services/local-models/fashn-vton/requirements-gpu.txt')
# An advisory that cannot be acted on yet goes here with the reason and a date. An entry covers only the exact
# package version and advisory it names, and stops counting after the date: the audit then fails again, so the
# entry has to be looked at rather than forgotten. Upgrading the package also ends it, because the version changes.
ACCEPTED = (
    {'package': 'pillow', 'version': '13.0.0', 'advisory': 'GHSA-rr9w-vmjp-9cg9', 'until': '2027-01-31',
     'reason': 'No fixed release exists: 13.0.0 is the newest on PyPI (checked 2026-12-29) and the advisory lists it as last affected. '
               'The fault is in ImageMath integer division and modulo. Nothing in this project calls ImageMath '
               '(services/api/tests/test_dependency_audit.py checks that), and no installed dependency did when this was written.'},
)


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


def split_accepted(affected: list[dict], today: date, accepted: tuple[dict, ...] = ACCEPTED) -> tuple[list[dict], list[dict]]:
    """Separate the advisories that still fail the audit from the ones accepted for now."""
    failing, waived = [], []
    for package in affected:
        kept = []
        for advisory in package['advisories']:
            names = {advisory.get('id'), *advisory.get('aliases', [])}
            entry = next((item for item in accepted if item['package'] == package['name'] and item['version'] == package['version']
                          and item['advisory'] in names and today <= date.fromisoformat(item['until'])), None)
            if entry is None:
                kept.append(advisory)
            else:
                waived.append({'name': package['name'], 'version': package['version'], 'advisory': advisory.get('id'), 'summary': advisory.get('summary'),
                               'until': entry['until'], 'reason': entry['reason']})
        if kept:
            failing.append({**package, 'advisories': kept})
    return failing, waived


def main() -> int:
    parser = argparse.ArgumentParser(description='Audit pinned API and local-model Python dependencies against OSV.')
    parser.add_argument('locks', nargs='*', type=Path)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    report = audit(inventory(args.locks or [ROOT / name for name in LOCKS]))
    report['affected_packages'], report['accepted_advisories'] = split_accepted(report['affected_packages'], date.today())
    for item in report['accepted_advisories']:
        print(f"Accepted until {item['until']}: {item['name']} {item['version']} {item['advisory']} ({item['summary']}). {item['reason']}", file=sys.stderr)
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(text + '\n', encoding='utf-8')
        print(json.dumps({'packages_checked': report['packages_checked'], 'affected_packages': len(report['affected_packages']), 'accepted_advisories': len(report['accepted_advisories']), 'report': str(args.output)}))
    else:
        print(text)
    return int(bool(report['affected_packages']))


if __name__ == '__main__':
    raise SystemExit(main())
