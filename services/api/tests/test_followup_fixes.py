from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event, Lock

import pytest
from fastapi import HTTPException

from app import accounts, appsettings
from app.s3 import S3BlobStore
from helpers import PASSWORD
from test_vault import ENVELOPE


@pytest.mark.parametrize('interruption', ['reset-code', 'password-change'])
def test_stale_password_change_preserves_completed_recovery(world, monkeypatch, interruption):
    user = world.add('recover-user')
    headers = world.token(user['username'])
    original = world.state.accounts.set_password
    recovery = {}

    def interleaved(user_id, password, keep_token=None, **options):
        if interruption == 'reset-code':
            code, _ = world.state.accounts.issue_reset_code(user_id, 'test-admin')
            assert world.state.accounts.redeem_reset_code(user['username'], code, 'recovered account password') == user_id
            verified = world.state.accounts.authenticate(user['username'], 'recovered account password')
            recovery['token'], _ = world.state.accounts.create_session(verified)
        else:
            original(user_id, 'recovered account password', keep_token, **options)
            recovery['token'] = keep_token
        original(user_id, password, keep_token, **options)

    monkeypatch.setattr(world.state.accounts, 'set_password', interleaved)
    response = world.client.post('/api/me/password', headers=headers, json={'current_password': PASSWORD, 'new_password': 'stale request password'})
    assert response.status_code == 401
    assert response.json()['detail']['code'] == 'authentication_changed'
    assert world.state.accounts.authenticate(user['username'], 'recovered account password') is not None
    assert world.state.accounts.authenticate(user['username'], 'stale request password') is None
    assert world.state.accounts.user_for_token(recovery['token']) is not None


def test_revoked_inflight_password_request_cannot_write(world, monkeypatch):
    user = world.add('revoke-user')
    headers = world.token(user['username'])
    original = world.state.accounts.set_password

    def interleaved(user_id, password, keep_token=None, **options):
        world.state.accounts.revoke(keep_token)
        original(user_id, password, keep_token, **options)

    monkeypatch.setattr(world.state.accounts, 'set_password', interleaved)
    response = world.client.post('/api/me/password', headers=headers, json={'current_password': PASSWORD, 'new_password': 'stale request password'})
    assert response.status_code == 401
    assert world.state.accounts.authenticate(user['username'], PASSWORD) is not None


def test_admin_reset_rechecks_target_role_after_hashing(world, monkeypatch):
    headers = world.admin()
    target = world.add('promoted-user')
    original = accounts.hash_password

    def promote_during_hash(password, *args, **kwargs):
        hashed = original(password, *args, **kwargs)
        with world.state.database.transaction() as connection:
            connection.execute("UPDATE users SET role='admin',auth_version=auth_version+1 WHERE id=?", (target['id'],))
        return hashed

    monkeypatch.setattr(accounts, 'hash_password', promote_during_hash)
    response = world.client.post('/api/admin/users/' + target['id'] + '/password', headers=headers, json={'new_password': 'unwanted reset password'})
    assert response.status_code == 409
    assert response.json()['detail']['code'] == 'admin_use_cli'
    assert world.state.accounts.authenticate(target['username'], PASSWORD) is not None


def test_concurrent_admin_disables_preserve_an_active_administrator(world, monkeypatch):
    first, second = world.add('first-admin', 'admin'), world.add('second-admin', 'admin')
    first_headers, second_headers = world.token(first['username']), world.token(second['username'])
    barrier = Barrier(2, timeout=5)
    original = world.state.accounts.set_status

    def interleaved(user_id, status, **options):
        barrier.wait()
        original(user_id, status, **options)

    monkeypatch.setattr(world.state.accounts, 'set_status', interleaved)
    with ThreadPoolExecutor(max_workers=2) as executor:
        first_request = executor.submit(world.client.patch, '/api/admin/users/' + second['id'], headers=first_headers, json={'status': 'disabled'})
        second_request = executor.submit(world.client.patch, '/api/admin/users/' + first['id'], headers=second_headers, json={'status': 'disabled'})
        statuses = sorted([first_request.result(timeout=10).status_code, second_request.result(timeout=10).status_code])
    assert statuses == [200, 401]
    assert world.state.database.one("SELECT COUNT(*) AS count FROM users WHERE role='admin' AND status='active'")['count'] == 1


def test_account_service_itself_protects_last_admin(world):
    user = world.add('only-admin', 'admin')
    with pytest.raises(HTTPException) as denied:
        world.state.accounts.set_status(user['id'], 'disabled')
    assert denied.value.detail['code'] == 'last_admin'
    assert world.state.accounts.get(user['id'])['status'] == 'active'


def prepare_vault(world, count=1):
    owner = world.add('vault-user')['id']
    appsettings.update(world.state.database, {'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1})
    vault = world.state.vault
    vault.put_key(owner, ENVELOPE, 0)
    for index in range(count):
        vault.put_blob(owner, f'photo-{index}', b'original ciphertext', 1024)
    return owner, vault, vault.stores['local']


def test_existence_probe_does_not_hold_sqlite_writer_lock(world, monkeypatch):
    owner, vault, store = prepare_vault(world)
    entered, release = Event(), Event()
    original = store.exists

    def delayed_exists(key):
        entered.set()
        assert release.wait(timeout=5)
        return original(key)

    monkeypatch.setattr(store, 'exists', delayed_exists)
    with ThreadPoolExecutor(max_workers=1) as executor:
        request = executor.submit(vault.put_blob, owner, 'photo-0', b'unwanted ciphertext', 1024)
        try:
            assert entered.wait(timeout=5)
            connection = world.state.database.connect()
            try:
                connection.execute('PRAGMA busy_timeout=25')
                connection.execute('BEGIN IMMEDIATE')
                connection.execute('UPDATE users SET last_login_at=last_login_at WHERE id=?', (owner,))
                connection.commit()
            finally:
                connection.close()
        finally:
            release.set()
        with pytest.raises(HTTPException) as denied:
            request.result(timeout=5)
        assert denied.value.detail['code'] == 'blob_exists'


@pytest.mark.parametrize('interruption', ['repair', 'purge'])
def test_repair_rechecks_snapshot_and_epoch_after_storage_probe(world, monkeypatch, interruption):
    owner, vault, store = prepare_vault(world)
    row = world.state.database.one('SELECT * FROM vault_blobs WHERE user_id=?', (owner,))
    store.delete(row['object_key'])
    original = store.exists

    def interleaved(key):
        monkeypatch.setattr(store, 'exists', original)
        if interruption == 'repair':
            vault.put_blob(owner, 'photo-0', b'newer ciphertext', 1024, expected_version=0)
        else:
            vault.purge(owner)
        return False

    monkeypatch.setattr(store, 'exists', interleaved)
    with pytest.raises(HTTPException) as denied:
        vault.put_blob(owner, 'photo-0', b'stale ciphertext', 1024, expected_version=0)
    assert denied.value.detail['code'] == ('blob_changed' if interruption == 'repair' else 'vault_reset')
    if interruption == 'repair':
        assert vault.get_blob(owner, 'photo-0')[0] == b'newer ciphertext'
    else:
        assert vault.list_blobs(owner) == []


def test_pending_blob_is_not_reported_as_ready_duplicate(world):
    owner, vault, _ = prepare_vault(world)
    with world.state.database.transaction() as connection:
        connection.execute("UPDATE vault_blobs SET status='pending' WHERE user_id=?", (owner,))
    with pytest.raises(HTTPException) as pending:
        vault.put_blob(owner, 'photo-0', b'new ciphertext', 1024, expected_version=0)
    assert pending.value.detail['code'] == 'blob_pending'
    assert vault.list_blobs(owner) == []


def test_new_s3_object_rechecks_selected_storage_identity(world, monkeypatch):
    owner, vault, _ = prepare_vault(world, count=0)
    cfg = {'backend': 's3', 's3_endpoint': 'https://storage.example.invalid', 's3_region': 'us-east-1', 's3_bucket': 'original-bucket'}
    appsettings.update(world.state.database, cfg)
    store = S3BlobStore(cfg['s3_endpoint'], cfg['s3_region'], cfg['s3_bucket'], 'isolated', 'isolated')

    def changed_store():
        appsettings.update(world.state.database, {'s3_bucket': 'replacement-bucket'})
        return store

    monkeypatch.setattr(vault, '_backend_for_new', lambda: 's3')
    monkeypatch.setattr(vault.stores, 'build_s3', changed_store)
    try:
        with pytest.raises(HTTPException) as denied:
            vault.put_blob(owner, 'new-photo', b'ciphertext', 1024)
        assert denied.value.detail['code'] == 'storage_changed'
        assert world.state.database.one('SELECT 1 FROM vault_blobs WHERE user_id=?', (owner,)) is None
    finally:
        store.client.close()


def test_blob_inventory_checks_are_parallel_and_bounded(world, monkeypatch):
    owner, vault, store = prepare_vault(world, count=8)
    started, release, guard = Event(), Event(), Lock()
    activity = {'active': 0, 'peak': 0}
    original = store.exists

    def delayed_exists(key):
        with guard:
            activity['active'] += 1
            activity['peak'] = max(activity['peak'], activity['active'])
            if activity['active'] == 4:
                started.set()
        try:
            assert release.wait(timeout=5)
            return original(key)
        finally:
            with guard:
                activity['active'] -= 1

    monkeypatch.setattr(store, 'exists', delayed_exists)
    with ThreadPoolExecutor(max_workers=1) as executor:
        listing = executor.submit(vault.list_blobs, owner)
        try:
            assert started.wait(timeout=5)
        finally:
            release.set()
        assert len(listing.result(timeout=5)) == 8
    assert activity['peak'] == 4
