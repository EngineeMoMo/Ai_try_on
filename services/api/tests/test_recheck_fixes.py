from dataclasses import replace
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

from app import accounts, appsettings
from app.config import Settings
from app.main import create_app
from app.providers import ProviderAdapter, ProviderError, ProviderResult, ProviderSpec, Providers
from app.schemas import JobRequest
from app.s3 import StorageError
from app.vault import VersionConflict
from app.worker import Worker
from helpers import agreed_session

PASSWORD = 'isolated regression password'
ENVELOPE = {'v': 1, 'kdf': 'pbkdf2-sha256', 'iterations': 100000, 'salt': 'ab' * 16, 'nonce': 'cd' * 12, 'wrapped': 'ef' * 48}


def image_bytes():
    output = BytesIO()
    Image.new('RGB', (64, 64), 'blue').save(output, 'PNG')
    return output.getvalue()


class LocalProvider(ProviderAdapter):
    spec = ProviderSpec('regression-local', 'Local test', 'local', 'sync', '', '')

    def readiness(self):
        return True, True, ''

    def run(self, person, garment, category):
        return ProviderResult(image_bytes())


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setattr(accounts, 'SCRYPT_N', 1024)
    settings = Settings(data_dir=tmp_path, access_token='isolated-tests-never-production', max_image_bytes=1024)
    providers = Providers(settings, extra=(LocalProvider(settings),))
    with TestClient(create_app(settings, providers)) as client:
        state = client.app.state
        user = state.accounts.create_user('regression-user', PASSWORD)
        token = agreed_session(state, user)
        yield SimpleNamespace(client=client, state=state, user=user, settings=settings, headers={'Authorization': 'Bearer ' + token})


def request_body(world, identifier='regression-request'):
    owner = world.user['id']
    person = world.state.media.save_image(image_bytes(), 'person_image', owner)
    garment = world.state.media.save_image(image_bytes(), 'garment_image', owner)
    return JobRequest(provider_id='regression-local', mode='photo_tryon', category='tops', person_media_id=person['id'], garment_media_id=garment['id'], idempotency_key=identifier, consent={'subject_authorized': True, 'cloud_processing': False})


def setup_vault(world):
    owner, vault = world.user['id'], world.state.vault
    appsettings.update(world.state.database, {'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1})
    vault.put_key(owner, ENVELOPE, 0)
    vault.put_blob(owner, 'test-photo', b'x' * 200, 1024)
    vault.put_state(owner, b'encrypted-state', 0, 'test-device', ['test-photo'])
    return owner, vault


@pytest.mark.parametrize('interruption', ['password', 'reset-code', 'disable-reactivate', 'delete'])
def test_inflight_login_cannot_survive_credential_revocation(world, monkeypatch, interruption):
    original = world.state.accounts.authenticate

    def interrupt(username, password):
        verified = original(username, password)
        if interruption == 'password':
            world.state.accounts.set_password(verified['id'], 'replacement secure password')
        elif interruption == 'reset-code':
            code, _ = world.state.accounts.issue_reset_code(verified['id'], 'test-admin')
            assert world.state.accounts.redeem_reset_code(username, code, 'replacement secure password')
        elif interruption == 'disable-reactivate':
            world.state.accounts.set_status(verified['id'], 'disabled')
            world.state.accounts.set_status(verified['id'], 'active')
        else:
            world.state.accounts.anonymize(verified['id'])
        return verified

    monkeypatch.setattr(world.state.accounts, 'authenticate', interrupt)
    response = world.client.post('/api/auth/login', json={'username': world.user['username'], 'password': PASSWORD})
    assert response.status_code == 401
    assert world.state.database.one('SELECT COUNT(*) AS count FROM sessions')['count'] == 0


@pytest.mark.parametrize('path,method,headers', [
    ('/api/vault/key', 'PUT', 'authorization,content-type,x-vault-epoch'),
    ('/api/vault/state', 'PUT', 'authorization,content-type,x-vault-device,x-vault-expected-version,x-vault-epoch,x-vault-protocol'),
    ('/api/admin/users/example', 'PATCH', 'authorization,content-type'),
])
def test_protocol_preflights_allow_only_configured_origins(world, path, method, headers):
    request_headers = {'Origin': 'http://localhost:5173', 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': headers}
    assert world.client.options(path, headers=request_headers).status_code == 200
    request_headers['Origin'] = 'https://untrusted.invalid'
    assert world.client.options(path, headers=request_headers).status_code == 400
    response = world.client.get('/api/vault/status', headers={**world.headers, 'Origin': 'http://localhost:5173'})
    assert 'x-vault-epoch' in response.headers['access-control-expose-headers'].lower()


def test_capacity_is_reserved_before_generation_and_released_on_cancel(world):
    body = request_body(world)
    used = world.state.media.usage(world.user['id'])['used_bytes']
    world.state.media.settings = replace(world.settings, media_quota_bytes=used + 3072, media_total_quota_bytes=used + 3072)
    first = world.state.jobs.submit(body, world.user['id'])
    assert world.state.jobs.submit(body, world.user['id'])['id'] == first['id']
    with pytest.raises(HTTPException) as rejected:
        world.state.jobs.submit(body.model_copy(update={'idempotency_key': 'second-request'}), world.user['id'])
    assert rejected.value.status_code == 507
    with pytest.raises(HTTPException):
        world.state.media.save_image(image_bytes(), 'person_image', world.user['id'])
    assert world.state.media.usage(world.user['id'])['reserved_bytes'] == 3072
    world.state.jobs.cancel(first['id'], world.user['id'])
    second = world.state.jobs.submit(body.model_copy(update={'idempotency_key': 'second-request'}), world.user['id'])
    assert second['status'] == 'queued'


def test_existing_reserved_output_survives_quota_reduction(world):
    body = request_body(world)
    job = world.state.jobs.submit(body, world.user['id'])
    world.state.media.settings = replace(world.settings, media_quota_bytes=1, media_total_quota_bytes=1)
    worker = Worker(world.settings, world.state.database, world.state.media, world.state.providers)
    assert worker.run_once()
    assert world.state.jobs.get(job['id'], world.user['id'])['status'] == 'succeeded'
    assert world.state.media.usage(world.user['id'])['reserved_bytes'] == 0
    with pytest.raises(HTTPException) as rejected:
        world.state.jobs.submit(body.model_copy(update={'idempotency_key': 'next-request'}), world.user['id'])
    assert rejected.value.status_code == 507


def test_full_disk_blocks_generation_before_provider_call(world, monkeypatch):
    body = request_body(world)
    monkeypatch.setattr('app.media.shutil.disk_usage', lambda path: SimpleNamespace(free=0))
    with pytest.raises(HTTPException) as rejected:
        world.state.jobs.submit(body, world.user['id'])
    assert rejected.value.status_code == 507
    assert world.state.jobs.list(world.user['id']) == []


def test_missing_vault_object_can_be_repaired_with_current_version(world):
    owner, vault = setup_vault(world)
    row = world.state.database.one('SELECT * FROM vault_blobs WHERE user_id=?', (owner,))
    vault.stores[row['backend']].delete(row['object_key'])
    assert vault.list_blobs(owner) == []
    with pytest.raises(VersionConflict):
        vault.put_blob(owner, 'test-photo', b'y' * 200, 1024, expected_version=0)
    response = world.client.put('/api/vault/blobs/test-photo', content=b'y' * 200, headers={**world.headers, 'X-Vault-Epoch': '0', 'X-Vault-Expected-Version': '1'})
    assert response.status_code == 201
    assert vault.get_blob(owner, 'test-photo')[0] == b'y' * 200
    assert len(vault.list_blobs(owner)) == 1
    with pytest.raises(HTTPException) as conflict:
        vault.put_blob(owner, 'test-photo', b'z', 1024, expected_version=1)
    assert conflict.value.detail['code'] == 'blob_exists'


def test_failed_repair_preserves_metadata_and_backend_failure_is_not_absence(world, monkeypatch):
    owner, vault = setup_vault(world)
    row = world.state.database.one('SELECT * FROM vault_blobs WHERE user_id=?', (owner,))
    store = vault.stores[row['backend']]
    store.delete(row['object_key'])
    with monkeypatch.context() as patcher:
        def fail_put(key, data):
            raise StorageError('temporary outage')
        patcher.setattr(store, 'put', fail_put)
        with pytest.raises(HTTPException):
            vault.put_blob(owner, 'test-photo', b'z' * 200, 1024, expected_version=1)
    assert world.state.database.one('SELECT object_key FROM vault_blobs WHERE user_id=?', (owner,))['object_key'] == row['object_key']
    def fail_exists(key):
        raise StorageError('temporary outage')
    monkeypatch.setattr(store, 'exists', fail_exists)
    with pytest.raises(HTTPException) as rejected:
        vault.list_blobs(owner)
    assert rejected.value.status_code == 502


def test_over_quota_account_can_remove_references_without_adding_data(world):
    owner, vault = setup_vault(world)
    with world.state.database.transaction() as connection:
        connection.execute('UPDATE users SET quota_override_bytes=100 WHERE id=?', (owner,))
        connection.execute("UPDATE vault_blobs SET created_at='2020-01-01T00:00:00+00:00' WHERE user_id=?", (owner,))
    with pytest.raises(HTTPException):
        vault.put_state(owner, b'x' * 100, 1, 'test-device', [])
    assert vault.put_state(owner, b'smaller', 1, 'test-device', []) == 2
    with pytest.raises(VersionConflict):
        vault.delete_blob(owner, 'test-photo', 1)
    vault.delete_blob(owner, 'test-photo', 2)
    assert vault.used_bytes(owner) == len(b'smaller')


def test_unknown_task_can_be_audited_and_resolved_without_replay(world, monkeypatch):
    body = request_body(world)
    job = world.state.jobs.submit(body, world.user['id'])
    monkeypatch.setattr(LocalProvider, 'spec', replace(LocalProvider.spec, location='cloud'))  # only a service elsewhere leaves something to check
    worker = Worker(world.settings, world.state.database, world.state.media, world.state.providers)
    row = worker.claim()
    assert worker.begin_attempt(row['id'])
    worker.fail(row, ProviderError('interrupted', 'test interruption', uncertain=True))
    assert world.state.media.usage(world.user['id'])['reserved_bytes'] == 3072
    path = f"/api/admin/jobs/{job['id']}/resolve"
    payload = {'confirmed': True, 'note': 'Provider stopped; no result outstanding.'}
    assert world.client.post(path, json=payload, headers=world.headers).status_code == 403
    admin = world.state.accounts.create_user('regression-admin', PASSWORD, 'admin')
    token = agreed_session(world.state, admin)
    headers = {'Authorization': 'Bearer ' + token}
    assert world.client.post(path, json={**payload, 'confirmed': False}, headers=headers).status_code == 422
    assert world.client.post(path, json=payload, headers=headers).json()['status'] == 'failed'
    assert world.state.media.usage(world.user['id'])['reserved_bytes'] == 0
    assert world.state.jobs.submit(body, world.user['id'])['id'] == job['id']
    world.state.jobs.delete(job['id'], world.user['id'])
    with pytest.raises(HTTPException) as deleted:
        world.state.jobs.submit(body, world.user['id'])
    assert deleted.value.status_code == 410
    assert world.client.post('/api/me/delete', json={'password': PASSWORD}, headers=world.headers).status_code in (204, 202)


def test_legacy_lookup_is_read_only_and_scoped_to_owner(world):
    body = request_body(world)
    job = world.state.jobs.submit(body, world.user['id'])
    payload = {'idempotency_key': body.idempotency_key}
    assert world.client.post('/api/jobs/lookup', json=payload, headers=world.headers).json()['id'] == job['id']
    other = world.state.accounts.create_user('other-regression-user', PASSWORD)
    token = agreed_session(world.state, other)
    assert world.client.post('/api/jobs/lookup', json=payload, headers={'Authorization': 'Bearer ' + token}).status_code == 404
    assert world.state.jobs.list(other['id']) == []


def test_unaccepted_legacy_request_can_only_be_claimed_by_input_owner(world):
    body = request_body(world)
    payload = {'idempotency_key': body.idempotency_key, 'input': {key: value for key, value in body.model_dump().items() if key not in ('consent', 'idempotency_key')}}
    response = world.client.post('/api/jobs/lookup', json=payload, headers=world.headers)
    assert response.json() == {'pending': True}
    other = world.state.accounts.create_user('lookup-other', PASSWORD)
    token = agreed_session(world.state, other)
    assert world.client.post('/api/jobs/lookup', json=payload, headers={'Authorization': 'Bearer ' + token}).status_code == 404
    assert world.state.jobs.list(world.user['id']) == []


def test_concurrent_owners_cannot_overreserve_the_global_quota(world):
    first = request_body(world)
    other = world.state.accounts.create_user('capacity-other', PASSWORD)
    other_world = SimpleNamespace(**{**vars(world), 'user': other})
    second = request_body(other_world, 'other-capacity-request')
    used = world.state.database.one('SELECT SUM(size_bytes) AS total FROM media')['total']
    world.state.media.settings = replace(world.settings, media_quota_bytes=0, media_total_quota_bytes=used + 3072)
    def submit(pair):
        body, owner = pair
        try:
            return world.state.jobs.submit(body, owner)['status']
        except HTTPException as error:
            return error.status_code
    with ThreadPoolExecutor(max_workers=2) as executor:
        outcomes = list(executor.map(submit, [(first, world.user['id']), (second, other['id'])]))
    assert outcomes.count('queued') == 1
    assert outcomes.count(507) == 1
    assert world.state.database.one('SELECT SUM(size_bytes) AS total FROM media_reservations')['total'] == 3072


def test_known_failure_releases_capacity_but_uncertainty_preserves_it(world):
    body = request_body(world)
    job = world.state.jobs.submit(body, world.user['id'])
    worker = Worker(world.settings, world.state.database, world.state.media, world.state.providers)
    row = worker.claim()
    assert worker.begin_attempt(row['id'])
    worker.fail(row, ProviderError('input_invalid', 'known rejection'))
    assert world.state.jobs.get(job['id'], world.user['id'])['status'] == 'failed'
    assert world.state.media.usage(world.user['id'])['reserved_bytes'] == 0


def test_legacy_queue_without_reservation_is_rejected_before_generation_when_full(world):
    body = request_body(world)
    job = world.state.jobs.submit(body, world.user['id'])
    with world.state.database.transaction() as connection:
        connection.execute('DELETE FROM media_reservations')
    world.state.media.settings = replace(world.settings, media_total_quota_bytes=1)
    worker = Worker(world.settings, world.state.database, world.state.media, world.state.providers)
    assert worker.claim() is None
    row = world.state.jobs.get(job['id'], world.user['id'])
    assert row['status'] == 'failed' and row['attempt_started'] == 0


def test_paid_unknown_resolution_requires_cost_and_retains_the_bill(world, monkeypatch):
    body = request_body(world)
    job = world.state.jobs.submit(body, world.user['id'])
    worker = Worker(world.settings, world.state.database, world.state.media, world.state.providers)
    row = worker.claim()
    assert worker.begin_attempt(row['id'])
    paid_spec = ProviderSpec('regression-local', 'Paid test', 'cloud', 'sync', '', '', cost_per_job=5)
    monkeypatch.setattr(world.state.providers, 'spec', lambda identifier: paid_spec)
    worker.fail(row, ProviderError('interrupted', 'unknown', uncertain=True))
    with world.state.database.transaction() as connection:
        connection.execute("INSERT INTO budget_reservations VALUES (?,?,?,?,?,'reserved',?)", (job['id'], world.user['id'], paid_spec.id, 5, None, job['created_at']))
    with pytest.raises(HTTPException) as missing_cost:
        world.state.jobs.resolve_unknown(job['id'], world.user['id'], None)
    assert missing_cost.value.detail['code'] == 'cost_required'
    world.state.jobs.resolve_unknown(job['id'], world.user['id'], 4)
    world.state.jobs.delete(job['id'], world.user['id'])
    reservation = world.state.database.one('SELECT * FROM budget_reservations WHERE job_id=?', (job['id'],))
    assert reservation['state'] == 'settled' and reservation['actual_cost'] == 4
    with pytest.raises(HTTPException):
        worker.finish(row, ProviderResult(image_bytes()))
    assert world.state.media.usage(world.user['id'])['media_count'] == 2


def test_purge_during_missing_blob_repair_cannot_resurrect_the_old_epoch(world, monkeypatch):
    owner, vault = setup_vault(world)
    row = world.state.database.one('SELECT * FROM vault_blobs WHERE user_id=?', (owner,))
    store = vault.stores[row['backend']]
    store.delete(row['object_key'])
    original = store.put
    written = []
    def purge_before_write(key, data):
        vault.purge(owner, 0)
        written.append(key)
        original(key, data)
    monkeypatch.setattr(store, 'put', purge_before_write)
    with pytest.raises(HTTPException) as rejected:
        vault.put_blob(owner, 'test-photo', b'y' * 200, 1024, expected_version=1)
    assert rejected.value.detail['code'] == 'upload_cancelled'
    assert vault.epoch(owner) == 1
    assert vault.list_blobs(owner) == []
    assert not store.exists(written[0])
