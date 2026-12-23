"""Online payment through Stripe Checkout. Optional and off by default.

The app never sees card details: the person is sent to a page hosted by Stripe, and Stripe tells this server (a signed
webhook) when the money arrived. Only that signed message turns an order into "paid" and grants the plan; the page the
person returns to proves nothing. Secrets come from environment variables / secret files, never from the database.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
import sqlite3
from typing import Any
from urllib.parse import urlparse

import httpx

from . import clock
from .database import Database

API_BASE = 'https://api.stripe.com'
SIGNATURE_TOLERANCE_SECONDS = 300
# Currencies with a fixed, known number of decimals. Others are refused rather than guessed.
CURRENCIES = {'usd': 2, 'eur': 2, 'gbp': 2, 'cny': 2, 'hkd': 2, 'sgd': 2, 'aud': 2, 'cad': 2, 'jpy': 0}
MAX_AMOUNT_MINOR = 100_000_000  # far above any plan, far below anything a payment API would take


class PaymentError(Exception):
    """A payment-service failure with a short, safe reason. Never carries a response body or a key."""


def validate_price(price_minor: int, currency: str) -> tuple[int, str]:
    """(amount in the smallest unit, lower-case currency) or ValueError. A price of 0 means "not sold online"."""
    currency = (currency or '').strip().lower()
    if price_minor == 0 and not currency:
        return 0, ''
    if currency not in CURRENCIES:
        raise ValueError('币种只支持：' + '、'.join(sorted(c.upper() for c in CURRENCIES)))
    if not 0 < price_minor <= MAX_AMOUNT_MINOR:
        raise ValueError('在线支付的价格需要大于 0。')
    return price_minor, currency


def parse_signature(header: str) -> tuple[int, list[str]] | None:
    timestamp, signatures = None, []
    for part in header.split(','):
        key, _, value = part.strip().partition('=')
        if key == 't' and re.fullmatch(r'[0-9]{1,12}', value):  # str.isdigit() also accepts characters int() rejects; keep it plain ASCII and short
            timestamp = int(value)
        elif key == 'v1' and re.fullmatch(r'[0-9a-f]{64}', value):
            signatures.append(value)
    return (timestamp, signatures) if timestamp is not None and signatures else None


def verify_signature(payload: bytes, header: str, secret: str, now: float | None = None) -> bool:
    """Stripe's scheme: HMAC-SHA256 over "<timestamp>.<raw body>" with the webhook secret, compared in constant time, and
    the timestamp must be recent so a captured message cannot be replayed later."""
    parsed = parse_signature(header or '')
    if parsed is None or not secret:
        return False
    timestamp, signatures = parsed
    if abs((now if now is not None else time.time()) - timestamp) > SIGNATURE_TOLERANCE_SECONDS:
        return False
    expected = hmac.new(secret.encode(), f'{timestamp}.'.encode() + payload, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(expected, candidate) for candidate in signatures)


class Stripe:
    def __init__(self, secret_key: str, webhook_secret: str, public_url: str, transport: httpx.BaseTransport | None = None, timeout: float = 20.0):
        self.secret_key, self.webhook_secret, self.public_url = secret_key, webhook_secret, public_url.rstrip('/')
        self._transport, self._timeout = transport, timeout

    @property
    def ready(self) -> bool:
        parsed = urlparse(self.public_url)
        safe_origin = parsed.scheme == 'https' or (parsed.scheme == 'http' and parsed.hostname in ('localhost', '127.0.0.1'))
        return bool(self.secret_key and self.webhook_secret and self.public_url and safe_origin and parsed.hostname and not parsed.path.strip('/') and not parsed.query)

    def create_checkout(self, order_id: str, plan_name: str, amount_minor: int, currency: str, nonce: str = '') -> dict[str, str]:
        """{'id': session id, 'url': page to send the person to}. One order is one Checkout session (the order id is the idempotency key)."""
        form = {
            'mode': 'payment', 'client_reference_id': order_id, 'metadata[order_id]': order_id,
            'success_url': f'{self.public_url}/?payment=success', 'cancel_url': f'{self.public_url}/?payment=canceled',
            'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': currency,
            'line_items[0][price_data][unit_amount]': str(amount_minor), 'line_items[0][price_data][product_data][name]': plan_name[:120] or '套餐',
        }
        if nonce:
            form['metadata[yixu_nonce]'] = nonce
        try:
            with httpx.Client(timeout=self._timeout, follow_redirects=False, trust_env=False, transport=self._transport) as client:
                response = client.post(f'{API_BASE}/v1/checkout/sessions', data=form, headers={'Authorization': f'Bearer {self.secret_key}', 'Idempotency-Key': f'yixu-order-{order_id}'})
        except httpx.HTTPError as error:
            raise PaymentError('连不上支付服务。') from error
        try:
            body: Any = response.json()
        except ValueError:
            body = {}
        if response.status_code != 200 or not isinstance(body, dict):
            err = body.get('error') if isinstance(body, dict) else None
            code = (err.get('code') or err.get('type')) if isinstance(err, dict) else None
            raise PaymentError(f'支付服务拒绝了这次请求（{str(code or response.status_code)[:60]}）。')
        url, session_id = body.get('url'), body.get('id')
        host = urlparse(url).hostname if isinstance(url, str) else None
        if not isinstance(session_id, str) or not session_id.startswith('cs_') or not host or not (host == 'stripe.com' or host.endswith('.stripe.com')) or urlparse(url).scheme != 'https':
            raise PaymentError('支付服务返回了意料之外的内容。')
        return {'id': session_id, 'url': url}


def fulfil(database: Database, event: dict) -> dict[str, str]:
    """Durably accept a verified event before acknowledging it, retaining unmatched events for reconciliation."""
    data = event.get('data')
    source = data.get('object') if isinstance(data, dict) else None
    fields = ('id', 'client_reference_id', 'amount_total', 'currency', 'payment_status', 'payment_intent', 'amount', 'amount_refunded', 'refunded')
    obj = {key: source[key] for key in fields if key in source} if isinstance(source, dict) else {}
    metadata = source.get('metadata') if isinstance(source, dict) else None
    if isinstance(metadata, dict):
        obj['metadata'] = {key: metadata[key] for key in ('order_id', 'yixu_nonce') if key in metadata}
    saved = {'type': event.get('type'), 'data': {'object': obj}}
    payload = json.dumps(saved, sort_keys=True, separators=(',', ':'))
    identifier = event.get('id')
    if not isinstance(identifier, str) or not 1 <= len(identifier) <= 200:
        identifier = 'sha256:' + hashlib.sha256(payload.encode()).hexdigest()
    stamp = clock.now_iso()
    with database.transaction() as conn:
        previous = conn.execute('SELECT * FROM payment_events WHERE id=?', (identifier,)).fetchone()
        if previous and previous['payload'] != payload:
            return {'result': 'event_id_conflict'}
        if previous and previous['status'] == 'processed':
            return {'result': 'duplicate'}
        order_id = obj.get('client_reference_id') if isinstance(obj.get('client_reference_id'), str) else ''
        intent = obj.get('payment_intent') if isinstance(obj.get('payment_intent'), str) else ''
        conn.execute('''INSERT OR IGNORE INTO payment_events(id,payload,received_at,updated_at,order_id,payment_ref)
                        VALUES (?,?,?,?,?,?)''', (identifier, payload, stamp, stamp, order_id, intent))
        outcome = _apply(conn, saved)
        _record_result(conn, identifier, outcome)
    reconcile(database)
    return outcome


def _record_result(conn: sqlite3.Connection, identifier: str, outcome: dict) -> None:
    pending = outcome['result'] in ('unknown_order', 'plan_missing')
    conn.execute('UPDATE payment_events SET status=?,result=?,updated_at=?,attempts=attempts+1 WHERE id=?',
                 ('pending' if pending else 'processed', outcome['result'], clock.now_iso(), identifier))


def reconcile(database: Database, limit: int = 100) -> int:
    processed = 0
    for _round in range(2):
        with database.transaction() as conn:
            rows = conn.execute('''SELECT e.* FROM payment_events e WHERE e.status='pending' AND (
                EXISTS (SELECT 1 FROM orders o WHERE o.provider='stripe' AND o.id=e.order_id AND
                    ((o.provider_ref<>'' AND o.provider_ref=json_extract(e.payload,'$.data.object.id'))
                     OR (o.provider_ref='' AND o.checkout_nonce<>'' AND json_extract(e.payload,'$.data.object.metadata.yixu_nonce')=o.checkout_nonce)))
                OR EXISTS (SELECT 1 FROM orders o WHERE o.provider='stripe' AND o.payment_ref<>'' AND o.payment_ref=e.payment_ref))
                ORDER BY e.attempts,e.received_at LIMIT ?''', (limit,)).fetchall()
            progress = 0
            for row in rows:
                outcome = _apply(conn, json.loads(row['payload']))
                _record_result(conn, row['id'], outcome)
                if outcome['result'] not in ('unknown_order', 'plan_missing'):
                    progress += 1
            processed += progress
        if not progress:
            break
    return processed


def _apply(conn: sqlite3.Connection, event: dict) -> dict[str, str]:
    kind = event.get('type')
    obj = (event.get('data') or {}).get('object')
    if kind == 'charge.refunded' and isinstance(obj, dict):
        return _refund(conn, obj)
    if kind not in ('checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired') or not isinstance(obj, dict):
        return {'result': 'ignored'}
    session_id, order_id = obj.get('id'), obj.get('client_reference_id')
    if not isinstance(session_id, str) or not isinstance(order_id, str):
        return {'result': 'ignored'}
    order = conn.execute("SELECT * FROM orders WHERE id=? AND provider='stripe'", (order_id,)).fetchone()
    if order is None:
        return {'result': 'unknown_order', 'order': order_id}
    if order['provider_ref'] != session_id:
        metadata = obj.get('metadata') or {}
        nonce = metadata.get('yixu_nonce') if isinstance(metadata, dict) else None
        recovery = not order['provider_ref'] and isinstance(nonce, str) and re.fullmatch(r'[0-9a-f]{48}', nonce) and hmac.compare_digest(nonce, order['checkout_nonce']) and metadata.get('order_id') == order_id
        if not recovery or obj.get('amount_total') != order['amount_minor'] or str(obj.get('currency', '')).lower() != order['currency'] or not session_id.startswith('cs_'):
            return {'result': 'unknown_order', 'order': order_id}
        conn.execute("UPDATE orders SET provider_ref=? WHERE id=? AND provider_ref=''", (session_id, order_id))
    if kind == 'checkout.session.expired':
        if order['status'] == 'pending':
            conn.execute("UPDATE orders SET status='canceled', decided_at=?, decided_by='stripe' WHERE id=?", (clock.now_iso(), order_id))
        return {'result': 'expired', 'order': order_id}
    if obj.get('payment_status') != 'paid':
        return {'result': 'not_paid', 'order': order_id}
    if obj.get('amount_total') != order['amount_minor'] or str(obj.get('currency', '')).lower() != order['currency']:
        return {'result': 'amount_mismatch', 'order': order_id}
    intent = obj.get('payment_intent') if isinstance(obj.get('payment_intent'), str) else ''
    if order['status'] == 'paid':
        if not order['payment_ref']:
            conn.execute('UPDATE orders SET payment_ref=? WHERE id=?', (intent[:80], order_id))
        return {'result': 'duplicate', 'order': order_id}
    plan = conn.execute('SELECT * FROM plans WHERE id=?', (order['plan_id'],)).fetchone()
    if plan is None:
        return {'result': 'plan_missing', 'order': order_id}
    from .billing import Billing
    user = conn.execute('SELECT status,deleted_at FROM users WHERE id=?', (order['user_id'],)).fetchone()
    result = 'paid'
    if order['snapshot_legacy']:
        result = 'manual_review'
    elif user and user['status'] == 'active' and not user['deleted_at']:
        Billing._grant(conn, order['user_id'], plan, order['id'])
    else:
        result = 'paid_account_inactive'
    conn.execute("UPDATE orders SET status='paid', decided_at=?, decided_by='stripe', payment_ref=? WHERE id=?", (clock.now_iso(), intent[:80], order_id))
    return {'result': result, 'order': order_id, 'late': 'yes' if order['status'] != 'pending' else 'no'}


def _refund(conn: sqlite3.Connection, charge: dict) -> dict[str, str]:
    """A fully refunded payment takes the plan back. Partial refunds change nothing (the administrator decides what a partial refund means)."""
    from .billing import Billing
    intent = charge.get('payment_intent')
    if not isinstance(intent, str) or not intent:
        return {'result': 'ignored'}
    amount, refunded = charge.get('amount'), charge.get('amount_refunded')
    full = bool(charge.get('refunded')) or (isinstance(amount, int) and isinstance(refunded, int) and amount > 0 and refunded >= amount)
    order = conn.execute("SELECT * FROM orders WHERE provider='stripe' AND payment_ref=?", (intent,)).fetchone()
    if order is None:
        return {'result': 'unknown_order'}
    if not full:
        return {'result': 'partial_refund_ignored', 'order': order['id']}
    outcome = Billing.refund_in(conn, order)
    return {'result': 'refunded' if outcome != 'duplicate' else 'duplicate', 'order': order['id'], 'plan': outcome}


def parse_event(payload: bytes) -> dict | None:
    try:
        event = json.loads(payload)
    except ValueError:
        return None
    return event if isinstance(event, dict) else None
