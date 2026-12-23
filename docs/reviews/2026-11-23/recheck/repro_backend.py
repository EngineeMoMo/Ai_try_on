from __future__ import annotations

from dataclasses import replace
from io import BytesIO
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

from app import accounts, appsettings
from app.config import Settings
from app.main import create_app
from app.providers import ProviderAdapter, ProviderResult, ProviderSpec, Providers
from app.schemas import JobRequest
from app.worker import Worker

PASSWORD = 'isolated review old password'
ENVELOPE = {'v': 1, 'kdf': 'pbkdf2-sha256', 'iterations': 100000,
            'salt': 'ab' * 16, 'nonce': 'cd' * 12, 'wrapped': 'ef' * 48}


def image_bytes():
    buffer = BytesIO()
    Image.new('RGB', (64, 64), 'blue').save(buffer, 'PNG')
    return buffer.getvalue()


class ReviewProvider(ProviderAdapter):
    spec = ProviderSpec('review-local', 'Review only', 'local', 'sync', '', '')

    def readiness(self):
        return True, True, ''

    def run(self, person, garment, category):
        return ProviderResult(image_bytes())


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setattr(accounts, 'SCRYPT_N', 1024)
    settings = Settings(data_dir=tmp_path, access_token='isolated-review-token-never-production')
    providers = Providers(settings, extra=(ReviewProvider(settings),))
    with TestClient(create_app(settings, providers)) as client:
        state = client.app.state
        user = state.accounts.create_user('recheck-user', PASSWORD)
        token, _ = state.accounts.create_session(state.accounts.get(user['id']))
        yield SimpleNamespace(client=client, state=state, user=user, settings=settings,
                              headers={'Authorization': 'Bearer ' + token})


def test_login_before_password_reset_issues_valid_session_after_reset(world, monkeypatch):
    original = world.state.accounts.authenticate

    def reset_after_verification(username, password):
        verified = original(username, password)
        assert verified is not None
        world.state.accounts.set_password(verified['id'], 'isolated review replacement password')
        return verified

    monkeypatch.setattr(world.state.accounts, 'authenticate', reset_after_verification)
    response = world.client.post('/api/auth/login', json={'username': 'recheck-user', 'password': PASSWORD})
    assert response.status_code == 200
    issued = {'Authorization': 'Bearer ' + response.json()['token']}
    assert world.client.get('/api/me', headers=issued).status_code == 200
    assert world.client.get('/api/me', headers=world.headers).status_code == 401
    assert original('recheck-user', PASSWORD) is None


@pytest.mark.parametrize('path,method,headers', [
    ('/api/vault/key', 'PUT', 'authorization,content-type,x-vault-epoch'),
    ('/api/vault/state', 'PUT', 'authorization,content-type,x-vault-device,x-vault-expected-version,x-vault-epoch,x-vault-protocol'),
    ('/api/admin/users/example', 'PATCH', 'authorization,content-type'),
])
def test_new_operations_fail_preflight_on_allowed_origin(world, path, method, headers):
    response = world.client.options(path, headers={
        'Origin': 'http://localhost:5173', 'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': headers,
    })
    assert response.status_code == 400
    assert response.text.startswith('Disallowed CORS')


def test_generation_keeps_growing_storage_after_both_quotas_are_full(world):
    owner = world.user['id']
    person = world.state.media.save_image(image_bytes(), 'person_image', owner)
    garment = world.state.media.save_image(image_bytes(), 'garment_image', owner)
    used = world.state.media.usage(owner)['used_bytes']
    settings = replace(world.settings, media_quota_bytes=used, media_total_quota_bytes=used)
    world.state.media.settings = settings
    world.state.jobs.settings = settings
    worker = Worker(settings, world.state.database, world.state.media, world.state.providers)
    for index in range(3):
        job = world.state.jobs.submit(JobRequest(
            provider_id='review-local', mode='photo_tryon', category='tops',
            person_media_id=person['id'], garment_media_id=garment['id'],
            idempotency_key=f'recheck-request-{index}',
            consent={'subject_authorized': True, 'cloud_processing': False},
        ), owner)
        assert worker.run_once()
        assert world.state.jobs.get(job['id'], owner)['status'] == 'succeeded'
    assert world.state.media.usage(owner)['used_bytes'] > 2 * settings.media_total_quota_bytes
    assert world.state.media.usage(owner)['media_count'] == 5


def test_missing_vault_file_remains_listed_and_cannot_be_reuploaded(world):
    owner, vault = world.user['id'], world.state.vault
    appsettings.update(world.state.database, {'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1})
    vault.put_key(owner, ENVELOPE, 0)
    vault.put_blob(owner, 'review-photo', b'ciphertext', 1024)
    vault.put_state(owner, b'encrypted-state', 0, 'review-device', ['review-photo'])
    row = world.state.database.one('SELECT * FROM vault_blobs WHERE user_id=?', (owner,))
    vault.stores[row['backend']].delete(row['object_key'])
    assert [blob['id'] for blob in vault.list_blobs(owner)] == ['review-photo']
    with pytest.raises(HTTPException) as missing:
        vault.get_blob(owner, 'review-photo')
    assert missing.value.detail['code'] == 'blob_missing'
    with pytest.raises(HTTPException) as duplicate:
        vault.put_blob(owner, 'review-photo', b'ciphertext', 1024)
    assert duplicate.value.detail['code'] == 'blob_exists'


def test_over_quota_user_cannot_remove_references_to_free_storage(world):
    owner, vault = world.user['id'], world.state.vault
    appsettings.update(world.state.database, {'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1})
    vault.put_key(owner, ENVELOPE, 0)
    vault.put_blob(owner, 'review-photo', b'x' * 200, 1024)
    vault.put_state(owner, b'encrypted-state', 0, 'review-device', ['review-photo'])
    with world.state.database.transaction() as connection:
        connection.execute('UPDATE users SET quota_override_bytes=100 WHERE id=?', (owner,))
        connection.execute("UPDATE vault_blobs SET created_at='2020-01-01T00:00:00+00:00' WHERE user_id=?", (owner,))
    with pytest.raises(HTTPException) as update:
        vault.put_state(owner, b'smaller', 1, 'review-device', [])
    assert update.value.detail['code'] == 'storage_quota_exceeded'
    with pytest.raises(HTTPException) as deletion:
        vault.delete_blob(owner, 'review-photo', 1)
    assert deletion.value.detail['code'] == 'blob_referenced'


def test_local_model_spools_an_unauthenticated_upload(monkeypatch):
    import importlib.util
    from pathlib import Path
    from starlette.formparsers import MultiPartParser

    root = Path(__file__).resolve().parents[4]
    path = root / 'services/local-models/fashn-vton/server.py'
    for name in ('YIXU_FASHN_STEPS', 'YIXU_FASHN_SEED', 'YIXU_FASHN_GUIDANCE', 'YIXU_FASHN_GARMENT_TYPE'):
        monkeypatch.delenv(name, raising=False)
    specification = importlib.util.spec_from_file_location('review_model_server', path)
    module = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(module)
    monkeypatch.setattr(module, 'TOKEN', 'isolated-model-secret-never-production')
    original_parse = MultiPartParser.parse
    observed = []

    async def observed_parse(parser):
        result = await original_parse(parser)
        observed.append((result['person'].size, result['person'].file._rolled))
        return result

    monkeypatch.setattr(MultiPartParser, 'parse', observed_parse)
    with TestClient(module.create_app(start_loading=False)) as client:
        response = client.post('/photo', data={'category': 'tops'}, files={
            'person': ('person.png', b'x' * (1024 * 1024 + 1), 'image/png'),
            'garment': ('garment.png', b'x', 'image/png'),
        })
    assert response.status_code == 401
    assert observed == [(1024 * 1024 + 1, True)]


def test_unknown_local_job_has_no_terminal_or_account_deletion_path(world):
    from app.providers import ProviderError

    owner = world.user['id']
    person = world.state.media.save_image(image_bytes(), 'person_image', owner)
    garment = world.state.media.save_image(image_bytes(), 'garment_image', owner)
    job = world.state.jobs.submit(JobRequest(
        provider_id='review-local', mode='photo_tryon', category='tops',
        person_media_id=person['id'], garment_media_id=garment['id'],
        idempotency_key='review-unknown-request',
        consent={'subject_authorized': True, 'cloud_processing': False},
    ), owner)
    worker = Worker(world.settings, world.state.database, world.state.media, world.state.providers)
    claimed = worker.claim()
    assert worker.begin_attempt(claimed['id'])
    worker.fail(claimed, ProviderError('local_connection', 'connection interrupted', uncertain=True))
    assert world.state.jobs.cancel(job['id'], owner)['status'] == 'submission_unknown'
    with pytest.raises(HTTPException) as resume:
        world.state.jobs.resume_status(job['id'], owner)
    assert resume.value.detail['code'] == 'cannot_resume'
    with pytest.raises(HTTPException) as remove:
        world.state.jobs.delete(job['id'], owner)
    assert remove.value.detail['code'] == 'job_active'
    response = world.client.post('/api/me/delete', json={'password': PASSWORD}, headers=world.headers)
    assert response.status_code == 409
    assert response.json()['detail']['code'] == 'jobs_active'
