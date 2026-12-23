from __future__ import annotations

import json
from importlib.metadata import distributions
from pathlib import Path

import httpx
from packaging.version import Version


def main() -> None:
    root = Path(__file__).resolve().parents[4]
    site_packages = root / 'services/local-models/fashn-vton/.venv/Lib/site-packages'
    if not site_packages.is_dir():
        raise RuntimeError('The local model environment is missing.')
    inventory = sorted(
        ({'name': package.metadata['Name'], 'installed_version': package.version,
          'queried_version': Version(package.version).public}
         for package in distributions(path=[str(site_packages)])),
        key=lambda item: item['name'].lower(),
    )
    queries = [{'package': {'ecosystem': 'PyPI', 'name': item['name']},
                'version': item['queried_version']} for item in inventory]
    affected = []
    with httpx.Client(timeout=35, trust_env=False) as client:
        response = client.post('https://api.osv.dev/v1/querybatch', json={'queries': queries})
        response.raise_for_status()
        results = response.json()['results']
        if len(results) != len(queries):
            raise RuntimeError('The vulnerability service returned an incomplete batch.')
        for package, query, result in zip(inventory, queries, results):
            if not result.get('vulns'):
                continue
            response = client.post('https://api.osv.dev/v1/query', json=query)
            response.raise_for_status()
            records = [record for record in response.json().get('vulns', [])
                       if not record.get('withdrawn')]
            if records:
                affected.append({**package, 'records': records})
    print(json.dumps({
        'source': 'https://api.osv.dev/v1/querybatch',
        'packages_checked': len(inventory), 'inventory': inventory,
        'affected_packages': affected,
        'interpretation': 'Only installed distribution metadata was read; no model was imported. '
                          'Local version labels such as +cu128 were removed for the query. '
                          'Version matches do not establish reachability or assess model weights, '
                          'CUDA, drivers, or the separate model source checkout.',
    }, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
