import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from io import BytesIO
from pathlib import Path
from threading import Event
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'services' / 'api'))

from app import accounts, appsettings, clock
from app.config import Settings
from app.database import Database
from app.main import create_app
from app.jobs import Jobs
from app.media import MediaStore
from app.providers import ProviderAdapter, ProviderResult, ProviderSpec, Providers
from app.schemas import JobRequest
from app.worker import Worker


def image_bytes():
    output = BytesIO()
    Image.new('RGB', (64, 64), 'blue').save(output, 'PNG')
    return output.getvalue()


class LocalProvider(ProviderAdapter):
    spec = ProviderSpec('full-chain-local', 'Isolated provider', 'local', 'sync', '', '')

    def readiness(self):
        return True, True, ''

    def run(self, person, garment, category):
        return ProviderResult(image_bytes())


def settings_for(directory):
    return Settings(data_dir=Path(directory), access_token='full-chain-isolated-never-production', max_image_bytes=1024)


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setattr(accounts, 'SCRYPT_N', 1024)
    settings = settings_for(tmp_path)
    providers = Providers(settings, extra=(LocalProvider(settings),))
    with TestClient(create_app(settings, providers)) as client:
        state = client.app.state
        user = state.accounts.create_user('full-chain-user', 'isolated review password')
        token, _ = state.accounts.create_session(user)
        yield SimpleNamespace(client=client, state=state, user=user, settings=settings, headers={'Authorization': 'Bearer ' + token})


def submit(world):
    owner = world.user['id']
    person = world.state.media.save_image(image_bytes(), 'person_image', owner)
    garment = world.state.media.save_image(image_bytes(), 'garment_image', owner)
    body = JobRequest(provider_id='full-chain-local', mode='photo_tryon', category='tops', person_media_id=person['id'], garment_media_id=garment['id'], idempotency_key='full-chain-request', consent={'subject_authorized': True})
    return world.state.jobs.submit(body, owner)


def crash_after_output_commit(directory):
    settings = settings_for(directory)
    database = Database(settings.data_dir / 'wardrobe.db')
    media = MediaStore(settings, database)
    providers = Providers(settings, extra=(LocalProvider(settings),))
    worker = Worker(settings, database, media, providers)
    row = worker.claim()
    assert row is not None and worker.begin_attempt(row['id'])
    original = media.save_image

    def persist_then_exit(*args, **kwargs):
        original(*args, **kwargs)
        os._exit(73)

    media.save_image = persist_then_exit
    worker.finish(row, ProviderResult(image_bytes()))


def test_output_committed_before_crash_becomes_unrecoverable(world):
    job = submit(world)
    child = subprocess.run([sys.executable, str(Path(__file__).resolve()), '--crash-after-output', str(world.settings.data_dir)], capture_output=True, text=True, timeout=15)
    assert child.returncode == 73, child.stderr
    database = world.state.database
    output = database.one("SELECT * FROM media WHERE kind='tryon_result'")
    assert output is not None and world.state.media.file(output).is_file()
    assert not database.one("SELECT 1 FROM job_media WHERE role='output'")
    with database.transaction() as connection:
        connection.execute('UPDATE jobs SET lease_until=0 WHERE id=?', (job['id'],))
    restarted = Worker(world.settings, database, world.state.media, world.state.providers)
    assert restarted.run_once() is False
    public = world.state.jobs.public(world.state.jobs.get(job['id'], world.user['id']))
    before = {'status': public['status'], 'output_media_ids': public['output_media_ids'], 'reserved_bytes': world.state.media.usage(world.user['id'])['reserved_bytes']}
    with database.transaction() as connection:
        connection.execute('UPDATE media SET created_at=? WHERE id=?', (clock.iso(clock.now_dt() - timedelta(days=2)), output['id']))
    world.state.retention.sweep()
    result = {'finding': 'C02', **before, 'output_deleted_by_retention': database.one('SELECT 1 FROM media WHERE id=?', (output['id'],)) is None}
    print(json.dumps(result))
    assert result == {'finding': 'C02', 'status': 'submission_unknown', 'output_media_ids': [], 'reserved_bytes': 0, 'output_deleted_by_retention': True}


def test_local_vault_can_consume_generation_disk_reserve(world, monkeypatch):
    submit(world)
    reserved = world.state.media.usage(world.user['id'])['reserved_bytes']
    simulated_free = world.settings.media_disk_reserve_bytes + reserved + 64
    monkeypatch.setattr('app.media.shutil.disk_usage', lambda path: SimpleNamespace(free=simulated_free))
    with pytest.raises(HTTPException) as refused:
        world.state.media.save_image(image_bytes(), 'person_image', world.user['id'])
    assert refused.value.status_code == 507
    appsettings.update(world.state.database, {'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1})
    response = world.client.put('/api/vault/blobs/reserve-bypass', content=b'x' * 512, headers=world.headers)
    stored = world.state.vault.get_blob(world.user['id'], 'reserve-bypass')[0]
    result = {'finding': 'C03', 'simulated_free_above_reserved': 64, 'media_status': refused.value.status_code, 'vault_status': response.status_code, 'local_vault_bytes': len(stored), 'reserved_result_bytes': reserved}
    print(json.dumps(result))
    assert response.status_code == 201 and stored == b'x' * 512
    assert reserved == 3072


def test_session_touch_blocks_unrelated_health_request(world, monkeypatch):
    database = world.state.database
    with database.transaction() as connection:
        connection.execute('UPDATE sessions SET last_seen_at=?', (clock.iso(clock.now_dt() - timedelta(hours=1)),))
    entered = Event()
    original = world.state.accounts.user_for_token

    def observed(token):
        entered.set()
        return original(token)

    monkeypatch.setattr(world.state.accounts, 'user_for_token', observed)
    with ThreadPoolExecutor(max_workers=2) as executor:
        with database.transaction():
            assert world.client.get('/api/health').status_code == 200
            authenticated = executor.submit(world.client.get, '/api/me', headers=world.headers)
            assert entered.wait(3)
            health_finished = Event()
            start = time.monotonic()
            health = executor.submit(world.client.get, '/api/health')
            health.add_done_callback(lambda future: health_finished.set())
            responsive_during_lock = health_finished.wait(0.4)
        assert authenticated.result(timeout=5).status_code == 200
        assert health.result(timeout=5).status_code == 200
        duration = time.monotonic() - start
    print(json.dumps({'finding': 'C04', 'health_finished_while_writer_held': responsive_during_lock, 'health_delay_seconds': round(duration, 3)}))
    assert responsive_during_lock is False and duration >= 0.4


if __name__ == '__main__' and len(sys.argv) == 3 and sys.argv[1] == '--crash-after-output':
    crash_after_output_commit(sys.argv[2])
elif __name__ == '__main__' and len(sys.argv) == 4 and sys.argv[1] == '--seed-result':
    settings = settings_for(sys.argv[2])
    database = Database(settings.data_dir / 'wardrobe.db')
    media = MediaStore(settings, database)
    providers = Providers(settings, extra=(LocalProvider(settings),))
    user = accounts.Accounts(database).by_username(sys.argv[3])
    state = SimpleNamespace(media=media, jobs=Jobs(settings, database, media, providers))
    job = submit(SimpleNamespace(state=state, user=user))
    assert Worker(settings, database, media, providers).run_once()
    print(json.dumps(state.jobs.public(state.jobs.get(job['id'], user['id']))))
