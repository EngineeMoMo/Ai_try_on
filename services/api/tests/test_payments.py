"""Online payment (Stripe Checkout, with a fake Stripe) and one-time password-reset codes."""
from __future__ import annotations

import hashlib
import hmac
import json
import sqlite3
import time
from dataclasses import replace

import httpx
import pytest
from fastapi.testclient import TestClient

from app import payments
from app.config import Settings
from app.database import Database
from app.main import create_app

from helpers import HEAD, HOUSEHOLD, PASSWORD, World, bearer  # noqa: E402

SECRET_KEY, WEBHOOK_SECRET = 'sk_test_never_real_0123456789', 'whsec_test_never_real_0123456789'
PUBLIC = 'https://yixu.example.org'


class FakeStripe:
    """Stands in for api.stripe.com: records every request, hands out Checkout sessions."""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.status, self.url_host = 200, 'checkout.stripe.com'
        self.count = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.status == -1:
            raise httpx.ConnectError('down')
        if self.status != 200:
            return httpx.Response(self.status, json={'error': {'type': 'invalid_request_error', 'code': 'secret_leak_test', 'message': 'full body that must never reach the user: ' + SECRET_KEY}})
        self.count += 1
        return httpx.Response(200, json={'id': f'cs_test_{self.count}', 'url': f'https://{self.url_host}/c/pay/cs_test_{self.count}'})

    def form(self, index: int = -1) -> dict:
        from urllib.parse import parse_qsl
        return dict(parse_qsl(self.requests[index].content.decode()))


def signed(payload: bytes, secret: str = WEBHOOK_SECRET, at: float | None = None) -> dict:
    stamp = int(at if at is not None else time.time())
    digest = hmac.new(secret.encode(), f'{stamp}.'.encode() + payload, hashlib.sha256).hexdigest()
    return {'Stripe-Signature': f't={stamp},v1={digest}', 'Content-Type': 'application/json'}


def event(kind: str, session_id: str, order_id: str, amount: int = 500, currency: str = 'usd', status: str = 'paid', intent: str = 'pi_1') -> bytes:
    obj = {'id': session_id, 'client_reference_id': order_id, 'amount_total': amount, 'currency': currency, 'payment_status': status, 'payment_intent': intent}
    identifier = 'evt_' + hashlib.sha256(json.dumps([kind, obj], sort_keys=True).encode()).hexdigest()[:24]
    return json.dumps({'id': identifier, 'type': kind, 'data': {'object': obj}}).encode()


@pytest.fixture
def shop(tmp_path):
    fake = FakeStripe()
    settings = replace(Settings(data_dir=tmp_path, access_token=HOUSEHOLD), stripe_secret_key=SECRET_KEY, stripe_webhook_secret=WEBHOOK_SECRET, public_url=PUBLIC)
    app = create_app(settings, stripe_transport=httpx.MockTransport(fake))
    with TestClient(app) as client:
        world = World(client, app)
        world.fake = fake
        admin = world.admin()
        client.put('/api/admin/settings', json={'storage_enabled': True, 'storage_paid_required': True, 'payments_enabled': True}, headers=admin)
        world.admin_head = admin
        world.add('shopper')
        world.user = world.token('shopper')
        world.paid_plan = world.plan(admin, 'Pro', 500, 30, price_minor=500, currency='usd')
        yield world


def start(shop, plan=None, headers=None):
    return shop.client.post('/api/me/checkout', json={'plan_id': (plan or shop.paid_plan)['id']}, headers=headers or shop.user)


def pay(shop, order_id, session_id='cs_test_1', **kwargs):
    body = event(kwargs.pop('kind', 'checkout.session.completed'), session_id, order_id, **kwargs)
    return shop.client.post('/api/payments/stripe/webhook', content=body, headers=signed(body))


def me(shop):
    return shop.client.get('/api/me', headers=shop.user).json()


# --- the signature ---------------------------------------------------------------------------------------------------
def test_signature_accepts_only_a_fresh_untampered_message_from_the_right_secret():
    body = b'{"x":1}'
    header = signed(body)['Stripe-Signature']
    assert payments.verify_signature(body, header, WEBHOOK_SECRET)
    assert not payments.verify_signature(body + b' ', header, WEBHOOK_SECRET)
    assert not payments.verify_signature(body, header, 'whsec_other')
    assert not payments.verify_signature(body, signed(body, at=time.time() - 3600)['Stripe-Signature'], WEBHOOK_SECRET)  # a captured message cannot be replayed later
    assert not payments.verify_signature(body, signed(body, at=time.time() + 3600)['Stripe-Signature'], WEBHOOK_SECRET)
    for bad in ('', 'garbage', 't=abc,v1=00', 't=1', 'v1=' + '0' * 64):
        assert not payments.verify_signature(body, bad, WEBHOOK_SECRET)
    assert not payments.verify_signature(body, header, '')  # no secret configured: nothing verifies
    # Stripe may send several v1 values during a secret rotation; any matching one is enough.
    assert payments.verify_signature(body, header + ',v1=' + '0' * 64, WEBHOOK_SECRET)


def test_price_validation():
    assert payments.validate_price(0, '') == (0, '')
    assert payments.validate_price(500, 'USD') == (500, 'usd')
    for amount, currency in ((0, 'usd'), (500, ''), (500, 'xyz'), (-1, 'usd'), (10 ** 10, 'usd')):
        with pytest.raises(ValueError):
            payments.validate_price(amount, currency)


# --- off by default, and when keys are missing -------------------------------------------------------------------------
def test_payments_are_off_by_default_and_the_webhook_hides(world):
    assert world.client.get('/api/public/config').json()['payments']['enabled'] is False
    world.add('someone')
    assert world.client.post('/api/me/checkout', json={'plan_id': 'x'}, headers=world.token('someone')).status_code == 409
    body = b'{}'
    assert world.client.post('/api/payments/stripe/webhook', content=body, headers=signed(body)).status_code == 404


def test_enabled_in_the_console_but_no_keys_still_means_off(world):
    admin = world.admin()
    world.client.put('/api/admin/settings', json={'payments_enabled': True}, headers=admin)
    assert world.client.get('/api/public/config').json()['payments']['enabled'] is False
    flags = world.client.get('/api/admin/settings', headers=admin).json()['secrets_configured']
    assert flags['payments_ready'] is False and flags['stripe_secret_key'] is False


def test_the_public_address_must_be_https_or_local(tmp_path):
    for url, ready in ((PUBLIC, True), ('http://localhost:8000', True), ('http://yixu.example.org', False), ('https://yixu.example.org/path', False), ('', False)):
        assert payments.Stripe(SECRET_KEY, WEBHOOK_SECRET, url).ready is ready
    assert not payments.Stripe('', WEBHOOK_SECRET, PUBLIC).ready and not payments.Stripe(SECRET_KEY, '', PUBLIC).ready


def test_keys_never_appear_in_any_response_or_the_audit_log(shop, tmp_path):
    shop.client.get('/api/public/config')
    texts = [shop.client.get('/api/admin/settings', headers=shop.admin_head).text, shop.client.get('/api/public/config').text, start(shop).text]
    pay(shop, shop.client.get('/api/me', headers=shop.user).json()['orders'][0]['id'])
    texts.append(shop.client.get('/api/admin/audit?tail=500', headers=shop.admin_head).text)
    for text in texts:
        assert SECRET_KEY not in text and WEBHOOK_SECRET not in text


# --- starting a payment ---------------------------------------------------------------------------------------------
def test_checkout_sends_stripe_the_plan_price_and_returns_only_the_payment_page(shop):
    response = start(shop)
    assert response.status_code == 201
    body = response.json()
    assert body['url'] == 'https://checkout.stripe.com/c/pay/cs_test_1'
    request, form = shop.fake.requests[0], shop.fake.form()
    assert str(request.url) == 'https://api.stripe.com/v1/checkout/sessions'
    assert request.headers['authorization'] == f'Bearer {SECRET_KEY}'
    assert request.headers['idempotency-key'] == f'yixu-order-{body["order_id"]}'
    assert form['mode'] == 'payment' and form['client_reference_id'] == body['order_id']
    assert form['line_items[0][price_data][unit_amount]'] == '500' and form['line_items[0][price_data][currency]'] == 'usd'
    assert form['success_url'] == PUBLIC + '/?payment=success' and form['cancel_url'] == PUBLIC + '/?payment=canceled'
    order = me(shop)['orders'][0]
    assert order['status'] == 'pending' and order['provider'] == 'stripe' and order['amount_minor'] == 500
    assert me(shop)['entitlement']['plan'] is None  # asking to pay grants nothing


def test_the_price_comes_from_the_server_never_from_the_client(shop):
    response = shop.client.post('/api/me/checkout', json={'plan_id': shop.paid_plan['id'], 'amount': 1}, headers=shop.user)
    assert response.status_code == 422  # unknown fields are refused
    start(shop)
    assert shop.fake.form()['line_items[0][price_data][unit_amount]'] == '500'


def test_plans_without_a_price_or_inactive_cannot_be_paid_online(shop):
    free = shop.plan(shop.admin_head, 'Manual', 10, 30)
    assert start(shop, free).status_code == 409 and start(shop, free).json()['detail']['code'] == 'not_payable_online'
    shop.client.patch(f'/api/admin/plans/{shop.paid_plan["id"]}', json={'active': False}, headers=shop.admin_head)
    assert start(shop).status_code == 409 and shop.fake.requests == []


def test_checkout_needs_a_signed_in_user_not_the_household_token(shop):
    assert shop.client.post('/api/me/checkout', json={'plan_id': shop.paid_plan['id']}, headers=HEAD).status_code in (401, 403)
    assert shop.client.post('/api/me/checkout', json={'plan_id': shop.paid_plan['id']}).status_code in (401, 403)


def test_a_pending_manual_application_blocks_online_payment_and_a_second_checkout_replaces_the_first(shop):
    shop.client.post('/api/me/orders', json={'plan_id': shop.paid_plan['id']}, headers=shop.user)
    assert start(shop).status_code == 409
    shop.client.delete(f'/api/me/orders/{me(shop)["orders"][0]["id"]}', headers=shop.user)
    first, second = start(shop).json(), start(shop).json()
    orders = {o['id']: o['status'] for o in me(shop)['orders']}
    assert orders[first['order_id']] == 'canceled' and orders[second['order_id']] == 'pending'


@pytest.mark.parametrize('mode', ['rejects', 'down', 'foreign-host'])
def test_when_stripe_fails_the_order_is_withdrawn_and_nothing_leaks(shop, mode):
    if mode == 'rejects':
        shop.fake.status = 401
    elif mode == 'down':
        shop.fake.status = -1
    else:
        shop.fake.url_host = 'evil.example.com'
    response = start(shop)
    assert response.status_code == 502 and response.json()['detail']['code'] == 'payment_unavailable'
    assert SECRET_KEY not in response.text and 'full body' not in response.text
    assert [o['status'] for o in me(shop)['orders']] == ['canceled']


def test_checkout_is_rate_limited(shop):
    codes = [start(shop).status_code for _ in range(12)]
    assert 429 in codes


# --- the webhook ------------------------------------------------------------------------------------------------------
def test_a_signed_payment_grants_the_plan_exactly_once(shop):
    order = start(shop).json()['order_id']
    assert pay(shop, order).status_code == 200
    result = me(shop)
    assert result['orders'][0]['status'] == 'paid' and result['orders'][0]['decided_by'] == 'stripe'
    assert result['entitlement']['state'] == 'active' and result['entitlement']['plan']['name'] == 'Pro'
    expires = result['user'] and result['entitlement']['plan_expires_at']
    assert pay(shop, order).status_code == 200  # Stripe delivers at least once: a repeat changes nothing.
    again = me(shop)['entitlement']
    assert again['plan_expires_at'] == expires and len([o for o in me(shop)['orders'] if o['status'] == 'paid']) == 1


def test_forged_stale_or_unsigned_webhooks_change_nothing(shop):
    order = start(shop).json()['order_id']
    body = event('checkout.session.completed', 'cs_test_1', order)
    for headers in ({}, {'Stripe-Signature': 'nonsense'}, signed(body, secret='whsec_attacker'), signed(body, at=time.time() - 3600)):
        assert shop.client.post('/api/payments/stripe/webhook', content=body, headers=headers).status_code == 400
    assert me(shop)['orders'][0]['status'] == 'pending' and me(shop)['entitlement']['plan'] is None


def test_bad_webhooks_do_not_count_as_wrong_access_tokens(shop):
    for _ in range(30):
        shop.client.post('/api/payments/stripe/webhook', content=b'{}', headers={'Stripe-Signature': 'x'})
    assert shop.client.get('/api/me', headers=shop.user).status_code == 200
    assert shop.client.get('/api/capabilities').status_code == 401  # a plain wrong request is still just 401, not locked out by the webhook noise


def test_a_payment_for_a_different_amount_or_currency_or_session_is_not_honoured(shop):
    order = start(shop).json()['order_id']
    pay(shop, order, amount=1)
    pay(shop, order, currency='eur')
    pay(shop, order, session_id='cs_test_other')
    pay(shop, 'no-such-order')
    pay(shop, order, status='unpaid')
    assert me(shop)['orders'][0]['status'] == 'pending' and me(shop)['entitlement']['plan'] is None
    events = shop.client.get('/api/admin/audit?tail=100', headers=shop.admin_head).json()['events']
    results = [e.get('result') for e in events if e.get('event') == 'payment_event' or e.get('type') == 'payment_event']
    assert 'amount_mismatch' in results and 'unknown_order' in results and 'not_paid' in results


def test_a_delayed_payment_method_completes_later(shop):
    order = start(shop).json()['order_id']
    pay(shop, order, status='unpaid')
    assert me(shop)['entitlement']['plan'] is None
    pay(shop, order, kind='checkout.session.async_payment_succeeded')
    assert me(shop)['entitlement']['state'] == 'active'


def test_an_expired_payment_page_cancels_the_order_but_a_later_payment_still_counts(shop):
    order = start(shop).json()['order_id']
    pay(shop, order, kind='checkout.session.expired')
    assert me(shop)['orders'][0]['status'] == 'canceled'
    pay(shop, order)  # the money did arrive: the person gets what they paid for
    assert me(shop)['orders'][0]['status'] == 'paid' and me(shop)['entitlement']['state'] == 'active'


def test_renewing_online_extends_from_the_current_expiry(shop, warp):
    first = start(shop).json()['order_id']
    pay(shop, first)
    before = me(shop)['entitlement']['plan_expires_at']
    second = start(shop).json()['order_id']
    pay(shop, second, session_id='cs_test_2')
    after = me(shop)['entitlement']['plan_expires_at']
    assert after > before


def test_an_administrator_confirming_first_means_the_later_webhook_is_a_no_op(shop):
    order = start(shop).json()['order_id']
    shop.client.post(f'/api/admin/orders/{order}/confirm', headers=shop.admin_head)
    expires = me(shop)['entitlement']['plan_expires_at']
    pay(shop, order)
    assert me(shop)['entitlement']['plan_expires_at'] == expires


def test_unrelated_events_and_garbage_are_acknowledged_or_refused_cleanly(shop):
    body = json.dumps({'type': 'charge.refunded', 'data': {'object': {}}}).encode()
    assert shop.client.post('/api/payments/stripe/webhook', content=body, headers=signed(body)).json() == {'received': True}
    junk = b'not json'
    assert shop.client.post('/api/payments/stripe/webhook', content=junk, headers=signed(junk)).status_code == 400
    big = b'{"pad":"' + b'x' * 70_000 + b'"}'
    assert shop.client.post('/api/payments/stripe/webhook', content=big, headers=signed(big)).status_code in (413, 400)


def test_switching_payments_off_stops_checkout_but_keeps_existing_order_webhooks(shop):
    order = start(shop).json()['order_id']
    shop.client.put('/api/admin/settings', json={'payments_enabled': False}, headers=shop.admin_head)
    assert pay(shop, order).status_code == 200
    assert start(shop).status_code == 409
    assert me(shop)['orders'][0]['status'] == 'paid'
    assert entitlement(shop)['state'] == 'active'


def test_switching_payments_off_keeps_existing_refund_webhooks(shop):
    paid_order(shop)
    shop.client.put('/api/admin/settings', json={'payments_enabled': False}, headers=shop.admin_head)
    assert charge_refunded(shop).status_code == 200
    assert entitlement(shop)['state'] == 'unpaid'
    assert me(shop)['orders'][0]['refunded_at']


# --- plan prices in the console API -------------------------------------------------------------------------------------
def test_plan_prices_are_validated_and_listed(shop):
    admin = shop.admin_head
    assert shop.client.post('/api/admin/plans', json={'name': 'X', 'quota_mb': 1, 'duration_days': 1, 'price_minor': 100, 'currency': 'xyz'}, headers=admin).status_code == 422
    assert shop.client.post('/api/admin/plans', json={'name': 'X', 'quota_mb': 1, 'duration_days': 1, 'price_minor': 100}, headers=admin).status_code == 422
    assert shop.client.patch(f'/api/admin/plans/{shop.paid_plan["id"]}', json={'price_minor': 0}, headers=admin).status_code == 422  # currency left behind without a price
    ok = shop.client.patch(f'/api/admin/plans/{shop.paid_plan["id"]}', json={'price_minor': 900, 'currency': 'EUR'}, headers=admin).json()['plan']
    assert ok['price_minor'] == 900 and ok['currency'] == 'eur' and ok['payable_online'] is True
    public = shop.client.get('/api/public/config').json()['plans'][0]
    assert public['payable_online'] is True


def test_an_older_database_gains_the_payment_columns_and_keeps_its_rows(tmp_path):
    path = tmp_path / 'v5.db'
    connection = sqlite3.connect(path)
    connection.executescript("""
        CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, last_login_at TEXT, plan_id TEXT, plan_expires_at TEXT, quota_override_bytes INTEGER, deleted_at TEXT);
        CREATE TABLE plans (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price_text TEXT NOT NULL DEFAULT '', quota_bytes INTEGER NOT NULL, duration_days INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
        CREATE TABLE orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan_id TEXT NOT NULL, plan_name TEXT NOT NULL, price_text TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, source TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT);
        INSERT INTO plans(id,name,quota_bytes,created_at) VALUES ('p1','Old',1,'2026-01-01T00:00:00Z');
        PRAGMA user_version=5;
    """)
    connection.close()
    database = Database(path)
    assert database.one('PRAGMA user_version')[0] == 10
    plan = database.one('SELECT * FROM plans WHERE id=?', ('p1',))
    assert plan['name'] == 'Old' and plan['price_minor'] == 0 and plan['currency'] == ''
    assert database.one("SELECT name FROM sqlite_master WHERE name='password_resets'") is not None
    Database(path)  # opening again is harmless


# --- one-time reset codes ---------------------------------------------------------------------------------------------
@pytest.fixture
def reset(world):
    world.admin_head = world.admin()
    world.add('forgetful')
    world.uid = world.state.accounts.by_username('forgetful')['id']
    return world


def issue(world) -> str:
    response = world.client.post(f'/api/admin/users/{world.uid}/reset-code', headers=world.admin_head)
    assert response.status_code == 200, response.text
    return response.json()['code']


def use(world, code: str, password: str = 'a brand new password', name: str = 'forgetful'):
    return world.client.post('/api/auth/reset-password', json={'username': name, 'code': code, 'new_password': password})


def test_a_reset_code_sets_a_new_password_once_and_ends_old_sessions(reset):
    old_session = reset.token('forgetful')
    code = issue(reset)
    assert use(reset, code).status_code == 204
    assert reset.login('forgetful', PASSWORD).status_code == 401
    assert reset.login('forgetful', 'a brand new password').status_code == 200
    assert reset.client.get('/api/me', headers=old_session).status_code == 401
    assert use(reset, code, 'another new password').status_code == 422  # single use


def test_the_code_works_with_spaces_dashes_and_lower_case_like_other_codes(reset):
    code = issue(reset)
    assert use(reset, code.lower().replace('-', ' ')).status_code == 204


def test_codes_expire_after_an_hour(reset, warp):
    code = issue(reset)
    warp(minutes=61)
    assert use(reset, code).status_code == 422


def test_five_wrong_guesses_burn_the_code(reset):
    code = issue(reset)
    for _ in range(5):
        assert use(reset, 'AAAA-BBBB-CCCC').status_code == 422
    assert use(reset, code).status_code == 422
    assert reset.login('forgetful', PASSWORD).status_code == 200  # nothing changed


def test_every_failure_looks_the_same(reset):
    issue(reset)
    unknown = use(reset, 'AAAA-BBBB-CCCC', name='nobody-here')
    wrong = use(reset, 'AAAA-BBBB-CCCC')
    admin = use(reset, 'AAAA-BBBB-CCCC', name='boss')
    assert unknown.status_code == wrong.status_code == admin.status_code == 422
    assert unknown.json() == wrong.json() == admin.json()


def test_a_weak_new_password_does_not_spend_the_code(reset):
    code = issue(reset)
    assert use(reset, code, 'short').status_code == 422
    assert use(reset, code).status_code == 204


def test_a_new_code_replaces_the_old_one(reset):
    first, second = issue(reset), issue(reset)
    assert use(reset, first).status_code == 422
    assert use(reset, second).status_code == 204


def test_changing_the_password_otherwise_cancels_a_pending_code(reset):
    code = issue(reset)
    reset.client.post(f'/api/admin/users/{reset.uid}/password', json={'new_password': 'set by the administrator'}, headers=reset.admin_head)
    assert use(reset, code).status_code == 422


def test_codes_are_stored_hashed_and_never_logged(reset, tmp_path):
    code = issue(reset)
    row = reset.state.database.one('SELECT * FROM password_resets WHERE user_id=?', (reset.uid,))
    assert code not in json.dumps(dict(row)) and len(row['code_hash']) == 64
    use(reset, code)
    audit = reset.client.get('/api/admin/audit?tail=500', headers=reset.admin_head).text
    assert code not in audit and 'a brand new password' not in audit and 'user.reset_code' in audit


def test_who_may_issue_codes_and_for_whom(reset):
    boss_id = reset.state.accounts.by_username('boss')['id']
    assert reset.client.post(f'/api/admin/users/{boss_id}/reset-code', headers=reset.admin_head).status_code == 409  # administrators use the command line
    assert reset.client.post(f'/api/admin/users/{reset.uid}/reset-code', headers=reset.token('forgetful')).status_code == 403
    assert reset.client.post(f'/api/admin/users/{reset.uid}/reset-code', headers=HEAD).status_code in (401, 403)
    reset.client.patch(f'/api/admin/users/{reset.uid}', json={'status': 'disabled'}, headers=reset.admin_head)
    assert reset.client.post(f'/api/admin/users/{reset.uid}/reset-code', headers=reset.admin_head).status_code == 409


def test_disabling_the_account_cancels_a_pending_code(reset):
    code = issue(reset)
    reset.client.patch(f'/api/admin/users/{reset.uid}', json={'status': 'disabled'}, headers=reset.admin_head)
    reset.client.patch(f'/api/admin/users/{reset.uid}', json={'status': 'active'}, headers=reset.admin_head)
    assert use(reset, code).status_code == 422


def test_a_reset_also_lifts_a_login_lockout(reset):
    for _ in range(5):
        reset.login('forgetful', 'wrong wrong wrong')
    assert reset.login('forgetful', PASSWORD).status_code == 429
    assert use(reset, issue(reset)).status_code == 204
    assert reset.login('forgetful', 'a brand new password').status_code == 200


def test_guessing_resets_is_limited_per_username(reset):
    codes = [use(reset, f'AAAA-BBBB-CC{i:02d}'.replace('-', '')[:12]).status_code for i in range(12)]
    assert 429 in codes


def test_resetting_never_touches_the_storage_password_envelope(reset):
    reset.client.put('/api/admin/settings', json={'storage_enabled': True, 'free_quota_mb': 5, 'storage_paid_required': False}, headers=reset.admin_head)
    token = reset.token('forgetful')
    envelope = {'v': 1, 'kdf': 'pbkdf2-sha256', 'iterations': 250000, 'salt': 'ab' * 16, 'nonce': 'cd' * 12, 'wrapped': 'ef' * 32}
    assert reset.client.put('/api/vault/key', json={'envelope': envelope, 'expected_version': 0}, headers=token).status_code == 200
    use(reset, issue(reset))
    after = reset.client.get('/api/vault/key', headers=reset.token('forgetful', 'a brand new password')).json()
    assert after['envelope'] == envelope


# --- refunds and taking a plan back ------------------------------------------------------------------------------------
def charge_refunded(shop, intent='pi_1', amount=500, refunded=500, flag=None):
    obj = {'id': 'ch_1', 'payment_intent': intent, 'amount': amount, 'amount_refunded': refunded, 'refunded': refunded >= amount if flag is None else flag}
    identifier = 'evt_r_' + hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:24]
    body = json.dumps({'id': identifier, 'type': 'charge.refunded', 'data': {'object': obj}}).encode()
    return shop.client.post('/api/payments/stripe/webhook', content=body, headers=signed(body))


def paid_order(shop, n=1):
    order = start(shop).json()['order_id']
    pay(shop, order, session_id=f'cs_test_{n}', intent=f'pi_{n}')
    return order


def entitlement(shop):
    return me(shop)['entitlement']


def test_a_full_refund_takes_the_plan_back_and_marks_the_order(shop):
    order = paid_order(shop)
    assert entitlement(shop)['state'] == 'active'
    assert charge_refunded(shop).status_code == 200
    assert entitlement(shop)['plan'] is None and entitlement(shop)['state'] == 'unpaid'
    shown = next(o for o in me(shop)['orders'] if o['id'] == order)
    assert shown['refunded_at'] and shown['status'] == 'paid'
    charge_refunded(shop)  # Stripe repeats events: nothing more happens
    assert entitlement(shop)['plan'] is None


def test_a_partial_refund_changes_nothing(shop):
    paid_order(shop)
    charge_refunded(shop, refunded=100)
    assert entitlement(shop)['state'] == 'active'
    assert all(not o['refunded_at'] for o in me(shop)['orders'])


def test_refunding_one_of_two_renewals_only_removes_that_share(shop):
    paid_order(shop, 1)
    paid_order(shop, 2)
    two = entitlement(shop)['plan_expires_at']
    charge_refunded(shop, intent='pi_2')
    one = entitlement(shop)
    assert one['state'] == 'active' and one['plan_expires_at'] < two
    from datetime import datetime
    assert 29 <= (datetime.fromisoformat(two.replace('Z', '+00:00')) - datetime.fromisoformat(one['plan_expires_at'].replace('Z', '+00:00'))).days <= 30
    charge_refunded(shop, intent='pi_1')
    assert entitlement(shop)['plan'] is None


def test_a_refund_for_an_old_plan_leaves_a_newer_plan_alone(shop):
    paid_order(shop, 1)
    other = shop.plan(shop.admin_head, 'Other', 10, 30, price_minor=300, currency='usd')
    order = start(shop, other).json()['order_id']
    pay(shop, order, session_id='cs_test_2', intent='pi_2', amount=300)
    charge_refunded(shop, intent='pi_1')
    assert entitlement(shop)['plan']['name'] == 'Other'


def test_refund_events_for_unknown_or_missing_payments_are_acknowledged_and_harmless(shop):
    paid_order(shop)
    assert charge_refunded(shop, intent='pi_nobody').status_code == 200
    body = json.dumps({'type': 'charge.refunded', 'data': {'object': {}}}).encode()
    assert shop.client.post('/api/payments/stripe/webhook', content=body, headers=signed(body)).status_code == 200
    assert entitlement(shop)['state'] == 'active'


def test_an_unsigned_refund_event_does_nothing(shop):
    paid_order(shop)
    body = json.dumps({'type': 'charge.refunded', 'data': {'object': {'payment_intent': 'pi_1', 'amount': 500, 'amount_refunded': 500, 'refunded': True}}}).encode()
    assert shop.client.post('/api/payments/stripe/webhook', content=body, headers=signed(body, secret='whsec_attacker')).status_code == 400
    assert entitlement(shop)['state'] == 'active'


def test_an_administrator_can_record_a_refund_once(shop):
    admin = shop.admin_head
    shop.client.post('/api/me/orders', json={'plan_id': shop.paid_plan['id']}, headers=shop.user)
    order = me(shop)['orders'][0]['id']
    assert shop.client.post(f'/api/admin/orders/{order}/refund', headers=admin).status_code == 409  # still pending
    shop.client.post(f'/api/admin/orders/{order}/confirm', headers=admin)
    assert entitlement(shop)['state'] == 'active'
    assert shop.client.post(f'/api/admin/orders/{order}/refund', headers=shop.user).status_code == 403
    done = shop.client.post(f'/api/admin/orders/{order}/refund', headers=admin)
    assert done.status_code == 200 and done.json()['outcome'] == 'revoked' and done.json()['order']['refunded_at']
    assert entitlement(shop)['plan'] is None
    assert shop.client.post(f'/api/admin/orders/{order}/refund', headers=admin).status_code == 409
    assert shop.client.post('/api/admin/orders/nope/refund', headers=admin).status_code == 404
    assert 'order.refund' in shop.client.get('/api/admin/audit?tail=100', headers=admin).text


def test_revoking_a_plan_keeps_the_data_readable(shop):
    admin = shop.admin_head
    paid_order(shop)
    envelope = {'v': 1, 'kdf': 'pbkdf2-sha256', 'iterations': 250000, 'salt': 'ab' * 16, 'nonce': 'cd' * 12, 'wrapped': 'ef' * 32}
    shop.client.put('/api/vault/key', json={'envelope': envelope, 'expected_version': 0}, headers=shop.user)
    assert shop.client.put('/api/vault/blobs/keep-me', content=b'ciphertext', headers=shop.user).status_code == 201
    uid = shop.state.accounts.by_username('shopper')['id']
    assert shop.client.post(f'/api/admin/users/{uid}/revoke-plan', headers=shop.user).status_code == 403
    assert shop.client.post(f'/api/admin/users/{uid}/revoke-plan', headers=admin).status_code == 200
    assert entitlement(shop)['plan'] is None and entitlement(shop)['can_write'] is False
    assert shop.client.get('/api/vault/blobs/keep-me', headers=shop.user).content == b'ciphertext'  # nothing is deleted
    assert shop.client.post('/api/admin/users/nope/revoke-plan', headers=admin).status_code == 404
