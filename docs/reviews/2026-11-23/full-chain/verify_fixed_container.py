import json
import os
import shutil
from dataclasses import replace
from io import BytesIO
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

from app import accounts, appsettings
from app.config import Settings
from app.main import create_app
from app.providers import ProviderAdapter, ProviderResult, ProviderSpec, Providers
from app.schemas import JobRequest
from app.worker import Worker

PASSWORD = 'isolated container validation password'
ENVELOPE = {'v': 1, 'kdf': 'pbkdf2-sha256', 'iterations': 100000, 'salt': 'ab' * 16, 'nonce': 'cd' * 12, 'wrapped': 'ef' * 48}
accounts.SCRYPT_N = 1024
output = BytesIO()
Image.new('RGB', (64, 96), 'blue').save(output, 'PNG')
PHOTO = output.getvalue()


class LocalProvider(ProviderAdapter):
    spec = ProviderSpec('container-local', 'Container test', 'local', 'sync', '', '')

    def readiness(self):
        return True, True, ''

    def run(self, person, garment, category):
        return ProviderResult(PHOTO)


def make_app(settings):
    return create_app(settings, Providers(settings, extra=(LocalProvider(settings),)))


def verify_http(client, owner, media_id):
    login = client.post('/api/auth/login', json={'username': 'container-user', 'password': PASSWORD})
    assert login.status_code == 200, login.text
    headers = {'Authorization': 'Bearer ' + login.json()['token']}
    assert client.get('/api/me', headers=headers).json()['user']['id'] == owner
    home = client.get('/')
    assert home.status_code == 200 and home.headers['content-type'].startswith('text/html')
    assert 'content-security-policy' in home.headers
    assert client.get('/api/vault/blobs/test-photo', headers=headers).content == b'isolated encrypted photo'
    assert client.get('/api/vault/state', headers=headers).content == b'isolated encrypted wardrobe'
    media = client.get('/api/media/' + media_id, headers=headers)
    assert media.status_code == 200 and Image.open(BytesIO(media.content)).size == (64, 96)


def main():
    assert os.getuid() == 10001
    settings = Settings(data_dir=Path('/data/source'), access_token='isolated-container-household-token', web_root=Path('/srv/yixu/web'), max_image_bytes=1024)
    with TestClient(make_app(settings)) as client:
        state = client.app.state
        owner = state.accounts.create_user('container-user', PASSWORD)['id']
        appsettings.update(state.database, {'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1})
        state.vault.put_key(owner, ENVELOPE, 0)
        state.vault.put_blob(owner, 'test-photo', b'isolated encrypted photo', 1024)
        state.vault.put_state(owner, b'isolated encrypted wardrobe', 0, 'test-device', ['test-photo'])
        person = state.media.save_image(PHOTO, 'person_image', owner)
        garment = state.media.save_image(PHOTO, 'garment_image', owner)
        body = JobRequest(provider_id='container-local', mode='photo_tryon', category='tops', person_media_id=person['id'], garment_media_id=garment['id'], idempotency_key='container-first-job', consent={'subject_authorized': True, 'cloud_processing': False})
        first_job = state.jobs.submit(body, owner)
        verify_http(client, owner, person['id'])
    with state.database.transaction() as connection:
        connection.execute('ALTER TABLE object_deletions DROP COLUMN reserved_bytes')
        for column in ('reviewed_at', 'reviewed_by', 'review_note', 'reviewed_result'):
            connection.execute(f'ALTER TABLE payment_events DROP COLUMN {column}')
        connection.execute('PRAGMA user_version=8')
    with TestClient(make_app(settings)) as client:
        state = client.app.state
        assert state.database.one('PRAGMA user_version')[0] == 9
        assert 'reserved_bytes' in {row['name'] for row in state.database.all('PRAGMA table_info(object_deletions)')}
        assert 'reviewed_result' in {row['name'] for row in state.database.all('PRAGMA table_info(payment_events)')}
        verify_http(client, owner, person['id'])
        assert Worker(settings, state.database, state.media, state.providers).run_once()
        assert state.jobs.submit(body, owner)['id'] == first_job['id']
        assert state.jobs.get(first_job['id'], owner)['status'] == 'succeeded'
        second_body = body.model_copy(update={'idempotency_key': 'container-second-job'})
        second_job = state.jobs.submit(second_body, owner)
        usage = state.media.usage(owner)
        assert usage['reserved_bytes'] > 0
    connection = state.database.connect()
    try:
        connection.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    finally:
        connection.close()
    restored_settings = replace(settings, data_dir=Path('/data/restored'))
    shutil.copytree(settings.data_dir, restored_settings.data_dir)
    with TestClient(make_app(restored_settings)) as client:
        restored = client.app.state
        verify_http(client, owner, person['id'])
        assert restored.database.one('PRAGMA integrity_check')[0] == 'ok'
        assert restored.media.usage(owner) == usage
        assert restored.jobs.submit(second_body, owner)['id'] == second_job['id']
        assert Worker(restored_settings, restored.database, restored.media, restored.providers).run_once()
        assert restored.jobs.get(second_job['id'], owner)['status'] == 'succeeded'
        assert restored.media.usage(owner)['reserved_bytes'] == 0
    assert state.jobs.get(second_job['id'], owner)['status'] == 'queued'
    assert state.media.usage(owner) == usage
    print(json.dumps({'uid': os.getuid(), 'schema_8_to_9': 'passed', 'schema_9_cold_restore': 'passed', 'login_and_existing_media': 'passed', 'encrypted_vault': 'passed', 'reserved_capacity_preserved': 'passed', 'queued_job_and_idempotency': 'passed', 'restored_copy_independent': True, 'built_h5_and_csp': 'passed', 'integrity_check': 'ok', 'network': 'none', 'provider': 'isolated stub; real GPU covered separately'}))


if __name__ == '__main__':
    main()
