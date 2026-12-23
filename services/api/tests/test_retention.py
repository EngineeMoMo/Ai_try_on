from __future__ import annotations

import os
import time
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app
from app.providers import CATEGORIES, MODES, ProviderResult, Providers
from app.retention import Retention
from app.worker import Worker

TOKEN = 'test-only-token-not-for-deployment-12345'
HEADERS = {'Authorization': 'Bearer ' + TOKEN}


def png(color='blue'):
    output = BytesIO()
    Image.new('RGB', (64, 96), color).save(output, 'PNG')
    return output.getvalue()


class LocalOnly(Providers):
    """Test provider that makes the local photo mode runnable without any model."""
    def capabilities(self):
        return [{'id': 'local-catvton', 'name': 'Test', 'location': 'local', 'configured': True,
                 'modes': [{'mode': mode, 'available': mode == 'photo_tryon', 'reason': None, 'categories': CATEGORIES, 'max_duration_seconds': None, 'max_bytes': 15_000_000} for mode in MODES],
                 'privacy': 'Tests only', 'price_note': 'none'}]

    def run(self, provider_id, person, garment, category):
        return ProviderResult(png('green'))


@pytest.fixture
def runtime(tmp_path):
    settings = Settings(data_dir=tmp_path, access_token=TOKEN, retention_days=30, unattached_media_hours=24)
    providers = LocalOnly(settings)
    app = create_app(settings, providers)
    with TestClient(app, headers=HEADERS) as client:
        yield client, app.state, providers


def ago(**kwargs) -> str:
    return (datetime.now(timezone.utc) - timedelta(**kwargs)).isoformat()


def upload(client, kind='garment_image'):
    response = client.post('/api/media', data={'kind': kind}, files={'file': ('a.png', png(), 'image/png')})
    assert response.status_code == 201, response.text
    return response.json()['id']


def finished_job(client, state, providers, key='retention-request-1'):
    body = {'provider_id': 'local-catvton', 'mode': 'photo_tryon', 'person_media_id': upload(client, 'person_image'), 'garment_media_id': upload(client),
            'category': 'tops', 'duration_seconds': 5, 'idempotency_key': key, 'consent': {'subject_authorized': True, 'cloud_processing': False}}
    job = client.post('/api/jobs', json=body)
    assert job.status_code == 201, job.text
    assert Worker(state.settings, state.database, state.media, providers).run_once()
    return body, client.get('/api/jobs/' + job.json()['id']).json()


def age_job(state, job_id, **kwargs):
    stamp = ago(**kwargs)
    with state.database.transaction() as db:
        db.execute('UPDATE jobs SET created_at=?, updated_at=? WHERE id=?', (stamp, stamp, job_id))


def media_count(state):
    return state.database.one('SELECT COUNT(*) AS n FROM media')['n']


def test_old_finished_jobs_and_all_their_media_expire(runtime):
    client, state, providers = runtime
    body, job = finished_job(client, state, providers)
    assert job['status'] == 'succeeded' and media_count(state) == 3
    age_job(state, job['id'], days=31)
    report = state.retention.sweep()
    assert report['jobs_removed'] == 1 and report['media_removed'] == 3 and report['bytes_freed'] > 0
    assert client.get('/api/jobs').json()['jobs'] == []
    assert media_count(state) == 0 and list((state.settings.data_dir / 'media').iterdir()) == []


def test_recent_finished_jobs_are_kept(runtime):
    client, state, providers = runtime
    _, job = finished_job(client, state, providers)
    age_job(state, job['id'], days=29)
    report = state.retention.sweep()
    assert report['jobs_removed'] == 0 and media_count(state) == 3


def test_active_jobs_are_never_expired_however_old(runtime):
    client, state, providers = runtime
    body = {'provider_id': 'local-catvton', 'mode': 'photo_tryon', 'person_media_id': upload(client, 'person_image'), 'garment_media_id': upload(client),
            'category': 'tops', 'duration_seconds': 5, 'idempotency_key': 'queued-request-1', 'consent': {'subject_authorized': True, 'cloud_processing': False}}
    queued = client.post('/api/jobs', json=body).json()
    age_job(state, queued['id'], days=400)
    with state.database.transaction() as db:
        db.execute("UPDATE media SET created_at=?", (ago(days=400),))
    state.retention.sweep()
    assert client.get('/api/jobs/' + queued['id']).json()['status'] == 'queued'
    assert media_count(state) == 2  # Inputs of a queued job survive even though they are ancient.
    for status in ('running', 'cancel_requested', 'submission_unknown'):
        with state.database.transaction() as db:
            db.execute('UPDATE jobs SET status=? WHERE id=?', (status, queued['id']))
        state.retention.sweep()
        assert client.get('/api/jobs/' + queued['id']).json()['status'] == status


def test_expiry_keeps_budget_ledger_and_blocks_replay(runtime):
    client, state, providers = runtime
    body, job = finished_job(client, state, providers)
    with state.database.transaction() as db:
        db.execute("INSERT INTO budget_reservations VALUES (?,?,?,?,?,?,?)", (job['id'], state.settings.owner, 'fashn', 1, 1, 'settled', ago(days=40)))
    age_job(state, job['id'], days=40)
    state.retention.sweep()
    assert state.jobs.budget_used(state.settings.owner) == 1
    assert client.post('/api/jobs', json=body).status_code == 410  # The old request cannot be replayed after expiry.


def test_unattached_uploads_expire_after_grace_only(runtime):
    client, state, _ = runtime
    old, fresh = upload(client), upload(client)
    with state.database.transaction() as db:
        db.execute('UPDATE media SET created_at=? WHERE id=?', (ago(hours=25), old))
        db.execute('UPDATE media SET created_at=? WHERE id=?', (ago(hours=23), fresh))
    report = state.retention.sweep()
    assert report['media_removed'] == 1
    assert client.get('/api/media/' + old).status_code == 404
    assert client.get('/api/media/' + fresh).status_code == 200


def test_media_used_by_any_job_is_not_treated_as_unattached(runtime):
    client, state, providers = runtime
    _, job = finished_job(client, state, providers)
    with state.database.transaction() as db:
        db.execute('UPDATE media SET created_at=?', (ago(days=90),))
    state.retention.sweep()  # Job itself is recent, so its media must stay.
    assert media_count(state) == 3


def test_orphan_files_removed_after_grace(runtime):
    client, state, _ = runtime
    directory = state.settings.data_dir / 'media'
    stale, recent = directory / 'stale-orphan.png', directory / 'recent-orphan.png'
    stale.write_bytes(b'x' * 10)
    recent.write_bytes(b'y' * 10)
    old = time.time() - 7200
    os.utime(stale, (old, old))
    report = state.retention.sweep()
    assert report['orphan_files_removed'] == 1
    assert not stale.exists() and recent.exists()


def test_missing_files_are_reported_not_deleted(runtime):
    client, state, _ = runtime
    media_id = upload(client)
    next((state.settings.data_dir / 'media').iterdir()).unlink()
    report = state.retention.sweep()
    assert report['missing_files'] == 1
    assert state.database.one('SELECT 1 FROM media WHERE id=?', (media_id,)) is not None


def test_dry_run_changes_nothing_but_reports_the_same_scope(runtime):
    client, state, providers = runtime
    _, job = finished_job(client, state, providers)
    age_job(state, job['id'], days=60)
    dry = state.retention.sweep(dry_run=True)
    assert dry['dry_run'] and dry['jobs_removed'] == 1 and dry['media_removed'] == 3
    assert media_count(state) == 3 and len(client.get('/api/jobs').json()['jobs']) == 1
    real = state.retention.sweep()
    assert (real['jobs_removed'], real['media_removed'], real['bytes_freed']) == (dry['jobs_removed'], dry['media_removed'], dry['bytes_freed'])


def test_retention_disabled_keeps_finished_jobs_forever(tmp_path):
    settings = replace(Settings(data_dir=tmp_path, access_token=TOKEN), retention_days=0)
    app = create_app(settings, LocalOnly(settings))
    with TestClient(app, headers=HEADERS) as client:
        _, job = finished_job(client, app.state, app.state.providers)
        age_job(app.state, job['id'], days=900)
        app.state.retention.sweep()
        assert len(client.get('/api/jobs').json()['jobs']) == 1


def test_job_referenced_by_another_job_waits_for_dependents(runtime):
    client, state, providers = runtime
    _, source = finished_job(client, state, providers)
    stamp = ago(days=60)
    with state.database.transaction() as db:
        db.execute("UPDATE jobs SET created_at=?, updated_at=? WHERE id=?", (stamp, stamp, source['id']))
        later = ago(days=59)
        db.execute("INSERT INTO jobs(id,owner,provider_id,mode,status,input_json,fingerprint,idempotency_key,consent_json,created_at,updated_at,reserved_cost) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                   ('dependent-job', state.settings.owner, 'local-catvton', 'image_to_video', 'failed', '{"source_job_id": "%s"}' % source['id'], 'f', 'dep-key-12345', '{}', later, later, 0))
    report = state.retention.sweep()
    assert report['jobs_removed'] == 2 and report['skipped'] == 0  # Dependent first, then the source it referenced.
    assert client.get('/api/jobs').json()['jobs'] == []


def test_sweep_if_due_runs_at_most_once_per_interval(runtime):
    _, state, _ = runtime
    retention = Retention(state.settings, state.database, state.media, state.jobs)
    assert retention.sweep_if_due(3600) is not None
    assert retention.sweep_if_due(3600) is None
