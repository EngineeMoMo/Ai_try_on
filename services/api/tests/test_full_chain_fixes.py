import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import timedelta
from io import BytesIO
from pathlib import Path
from threading import Event
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import appsettings, clock
from app.config import Settings
from app.database import Database
from app.jobs import Jobs
from app.main import create_app
from app.media import MediaStore
from app.providers import ProviderAdapter, ProviderResult, ProviderSpec, Providers
from app.schemas import JobRequest
from app.vault import Vault
from app.worker import Worker
from helpers import agreed_session


def photo():
    output = BytesIO()
    Image.new('RGB', (64, 64), 'blue').save(output, 'PNG')
    return output.getvalue()


class IsolatedProvider(ProviderAdapter):
    spec = ProviderSpec('chain-test', 'Test provider', 'local', 'sync', '', '')

    def readiness(self):
        return True, True, ''

    def run(self, person, garment, category):
        return ProviderResult(photo())


class PaidIsolatedProvider(IsolatedProvider):
    spec = ProviderSpec('paid-chain-test', 'Paid test provider', 'cloud', 'sync', 'Tests only', 'No external requests', cost_per_job=1)

    def __init__(self, settings):
        super().__init__(settings)
        self.calls = 0
        self.during_run = None

    def run(self, person, garment, category):
        self.calls += 1
        if self.during_run:
            self.during_run()
        return ProviderResult(photo(), cost=1)


def settings_for(directory):
    return Settings(data_dir=Path(directory), access_token='chain-test-isolated-only-012345', max_image_bytes=1024)


@pytest.fixture
def chain(tmp_path):
    settings = settings_for(tmp_path)
    providers = Providers(settings, extra=(IsolatedProvider(settings),))
    with TestClient(create_app(settings, providers)) as client:
        state = client.app.state
        user = state.accounts.create_user('chain-user', 'chain test password')
        token = agreed_session(state, user)
        appsettings.update(state.database, {'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1})
        yield SimpleNamespace(client=client, state=state, user=user, settings=settings, headers={'Authorization': 'Bearer ' + token})


def submit(chain):
    owner = chain.user['id']
    person = chain.state.media.save_image(photo(), 'person_image', owner)
    garment = chain.state.media.save_image(photo(), 'garment_image', owner)
    body = JobRequest(provider_id='chain-test', mode='photo_tryon', category='tops', person_media_id=person['id'], garment_media_id=garment['id'], idempotency_key='atomic-result-request', consent={'subject_authorized': True})
    return chain.state.jobs.submit(body, owner)


def paid_worker(chain):
    settings = replace(chain.settings, provider_limits={'paid-chain-test': 10})
    provider = PaidIsolatedProvider(settings)
    providers = Providers(settings, extra=(provider,))
    return settings, provider, providers, Worker(settings, chain.state.database, chain.state.media, providers)


def submit_paid_job(chain, settings, providers, key):
    owner = chain.user['id']
    person = chain.state.media.save_image(photo(), 'person_image', owner)
    garment = chain.state.media.save_image(photo(), 'garment_image', owner)
    request = JobRequest(provider_id='paid-chain-test', mode='photo_tryon', category='tops', person_media_id=person['id'],
                         garment_media_id=garment['id'], idempotency_key=key,
                         consent={'subject_authorized': True, 'cloud_processing': True})
    return Jobs(settings, chain.state.database, chain.state.media, providers).submit(request, owner)


def test_disabling_account_cancels_unstarted_jobs_and_releases_reservations(chain):
    settings, provider, providers, worker = paid_worker(chain)
    job = submit_paid_job(chain, settings, providers, 'disabled-before-claim')
    chain.state.accounts.set_status(chain.user['id'], 'disabled')
    current = chain.state.database.one('SELECT * FROM jobs WHERE id=?', (job['id'],))
    assert current['status'] == 'canceled' and current['actual_cost'] == 0
    assert chain.state.database.one('SELECT state FROM budget_reservations WHERE job_id=?', (job['id'],))['state'] == 'released'
    assert chain.state.database.one('SELECT 1 FROM media_reservations WHERE job_id=?', (job['id'],)) is None
    assert worker.run_once() is False and provider.calls == 0


def test_disabling_after_claim_but_before_attempt_prevents_provider_call(chain):
    settings, provider, providers, worker = paid_worker(chain)
    job = submit_paid_job(chain, settings, providers, 'disabled-after-claim')
    claimed = worker.claim()
    assert claimed is not None and claimed['id'] == job['id']
    chain.state.accounts.set_status(chain.user['id'], 'disabled')
    assert worker.begin_attempt(job['id']) is False
    current = chain.state.database.one('SELECT status FROM jobs WHERE id=?', (job['id'],))
    assert current['status'] == 'canceled' and provider.calls == 0
    assert chain.state.database.one('SELECT state FROM budget_reservations WHERE job_id=?', (job['id'],))['state'] == 'released'


def test_inflight_job_for_disabled_account_keeps_result_and_settles_cost(chain):
    settings, provider, providers, worker = paid_worker(chain)
    job = submit_paid_job(chain, settings, providers, 'disabled-during-provider-call')
    provider.during_run = lambda: chain.state.accounts.set_status(chain.user['id'], 'disabled')
    assert worker.run_once() is True
    current = chain.state.database.one('SELECT * FROM jobs WHERE id=?', (job['id'],))
    reservation = chain.state.database.one('SELECT * FROM budget_reservations WHERE job_id=?', (job['id'],))
    output = chain.state.database.one("SELECT * FROM media WHERE kind='tryon_result' AND owner=?", (chain.user['id'],))
    assert provider.calls == 1
    assert current['status'] == 'succeeded' and current['actual_cost'] == 1
    assert reservation['state'] == 'settled' and reservation['actual_cost'] == 1
    assert output is not None and chain.state.media.file(output).read_bytes() == photo()


def crash(directory, phase):
    settings = settings_for(directory)
    database = Database(settings.data_dir / 'wardrobe.db')
    media = MediaStore(settings, database)
    worker = Worker(settings, database, media, Providers(settings, extra=(IsolatedProvider(settings), PaidIsolatedProvider(settings))))
    row = worker.claim()
    assert row is not None and worker.begin_attempt(row['id'])
    original = media.save_image

    def interrupted(*args, **kwargs):
        complete = kwargs['complete']

        def commit(connection, media_id):
            complete(connection, media_id)
            if phase == 'before':
                os._exit(73)
        kwargs['complete'] = commit
        original(*args, **kwargs)
        os._exit(73)
    media.save_image = interrupted
    worker.finish(row, ProviderResult(photo(), cost=0))


@pytest.mark.parametrize('paid', [False, True])
@pytest.mark.parametrize('phase', ['before', 'after'])
def test_crash_at_result_commit_is_atomic(chain, phase, paid):
    if paid:
        settings, _, providers, _ = paid_worker(chain)
        job = submit_paid_job(chain, settings, providers, 'atomic-paid-result-request')
    else:
        providers = chain.state.providers
        job = submit(chain)
    child = subprocess.run([sys.executable, str(Path(__file__).resolve()), '--crash', str(chain.settings.data_dir), phase], capture_output=True, text=True, timeout=20)
    assert child.returncode == 73, child.stderr
    database = chain.state.database
    with database.transaction() as connection:
        connection.execute('UPDATE jobs SET lease_until=0 WHERE id=?', (job['id'],))
    restarted = Worker(chain.settings, database, chain.state.media, providers)
    assert restarted.run_once() is False
    current = chain.state.jobs.public(chain.state.jobs.get(job['id'], chain.user['id']))
    output = database.one("SELECT * FROM media WHERE kind='tryon_result'")
    budget = database.one('SELECT state FROM budget_reservations WHERE job_id=?', (job['id'],))
    if phase == 'before':
        assert output is None
        assert not database.one("SELECT 1 FROM job_media WHERE role='output'")
        # A paid service may have taken the job, so its outcome and its money stay open. A free model on this computer leaves nothing to check.
        assert current['status'] == ('submission_unknown' if paid else 'failed') and current['output_media_ids'] == []
        assert chain.state.media.usage(chain.user['id'])['reserved_bytes'] == (3072 if paid else 0)
        assert (budget['state'] == 'reserved') if paid else budget is None
    else:
        assert output is not None and chain.state.media.file(output).read_bytes() == photo()
        assert current['status'] == 'succeeded' and current['output_media_ids'] == [output['id']]
        assert database.one("SELECT 1 FROM job_media WHERE role='output' AND media_id=?", (output['id'],))
        assert chain.state.media.usage(chain.user['id'])['reserved_bytes'] == 0
        assert (budget['state'] == 'settled') if paid else budget is None
        with database.transaction() as connection:
            connection.execute('UPDATE media SET created_at=? WHERE id=?', (clock.iso(clock.now_dt() - timedelta(days=2)), output['id']))
        chain.state.retention.sweep()
        assert database.one('SELECT 1 FROM media WHERE id=?', (output['id'],))


def test_local_vault_cannot_consume_reserved_result_bytes(chain, monkeypatch):
    submit(chain)
    free = chain.settings.media_disk_reserve_bytes + 3072 + 64
    monkeypatch.setattr('app.disk.shutil.disk_usage', lambda path: SimpleNamespace(free=free))
    response = chain.client.put('/api/vault/blobs/no-bypass', content=b'x' * 512, headers=chain.headers)
    assert response.status_code == 507
    assert not chain.state.database.one('SELECT 1 FROM vault_blobs')
    worker = Worker(chain.settings, chain.state.database, chain.state.media, chain.state.providers)
    assert worker.run_once()
    assert chain.state.database.one('SELECT status FROM jobs')['status'] == 'succeeded'


@pytest.mark.parametrize('purge_pending', [False, True])
def test_concurrent_vault_upload_keeps_disk_reservation_through_purge(chain, monkeypatch, purge_pending):
    vault = chain.state.vault
    store = vault.stores['local']
    original = store.put
    entered, release = Event(), Event()

    def blocked(key, data):
        entered.set()
        assert release.wait(5)
        original(key, data)
    monkeypatch.setattr(store, 'put', blocked)
    monkeypatch.setattr('app.disk.shutil.disk_usage', lambda path: SimpleNamespace(free=chain.settings.media_disk_reserve_bytes + 512))
    with ThreadPoolExecutor(max_workers=1) as executor:
        pending = executor.submit(vault.put_blob, chain.user['id'], 'pending', b'x' * 512, 1024)
        try:
            assert entered.wait(3)
            if purge_pending:
                vault.purge(chain.user['id'])
                assert chain.state.database.one('SELECT reserved_bytes FROM object_deletions')['reserved_bytes'] == 512
            with pytest.raises(HTTPException) as refused:
                chain.state.media.save_image(photo(), 'person_image', chain.user['id'])
            assert refused.value.status_code == 507
        finally:
            release.set()
        if purge_pending:
            with pytest.raises(HTTPException):
                pending.result(5)
            assert not chain.state.database.one('SELECT 1 FROM object_deletions')
        else:
            assert pending.result(5)['size'] == 512


def test_s3_object_bytes_do_not_reserve_local_disk(chain, monkeypatch):
    class RemoteStore:
        def put(self, key, data):
            self.data = data
    remote = RemoteStore()
    vault = Vault(chain.state.database, {'s3': remote}, chain.state.billing, lambda: 's3', chain.settings.media_disk_reserve_bytes)
    monkeypatch.setattr('app.disk.shutil.disk_usage', lambda path: SimpleNamespace(free=0))
    assert vault.put_blob(chain.user['id'], 'remote', b'x' * 512, 1024)['size'] == 512
    assert remote.data == b'x' * 512


def test_session_touch_does_not_wait_for_writer_or_stall_health(chain, monkeypatch):
    database = chain.state.database
    with database.transaction() as connection:
        connection.execute('UPDATE sessions SET last_seen_at=?', (clock.iso(clock.now_dt() - timedelta(hours=1)),))
    entered = Event()
    original = chain.state.accounts.user_for_token

    def observed(token):
        entered.set()
        return original(token)
    monkeypatch.setattr(chain.state.accounts, 'user_for_token', observed)
    with ThreadPoolExecutor(max_workers=2) as executor:
        with database.transaction():
            authenticated = executor.submit(chain.client.get, '/api/me', headers=chain.headers)
            assert entered.wait(3)
            health = executor.submit(chain.client.get, '/api/health')
            assert health.result(timeout=2).status_code == 200
            assert authenticated.result(timeout=2).status_code == 200


def test_purge_rechecks_state_version_in_same_transaction(chain):
    vault = chain.state.vault
    vault.put_state(chain.user['id'], b'first', 0, 'device')
    vault.put_state(chain.user['id'], b'newer', 1, 'other-device')
    response = chain.client.delete('/api/vault', headers={**chain.headers, 'X-Vault-Epoch': '0', 'X-Vault-Expected-Version': '1'})
    assert response.status_code == 409 and response.json()['detail']['code'] == 'version_conflict'
    assert vault.get_state(chain.user['id'])['version'] == 2 and vault.epoch(chain.user['id']) == 0


def test_schema8_upgrade_keeps_data_and_adds_disk_reservations(tmp_path):
    path = tmp_path / 'wardrobe.db'
    database = Database(path)
    with database.transaction() as connection:
        connection.execute('ALTER TABLE object_deletions DROP COLUMN reserved_bytes')
        for column in ('reviewed_at', 'reviewed_by', 'review_note', 'reviewed_result'):
            connection.execute(f'ALTER TABLE payment_events DROP COLUMN {column}')
        connection.execute("INSERT INTO object_deletions(id,owner,backend,object_key,created_at,retry_at) VALUES ('existing','owner','local','key','stamp','stamp')")
        connection.execute('PRAGMA user_version=8')
    upgraded = Database(path)
    assert upgraded.one('PRAGMA user_version')[0] == 10
    assert upgraded.one('SELECT reserved_bytes FROM object_deletions WHERE id=?', ('existing',))['reserved_bytes'] == 0
    assert upgraded.one('PRAGMA integrity_check')[0] == 'ok'
    assert 'review_note' in {row['name'] for row in upgraded.all('PRAGMA table_info(payment_events)')}


def test_upload_staging_reservation_blocks_other_writers_and_is_released(chain, monkeypatch):
    monkeypatch.setattr('app.disk.shutil.disk_usage', lambda path: SimpleNamespace(free=chain.settings.media_disk_reserve_bytes + 512))
    reservation = chain.state.media.reserve_upload(chain.user['id'], 512)
    try:
        with pytest.raises(HTTPException) as refused:
            chain.state.vault.put_blob(chain.user['id'], 'blocked-by-spool', b'x', 1024)
        assert refused.value.status_code == 507
    finally:
        chain.state.media.release_upload(reservation)
    assert chain.state.vault.put_blob(chain.user['id'], 'after-spool', b'x', 1024)['size'] == 1


def test_inventory_pagination_advances_over_missing_photos(chain):
    vault, owner = chain.state.vault, chain.user['id']
    for identifier in ('photo-a', 'photo-b', 'photo-c'):
        vault.put_blob(owner, identifier, b'x', 1024)
    first = chain.state.database.one('SELECT object_key FROM vault_blobs WHERE blob_id=?', ('photo-a',))
    vault.stores['local'].delete(first['object_key'])
    page = chain.client.get('/api/vault/blobs?limit=1', headers=chain.headers).json()
    assert page['blobs'] == [] and page['next'] == 'photo-a'
    second = chain.client.get('/api/vault/blobs?limit=1&after=photo-a', headers=chain.headers).json()
    assert second['blobs'][0]['id'] == 'photo-b' and second['next'] == 'photo-b'
    last = chain.client.get('/api/vault/blobs?limit=1&after=photo-b', headers=chain.headers).json()
    assert last['blobs'][0]['id'] == 'photo-c' and last['next'] is None
    assert chain.client.get('/api/vault/blobs?limit=501', headers=chain.headers).status_code == 422


def test_cached_s3_inventory_expires_and_manual_sync_forces_verification(chain, monkeypatch):
    from app.s3 import S3BlobStore
    store = object.__new__(S3BlobStore)
    state = {'present': True, 'probes': 0, 'now': 100.0}

    def exists(key):
        state['probes'] += 1
        return state['present']
    monkeypatch.setattr(store, 'exists', exists)
    monkeypatch.setattr('app.vault.time.monotonic', lambda: state['now'])
    vault = Vault(chain.state.database, {'s3': store}, chain.state.billing, lambda: 's3')
    with chain.state.database.transaction() as connection:
        connection.execute("INSERT INTO vault_blobs(user_id,blob_id,backend,object_key,size_bytes,sha256,status,created_at) VALUES (?,'photo','s3','object',1,'digest','ready',?)", (chain.user['id'], clock.now_iso()))
    assert len(vault.list_blob_page(chain.user['id'])['blobs']) == 1
    assert len(vault.list_blob_page(chain.user['id'])['blobs']) == 1 and state['probes'] == 1
    state['present'] = False
    assert vault.list_blob_page(chain.user['id'], verify=True)['blobs'] == [] and state['probes'] == 2
    state['present'] = True
    assert len(vault.list_blob_page(chain.user['id'])['blobs']) == 1
    state['now'] += 61; state['present'] = False
    assert vault.list_blob_page(chain.user['id'])['blobs'] == []


def test_admin_operations_queue_preserves_unmatched_events_and_audits_reviews(world):
    headers = world.admin()
    user = world.add('ordinary-user')
    stamp = clock.iso(clock.now_dt() - timedelta(hours=2))
    with world.state.database.transaction() as connection:
        for identifier, status, outcome in [('unmatched', 'pending', 'unknown_order'), ('inactive', 'processed', 'paid_account_inactive')]:
            connection.execute('INSERT INTO payment_events(id,payload,status,received_at,updated_at,result) VALUES (?,?,?,?,?,?)', (identifier, '{}', status, stamp, stamp, outcome))
    assert world.client.get('/api/admin/operations', headers=world.token(user['username'])).status_code == 403
    queue = world.client.get('/api/admin/operations', headers=headers).json()['payments']
    assert queue['count'] == 2 and queue['oldest_age_seconds'] >= 7200
    assert all('payload' not in event for event in queue['items'])
    body = {'confirmed': True, 'note': '已核对退款凭据 fixture-refund'}
    assert world.client.post('/api/admin/operations/payments/unmatched/review', json=body, headers=headers).status_code == 409
    assert world.client.post('/api/admin/operations/payments/inactive/review', json=body, headers=headers).status_code == 200
    assert world.client.get('/api/admin/operations', headers=headers).json()['payments']['count'] == 1
    event = world.state.database.one("SELECT * FROM payment_events WHERE id='inactive'")
    assert event['result'] == 'paid_account_inactive' and event['review_note'] == body['note']
    assert event['reviewed_at'] and event['reviewed_by']
    assert world.client.post('/api/admin/operations/retry', headers=headers).status_code == 200
    assert world.state.database.one("SELECT status FROM payment_events WHERE id='unmatched'")['status'] == 'pending'


if __name__ == '__main__' and len(sys.argv) == 4 and sys.argv[1] == '--seed-result':
    settings = settings_for(sys.argv[2])
    database = Database(settings.data_dir / 'wardrobe.db')
    media = MediaStore(settings, database)
    providers = Providers(settings, extra=(IsolatedProvider(settings),))
    user = database.one('SELECT * FROM users WHERE username=?', (sys.argv[3],))
    chain = SimpleNamespace(user=user, state=SimpleNamespace(media=media, jobs=Jobs(settings, database, media, providers)))
    job = submit(chain)
    Worker(settings, database, media, providers).run_once()
    print(json.dumps(chain.state.jobs.public(chain.state.jobs.get(job['id'], user['id']))))
elif __name__ == '__main__' and len(sys.argv) == 4 and sys.argv[1] == '--crash':
    crash(sys.argv[2], sys.argv[3])
