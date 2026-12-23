from __future__ import annotations

from datetime import datetime, timedelta, timezone
from dataclasses import replace
from io import BytesIO
from types import SimpleNamespace
import json
import struct

import httpx
import pytest
from fastapi.testclient import TestClient
from fastapi import HTTPException
from PIL import Image

from app import accounts, appsettings, clock, payments
from app.config import Settings
from app.main import create_app
from app.vault import VersionConflict
from helpers import agreed_session
from test_vault import ENVELOPE


@pytest.fixture
def review(tmp_path, monkeypatch):
    monkeypatch.setattr(accounts, 'SCRYPT_N', 1024)
    moment = datetime(2026, 11, 22, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(clock, 'now_dt', lambda: moment)
    settings = Settings(data_dir=tmp_path, access_token='isolated-review-token-not-for-deployment')
    with TestClient(create_app(settings)) as client:
        state = client.app.state
        user = state.accounts.create_user('review-user', 'review-password-only')
        user = state.accounts.get(user['id'])
        token = agreed_session(state, user)
        plan = state.billing.create_plan('Review plan', 1024 * 1024, 30, price_minor=500, currency='usd')
        yield SimpleNamespace(client=client, state=state, user=user, plan=plan, moment=moment,
                              headers={'Authorization': 'Bearer ' + token})


def checkout(review):
    order = review.state.billing.begin_online_order(review.user['id'], review.plan['id'])['order']
    review.state.billing.attach_checkout(order['id'], 'cs_review')
    return order


def completion(order):
    return {'type': 'checkout.session.completed', 'data': {'object': {
        'id': 'cs_review', 'client_reference_id': order['id'], 'amount_total': 500,
        'currency': 'usd', 'payment_status': 'paid', 'payment_intent': 'pi_review',
    }}}


def refund():
    return {'type': 'charge.refunded', 'data': {'object': {
        'payment_intent': 'pi_review', 'amount': 500, 'amount_refunded': 500, 'refunded': True,
    }}}


def open_vault(review):
    appsettings.update(review.state.database, {'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1})
    review.state.vault.put_key(review.user['id'], ENVELOPE, 0)
    return review.state.vault


def test_purge_epoch_rejects_stale_key_blob_and_state_writes(review):
    vault = open_vault(review)
    assert vault.purge(review.user['id'])['epoch'] == 1
    writes = [lambda: vault.put_key(review.user['id'], ENVELOPE, 0),
              lambda: vault.put_blob(review.user['id'], 'stale', b'old', 1024),
              lambda: vault.put_state(review.user['id'], b'old', 0, 'device-old', [], 0)]
    for write in writes:
        with pytest.raises(HTTPException) as refused:
            write()
        assert refused.value.detail['code'] == 'vault_reset'
    vault.put_key(review.user['id'], ENVELOPE, 0, 1)
    vault.put_state(review.user['id'], b'new', 0, 'device-new', [], 1)
    assert vault.get_key(review.user['id'])['epoch'] == 1
    assert vault.get_state(review.user['id'])['epoch'] == 1


def test_purge_during_upload_cannot_finalize_or_overwrite_a_new_reservation(review, monkeypatch):
    vault = open_vault(review)
    store = review.state.stores.local
    original = store.put

    def interrupted(key, data):
        if data == b'old':
            vault.purge(review.user['id'])
            vault.put_blob(review.user['id'], 'same-id', b'new', 1024, 1)
        original(key, data)

    monkeypatch.setattr(store, 'put', interrupted)
    with pytest.raises(HTTPException) as refused:
        vault.put_blob(review.user['id'], 'same-id', b'old', 1024)
    assert refused.value.detail['code'] == 'upload_cancelled'
    assert vault.get_blob(review.user['id'], 'same-id')[0] == b'new'
    assert len([path for path in store.root.rglob('*') if path.is_file()]) == 1


def test_gc_checks_latest_state_references_and_upload_grace(review, monkeypatch):
    vault = open_vault(review)
    vault.put_blob(review.user['id'], 'photo', b'photo', 1024)
    vault.put_state(review.user['id'], b'first', 0, 'device-a', [])
    with pytest.raises(HTTPException) as recent:
        vault.delete_blob(review.user['id'], 'photo', 1)
    assert recent.value.detail['code'] == 'blob_recent'
    monkeypatch.setattr(clock, 'now_dt', lambda: review.moment + timedelta(hours=2))
    vault.put_state(review.user['id'], b'second', 1, 'device-b', ['photo'])
    with pytest.raises(VersionConflict):
        vault.delete_blob(review.user['id'], 'photo', 1)
    with pytest.raises(HTTPException) as referenced:
        vault.delete_blob(review.user['id'], 'photo', 2)
    assert referenced.value.detail['code'] == 'blob_referenced'
    assert vault.collect_garbage() == 0
    vault.put_state(review.user['id'], b'third', 2, 'device-b', [])
    assert vault.collect_garbage() == 1


def test_state_manifest_is_validated_atomically_and_protocol_cannot_downgrade(review):
    vault = open_vault(review)
    with pytest.raises(HTTPException) as missing:
        vault.put_state(review.user['id'], b'ciphertext', 0, 'device-a', ['missing'])
    assert missing.value.detail['code'] == 'missing_blob'
    assert vault.get_state(review.user['id']) is None
    references = json.dumps([]).encode()
    response = review.client.put('/api/vault/state', content=struct.pack('>I', len(references)) + references + b'ciphertext',
                                 headers={**review.headers, 'X-Vault-Protocol': '2', 'X-Vault-Expected-Version': '0', 'X-Vault-Device': 'device-a'})
    assert response.status_code == 200
    fetched = review.client.get('/api/vault/state', headers=review.headers)
    assert fetched.content == b'ciphertext' and fetched.headers['x-vault-epoch'] == '0'
    with pytest.raises(HTTPException) as legacy:
        vault.put_state(review.user['id'], b'legacy', 1, 'device-old')
    assert legacy.value.detail['code'] == 'protocol_upgrade_required'


def test_deletion_retry_never_deletes_a_recreated_blob(review, monkeypatch):
    vault = open_vault(review)
    vault.put_blob(review.user['id'], 'same-id', b'old', 1024)
    store = review.state.stores.local
    original = store.delete

    def failure(key):
        raise OSError('isolated temporary deletion failure')

    monkeypatch.setattr(store, 'delete', failure)
    assert vault.purge(review.user['id'])['pending_deletions'] == 1
    vault.put_blob(review.user['id'], 'same-id', b'new', 1024, 1)
    monkeypatch.setattr(store, 'delete', original)
    monkeypatch.setattr(clock, 'now_dt', lambda: review.moment + timedelta(seconds=3))
    assert vault.deletions.process()['deleted'] == 1
    assert vault.get_blob(review.user['id'], 'same-id')[0] == b'new'


def test_pending_upload_tombstone_survives_purge_until_producer_lease_expires(review, monkeypatch):
    vault = open_vault(review)
    key = 'u/' + review.user['id'] + '/pending/isolated'
    with review.state.database.transaction() as connection:
        connection.execute("INSERT INTO vault_blobs VALUES (?,?, 'local',?,1,'opaque','pending',?)", (review.user['id'], 'pending', key, clock.now_iso()))
    removed = vault.purge(review.user['id'])
    assert removed['pending_deletions'] == 1
    review.state.stores.local.put(key, b'late write before crashed producer exited')
    assert vault.deletions.process()['deleted'] == 0
    monkeypatch.setattr(clock, 'now_dt', lambda: review.moment + timedelta(hours=1, seconds=1))
    assert vault.deletions.process()['deleted'] == 1
    assert not review.state.stores.local.exists(key)


def test_deletion_queue_claim_prevents_two_maintenance_runs_processing_the_same_object(review, monkeypatch):
    vault = open_vault(review)
    vault.put_blob(review.user['id'], 'photo', b'photo', 1024)
    original = review.state.stores.local.delete
    calls = []

    def deletion(key):
        calls.append(key)
        assert vault.deletions.process()['deleted'] == 0
        original(key)

    monkeypatch.setattr(review.state.stores.local, 'delete', deletion)
    assert vault.purge(review.user['id'])['pending_deletions'] == 0
    assert len(calls) == 1


def test_deleting_account_rejects_already_authenticated_media_write(review):
    output = BytesIO()
    Image.new('RGB', (32, 32), 'blue').save(output, format='PNG')
    review.state.account_removal.begin(review.user['id'], review.user['password_hash'])
    with pytest.raises(HTTPException) as refused:
        review.state.media.save_image(output.getvalue(), 'person_image', review.user['id'])
    assert refused.value.detail['code'] == 'account_inactive'
    assert not list(review.state.media.directory.glob('*'))
    assert review.state.account_removal.process(review.user['id'])


def test_account_cleanup_removes_dependent_jobs_even_with_identical_timestamps(review):
    with review.state.database.transaction() as connection:
        for identifier, source in [('a-parent', None), ('z-child', 'a-parent')]:
            connection.execute('''INSERT INTO jobs(id,owner,provider_id,mode,status,input_json,fingerprint,idempotency_key,consent_json,created_at,updated_at)
                                  VALUES (?,?,?,'photo_tryon','succeeded',?,?,?,'{}',?,?)''',
                               (identifier, review.user['id'], 'isolated-provider', json.dumps({'source_job_id': source}), identifier, identifier, clock.now_iso(), clock.now_iso()))
    response = review.client.post('/api/me/delete', headers=review.headers, json={'password': 'review-password-only'})
    assert response.status_code == 204
    assert review.state.database.one('SELECT COUNT(*) FROM jobs WHERE owner=?', (review.user['id'],))[0] == 0


def test_account_delete_reports_pending_physical_cleanup_and_resumes(review, monkeypatch):
    vault = open_vault(review)
    vault.put_blob(review.user['id'], 'photo', b'private', 1024)
    original = review.state.stores.local.delete
    monkeypatch.setattr(review.state.stores.local, 'delete', lambda key: (_ for _ in ()).throw(OSError('isolated failure')))
    response = review.client.post('/api/me/delete', headers=review.headers, json={'password': 'review-password-only'})
    assert response.status_code == 202 and response.json()['deletion_pending']
    assert review.state.accounts.get(review.user['id'])['deleted_at']
    monkeypatch.setattr(review.state.stores.local, 'delete', original)
    monkeypatch.setattr(clock, 'now_dt', lambda: review.moment + timedelta(seconds=3))
    review.state.retention.sweep()
    assert vault.deletions.pending(review.user['id']) == 0


def test_png_dimensions_are_checked_before_the_decoder_is_entered(review, monkeypatch):
    output = BytesIO()
    Image.new('RGB', (64, 64), 'blue').save(output, format='PNG')
    review.state.media.settings = replace(review.state.media.settings, max_pixels=1024)
    monkeypatch.setattr(Image, 'open', lambda *arguments, **keywords: pytest.fail('decoder should not be called'))
    with pytest.raises(HTTPException) as refused:
        review.state.media.save_image(output.getvalue(), 'person_image', review.user['id'])
    assert refused.value.detail['code'] == 'image_dimensions'


def test_non_allowlisted_image_plugins_are_not_invoked(review, monkeypatch):
    from PIL import XbmImagePlugin
    monkeypatch.setattr(XbmImagePlugin.XbmImageFile, '_open', lambda *arguments: pytest.fail('XBM plugin should not be called'))
    with pytest.raises(HTTPException) as refused:
        review.state.media.save_image(b'#define test_width 64\n#define test_height 64\nstatic char test_bits[] = {0};', 'person_image', review.user['id'])
    assert refused.value.detail['code'] == 'image_invalid'


def test_refund_received_before_completion_is_reconciled(review):
    order = checkout(review)
    assert payments.fulfil(review.state.database, refund())['result'] == 'unknown_order'
    assert payments.fulfil(review.state.database, completion(order))['result'] == 'paid'
    saved = review.state.database.one('SELECT * FROM orders WHERE id=?', (order['id'],))
    assert saved['refunded_at'] is not None
    assert review.state.accounts.get(review.user['id'])['plan_id'] is None
    assert review.state.database.one("SELECT COUNT(*) FROM payment_events WHERE status='pending'")[0] == 0


def test_completion_received_before_session_is_attached_is_recovered(review):
    order = review.state.billing.begin_online_order(review.user['id'], review.plan['id'])['order']
    assert payments.fulfil(review.state.database, completion(order))['result'] == 'unknown_order'
    review.state.billing.attach_checkout(order['id'], 'cs_review')
    saved = review.state.database.one('SELECT * FROM orders WHERE id=?', (order['id'],))
    assert saved['status'] == 'paid'
    assert review.state.accounts.get(review.user['id'])['plan_id'] == review.plan['id']


def test_paid_order_uses_purchased_duration_and_quota(review):
    order = checkout(review)
    review.state.billing.update_plan(review.plan['id'], {'duration_days': 1, 'quota_bytes': 2 * 1024 * 1024})
    assert payments.fulfil(review.state.database, completion(order))['result'] == 'paid'
    saved = review.state.accounts.get(review.user['id'])
    assert clock.parse(saved['plan_expires_at']) == review.moment + timedelta(days=30)
    assert saved['plan_quota_bytes'] == 1024 * 1024


def test_refund_removes_original_grant_despite_plan_edits(review):
    order = checkout(review)
    payments.fulfil(review.state.database, completion(order))
    review.state.billing.update_plan(review.plan['id'], {'duration_days': 1})
    assert payments.fulfil(review.state.database, refund())['result'] == 'refunded'
    saved = review.state.accounts.get(review.user['id'])
    assert saved['plan_id'] is None
    assert saved['plan_expires_at'] is None


def test_upload_during_account_deletion_is_blocked(review, monkeypatch):
    output = BytesIO()
    Image.new('RGB', (32, 32), 'blue').save(output, format='PNG')
    original = review.state.vault.purge
    uploaded = []

    def purge_then_upload(user_id):
        result = original(user_id)
        response = review.client.post('/api/media', headers=review.headers,
                                      data={'kind': 'person_image'},
                                      files={'file': ('review.png', output.getvalue(), 'image/png')})
        uploaded.append(response.status_code)
        return result

    monkeypatch.setattr(review.state.vault, 'purge', purge_then_upload)
    response = review.client.post('/api/me/delete', headers=review.headers,
                                  json={'password': 'review-password-only'})
    assert response.status_code == 204
    assert review.state.accounts.get(review.user['id'])['status'] == 'disabled'
    assert uploaded == [401]
    assert review.state.database.one('SELECT COUNT(*) FROM media WHERE owner=?', (review.user['id'],))[0] == 0
    assert not list(review.state.media.directory.glob('*'))


def test_failed_object_deletion_is_durable_and_retried(review, monkeypatch):
    appsettings.update(review.state.database, {
        'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1,
    })
    review.state.vault.put_blob(review.user['id'], 'review-blob', b'opaque-review-ciphertext', 1024)
    store = review.state.stores.local
    key = review.state.database.one('SELECT object_key FROM vault_blobs WHERE user_id=?', (review.user['id'],))['object_key']

    def fail_delete(object_key):
        raise OSError('injected temporary storage failure')

    with monkeypatch.context() as scoped:
        scoped.setattr(store, 'delete', fail_delete)
        response = review.client.delete('/api/vault', headers=review.headers)
    assert response.status_code == 200
    assert response.json()['blobs'] == 1
    assert response.json()['pending_deletions'] == 1
    assert review.state.vault.list_blobs(review.user['id']) == []
    assert store.exists(key)
    monkeypatch.setattr(clock, 'now_dt', lambda: review.moment + timedelta(seconds=3))
    review.state.retention.sweep()
    assert not store.exists(key)
    assert review.state.vault.deletions.pending(review.user['id']) == 0


def test_apng_does_not_allocate_canvas_before_bomb_check(review, monkeypatch):
    output = BytesIO()
    first = Image.new('RGBA', (64, 64), 'blue')
    second = Image.new('RGBA', (64, 64), 'red')
    first.save(output, format='PNG', save_all=True, append_images=[second],
               disposal=[1, 0], blend=[0, 0], loop=0)
    allocations = []
    original_fill = Image.core.fill

    def tracked_fill(mode, size, *arguments, **keywords):
        allocations.append(size)
        return original_fill(mode, size, *arguments, **keywords)

    monkeypatch.setattr(Image, 'MAX_IMAGE_PIXELS', 1024)
    monkeypatch.setattr(Image.core, 'fill', tracked_fill)
    response = review.client.post('/api/media', headers=review.headers,
                                  data={'kind': 'person_image'},
                                  files={'file': ('review.png', output.getvalue(), 'image/png')})
    assert response.status_code == 415
    assert (64, 64) not in allocations


@pytest.mark.parametrize('patch', [{'s3_bucket': 'replacement-bucket'}, {'s3_endpoint': 'https://replacement.example.org'},
                                  {'s3_region': 'eu-west-1'}, {'s3_prefix': 'replacement'}, {'s3_path_style': False}])
def test_changing_s3_identity_requires_migration_first(tmp_path, monkeypatch, patch):
    monkeypatch.setattr(accounts, 'SCRYPT_N', 1024)
    objects = {}

    def storage(request):
        key = str(request.url)
        if request.method == 'PUT':
            objects[key] = request.content
            return httpx.Response(200)
        if request.method == 'GET':
            return httpx.Response(200, content=objects[key]) if key in objects else httpx.Response(404)
        if request.method == 'DELETE':
            objects.pop(key, None)
            return httpx.Response(204)
        return httpx.Response(200)

    settings = Settings(data_dir=tmp_path, s3_access_key_id='review-access-key',
                        s3_secret_access_key='review-secret-key')
    resolver = lambda *args, **kwargs: [(2, 1, 6, '', ('93.184.216.34', 443))]
    app = create_app(settings, s3_transport=httpx.MockTransport(storage), resolver=resolver)
    with TestClient(app) as client:
        state = app.state
        admin = state.accounts.create_user('review-admin', 'review-password-only', 'admin')
        token = agreed_session(state, admin)
        headers = {'Authorization': 'Bearer ' + token}
        response = client.put('/api/admin/settings', headers=headers, json={
            'storage_enabled': True, 'storage_paid_required': False, 'free_quota_mb': 1,
            'backend': 's3', 's3_endpoint': 'https://storage.example.org',
            's3_region': 'us-east-1', 's3_bucket': 'original-bucket',
        })
        assert response.status_code == 200
        response = client.put('/api/vault/blobs/review-blob', headers=headers, content=b'opaque-review-data')
        assert response.status_code == 201
        assert client.get('/api/vault/blobs/review-blob', headers=headers).status_code == 200
        response = client.put('/api/admin/settings', headers=headers, json=patch)
        assert response.status_code == 409
        assert client.get('/api/vault/blobs/review-blob', headers=headers).content == b'opaque-review-data'
        report = state.vault.migrate('s3')
        assert report['already'] == 1 and report['moved'] == 0
        assert len(objects) == 1
        with monkeypatch.context() as scoped:
            scoped.setattr(state.vault.deletions, 'process', lambda *arguments, **keywords: {'deleted': 0, 'failed': 0})
            assert state.vault.migrate('local')['moved'] == 1
        assert client.put('/api/admin/settings', headers=headers, json=patch).status_code == 409
        assert state.vault.deletions.process()['deleted'] == 1
        assert client.put('/api/admin/settings', headers=headers, json={'s3_bucket': 'replacement-bucket'}).status_code == 200
        assert state.vault.migrate('s3')['moved'] == 1
        assert client.get('/api/vault/blobs/review-blob', headers=headers).content == b'opaque-review-data'


@pytest.mark.parametrize('sequence', [('refund', 'complete'), ('complete', 'refund'), ('refund', 'refund', 'complete', 'complete')])
def test_payment_reordering_and_duplicates_converge_to_refunded(review, sequence):
    order = checkout(review)
    for item in sequence:
        payments.fulfil(review.state.database, refund() if item == 'refund' else completion(order))
    saved = review.state.database.one('SELECT * FROM orders WHERE id=?', (order['id'],))
    assert saved['status'] == 'paid' and saved['refunded_at']
    assert review.state.accounts.get(review.user['id'])['plan_id'] is None
    assert review.state.database.one('SELECT COUNT(*) FROM order_grants WHERE order_id=?', (order['id'],))[0] == 1


def test_early_checkout_completion_recovers_only_with_the_persisted_nonce(review):
    order = review.state.billing.begin_online_order(review.user['id'], review.plan['id'])['order']
    nonce = review.state.database.one('SELECT checkout_nonce FROM orders WHERE id=?', (order['id'],))[0]
    event = completion(order)
    event['data']['object']['metadata'] = {'order_id': order['id'], 'yixu_nonce': '0' * 48}
    assert payments.fulfil(review.state.database, event)['result'] == 'unknown_order'
    assert not review.state.database.one('SELECT provider_ref FROM orders WHERE id=?', (order['id'],))[0]
    event['data']['object']['metadata']['yixu_nonce'] = nonce
    assert payments.fulfil(review.state.database, event)['result'] == 'paid'
    assert review.state.database.one('SELECT provider_ref FROM orders WHERE id=?', (order['id'],))[0] == 'cs_review'


def test_unmatched_payment_inbox_survives_database_reopen(review):
    from app.billing import Billing
    from app.database import Database
    order = review.state.billing.begin_online_order(review.user['id'], review.plan['id'])['order']
    assert payments.fulfil(review.state.database, completion(order))['result'] == 'unknown_order'
    reopened = Database(review.state.database.path)
    Billing(reopened).attach_checkout(order['id'], 'cs_review')
    assert reopened.one('SELECT status FROM orders WHERE id=?', (order['id'],))[0] == 'paid'


def test_event_inbox_is_private_idempotent_and_detects_changed_event_ids(review):
    order = checkout(review)
    event = completion(order)
    event['id'] = 'evt_isolated'
    event['data']['object'].update({'customer_email': 'private@example.invalid', 'customer_details': {'address': 'private address'},
                                  'metadata': {'unrelated_secret': 'private marker'}})
    assert payments.fulfil(review.state.database, event)['result'] == 'paid'
    assert payments.fulfil(review.state.database, event)['result'] == 'duplicate'
    payload = review.state.database.one('SELECT payload FROM payment_events WHERE id=?', ('evt_isolated',))[0]
    assert 'private' not in payload and 'customer' not in payload and 'unrelated_secret' not in payload
    event['data']['object']['amount_total'] = 999
    assert payments.fulfil(review.state.database, event)['result'] == 'event_id_conflict'


def test_old_plan_refund_does_not_revoke_the_same_plan_purchased_again(review):
    order = checkout(review)
    payments.fulfil(review.state.database, completion(order))
    other = review.state.billing.create_plan('Other', 2 * 1024 * 1024, 10)
    review.state.billing.admin_grant(review.user['id'], other['id'], '', review.user['id'])
    review.state.billing.admin_grant(review.user['id'], review.plan['id'], '', review.user['id'])
    before = dict(review.state.accounts.get(review.user['id']))
    assert payments.fulfil(review.state.database, refund())['plan'] == 'plan_changed'
    after = review.state.accounts.get(review.user['id'])
    assert after['plan_id'] == before['plan_id'] and after['plan_expires_at'] == before['plan_expires_at']


def test_refund_of_an_expired_period_does_not_affect_a_later_renewal(review, monkeypatch):
    order = checkout(review)
    payments.fulfil(review.state.database, completion(order))
    monkeypatch.setattr(clock, 'now_dt', lambda: review.moment + timedelta(days=31))
    review.state.billing.admin_grant(review.user['id'], review.plan['id'], '', review.user['id'])
    assert payments.fulfil(review.state.database, refund())['plan'] == 'plan_changed'
    assert clock.parse(review.state.accounts.get(review.user['id'])['plan_expires_at']) == review.moment + timedelta(days=61)


def test_permanent_purchased_right_survives_later_finite_plan_edits(review):
    review.state.billing.update_plan(review.plan['id'], {'duration_days': 0})
    order = checkout(review)
    payments.fulfil(review.state.database, completion(order))
    review.state.billing.update_plan(review.plan['id'], {'duration_days': 30})
    renewal = review.state.billing.admin_grant(review.user['id'], review.plan['id'], '', review.user['id'])
    assert review.state.accounts.get(review.user['id'])['plan_expires_at'] is None
    review.state.billing.refund(renewal['id'])
    assert review.state.accounts.get(review.user['id'])['plan_id'] == review.plan['id']
    payments.fulfil(review.state.database, refund())
    assert review.state.accounts.get(review.user['id'])['plan_id'] is None


def test_late_payment_cannot_reactivate_a_deleting_account(review):
    order = checkout(review)
    review.state.account_removal.begin(review.user['id'], review.user['password_hash'])
    assert payments.fulfil(review.state.database, completion(order))['result'] == 'paid_account_inactive'
    assert review.state.accounts.get(review.user['id'])['plan_id'] is None


def test_legacy_order_migration_requires_manual_review_instead_of_inventing_terms(review):
    from app.billing import Billing
    from app.database import Database
    order = checkout(review)
    with review.state.database.transaction() as connection:
        connection.execute('UPDATE orders SET duration_days=NULL,quota_bytes=NULL WHERE id=?', (order['id'],))
        connection.execute('PRAGMA user_version=6')
    reopened = Database(review.state.database.path)
    migrated = reopened.one('SELECT * FROM orders WHERE id=?', (order['id'],))
    assert migrated['snapshot_legacy'] == 1
    with pytest.raises(HTTPException) as refused:
        Billing(reopened).decide(order['id'], True, review.user['id'])
    assert refused.value.detail['code'] == 'legacy_order_review'
    assert payments.fulfil(reopened, completion(order))['result'] == 'manual_review'
    assert Billing(reopened).refund(order['id'])['outcome'] == 'manual_review'
    assert review.state.accounts.get(review.user['id'])['plan_id'] is None


def test_legacy_current_quota_is_frozen_and_preserved_after_refunding_a_new_renewal(review):
    from app.billing import Billing
    from app.database import Database
    review.state.billing.admin_grant(review.user['id'], review.plan['id'], '', review.user['id'])
    with review.state.database.transaction() as connection:
        connection.execute('DELETE FROM order_grants')
        connection.execute('DELETE FROM entitlement_periods')
        connection.execute('UPDATE orders SET duration_days=NULL,quota_bytes=NULL')
        connection.execute('UPDATE users SET plan_quota_bytes=NULL,plan_generation=0 WHERE id=?', (review.user['id'],))
        connection.execute('PRAGMA user_version=6')
    reopened = Database(review.state.database.path)
    billing = Billing(reopened)
    billing.update_plan(review.plan['id'], {'quota_bytes': 2 * 1024 * 1024})
    assert billing.entitlement(review.state.accounts.get(review.user['id']))['quota_bytes'] == 1024 * 1024
    renewal = billing.admin_grant(review.user['id'], review.plan['id'], '', review.user['id'])
    billing.refund(renewal['id'])
    saved = review.state.accounts.get(review.user['id'])
    assert saved['plan_quota_bytes'] == 1024 * 1024
    assert clock.parse(saved['plan_expires_at']) == review.moment + timedelta(days=30)
