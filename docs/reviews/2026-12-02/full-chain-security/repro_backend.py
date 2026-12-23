from __future__ import annotations

import hashlib
import hmac
import json
import socket
import sys
import time
from io import BytesIO
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'services' / 'api'))

from app import accounts, agreement, appsettings
from app.config import Settings
from app.main import create_app
from app.providers import ProviderAdapter, ProviderResult, ProviderSpec, Providers
from app.s3 import StorageError
from app.worker import Worker

PASSWORD = 'isolated-review-password-2026'
WEBHOOK_SECRET = 'whsec_isolated_review_not_a_real_secret'


def image_bytes():
    output = BytesIO()
    Image.new('RGB', (64, 64), 'blue').save(output, 'PNG')
    return output.getvalue()


class ReviewProvider(ProviderAdapter):
    spec = ProviderSpec('review-paid', 'Isolated test provider', 'cloud', 'sync', '', '', cost_per_job=1)

    def __init__(self, settings):
        super().__init__(settings)
        self.calls = 0
        self.during_run = lambda: None

    def readiness(self):
        return True, True, ''

    def run(self, person, garment, category):
        self.calls += 1
        self.during_run()
        return ProviderResult(image_bytes(), cost=1)


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(accounts, 'SCRYPT_N', 2 ** 10)
    settings = Settings(data_dir=tmp_path, access_token='isolated-review-household-0123456789',
                        stripe_secret_key='sk_test_isolated_review', stripe_webhook_secret=WEBHOOK_SECRET,
                        public_url='https://review.example.com', provider_limits={'review-paid': 1},
                        s3_access_key_id='isolated-key', s3_secret_access_key='isolated-secret')
    provider = ReviewProvider(settings)
    providers = Providers(settings, extra=(provider,))
    app = create_app(settings, providers)
    with TestClient(app) as client:
        state = app.state
        user = state.accounts.create_user('review-user', PASSWORD)
        token, _ = state.accounts.create_session(user)
        state.accounts.accept_agreement(user['id'], token, agreement.VERSION)
        appsettings.update(state.database, {'storage_enabled': True, 'payments_enabled': True})
        yield client, state, user, {'Authorization': 'Bearer ' + token}, provider


def webhook(client, kind, body):
    payload = json.dumps({'id': 'evt_review_' + kind.replace('.', '_'), 'type': kind,
                          'data': {'object': body}}).encode()
    stamp = int(time.time())
    digest = hmac.new(WEBHOOK_SECRET.encode(), str(stamp).encode() + b'.' + payload, hashlib.sha256).hexdigest()
    return client.post('/api/payments/stripe/webhook', content=payload,
                       headers={'Stripe-Signature': f't={stamp},v1={digest}', 'Content-Type': 'application/json'})


@pytest.mark.parametrize('refunding', [False, True])
def test_reproduces_payment_switch_dropping_existing_order_events(isolated, refunding):
    client, state, user, _, _ = isolated
    plan = state.billing.create_plan('Review plan', 1024 * 1024, 30, price_minor=500, currency='usd')
    order = state.billing.begin_online_order(user['id'], plan['id'])['order']
    state.billing.attach_checkout(order['id'], 'cs_isolated_review')
    completed = {'id': 'cs_isolated_review', 'client_reference_id': order['id'], 'amount_total': 500,
                 'currency': 'usd', 'payment_status': 'paid', 'payment_intent': 'pi_isolated_review'}
    if refunding:
        assert webhook(client, 'checkout.session.completed', completed).status_code == 200
    before = state.database.one('SELECT COUNT(*) AS count FROM payment_events')['count']
    appsettings.update(state.database, {'payments_enabled': False})
    response = webhook(client, 'charge.refunded', {'payment_intent': 'pi_isolated_review', 'amount': 500,
                       'amount_refunded': 500, 'refunded': True}) if refunding else webhook(client, 'checkout.session.completed', completed)
    stored = state.database.one('SELECT * FROM orders WHERE id=?', (order['id'],))
    assert response.status_code == 404
    assert stored['refunded_at'] is None
    assert stored['status'] == ('paid' if refunding else 'pending')
    assert state.database.one('SELECT COUNT(*) AS count FROM payment_events')['count'] == before
    assert state.accounts.get(user['id'])['plan_id'] == (plan['id'] if refunding else None)
    print(json.dumps({'case': 'disabled_payments_refund' if refunding else 'disabled_payments_completion',
                      'http_status': response.status_code, 'order_status': stored['status'], 'event_saved': False}))


def submit_job(client, headers, key):
    inputs = {}
    for kind in ('person_image', 'garment_image'):
        response = client.post('/api/media', headers=headers, data={'kind': kind},
                               files={'file': ('review.png', image_bytes(), 'image/png')})
        assert response.status_code == 201, response.text
        inputs['person_media_id' if kind == 'person_image' else 'garment_media_id'] = response.json()['id']
    return client.post('/api/jobs', headers=headers, json={**inputs, 'provider_id': 'review-paid',
                       'mode': 'photo_tryon', 'category': 'tops', 'duration_seconds': 5,
                       'idempotency_key': key, 'consent': {'subject_authorized': True, 'cloud_processing': True}})


@pytest.mark.parametrize('disable_before_claim', [True, False])
def test_reproduces_disabled_account_spending_and_discarding_result(isolated, disable_before_claim):
    client, state, user, headers, provider = isolated
    response = submit_job(client, headers, 'isolated-review-job')
    assert response.status_code == 201, response.text
    job_id = response.json()['id']
    if disable_before_claim:
        state.accounts.set_status(user['id'], 'disabled')
        assert client.get('/api/jobs', headers=headers).status_code == 401
    else:
        provider.during_run = lambda: state.accounts.set_status(user['id'], 'disabled')
    worker = Worker(state.settings, state.database, state.media, state.providers)
    assert worker.run_once()
    stored = state.database.one('SELECT * FROM jobs WHERE id=?', (job_id,))
    assert provider.calls == 1
    assert stored['status'] == 'submission_unknown'
    assert stored['error_code'] == 'processing_interrupted'
    assert json.loads(stored['output_json']) == []
    assert state.database.one("SELECT COUNT(*) AS count FROM media WHERE kind='tryon_result'")['count'] == 0
    print(json.dumps({'case': 'disabled_queued_job' if disable_before_claim else 'disabled_inflight_job',
                      'provider_calls': provider.calls, 'job_status': stored['status'], 'saved_results': 0}))


def test_control_budget_is_shared_across_accounts(isolated):
    client, state, _, headers, _ = isolated
    assert submit_job(client, headers, 'first-account-job').status_code == 201
    other = state.accounts.create_user('other-review-user', PASSWORD)
    token, _ = state.accounts.create_session(other)
    state.accounts.accept_agreement(other['id'], token, agreement.VERSION)
    response = submit_job(client, {'Authorization': 'Bearer ' + token}, 'second-account-job')
    assert response.status_code in (409, 503)
    assert state.database.one('SELECT COUNT(*) AS count FROM jobs')['count'] == 1
    print(json.dumps({'case': 'global_budget_control', 'second_account_status': response.status_code}))


@pytest.mark.parametrize('path_style', [True, False])
def test_reproduces_unvalidated_s3_connection_target(isolated, monkeypatch, path_style):
    _, state, _, _, _ = isolated
    appsettings.update(state.database, {'s3_endpoint': 'https://review-storage.example', 's3_region': 'us-east-1',
                                       's3_bucket': 'review-bucket', 's3_path_style': path_style})
    resolutions, connections = [], []

    def controlled_dns(host, port, *args, **kwargs):
        address = '1.1.1.1' if not resolutions else '127.0.0.1'
        resolutions.append({'host': host, 'address': address})
        return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', (address, port))]

    def prevent_connection(sock, address):
        connections.append(address)
        raise ConnectionRefusedError('Isolated review prevented the connection before any packet was sent')

    state.stores._resolver = controlled_dns
    monkeypatch.setattr(socket, 'getaddrinfo', controlled_dns)
    monkeypatch.setattr(socket.socket, 'connect', prevent_connection)
    store = state.stores.build_s3()
    try:
        with pytest.raises(StorageError):
            store.get('isolated-review-object')
    finally:
        store.client.close()
    assert resolutions[0]['address'] == '1.1.1.1'
    assert connections == [('127.0.0.1', 443)]
    print(json.dumps({'case': 'dns_rebinding' if path_style else 'unvalidated_virtual_host',
                      'dns': resolutions, 'attempted_connect': connections, 'packets_sent': 0}))
