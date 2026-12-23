import shutil
from dataclasses import replace

from fastapi.testclient import TestClient

from app.accounts import Accounts
from app.config import Settings
from app.database import Database
from app.main import create_app
from app.providers import Providers
from app.worker import Worker
from test_recheck_fixes import LocalProvider, PASSWORD, request_body, setup_vault, world


def test_schema7_upgrade_preserves_credentials_photos_and_queued_requests(world):
    owner, _ = setup_vault(world)
    body = request_body(world)
    job = world.state.jobs.submit(body, owner)
    token = world.headers['Authorization'].split(' ', 1)[1]
    with world.state.database.transaction() as connection:
        connection.execute('ALTER TABLE users DROP COLUMN auth_version')
        connection.execute('DROP TABLE media_reservations')
        connection.execute('PRAGMA user_version=7')
    upgraded = Database(world.state.database.path)
    assert upgraded.one('PRAGMA user_version')[0] == 10
    assert Accounts(upgraded).authenticate(world.user['username'], PASSWORD) is not None
    assert Accounts(upgraded).user_for_token(token) is not None
    assert world.state.vault.get_blob(owner, 'test-photo')[0] == b'x' * 200
    worker = Worker(world.settings, upgraded, world.state.media, world.state.providers)
    assert worker.run_once()
    assert world.state.jobs.submit(body, owner)['id'] == job['id']
    assert world.state.jobs.get(job['id'], owner)['status'] == 'succeeded'
    assert upgraded.one('SELECT COUNT(*) FROM media_reservations')[0] == 0
    assert upgraded.one('PRAGMA integrity_check')[0] == 'ok'


def test_cold_backup_restore_preserves_reservations_and_encrypted_objects(world, tmp_path):
    owner, _ = setup_vault(world)
    body = request_body(world)
    job = world.state.jobs.submit(body, owner)
    expected_usage = world.state.media.usage(owner)
    with world.state.database.connect() as connection:
        connection.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    restored_dir = tmp_path / 'restored-data'
    shutil.copytree(world.settings.data_dir, restored_dir, ignore=shutil.ignore_patterns('restored-data'))
    settings = replace(world.settings, data_dir=restored_dir)
    providers = Providers(settings, extra=(LocalProvider(settings),))
    with TestClient(create_app(settings, providers)) as client:
        state = client.app.state
        assert state.database.one('PRAGMA integrity_check')[0] == 'ok'
        assert state.database.one('PRAGMA user_version')[0] == 10
        assert state.media.usage(owner) == expected_usage
        assert state.vault.get_blob(owner, 'test-photo')[0] == b'x' * 200
        assert state.vault.get_state(owner)['ciphertext'] == b'encrypted-state'
        assert state.accounts.authenticate(world.user['username'], PASSWORD) is not None
        assert state.jobs.submit(body, owner)['id'] == job['id']
        assert Worker(settings, state.database, state.media, providers).run_once()
        assert state.jobs.get(job['id'], owner)['status'] == 'succeeded'
        assert state.media.usage(owner)['reserved_bytes'] == 0
    assert world.state.jobs.get(job['id'], owner)['status'] == 'queued'
    assert world.state.media.usage(owner) == expected_usage
