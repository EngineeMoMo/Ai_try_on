from __future__ import annotations

import hashlib
import hmac
import json
import socket
import sys
import time
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'services' / 'api'))

from app import accounts, agreement, appsettings
from app.config import Settings
from app.main import create_app
from app.providers import ProviderAdapter, ProviderResult, ProviderSpec, Providers
from app.s3 import validate_endpoint
from app.schemas import JobRequest
from app.worker import Worker

PASSWORD = 'isolated audit password 2026'
WEBHOOK_SECRET = 'whsec_isolated_audit_not_real'


def photo():
    output = BytesIO()
    Image.new('RGB', (64, 64), 'blue').save(output, 'PNG')
    return output.getvalue()


class AuditProvider(ProviderAdapter):
    spec = ProviderSpec('audit-paid', 'Audit stand-in', 'cloud', 'sync', '', '', cost_per_job=1)

    def __init__(self, settings):
        super().__init__(settings)
        self.calls = 0

    def readiness(self):
        return True, True, ''

    def run(self, person, garment, category):
        self.calls += 1
        return ProviderResult(photo(), cost=1)


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(accounts, 'SCRYPT_N', 2 ** 10)
    settings = Settings(data_dir=tmp_path, access_token='audit-household-only-0123456789',
                        stripe_secret_key='sk_test_audit_only', stripe_webhook_secret=WEBHOOK_SECRET,
                        public_url='https://audit.example.com', provider_limits={'audit-paid': 10},
                        s3_access_key_id='audit-key', s3_secret_access_key='audit-secret')
    provider = AuditProvider(settings)
    providers = Providers(settings, extra=(provider,))
    app = create_app(settings, providers)
    with TestClient(app) as client:
        state = app.state
        user = state.accounts.create_user('audit-user', PASSWORD)
        token, _ = state.accounts.create_session(user)
        state.accounts.accept_agreement(user['id'], token, agreement.VERSION)
        appsettings.update(state.database, {'storage_enabled': True, 'payments_enabled': True})
        yield client, state, user, {'Authorization': 'Bearer ' + token}, provider


def webhook(client, kind, body):
    payload = json.dumps({'id': 'evt_audit_' + kind.replace('.', '_'), 'type': kind, 'data': {'object': body}}).encode()
    stamp = int(time.time())
    digest = hmac.new(WEBHOOK_SECRET.encode(), str(stamp).encode() + b'.' + payload, hashlib.sha256).hexdigest()
    return client.post('/api/payments/stripe/webhook', content=payload,
                       headers={'Stripe-Signature': f't={stamp},v1={digest}', 'Content-Type': 'application/json'})


@pytest.mark.parametrize('refund', [False, True])
def test_payment_switch_discards_existing_order_callbacks(isolated, refund):
    client, state, user, _, _ = isolated
    plan = state.billing.create_plan('Audit plan', 1024 * 1024, 30, price_minor=500, currency='usd')
    order = state.billing.begin_online_order(user['id'], plan['id'])['order']
    state.billing.attach_checkout(order['id'], 'cs_audit_only')
    completed = {'id': 'cs_audit_only', 'client_reference_id': order['id'], 'amount_total': 500,
                 'currency': 'usd', 'payment_status': 'paid', 'payment_intent': 'pi_audit_only'}
    if refund:
        assert webhook(client, 'checkout.session.completed', completed).status_code == 200
    appsettings.update(state.database, {'payments_enabled': False})
    response = webhook(client, 'charge.refunded', {'payment_intent': 'pi_audit_only', 'amount': 500,
                        'amount_refunded': 500, 'refunded': True}) if refund else webhook(client, 'checkout.session.completed', completed)
    stored = state.database.one('SELECT * FROM orders WHERE id=?', (order['id'],))
    assert response.status_code == 404
    assert stored['refunded_at'] is None
    assert stored['status'] == ('paid' if refund else 'pending')
    expected_plan = plan['id'] if refund else None
    assert state.accounts.get(user['id'])['plan_id'] == expected_plan
    print(json.dumps({'case': 'disabled_payment_refund' if refund else 'disabled_payment_completion',
                      'callback_status': response.status_code, 'order_status': stored['status'],
                      'plan_kept': bool(expected_plan)}, ensure_ascii=False))
