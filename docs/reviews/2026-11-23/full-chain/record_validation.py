import hashlib
import json
from pathlib import Path

DIRECTORY = Path(__file__).resolve().parent
ROOT = DIRECTORY.parents[3]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


previous = json.loads((DIRECTORY.parent / 'follow-up' / 'fixed-source-manifest.json').read_text(encoding='utf-8'))
mismatches = [item['path'] for item in previous if digest(ROOT / item['path']) != item['sha256']]
assert not mismatches, mismatches
browser = json.loads((DIRECTORY / 'browser-observations.json').read_text(encoding='utf-8'))
frontend = json.loads((DIRECTORY / 'frontend-observations.json').read_text(encoding='utf-8'))
assert len(browser) == 2 and {item['finding'] for item in browser} == {'C05', 'C06'}
assert len(frontend) == 2 and all(item['finding'] == 'C01' for item in frontend)
assert '3 passed' in (DIRECTORY / 'backend-final.log').read_text(encoding='utf-8-sig')
assert 'Tests  2 passed' in (DIRECTORY / 'frontend-final.log').read_text(encoding='utf-8-sig')
assert 'Tests  2 passed' in (DIRECTORY / 'browser-final.log').read_text(encoding='utf-8-sig')
extra = [
    'apps/mobile/src/platform/account.ts', 'apps/mobile/src/platform/api.ts', 'apps/mobile/src/platform/media.ts',
    'apps/mobile/src/platform/backup.ts', 'apps/mobile/src/platform/vaultTransport.ts', 'apps/mobile/src/platform/vaultCrypto.ts',
    'apps/mobile/src/pages/fitting/FittingPage.vue', 'apps/mobile/src/pages/index/index.vue', 'apps/mobile/src/pages/profile/ProfilePage.vue',
    'apps/mobile/src/stores/wardrobe.ts', 'apps/mobile/src/repositories/state.ts',
    'services/api/app/worker.py', 'services/api/app/jobs.py', 'services/api/app/media.py', 'services/api/app/database.py',
    'services/api/app/main.py', 'services/api/app/retention.py', 'services/api/app/account_removal.py', 'services/api/app/deletions.py',
    'services/api/app/blobstore.py', 'services/api/app/payments.py', 'services/api/app/payments_api.py', 'services/api/app/billing.py',
    'services/api/app/stores.py', 'services/api/app/s3.py', 'services/api/app/appsettings.py',
]
paths = sorted({item['path'] for item in previous} | set(extra))
sources = [{'path': path, 'sha256': digest(ROOT / path)} for path in paths]
webroot = ROOT / 'apps' / 'mobile' / 'dist' / 'build' / 'h5'
build = [{'path': path.relative_to(ROOT).as_posix(), 'sha256': digest(path)} for path in sorted(webroot.rglob('*')) if path.is_file() and path.suffix in {'.html', '.js', '.css'}]
record = {
    'date': '2026-11-23', 'timezone': 'America/New_York', 'kind': 'full-chain-assessment',
    'business_code_modified': False, 'deployed_to_existing_service': False, 'git_commit_created': False,
    'confirmed_findings': {'P1': ['C01', 'C05', 'C06'], 'P2': ['C02', 'C03', 'C04']},
    'prior_fixed_manifest': {'files_checked': len(previous), 'mismatches': mismatches, 'prior_regression_passed': 843, 'full_suite_rerun': False},
    'reproductions': {
        'backend': {'passed': 3, 'log': 'backend-final.log', 'technique': 'Real SQLite, hard-exit subprocess, simulated free-space value'},
        'frontend': {'passed': 2, 'log': 'frontend-final.log', 'technique': 'Real modules with in-memory transport/media; logout and offline edits'},
        'browser': {'passed': 2, 'log': 'browser-final.log', 'technique': 'Real browser, built H5, disposable API/accounts/database; held download response; fake provider'},
        'total_passed': 7, 'meaning': 'Assertions demonstrate current bugs, not corrected behavior',
    },
    'frontend_observations': frontend, 'browser_observations': browser,
    'source_manifest': 'source-manifest.json', 'build_manifest': 'build-manifest.json', 'evidence_manifest': 'evidence-manifest.json',
    'external_acceptance_unverified': ['Real Stripe payment/refund webhook', 'Real S3/MinIO', 'Android APK/device', 'Public TLS/reverse proxy', 'Long-duration GPU and all-category quality', 'GitHub-hosted CI execution'],
    'reused_previous_validation': ['843 regression tests including seven real GPU browser chain cases', 'H5 and App resources builds', 'Schema 8 container upgrade and cold restore', 'Dependency audit; no new advisory query'],
}
for filename, value in [('source-manifest.json', sources), ('build-manifest.json', build), ('VALIDATION.json', record)]:
    (DIRECTORY / filename).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
evidence = [{'path': path.name, 'sha256': digest(path)} for path in sorted(DIRECTORY.iterdir()) if path.is_file() and path.name != 'evidence-manifest.json']
(DIRECTORY / 'evidence-manifest.json').write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print(json.dumps({'source_files': len(sources), 'build_files': len(build), 'evidence_files': len(evidence), 'previous_hash_mismatches': len(mismatches), 'confirmed_findings': 6, 'reproductions': 7}))
