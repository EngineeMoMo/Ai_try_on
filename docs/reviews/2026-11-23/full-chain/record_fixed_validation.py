import hashlib
import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
DIRECTORY = Path(__file__).resolve().parent


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def text(name):
    return (DIRECTORY / name).read_text(encoding='utf-8-sig')


def save(name, value):
    (DIRECTORY / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


original = json.loads(text('evidence-manifest.json'))
mismatches = [entry['path'] for entry in original if digest(DIRECTORY / entry['path']) != entry['sha256']]
assert not mismatches, mismatches

tests = {
    'api': {'passed': 423, 'failed': 0, 'skipped': 0, 'log': 'fixed-api-full-02.log'},
    'frontend': {'passed': 334, 'failed': 0, 'skipped': 0, 'files': 25, 'log': 'fixed-frontend-final-02.log'},
    'model_http': {'passed': 18, 'failed': 0, 'skipped': 0, 'engine': 'fake', 'log': 'fixed-model-http-02.log'},
    'browser': {'passed': 108, 'failed': 0, 'skipped': 0, 'files': 14, 'real_gpu_chain_tests': 7, 'model_steps': 10, 'log': 'fixed-browser-final-02.log'},
}
for result in tests.values():
    log = text(result['log'])
    assert re.search(rf"\b{result['passed']} passed\b", log), result['log']
    assert not re.search(r'\b[1-9][0-9]* (failed|skipped)\b', log), result['log']
assert 'exit_code=0' in text('fixed-typecheck-complete.log')
for build in ('fixed-build-h5-final-03.log', 'fixed-build-app-final-02.log'):
    assert 'DONE  Build complete.' in text(build)
assert json.loads(text('fixed-ci-validation-final.log'))['yaml_valid']
container = json.loads(next(line for line in text('fixed-container-complete.log').splitlines() if line.startswith('{')))
assert container['schema_8_to_9'] == container['schema_9_cold_restore'] == 'passed'
assert '2fe8e7265f06d0255fc27d1a385ef1be5eb6656b6961d59b108451bd4d74ed4e' in text('fixed-docker-complete.log')

specification = importlib.util.spec_from_file_location('delivery', ROOT / 'tools/package-delivery.py')
packaging = importlib.util.module_from_spec(specification)
specification.loader.exec_module(packaging)
sources = [{'path': name, 'sha256': digest(path)} for path, name in packaging.source_entries()
           if not name.startswith('docs/reviews/')]
builds = [{'path': path.relative_to(ROOT).as_posix(), 'sha256': digest(path)}
          for target in ('h5', 'app') for path in sorted((ROOT / 'apps/mobile/dist/build' / target).rglob('*')) if path.is_file()]
save('fixed-source-manifest.json', sources)
save('fixed-build-manifest.json', builds)

record = {
    'date': '2026-11-23', 'timezone': 'America/New_York', 'kind': 'full-chain-remediation',
    'business_code_modified': True, 'deployed_to_existing_service': False, 'git_commit_created': False,
    'fixed_findings': ['C01', 'C02', 'C03', 'C04', 'C05', 'C06'], 'database_schema': 9,
    'improvements': ['Browser CI with Chromium fallback', 'Admin exception queues and recorded payment review',
                     'Paged inventory and bounded S3 verification cache', 'Current delivery and deployment documentation',
                     'Navigation pressed-state contrast', 'Admin stale-page response protection'],
    'tests': {**tests, 'total_passed': sum(result['passed'] for result in tests.values()), 'total_failed': 0, 'total_skipped': 0,
              'new_vs_previous_baseline': {'api': 13, 'frontend': 23, 'browser': 4, 'total': 40},
              'meaning': 'Regression assertions verify corrected behavior; subset reruns are not counted again.'},
    'typecheck': {'passed': True, 'log': 'fixed-typecheck-complete.log'},
    'builds': {
        'h5': {'passed': True, 'log': 'fixed-build-h5-final-03.log'},
        'app_resources': {'passed': True, 'log': 'fixed-build-app-final-02.log', 'apk': False},
        'docker': {'passed': True, 'image': 'yixu:fullchain-complete-20261123', 'manifest_digest': 'sha256:2fe8e7265f06d0255fc27d1a385ef1be5eb6656b6961d59b108451bd4d74ed4e', 'log': 'fixed-docker-complete.log'},
    },
    'container_validation': {**container, 'passed': True, 'readonly_root': True, 'temporary_memory_data': True,
                             'log': 'fixed-container-complete.log', 'script': 'verify_fixed_container.py'},
    'browser_observations': json.loads(text('fixed-browser-observations.json')),
    'ci': {'yaml_validated': True, 'browser_tests_configured': True, 'github_hosted_executed': False, 'log': 'fixed-ci-validation-final.log'},
    'dependency_audit': {'rerun': False, 'dependency_files_changed': False, 'prior_record': '../follow-up/FIXED_VALIDATION.json'},
    'original_evidence': {'files_checked': len(original), 'mismatches': mismatches},
    'source_manifest': 'fixed-source-manifest.json', 'source_files': len(sources),
    'build_manifest': 'fixed-build-manifest.json', 'build_files': len(builds),
    'external_acceptance_unverified': ['Real Stripe test-mode payment/refund and public webhook', 'Real S3/MinIO',
                                     'Android APK/device', 'Public TLS/reverse proxy', 'Long-duration GPU load/all-category quality',
                                     'GitHub-hosted CI execution'],
    'retained_failed_runs': ['Sandbox pytest temporary-directory denial and esbuild spawn EPERM',
                             'Intermediate stop-sync wait incompatibility fixed and retested',
                             'Intermediate database busy response fixed and retested',
                             'Navigation color contrast fixed and retested',
                             'Intermediate local-photo context guard corrected and covered by regression',
                             'Admin stale page response fixed and covered by held-response browser test',
                             'Network-disabled Docker build missed dependency cache; normal build used cached hash-locked dependencies'],
    'warnings': ['Upstream Zod Rollup annotation warnings', 'Container TestClient httpx deprecation warning'],
}
save('FIXED_VALIDATION.json', record)
evidence = [{'path': path.name, 'sha256': digest(path)} for path in sorted(DIRECTORY.iterdir())
            if path.is_file() and (path.name.startswith('fixed-') or path.name in ('FIXES.md', 'FIXED_VALIDATION.json', 'record_fixed_validation.py', 'verify_fixed_container.py'))
            and path.name != 'fixed-evidence-manifest.json']
save('fixed-evidence-manifest.json', evidence)
print(json.dumps({'passed': record['tests']['total_passed'], 'original_evidence_unchanged': len(original), 'source_files': len(sources), 'build_files': len(builds), 'evidence_files': len(evidence)}))
