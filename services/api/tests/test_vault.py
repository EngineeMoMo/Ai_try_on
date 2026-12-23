from __future__ import annotations

import hashlib
import json
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import HTTPException

from helpers import HEAD, PASSWORD, bearer

MB = 1024 * 1024
ENVELOPE = {'v': 1, 'kdf': 'pbkdf2-sha256', 'iterations': 250000, 'salt': 'ab' * 16, 'nonce': 'cd' * 12, 'wrapped': 'ef' * 48}


def subscribe(world, name: str, quota_mb: int = 10, admin=None) -> dict:
    """A user with an active plan on a server whose storage is switched on."""
    admin = admin or world.token('boss') if world.state.accounts.by_username('boss') else world.admin()
    world.client.put('/api/admin/settings', json={'storage_enabled': True}, headers=admin)
    plan = world.plan(admin, f'plan{quota_mb}', quota_mb, 30)
    uid = world.add(name)['id']
    world.client.post(f'/api/admin/users/{uid}/grant', json={'plan_id': plan['id']}, headers=admin)
    return world.token(name)


def put_blob(world, headers, blob_id, data=b'ciphertext-bytes', **kw):
    return world.client.put(f'/api/vault/blobs/{blob_id}', content=data, headers={**headers, 'Content-Type': 'application/octet-stream'}, **kw)


def put_state(world, headers, data=b'state', expected=0, device='dev-1'):
    return world.client.put('/api/vault/state', content=data, headers={**headers, 'X-Vault-Expected-Version': str(expected), 'X-Vault-Device': device})


# --- access rules -------------------------------------------------------------------------------------------------------
VAULT_GETS = ['/api/vault/status', '/api/vault/key', '/api/vault/blobs', '/api/vault/state']


def test_vault_needs_a_signed_in_account(world):
    for path in VAULT_GETS:
        assert world.client.get(path).status_code == 401, path
        assert world.client.get(path, headers=HEAD).status_code == 403, path  # The household token has no vault.
    assert world.client.put('/api/vault/blobs/x1', content=b'x', headers=HEAD).status_code == 403
    assert world.client.delete('/api/vault', headers=HEAD).status_code == 403


def test_nothing_is_readable_or_writable_while_storage_is_switched_off(world):
    admin = world.admin()
    world.add('early1')
    user = world.token('early1')
    for path in ('/api/vault/key', '/api/vault/blobs', '/api/vault/state'):
        assert world.client.get(path, headers=user).json()['detail']['code'] == 'storage_disabled'
    assert put_blob(world, user, 'b1').status_code == 403
    assert world.client.get('/api/vault/status', headers=user).json()['entitlement']['state'] == 'disabled'
    assert world.client.delete('/api/vault', headers=user).status_code == 200  # Removal is always allowed.


def test_a_user_without_a_plan_can_read_but_not_write(world):
    admin = world.admin()
    world.client.put('/api/admin/settings', json={'storage_enabled': True}, headers=admin)
    world.add('nopay1')
    user = world.token('nopay1')
    assert world.client.get('/api/vault/blobs', headers=user).json() == {'blobs': []}
    refused = put_blob(world, user, 'b1')
    assert refused.status_code == 403 and refused.json()['detail']['code'] == 'plan_required'
    assert put_state(world, user).status_code == 403


# --- blobs -------------------------------------------------------------------------------------------------------------
def test_blob_roundtrip_listing_and_deletion(world):
    user = subscribe(world, 'ann01')
    data = bytes(range(256)) * 40
    created = put_blob(world, user, 'media-1', data)
    assert created.status_code == 201
    assert {key: created.json()[key] for key in ('id', 'size', 'sha256')} == {'id': 'media-1', 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
    listed = world.client.get('/api/vault/blobs', headers=user).json()['blobs']
    assert listed == [created.json()]
    fetched = world.client.get('/api/vault/blobs/media-1', headers=user)
    assert fetched.content == data and fetched.headers['x-vault-sha256'] == created.json()['sha256'] and fetched.headers['cache-control'] == 'no-store'
    assert world.client.delete('/api/vault/blobs/media-1', headers=user).status_code == 204
    assert world.client.get('/api/vault/blobs/media-1', headers=user).status_code == 404
    assert world.client.delete('/api/vault/blobs/media-1', headers=user).status_code == 404


def test_blobs_are_immutable(world):
    user = subscribe(world, 'bob01')
    assert put_blob(world, user, 'same', b'first').status_code == 201
    again = put_blob(world, user, 'same', b'second')
    assert again.status_code == 409 and again.json()['detail']['code'] == 'blob_exists'
    assert world.client.get('/api/vault/blobs/same', headers=user).content == b'first'


@pytest.mark.parametrize('blob_id', ['has space', 'semi;colon', 'x' * 81, 'dot.dot'])
def test_bad_blob_ids_are_rejected(world, blob_id):
    user = subscribe(world, 'cat01')
    assert put_blob(world, user, blob_id).status_code == 422
    assert world.client.get(f'/api/vault/blobs/{blob_id}', headers=user).status_code == 422


def test_empty_blob_is_rejected(world):
    assert put_blob(world, subscribe(world, 'dan01'), 'empty', b'').status_code == 422


def test_what_is_stored_is_exactly_the_ciphertext_and_nothing_is_named_after_the_user(world, tmp_path):
    user = subscribe(world, 'eve01')
    secret = b'\x00\x01 pretend this is AES-GCM output \xff' * 10
    put_blob(world, user, 'media-secret', secret)
    files = [p for p in (tmp_path / 'vault').rglob('*') if p.is_file()]
    assert len(files) == 1 and files[0].read_bytes() == secret
    uid = world.state.accounts.by_username('eve01')['id']
    assert uid not in str(files[0].relative_to(tmp_path)) and 'media-secret' not in str(files[0])  # Opaque name: a hash of the key.
    assert not list((tmp_path / 'vault').rglob('*.tmp'))


def test_users_cannot_see_or_touch_each_others_blobs(world):
    a, b = subscribe(world, 'fay01'), subscribe(world, 'gus01')
    put_blob(world, a, 'private', b'A-data')
    assert world.client.get('/api/vault/blobs/private', headers=b).status_code == 404
    assert world.client.delete('/api/vault/blobs/private', headers=b).status_code == 404
    assert world.client.get('/api/vault/blobs', headers=b).json() == {'blobs': []}
    assert put_blob(world, b, 'private', b'B-data').status_code == 201  # The same id in another account is a separate object.
    assert world.client.get('/api/vault/blobs/private', headers=a).content == b'A-data'
    assert world.client.get('/api/vault/blobs/private', headers=b).content == b'B-data'


def test_admins_have_no_back_door_to_other_peoples_data(world):
    user = subscribe(world, 'hal01')
    put_blob(world, user, 'mine', b'x')
    admin = world.token('boss')
    assert world.client.get('/api/vault/blobs/mine', headers=admin).status_code == 404  # Admin's own vault, not hal01's.
    assert world.client.get('/api/vault/blobs', headers=admin).json() == {'blobs': []}


def test_oversized_blobs_are_refused_while_streaming(world):
    admin = world.admin()
    user = subscribe(world, 'ian01', 50, admin)
    world.client.put('/api/admin/settings', json={'max_blob_mb': 1}, headers=admin)
    assert put_blob(world, user, 'ok', b'x' * (MB - 10)).status_code == 201
    assert put_blob(world, user, 'big', b'x' * (MB + 10)).status_code == 413
    def chunks():
        for _ in range(5):
            yield b'y' * (MB // 2)
    assert world.client.put('/api/vault/blobs/streamed', content=chunks(), headers=user).status_code == 413  # No Content-Length to trust.
    assert world.client.get('/api/vault/blobs', headers=user).json()['blobs'][0]['id'] == 'ok'


def test_the_body_is_not_read_for_an_unauthenticated_upload(world):
    assert world.client.put('/api/vault/blobs/zzz', content=b'x' * 1000).status_code == 401


# --- quota ---------------------------------------------------------------------------------------------------------------
def test_quota_blocks_the_blob_that_would_exceed_it_and_deleting_frees_space(world):
    user = subscribe(world, 'jan01', 1)
    assert put_blob(world, user, 'a', b'x' * (600 * 1024)).status_code == 201
    over = put_blob(world, user, 'b', b'x' * (600 * 1024))
    assert over.status_code == 507 and over.json()['detail']['code'] == 'storage_quota_exceeded'
    assert world.client.get('/api/vault/status', headers=user).json()['entitlement']['used_bytes'] == 600 * 1024
    assert world.client.delete('/api/vault/blobs/a', headers=user).status_code == 204
    assert put_blob(world, user, 'b', b'x' * (600 * 1024)).status_code == 201


def test_a_refused_upload_leaves_no_row_and_no_file(world, tmp_path):
    user = subscribe(world, 'kim01', 1)
    put_blob(world, user, 'big', b'x' * (2 * MB))
    assert world.state.database.one('SELECT COUNT(*) AS n FROM vault_blobs')['n'] == 0
    assert not [p for p in (tmp_path / 'vault').rglob('*') if p.is_file()]


def test_concurrent_uploads_never_exceed_the_quota(world):
    user_row = None
    subscribe(world, 'lee01', 1)
    user_row = world.state.accounts.by_username('lee01')

    def upload(index):
        try:
            world.state.vault.put_blob(user_row['id'], f'blob{index}', b'x' * (300 * 1024), 5 * MB)
            return True
        except HTTPException:
            return False
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(upload, range(8)))
    assert sum(results) == 3  # 1 MB holds three 300 KB objects.
    assert world.state.vault.used_bytes(user_row['id']) == 3 * 300 * 1024


def test_a_failed_write_releases_the_reservation(world, monkeypatch):
    user = subscribe(world, 'max01', 1)
    uid = world.state.accounts.by_username('max01')['id']
    monkeypatch.setattr(world.state.vault.stores['local'], 'put', lambda key, data: (_ for _ in ()).throw(OSError('disk full')))
    with pytest.raises(OSError):
        world.state.vault.put_blob(uid, 'doomed', b'x' * 1000, MB)
    assert world.state.vault.used_bytes(uid) == 0
    monkeypatch.undo()
    assert put_blob(world, user, 'doomed', b'x' * 1000).status_code == 201  # The id is free again.


# --- plan expiry ---------------------------------------------------------------------------------------------------------
def test_after_the_plan_expires_data_stays_readable_and_deletable_but_not_writable(world, warp):
    user = subscribe(world, 'nia01', 5)
    put_blob(world, user, 'keep', b'precious')
    put_state(world, user, b'doc')
    warp(days=35)
    user = world.token('nia01')
    assert world.client.get('/api/vault/blobs/keep', headers=user).content == b'precious'
    assert world.client.get('/api/vault/state', headers=user).content == b'doc'
    refused = put_blob(world, user, 'new', b'x')
    assert refused.status_code == 403 and refused.json()['detail']['code'] == 'plan_expired'
    assert put_state(world, user, b'doc2', expected=1).status_code == 403
    protected = world.client.delete('/api/vault/blobs/keep', headers=user)
    assert protected.status_code == 409 and protected.json()['detail']['code'] == 'references_unknown'
    warp(days=90)  # Well past the grace period: still nothing is deleted behind the user's back.
    user = world.token('nia01')
    assert world.client.get('/api/vault/state', headers=user).content == b'doc'
    world.state.retention.sweep()
    assert world.client.get('/api/vault/state', headers=user).content == b'doc'


# --- wardrobe document ---------------------------------------------------------------------------------------------------
def test_state_versions_use_compare_and_set(world):
    user = subscribe(world, 'oli01')
    assert world.client.get('/api/vault/state', headers=user).status_code == 404
    assert put_state(world, user, b'v1', 0).json() == {'version': 1}
    stale = put_state(world, user, b'other-device', 0, 'dev-2')
    assert stale.status_code == 409 and stale.json()['detail'] == {'code': 'version_conflict', 'message': '云端的衣橱数据已被另一台设备更新。', 'current_version': 1}
    assert put_state(world, user, b'v2', 1).json() == {'version': 2}
    got = world.client.get('/api/vault/state', headers=user)
    assert got.content == b'v2' and got.headers['x-vault-version'] == '2' and got.headers['x-vault-device'] == 'dev-1'
    assert world.client.get('/api/vault/status', headers=user).json()['state_version'] == 2


def test_state_header_validation_and_size_cap(world):
    user = subscribe(world, 'pam01')
    no_version = world.client.put('/api/vault/state', content=b'x', headers={**user, 'X-Vault-Device': 'd1'})
    assert no_version.status_code == 422
    assert put_state(world, user, b'x', -1).status_code == 422
    assert put_state(world, user, b'x', 0, 'bad device!').status_code == 422
    assert put_state(world, user, b'', 0).status_code == 422
    assert put_state(world, user, b'x' * (17 * MB), 0).status_code == 413


def test_state_counts_toward_the_quota_and_is_isolated(world):
    a, b = subscribe(world, 'quin1', 1), subscribe(world, 'ron01', 1)
    put_state(world, a, b'x' * (700 * 1024))
    assert world.client.get('/api/vault/status', headers=a).json()['entitlement']['used_bytes'] == 700 * 1024
    assert put_blob(world, a, 'blob', b'x' * (400 * 1024)).status_code == 507
    assert world.client.get('/api/vault/state', headers=b).status_code == 404
    assert put_state(world, b, b'b-doc', 0).status_code == 200


# --- wrapped key ---------------------------------------------------------------------------------------------------------
def test_key_envelope_create_read_and_compare_and_set(world):
    user = subscribe(world, 'sue01')
    assert world.client.get('/api/vault/key', headers=user).status_code == 404
    assert world.client.put('/api/vault/key', json={'envelope': ENVELOPE, 'expected_version': 0}, headers=user).json() == {'version': 1}
    assert world.client.get('/api/vault/key', headers=user).json() == {'envelope': ENVELOPE, 'version': 1, 'epoch': 0}
    assert world.client.put('/api/vault/key', json={'envelope': ENVELOPE, 'expected_version': 0}, headers=user).status_code == 409  # Another device got there first.
    assert world.client.put('/api/vault/key', json={'envelope': {**ENVELOPE, 'wrapped': '12' * 48}, 'expected_version': 1}, headers=user).json() == {'version': 2}


@pytest.mark.parametrize('patch', [{'iterations': 1000}, {'kdf': 'md5'}, {'v': 2}, {'salt': 'zz' * 16}, {'nonce': 'ab'}, {'extra': 'field'}, {'iterations': '250000'}, {'wrapped': ''}])
def test_weak_or_malformed_envelopes_are_refused(world, patch):
    user = subscribe(world, 'tom01')
    assert world.client.put('/api/vault/key', json={'envelope': {**ENVELOPE, **patch}, 'expected_version': 0}, headers=user).status_code == 422


def test_keys_are_per_user(world):
    a, b = subscribe(world, 'uma01'), subscribe(world, 'vic01')
    world.client.put('/api/vault/key', json={'envelope': ENVELOPE, 'expected_version': 0}, headers=a)
    assert world.client.get('/api/vault/key', headers=b).status_code == 404


# --- removal -------------------------------------------------------------------------------------------------------------
def test_purge_removes_everything_and_the_files(world, tmp_path):
    user = subscribe(world, 'wes01')
    put_blob(world, user, 'one', b'1'); put_blob(world, user, 'two', b'2'); put_state(world, user, b'doc')
    world.client.put('/api/vault/key', json={'envelope': ENVELOPE, 'expected_version': 0}, headers=user)
    assert world.client.delete('/api/vault', headers=user).json() == {'blobs': 2, 'state': 1, 'key': 1, 'epoch': 1, 'pending_deletions': 0}
    assert world.client.get('/api/vault/status', headers=user).json()['entitlement']['used_bytes'] == 0
    assert not [p for p in (tmp_path / 'vault').rglob('*') if p.is_file()]
    assert world.client.get('/api/vault/key', headers=user).status_code == 404


def test_purge_does_not_touch_other_users(world):
    a, b = subscribe(world, 'xan01'), subscribe(world, 'yan01')
    put_blob(world, a, 'a1', b'a'); put_blob(world, b, 'b1', b'b')
    world.client.delete('/api/vault', headers=a)
    assert world.client.get('/api/vault/blobs/b1', headers=b).content == b'b'


def test_admin_can_purge_a_users_vault_and_it_is_audited(world, tmp_path):
    user = subscribe(world, 'zoe01')
    put_blob(world, user, 'z', b'z')
    admin = world.token('boss')
    uid = world.state.accounts.by_username('zoe01')['id']
    assert world.client.delete(f'/api/admin/users/{uid}/vault', headers=admin).json()['blobs'] == 1
    assert world.client.get('/api/vault/blobs', headers=user).json() == {'blobs': []}
    assert 'user.vault_purge' in (tmp_path / 'audit' / 'audit.jsonl').read_text(encoding='utf-8')
    users = world.client.get('/api/admin/users', headers=admin).json()['users']
    assert next(u for u in users if u['username'] == 'zoe01')['entitlement']['used_bytes'] == 0
    assert world.client.get('/api/admin/overview', headers=admin).json()['storage_used_bytes'] == 0


def test_overview_and_user_list_show_real_usage(world):
    user = subscribe(world, 'abe01')
    put_blob(world, user, 'u1', b'x' * 5000)
    admin = world.token('boss')
    assert world.client.get('/api/admin/overview', headers=admin).json()['storage_used_bytes'] == 5000
    users = world.client.get('/api/admin/users', headers=admin).json()['users']
    assert next(u for u in users if u['username'] == 'abe01')['entitlement']['used_bytes'] == 5000


# --- clean-up ------------------------------------------------------------------------------------------------------------
def test_retention_never_expires_finished_vault_data(world, warp):
    user = subscribe(world, 'cal01', 5)
    put_blob(world, user, 'old', b'old-photo'); put_state(world, user, b'doc')
    warp(days=800)
    report = world.state.retention.sweep()
    user = world.token('cal01')
    assert report['vault_pending_released'] == 0
    assert world.client.get('/api/vault/blobs/old', headers=user).content == b'old-photo'


def test_unfinished_uploads_are_released_after_an_hour(world, warp):
    user = subscribe(world, 'deb01', 5)
    uid = world.state.accounts.by_username('deb01')['id']
    from app import clock
    from app.blobstore import object_key
    key = object_key(uid, 'half')
    world.state.vault.stores['local'].put(key, b'partial')
    with world.state.database.transaction() as conn:  # What a crash between "reserve" and "mark ready" leaves behind.
        conn.execute("INSERT INTO vault_blobs VALUES (?,?,?,?,?,?,?,?)", (uid, 'half', 'local', key, 7, 'x', 'pending', clock.now_iso()))
    assert world.client.get('/api/vault/blobs', headers=user).json() == {'blobs': []}  # Never listed or served.
    assert world.client.get('/api/vault/blobs/half', headers=user).status_code == 404
    assert world.state.retention.sweep()['vault_pending_released'] == 0  # Too fresh: its upload may still be running.
    warp(hours=2)
    assert world.state.retention.sweep()['vault_pending_released'] == 1
    assert not world.state.vault.stores['local'].exists(key) and world.state.vault.used_bytes(uid) == 0


def test_a_missing_object_is_reported_not_crashed(world, tmp_path):
    user = subscribe(world, 'eli01')
    put_blob(world, user, 'gone', b'x')
    for path in (tmp_path / 'vault').rglob('*'):
        if path.is_file():
            path.unlink()
    response = world.client.get('/api/vault/blobs/gone', headers=user)
    assert response.status_code == 404 and response.json()['detail']['code'] == 'blob_missing'


# --- limits and logs -----------------------------------------------------------------------------------------------------
def test_signed_in_people_are_rate_limited_individually_not_by_address(tmp_path):
    from dataclasses import replace
    from fastapi.testclient import TestClient
    from app.config import Settings
    from app.main import create_app
    from helpers import HOUSEHOLD, World
    app = create_app(replace(Settings(data_dir=tmp_path, access_token=HOUSEHOLD), rate_limit_per_minute=5))
    with TestClient(app) as client:
        w = World(client, app)
        w.add('fra01'); w.add('gil01')
        fra, gil = w.token('fra01'), w.token('gil01')
        assert [client.get('/api/me', headers=fra).status_code for _ in range(6)] == [200] * 5 + [429]
        assert client.get('/api/me', headers=gil).status_code == 200  # Same address, different person: own budget.


def test_audit_log_never_contains_blob_contents(world, tmp_path):
    user = subscribe(world, 'hug01')
    put_blob(world, user, 'visible-id', b'TOP-SECRET-CIPHERTEXT')
    log = (tmp_path / 'audit' / 'audit.jsonl').read_text(encoding='utf-8')
    assert 'TOP-SECRET' not in log and PASSWORD not in log


# --- account deletion ----------------------------------------------------------------------------------------------------
def test_deleting_an_account_removes_everything_it_stored_but_keeps_payment_records(world, tmp_path):
    admin = world.admin()
    user = subscribe(world, 'ivy01', 5, admin)
    put_blob(world, user, 'p1', b'photo'); put_state(world, user, b'doc')
    uid = world.state.accounts.by_username('ivy01')['id']
    world.client.post('/api/me/orders', json={'plan_id': world.client.get('/api/public/config').json()['plans'][0]['id']}, headers=user)
    assert world.client.post('/api/me/delete', json={'password': 'not my password'}, headers=user).status_code == 403
    assert world.client.post('/api/me/delete', json={'password': PASSWORD}, headers=user).status_code == 204
    assert world.client.get('/api/me', headers=user).status_code == 401              # Signed out everywhere.
    assert world.login('ivy01').status_code == 401                                   # The name no longer signs in.
    assert world.state.accounts.by_username('ivy01') is None                         # ...and is free to be taken again.
    assert world.state.vault.used_bytes(uid) == 0 and not [p for p in (tmp_path / 'vault').rglob('*') if p.is_file()]
    row = world.state.database.one('SELECT * FROM users WHERE id=?', (uid,))
    assert row['deleted_at'] and row['status'] == 'disabled' and row['password_hash'] == '!'
    orders = world.client.get('/api/admin/orders', headers=admin).json()['orders']
    assert orders and all(o['status'] != 'pending' for o in orders if o['user_id'] == uid)  # History kept, nothing left pending.
    world.add('ivy01')  # Re-registering the same name works and starts empty.
    assert world.client.get('/api/vault/blobs', headers=world.token('ivy01')).json() == {'blobs': []}


def test_the_last_administrator_cannot_delete_their_account(world):
    admin = world.admin('solo2')
    assert world.client.post('/api/me/delete', json={'password': PASSWORD}, headers=admin).status_code == 409
    world.add('second2', 'admin')
    assert world.client.post('/api/me/delete', json={'password': PASSWORD}, headers=admin).status_code == 204


def test_account_deletion_waits_for_active_try_on_jobs(world):
    from app import clock
    user = subscribe(world, 'jon01')
    uid = world.state.accounts.by_username('jon01')['id']
    with world.state.database.transaction() as conn:
        conn.execute("INSERT INTO jobs(id,owner,provider_id,mode,status,input_json,fingerprint,idempotency_key,consent_json,created_at,updated_at,reserved_cost) VALUES ('j1',?,'local-catvton','photo_tryon','running','{}','f','k-000001','{}',?,?,0)", (uid, clock.now_iso(), clock.now_iso()))
    refused = world.client.post('/api/me/delete', json={'password': PASSWORD}, headers=user)
    assert refused.status_code == 409 and refused.json()['detail']['code'] == 'jobs_active'


def test_vault_traffic_has_its_own_higher_limit_per_person(tmp_path):
    from dataclasses import replace
    from fastapi.testclient import TestClient
    from app.config import Settings
    from app.main import create_app
    from helpers import HOUSEHOLD, World
    app = create_app(replace(Settings(data_dir=tmp_path, access_token=HOUSEHOLD), rate_limit_per_minute=5, vault_limit_per_minute=60))
    with TestClient(app) as client:
        w = World(client, app)
        admin = w.admin()
        client.put('/api/admin/settings', json={'storage_enabled': True}, headers=admin)
        w.add('busy01')
        user = w.token('busy01')
        assert [client.get('/api/vault/blobs', headers=user).status_code for _ in range(30)] == [200] * 30  # A big sync is not throttled at 5/min.
        assert [client.get('/api/me', headers=user).status_code for _ in range(5)][-1] in (200, 429)
        assert 429 in [client.get('/api/me', headers=user).status_code for _ in range(8)]  # Everything else still is.
