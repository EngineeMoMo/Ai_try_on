from __future__ import annotations

import json
from importlib.metadata import version
from pathlib import Path

import httpx


def main() -> None:
    root = Path(__file__).resolve().parents[3]
    lock = root / 'services' / 'api' / 'requirements.lock'
    names = [line.split('==')[0] for line in lock.read_text(encoding='utf-8').splitlines()
             if '==' in line and not line.startswith('#')]
    queries = [{'package': {'ecosystem': 'PyPI', 'name': name}, 'version': version(name)}
               for name in names]
    packages = []
    with httpx.Client(timeout=35, trust_env=False) as client:
        response = client.post('https://api.osv.dev/v1/querybatch', json={'queries': queries})
        response.raise_for_status()
        results = response.json()['results']
        if len(results) != len(queries):
            raise RuntimeError('The vulnerability service returned an incomplete batch.')
        for query, result in zip(queries, results):
            matches = result.get('vulns', [])
            if not matches:
                continue
            response = client.post('https://api.osv.dev/v1/query', json=query)
            response.raise_for_status()
            records = [record for record in response.json().get('vulns', [])
                       if not record.get('withdrawn')]
            cves = sorted({alias for record in records for alias in record.get('aliases', [])
                           if alias.startswith('CVE-')})
            advisories = []
            for record in records:
                if not record['id'].startswith('GHSA-'):
                    continue
                fixed = sorted({event['fixed'] for affected in record.get('affected', [])
                                for affected_range in affected.get('ranges', [])
                                for event in affected_range.get('events', []) if 'fixed' in event})
                advisories.append({
                    'id': record['id'], 'summary': record.get('summary', ''),
                    'aliases': record.get('aliases', []),
                    'severity': record.get('database_specific', {}).get('severity'),
                    'fixed_versions': fixed,
                    'url': 'https://osv.dev/vulnerability/' + record['id'],
                })
            packages.append({
                'name': query['package']['name'], 'version': query['version'],
                'returned_record_count': len(records), 'unique_cve_count': len(cves),
                'cves': cves, 'advisories': advisories,
            })
    print(json.dumps({
        'source': 'https://api.osv.dev/v1/querybatch', 'packages_checked': len(queries),
        'inventory': queries, 'affected_packages': packages,
        'interpretation': 'Version matches are not proof that every listed vulnerability is reachable.',
    }, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
