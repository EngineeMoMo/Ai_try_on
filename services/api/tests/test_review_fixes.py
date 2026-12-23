"""Regression tests for the problems an independent security review found (see docs/storage-design.md, "复查")."""
from __future__ import annotations

import json
import time

import pytest

from app import accounts_api, payments
from app.blobstore import object_key
from app.s3 import validate_endpoint
from app.security import RateLimiter, MAX_TRACKED_CLIENTS

from helpers import HEAD, PASSWORD, World, bearer  # noqa: E402
from test_payments import SECRET_KEY, WEBHOOK_SECRET, shop, signed  # noqa: E402,F401  (the `shop` fixture)
from test_vault import ENVELOPE, put_blob, subscribe  # noqa: E402,F401


# --- webhook signature parsing never raises ------------------------------------------------------------------------------
@pytest.mark.parametrize('stamp', ['²', '٣', '9' * 5000, '1' * 13, '', '-1', '1.5', ' 1'])
def test_odd_timestamps_in_the_signature_are_rejected_not_a_server_error(shop, stamp):
    assert payments.parse_signature(f't={stamp},v1=' + '0' * 64) is None
    if not stamp.isascii():
        return  # a client cannot even send non-ASCII header text; the parser check above is what matters
    response = shop.client.post('/api/payments/stripe/webhook', content=b'{}', headers={'Stripe-Signature': f't={stamp},v1=' + '0' * 64})
    assert response.status_code == 400


# --- bodies are capped for every method, chunked or not -----------------------------------------------------------------
def test_large_bodies_are_refused_before_authentication_for_put_patch_and_post(world):
    big = b'x' * (200 * 1024)
    for method, path in (('PUT', '/api/vault/key'), ('PUT', '/api/admin/settings'), ('PATCH', '/api/admin/users/abc'), ('POST', '/api/auth/login'), ('POST', '/api/me/orders')):
        response = world.client.request(method, path, content=big, headers={'Content-Type': 'application/json'})
        assert response.status_code == 413, (method, path, response.status_code)


def test_a_chunked_body_without_a_length_is_refused(world):
    def body():
        yield b'{"username":"a","password":"b"}'
    response = world.client.post('/api/auth/login', content=body(), headers={'Content-Type': 'application/json'})
    assert response.status_code == 411


def test_normal_small_requests_and_streamed_vault_uploads_still_work(world):
    admin = world.admin()
    assert world.client.put('/api/admin/settings', json={'storage_enabled': True, 'free_quota_mb': 50, 'storage_paid_required': False}, headers=admin).status_code == 200
    world.add('uploader1')
    token = world.token('uploader1')
    assert world.client.put('/api/vault/blobs/big-one', content=b'y' * (300 * 1024), headers=token).status_code == 201  # over 64 KB: the vault has its own cap


# --- locking someone out takes more than a stranger's wrong guesses ---------------------------------------------------------
def test_wrong_guesses_from_one_address_do_not_lock_the_owner_out_from_another(world, monkeypatch):
    world.add('victim1')
    where = {'ip': '203.0.113.9'}
    monkeypatch.setattr(accounts_api, 'client_address', lambda request, trust: where['ip'])
    for _ in range(6):
        world.login('victim1', 'wrong wrong wrong')
    assert world.login('victim1', PASSWORD).status_code == 429  # the stranger's own address is locked for this name
    where['ip'] = '198.51.100.7'
    assert world.login('victim1', PASSWORD).status_code == 200  # the owner, elsewhere, is not


def test_a_guessing_campaign_spread_over_many_addresses_still_stops(world, monkeypatch):
    world.add('target01')
    where = {'ip': ''}
    monkeypatch.setattr(accounts_api, 'client_address', lambda request, trust: where['ip'])
    for i in range(accounts_api.LOGIN_FAILURE_ALL_LIMIT):
        where['ip'] = f'192.0.2.{i % 250 + 1}:{i}'
        world.login('target01', 'wrong wrong wrong')
    where['ip'] = '198.51.100.99'
    assert world.login('target01', PASSWORD).status_code == 429


# --- the limiter's memory limit cannot be used to wipe a lockout ---------------------------------------------------------------
def test_flooding_with_throwaway_keys_does_not_evict_a_real_lockout():
    clock = {'t': 0.0}
    limiter = RateLimiter(clock=lambda: clock['t'])
    for _ in range(5):
        limiter.record_failure('user:victim', 900)
    assert limiter.locked_out('user:victim', 5, 900) > 0
    for i in range(MAX_TRACKED_CLIENTS + 50):
        limiter.record_failure(f'noise:{i}', 900)
    assert limiter.locked_out('user:victim', 5, 900) > 0


# --- invite registration does not reveal which names exist ------------------------------------------------------------------
def test_an_invalid_invite_gives_the_same_answer_for_taken_and_free_names(world):
    admin = world.admin()
    world.client.put('/api/admin/settings', json={'registration': 'invite'}, headers=admin)
    taken = world.client.post('/api/auth/register', json={'username': 'boss', 'password': PASSWORD, 'invite_code': 'AAAA-BBBB-CCCC'})
    free = world.client.post('/api/auth/register', json={'username': 'brandnew1', 'password': PASSWORD, 'invite_code': 'AAAA-BBBB-CCCC'})
    assert taken.status_code == free.status_code == 422 and taken.json() == free.json()


# --- an upload deleted while in flight leaves nothing behind -------------------------------------------------------------------
def test_deleting_a_blob_while_it_is_being_written_does_not_leave_uncounted_bytes(world):
    admin = world.admin()
    user = subscribe(world, 'racer01', 5, admin)
    uid = world.state.accounts.by_username('racer01')['id']
    local = world.state.stores.local
    real_put = local.put

    def put_then_vanish(key, data):
        real_put(key, data)
        with world.state.database.transaction() as conn:  # the person deletes the reservation mid-upload
            conn.execute('DELETE FROM vault_blobs WHERE user_id=?', (uid,))
    local.put = put_then_vanish
    response = put_blob(world, user, 'inflight', b'z' * 5000)
    local.put = real_put
    assert response.status_code == 409 and response.json()['detail']['code'] == 'upload_cancelled'
    assert world.state.vault.used_bytes(uid) == 0
    assert not local.exists(object_key(uid, 'inflight'))  # no orphan
    assert world.state.vault.check()['orphans'] == 0


# --- accounts must not each bring their own allowance ----------------------------------------------------------------------------
def test_the_cloud_credit_limit_counts_every_account_together(world):
    db = world.state.database
    with db.transaction() as conn:
        for owner in ('u-one', 'u-two', 'household'):
            conn.execute("INSERT INTO budget_reservations(job_id,owner,provider_id,reserved_cost,actual_cost,state,created_at) VALUES (?,?,?,?,?,?,?)", (f'j-{owner}', owner, 'fashn', 2, None, 'reserved', 'x'))
    assert world.state.jobs.budget_used('u-one') == 6  # not 2


def test_total_try_on_material_is_capped_across_accounts(tmp_path):
    from dataclasses import replace
    from app.config import Settings
    from app.database import Database
    from app.media import MediaStore
    from fastapi import HTTPException
    settings = replace(Settings(data_dir=tmp_path, access_token='x' * 30), media_quota_bytes=1000, media_total_quota_bytes=1500)
    store = MediaStore(settings, Database(tmp_path / 'wardrobe.db'))
    save = lambda owner, size: store._save(b'x' * size, 'person_image', owner, 'image/png', '.png', 1, 1, None)  # noqa: E731
    save('a', 900)
    save('b', 500)
    with pytest.raises(HTTPException) as caught:
        save('c', 400)  # fine for c on its own (< 1000) but the total would pass 1500
    assert caught.value.status_code == 507


# --- smaller things ---------------------------------------------------------------------------------------------------------------
def test_shared_address_space_endpoints_need_the_private_switch():
    def resolve(address):
        return lambda host, port, type=None: [(2, 1, 6, '', (address, port))]
    with pytest.raises(ValueError):
        validate_endpoint('https://meta.example.com', resolver=resolve('100.100.100.200'))
    assert validate_endpoint('https://meta.example.com', allow_private=True, resolver=resolve('100.100.100.200')).startswith('https://')
    assert validate_endpoint('https://s3.example.com', resolver=resolve('52.216.1.1')).startswith('https://')


def test_an_administrator_cannot_take_over_another_administrator_through_the_console(world):
    first = world.admin('boss')
    world.add('second', 'admin')
    second_id = world.state.accounts.by_username('second')['id']
    response = world.client.post(f'/api/admin/users/{second_id}/password', json={'new_password': 'attackers new password'}, headers=first)
    assert response.status_code == 409 and response.json()['detail']['code'] == 'admin_use_cli'
    assert world.login('second', PASSWORD).status_code == 200


def test_a_users_own_orders_never_carry_an_administrators_id(world):
    admin = world.admin()
    plan = world.plan(admin)
    world.add('buyer01')
    user = world.token('buyer01')
    world.client.post('/api/me/orders', json={'plan_id': plan['id']}, headers=user)
    order = world.client.get('/api/me', headers=user).json()['orders'][0]
    admin_id = world.state.accounts.by_username('boss')['id']
    world.client.post(f'/api/admin/orders/{order["id"]}/confirm', headers=admin)
    shown = world.client.get('/api/me', headers=user).json()['orders'][0]
    assert shown['decided_by'] == 'admin' and 'user_id' not in shown and admin_id not in json.dumps(shown)


def test_envelope_iterations_have_an_upper_bound(world):
    admin = world.admin()
    user = subscribe(world, 'kdf0001', 5, admin)
    for iterations in (99_999, 5_000_001, 10 ** 9):
        response = world.client.put('/api/vault/key', json={'envelope': {**ENVELOPE, 'iterations': iterations}, 'expected_version': 0}, headers=user)
        assert response.status_code == 422
    assert world.client.put('/api/vault/key', json={'envelope': {**ENVELOPE, 'iterations': 600_000}, 'expected_version': 0}, headers=user).status_code == 200
