import json
import sqlite3
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier, Event
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'services' / 'api'))

from app import accounts, appsettings
from app.config import Settings
from app.main import create_app

PASSWORD = 'isolated original password'
RECOVERED_PASSWORD = 'isolated recovered password'
STALE_PASSWORD = 'isolated stale request password'
ENVELOPE = {'v': 1, 'kdf': 'pbkdf2-sha256', 'iterations': 100000, 'salt': 'ab' * 16, 'nonce': 'cd' * 12, 'wrapped': 'ef' * 48}


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setattr(accounts, 'SCRYPT_N', 1024)
    settings = Settings(data_dir=tmp_path, access_token='isolated-followup-never-production')
    with TestClient(create_app(settings)) as client:
        state = client.app.state
        user = state.accounts.create_user('followup-user', PASSWORD)
        token, _ = state.accounts.create_session(user)
        yield SimpleNamespace(client=client, state=state, user=user, token=token, headers={'Authorization': 'Bearer ' + token})


def test_stale_password_change_overwrites_completed_recovery(world, monkeypatch):
    original = world.state.accounts.set_password
    reset_code, _ = world.state.accounts.issue_reset_code(world.user['id'], 'isolated-admin')
    observed = {}

    def interleaved(user_id, password, keep_token=None):
        assert world.state.accounts.redeem_reset_code(world.user['username'], reset_code, RECOVERED_PASSWORD) == user_id
        assert world.state.accounts.user_for_token(world.token) is None
        recovered = world.state.accounts.authenticate(world.user['username'], RECOVERED_PASSWORD)
        observed['recovered_session'], _ = world.state.accounts.create_session(recovered)
        original(user_id, password, keep_token)

    monkeypatch.setattr(world.state.accounts, 'set_password', interleaved)
    response = world.client.post('/api/me/password', headers=world.headers, json={'current_password': PASSWORD, 'new_password': STALE_PASSWORD})
    result = {
        'finding': 'F01',
        'stale_request_status': response.status_code,
        'stale_password_accepted': world.state.accounts.authenticate(world.user['username'], STALE_PASSWORD) is not None,
        'recovered_password_accepted': world.state.accounts.authenticate(world.user['username'], RECOVERED_PASSWORD) is not None,
        'recovered_session_valid': world.state.accounts.user_for_token(observed['recovered_session']) is not None,
    }
    print(json.dumps(result))
    assert result == {'finding': 'F01', 'stale_request_status': 204, 'stale_password_accepted': True, 'recovered_password_accepted': False, 'recovered_session_valid': False}


def test_two_admins_can_concurrently_disable_every_admin(world, monkeypatch):
    first = world.state.accounts.create_user('first-admin', PASSWORD, 'admin')
    second = world.state.accounts.create_user('second-admin', PASSWORD, 'admin')
    first_token, _ = world.state.accounts.create_session(first)
    second_token, _ = world.state.accounts.create_session(second)
    ready = Barrier(2, timeout=5)
    original = world.state.accounts.set_status

    def interleaved(user_id, status):
        ready.wait()
        original(user_id, status)

    monkeypatch.setattr(world.state.accounts, 'set_status', interleaved)
    with ThreadPoolExecutor(max_workers=2) as executor:
        first_request = executor.submit(world.client.patch, '/api/admin/users/' + second['id'], headers={'Authorization': 'Bearer ' + first_token}, json={'status': 'disabled'})
        second_request = executor.submit(world.client.patch, '/api/admin/users/' + first['id'], headers={'Authorization': 'Bearer ' + second_token}, json={'status': 'disabled'})
        statuses = [first_request.result(timeout=10).status_code, second_request.result(timeout=10).status_code]
    remaining = world.state.database.one("SELECT COUNT(*) AS count FROM users WHERE role='admin' AND status='active'")['count']
    print(json.dumps({'finding': 'F02', 'statuses': statuses, 'active_admins': remaining}))
    assert statuses == [200, 200]
    assert remaining == 0


def test_blob_existence_probe_holds_global_sqlite_writer_lock(world, monkeypatch):
    state = world.state
    owner = world.user['id']
    appsettings.update(state.database, {'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1})
    state.vault.put_key(owner, ENVELOPE, 0)
    state.vault.put_blob(owner, 'existing-photo', b'ciphertext', 1024)
    entered, release = Event(), Event()
    store = state.vault.stores['local']
    original = store.exists

    def delayed_exists(key):
        entered.set()
        assert release.wait(timeout=5)
        return original(key)

    monkeypatch.setattr(store, 'exists', delayed_exists)
    with ThreadPoolExecutor(max_workers=1) as executor:
        request = executor.submit(state.vault.put_blob, owner, 'existing-photo', b'ciphertext', 1024)
        try:
            assert entered.wait(timeout=5)
            connection = state.database.connect()
            try:
                connection.execute('PRAGMA busy_timeout=25')
                with pytest.raises(sqlite3.OperationalError, match='locked'):
                    connection.execute('BEGIN IMMEDIATE')
                assert connection.execute('SELECT COUNT(*) FROM users').fetchone()[0] == 1
            finally:
                connection.close()
        finally:
            release.set()
        with pytest.raises(HTTPException) as rejected:
            request.result(timeout=5)
        assert rejected.value.detail['code'] == 'blob_exists'
    print(json.dumps({'finding': 'F04', 'unrelated_writer_blocked_during_existence_probe': True, 'reads_available': True, 'busy_timeout_ms_for_probe': 25, 'real_s3_used': False}))
