from datetime import date
from importlib.util import module_from_spec, spec_from_file_location
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
specification = spec_from_file_location('dependency_audit', ROOT / 'tools/audit-dependencies.py')
audit = module_from_spec(specification)
specification.loader.exec_module(audit)

PILLOW = {'name': 'pillow', 'version': '13.0.0', 'locks': ['services/api/requirements.lock'],
          'advisories': [{'id': 'GHSA-rr9w-vmjp-9cg9', 'summary': 'ImageMath', 'aliases': ['CVE-2026-137940']}]}
ENTRY = ({'package': 'pillow', 'version': '13.0.0', 'advisory': 'GHSA-rr9w-vmjp-9cg9', 'until': '2027-01-31', 'reason': 'test'},)


def test_an_accepted_advisory_covers_only_its_version_and_advisory_and_only_until_its_date():
    failing, waived = audit.split_accepted([PILLOW], date(2027, 1, 31), ENTRY)
    assert failing == []
    assert [(item['name'], item['version'], item['advisory'], item['until']) for item in waived] == [('pillow', '13.0.0', 'GHSA-rr9w-vmjp-9cg9', '2027-01-31')]

    failing, waived = audit.split_accepted([PILLOW], date(2027, 2, 1), ENTRY)  # the day after: it fails again
    assert [package['name'] for package in failing] == ['pillow'] and waived == []

    failing, waived = audit.split_accepted([{**PILLOW, 'version': '13.0.1'}], date(2026, 12, 29), ENTRY)  # another version
    assert len(failing) == 1 and waived == []

    failing, waived = audit.split_accepted([{**PILLOW, 'name': 'pillow-simd'}], date(2026, 12, 29), ENTRY)  # another package
    assert len(failing) == 1 and waived == []

    second = {'id': 'GHSA-aaaa-bbbb-cccc', 'summary': 'something else'}
    failing, waived = audit.split_accepted([{**PILLOW, 'advisories': [*PILLOW['advisories'], second]}], date(2026, 12, 29), ENTRY)
    assert [advisory['id'] for advisory in failing[0]['advisories']] == ['GHSA-aaaa-bbbb-cccc']  # a new advisory on the same version still fails
    assert len(waived) == 1

    renamed = {**PILLOW, 'advisories': [{'id': 'PYSEC-2026-999', 'summary': 'same issue', 'aliases': ['GHSA-rr9w-vmjp-9cg9']}]}
    assert audit.split_accepted([renamed], date(2026, 12, 29), ENTRY)[0] == []  # the same advisory under another database's id

    assert audit.split_accepted([PILLOW], date(2026, 12, 29), ()) == ([PILLOW], [])


def test_every_accepted_entry_is_dated_explained_and_about_a_version_that_is_still_pinned():
    pinned = {(package['name'], package['version']) for package in audit.inventory([ROOT / name for name in audit.LOCKS])}
    for entry in audit.ACCEPTED:
        assert set(entry) == {'package', 'version', 'advisory', 'until', 'reason'}
        date.fromisoformat(entry['until'])
        assert len(entry['reason']) > 60
        assert (entry['package'], entry['version']) in pinned, 'The package was upgraded or removed; delete this entry.'


def test_project_code_does_not_use_imagemath():
    # The accepted Pillow advisory GHSA-rr9w-vmjp-9cg9 is a crash in ImageMath. Accepting it rests on this.
    skipped = {'.venv', 'site-packages', 'third-party', 'node_modules', '__pycache__', 'models', '.pytest_cache'}
    offenders = []
    for folder in ('services', 'tools'):
        for current, folders, files in os.walk(ROOT / folder):
            folders[:] = [name for name in folders if name not in skipped]
            for name in files:
                path = Path(current) / name
                if path.suffix != '.py' or path in (Path(__file__).resolve(), ROOT / 'tools/audit-dependencies.py'):
                    continue
                if 'ImageMath' in path.read_text(encoding='utf-8', errors='ignore'):
                    offenders.append(path.relative_to(ROOT).as_posix())
    assert offenders == []
