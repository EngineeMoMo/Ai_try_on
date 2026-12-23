"""Plans, orders, codes and what a user is entitled to. Nothing here takes money itself.

An order becomes paid when an administrator confirms they received the money (or grants a plan directly), when a user
redeems a code the administrator issued, or when the payment service reports the payment (see payments.py).
"""
from __future__ import annotations

import hashlib
import secrets
import sqlite3
import uuid
from datetime import timedelta
from typing import Any

from . import clock
from .appsettings import get_all
from .database import Database
from .media import problem
from .ownership import require_active_owner
from .payments import validate_price

MB = 1024 * 1024
CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'  # No 0/O/1/I: codes get read out and typed by hand.


def public_plan(row) -> dict:
    return {'id': row['id'], 'name': row['name'], 'description': row['description'], 'price_text': row['price_text'],
            'quota_bytes': row['quota_bytes'], 'duration_days': row['duration_days'], 'active': bool(row['active']), 'sort': row['sort'],
            'price_minor': row['price_minor'], 'currency': row['currency'], 'payable_online': row['price_minor'] > 0 and bool(row['currency'])}


def public_order(row) -> dict:
    return {key: row[key] for key in ('id', 'user_id', 'plan_id', 'plan_name', 'price_text', 'status', 'source', 'note', 'created_at', 'decided_at', 'decided_by', 'provider', 'amount_minor', 'currency', 'refunded_at', 'duration_days', 'quota_bytes', 'snapshot_legacy')}


def normalise_code(code: str) -> str:
    return ''.join(c for c in code.upper() if c.isalnum())


def code_hash(code: str) -> str:
    return hashlib.sha256(normalise_code(code).encode()).hexdigest()


def new_code() -> str:
    raw = ''.join(secrets.choice(CODE_ALPHABET) for _ in range(12))
    return '-'.join(raw[i:i + 4] for i in range(0, 12, 4))


class Billing:
    def __init__(self, database: Database):
        self.database = database

    # -- plans ---------------------------------------------------------------------------------------------------
    def plans(self, active_only: bool = False) -> list[dict]:
        sql = 'SELECT * FROM plans' + (' WHERE active=1' if active_only else '') + ' ORDER BY sort, created_at'
        return [public_plan(r) for r in self.database.all(sql)]

    def plan(self, plan_id: str):
        row = self.database.one('SELECT * FROM plans WHERE id=?', (plan_id,))
        if row is None:
            problem(404, 'plan_not_found', '套餐不存在。')
        return row

    def create_plan(self, name: str, quota_bytes: int, duration_days: int, price_text: str = '', description: str = '', sort: int = 0, price_minor: int = 0, currency: str = '') -> dict:
        price_minor, currency = self._price(price_minor, currency)
        plan_id = uuid.uuid4().hex[:12]
        with self.database.transaction() as conn:
            conn.execute('INSERT INTO plans(id,name,description,price_text,quota_bytes,duration_days,active,sort,created_at,price_minor,currency) VALUES (?,?,?,?,?,?,1,?,?,?,?)', (plan_id, name, description, price_text, quota_bytes, duration_days, sort, clock.now_iso(), price_minor, currency))
        return public_plan(self.plan(plan_id))

    @staticmethod
    def _price(price_minor: int, currency: str) -> tuple[int, str]:
        try:
            return validate_price(price_minor, currency)
        except ValueError as error:
            problem(422, 'invalid_price', str(error))

    def update_plan(self, plan_id: str, patch: dict[str, Any]) -> dict:
        current = self.plan(plan_id)
        if 'price_minor' in patch or 'currency' in patch:
            patch['price_minor'], patch['currency'] = self._price(patch.get('price_minor', current['price_minor']), patch.get('currency', current['currency']))
        allowed = {'name', 'description', 'price_text', 'quota_bytes', 'duration_days', 'active', 'sort', 'price_minor', 'currency'}
        fields = {k: (int(v) if k == 'active' else v) for k, v in patch.items() if k in allowed}
        if fields:
            with self.database.transaction() as conn:
                conn.execute(f'UPDATE plans SET {", ".join(k + "=?" for k in fields)} WHERE id=?', (*fields.values(), plan_id))
        return public_plan(self.plan(plan_id))

    def delete_plan(self, plan_id: str) -> None:
        self.plan(plan_id)
        with self.database.transaction() as conn:
            if conn.execute('SELECT 1 FROM users WHERE plan_id=? LIMIT 1', (plan_id,)).fetchone() or conn.execute('SELECT 1 FROM orders WHERE plan_id=? LIMIT 1', (plan_id,)).fetchone() or conn.execute('SELECT 1 FROM codes WHERE plan_id=? LIMIT 1', (plan_id,)).fetchone():
                problem(409, 'plan_in_use', '这个套餐已有用户、订单或兑换码在用，不能删除。可以改为“下架”。')
            conn.execute('DELETE FROM plans WHERE id=?', (plan_id,))

    # -- granting --------------------------------------------------------------------------------------------------
    @staticmethod
    def _grant(conn: sqlite3.Connection, user_id: str, plan, order_id: str) -> str | None:
        require_active_owner(conn, user_id)
        user = conn.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
        order = conn.execute('SELECT * FROM orders WHERE id=?', (order_id,)).fetchone()
        if user is None or order is None:
            problem(404, 'user_not_found', '账号或订单不存在。')
        if conn.execute('SELECT 1 FROM order_grants WHERE order_id=?', (order_id,)).fetchone():
            return user['plan_expires_at']
        duration = order['duration_days']
        if order['snapshot_legacy'] or duration is None or order['quota_bytes'] is None:
            problem(409, 'legacy_order_review', '历史订单缺少权益快照，请人工核对原购买条款。')
        now = clock.now_dt()
        current = clock.parse(user['plan_expires_at'])
        same = user['plan_id'] == plan['id'] and (current is None or current > now)
        generation = user['plan_generation'] + (0 if same else 1)
        if not conn.execute('SELECT 1 FROM entitlement_periods WHERE user_id=? AND generation=?', (user_id, generation)).fetchone():
            quota = user['plan_quota_bytes'] if user['plan_quota_bytes'] is not None else plan['quota_bytes']
            conn.execute('''INSERT INTO entitlement_periods(user_id,generation,plan_id,started_at,baseline_expiry,baseline_permanent,baseline_quota)
                            VALUES (?,?,?,?,?,?,?)''', (user_id, generation, plan['id'], clock.iso(now), user['plan_expires_at'] if same else None, int(same and current is None), quota if same else 0))
        conn.execute('UPDATE users SET plan_id=?,plan_generation=? WHERE id=?', (plan['id'], generation, user_id))
        conn.execute('''INSERT INTO order_grants(order_id,user_id,plan_id,generation,duration_days,quota_bytes,granted_at)
                        VALUES (?,?,?,?,?,?,?)''', (order_id, user_id, plan['id'], generation, duration, order['quota_bytes'], clock.iso(now)))
        return Billing._recompute(conn, user_id, generation)

    @staticmethod
    def _recompute(conn: sqlite3.Connection, user_id: str, generation: int) -> str | None:
        period = conn.execute('SELECT * FROM entitlement_periods WHERE user_id=? AND generation=?', (user_id, generation)).fetchone()
        grants = conn.execute('SELECT * FROM order_grants WHERE user_id=? AND generation=? AND revoked_at IS NULL ORDER BY id', (user_id, generation)).fetchall()
        expiry = clock.parse(period['baseline_expiry']) or clock.parse(period['started_at'])
        permanent, quota = bool(period['baseline_permanent']), period['baseline_quota']
        for grant in grants:
            quota = grant['quota_bytes']
            if grant['duration_days'] == 0:
                permanent = True
            else:
                expiry += timedelta(days=grant['duration_days'])
        active = permanent or expiry > clock.now_dt()
        expires = None if permanent or not active else clock.iso(expiry)
        conn.execute('UPDATE users SET plan_id=?,plan_expires_at=?,plan_quota_bytes=? WHERE id=? AND plan_generation=?', (period['plan_id'] if active else None, expires, quota if active else None, user_id, generation))
        return expires

    def _record(self, conn: sqlite3.Connection, user_id: str, plan, status: str, source: str, note: str, decided_by: str | None) -> str:
        order_id, stamp = uuid.uuid4().hex, clock.now_iso()
        require_active_owner(conn, user_id)
        conn.execute('INSERT INTO orders(id,user_id,plan_id,plan_name,price_text,status,source,note,created_at,decided_at,decided_by,duration_days,quota_bytes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                     (order_id, user_id, plan['id'], plan['name'], plan['price_text'], status, source, note[:300], stamp, None if status == 'pending' else stamp, decided_by, plan['duration_days'], plan['quota_bytes']))
        return order_id

    def admin_grant(self, user_id: str, plan_id: str, note: str, admin_id: str) -> dict:
        plan = self.plan(plan_id)
        with self.database.transaction() as conn:
            if conn.execute('SELECT 1 FROM users WHERE id=?', (user_id,)).fetchone() is None:
                problem(404, 'user_not_found', '用户不存在。')
            order_id = self._record(conn, user_id, plan, 'paid', 'admin_grant', note, admin_id)
            self._grant(conn, user_id, plan, order_id)
        return public_order(self.database.one('SELECT * FROM orders WHERE id=?', (order_id,)))

    # -- orders -------------------------------------------------------------------------------------------------------
    def apply(self, user_id: str, plan_id: str, note: str) -> dict:
        plan = self.plan(plan_id)
        if not plan['active']:
            problem(409, 'plan_inactive', '这个套餐已下架。')
        with self.database.transaction() as conn:
            if conn.execute("SELECT 1 FROM orders WHERE user_id=? AND status='pending' LIMIT 1", (user_id,)).fetchone():
                problem(409, 'order_pending', '你已有一个待处理的申请，请等待管理员处理或先取消。')
            order_id = self._record(conn, user_id, plan, 'pending', 'application', note, None)
        return public_order(self.database.one('SELECT * FROM orders WHERE id=?', (order_id,)))

    # -- online payment ----------------------------------------------------------------------------------------------
    def begin_online_order(self, user_id: str, plan_id: str) -> dict:
        """A pending order for an online payment, priced from the plan as it is now. An earlier unpaid online order of this
        person is cancelled first (if its payment page is still paid later, the plan is still granted: see payments.fulfil)."""
        plan = self.plan(plan_id)
        if not plan['active']:
            problem(409, 'plan_inactive', '这个套餐已下架。')
        if plan['price_minor'] <= 0 or not plan['currency']:
            problem(409, 'not_payable_online', '这个套餐不支持在线支付，请申请开通或使用兑换码。')
        with self.database.transaction() as conn:
            if conn.execute("SELECT 1 FROM orders WHERE user_id=? AND status='pending' AND provider='' LIMIT 1", (user_id,)).fetchone():
                problem(409, 'order_pending', '你已有一个待处理的申请，请等待管理员处理或先取消。')
            conn.execute("UPDATE orders SET status='canceled', decided_at=?, decided_by=? WHERE user_id=? AND status='pending' AND provider='stripe'", (clock.now_iso(), user_id, user_id))
            order_id = self._record(conn, user_id, plan, 'pending', 'application', '在线支付', None)
            conn.execute("UPDATE orders SET provider='stripe', amount_minor=?, currency=?,checkout_nonce=? WHERE id=?", (plan['price_minor'], plan['currency'], secrets.token_hex(24), order_id))
        return {'order': public_order(self.database.one('SELECT * FROM orders WHERE id=?', (order_id,))), 'plan_name': plan['name']}

    @classmethod
    def refund_in(cls, conn: sqlite3.Connection, order) -> str:
        """Mark a paid order refunded and take back its plan. Returns what happened; safe to call twice."""
        if order['status'] != 'paid':
            return 'not_paid'
        if order['refunded_at']:
            return 'duplicate'
        grant = conn.execute('SELECT * FROM order_grants WHERE order_id=?', (order['id'],)).fetchone()
        user = conn.execute('SELECT * FROM users WHERE id=?', (order['user_id'],)).fetchone()
        if grant is None:
            outcome = 'manual_review' if order['snapshot_legacy'] else 'plan_changed'
        elif user is None or user['plan_generation'] != grant['generation'] or user['plan_id'] != grant['plan_id']:
            conn.execute('UPDATE order_grants SET revoked_at=? WHERE order_id=?', (clock.now_iso(), order['id']))
            outcome = 'plan_changed'
        else:
            conn.execute('UPDATE order_grants SET revoked_at=? WHERE order_id=?', (clock.now_iso(), order['id']))
            cls._recompute(conn, order['user_id'], grant['generation'])
            remaining = conn.execute('SELECT plan_id FROM users WHERE id=?', (order['user_id'],)).fetchone()
            outcome = 'shortened' if remaining['plan_id'] else 'revoked'
        conn.execute('UPDATE orders SET refunded_at=? WHERE id=?', (clock.now_iso(), order['id']))
        return outcome

    def refund(self, order_id: str) -> dict:
        """An administrator records that this order was refunded (in Stripe's dashboard, or offline): the plan it granted is taken back."""
        with self.database.transaction() as conn:
            order = conn.execute('SELECT * FROM orders WHERE id=?', (order_id,)).fetchone()
            if order is None:
                problem(404, 'order_not_found', '订单不存在。')
            if order['status'] != 'paid':
                problem(409, 'order_not_paid', '只有已收款的订单才能标记退款。')
            if order['refunded_at']:
                problem(409, 'already_refunded', '这个订单已经标记过退款了。')
            outcome = self.refund_in(conn, order)
        return {'order': public_order(self.database.one('SELECT * FROM orders WHERE id=?', (order_id,))), 'outcome': outcome}

    def revoke_plan(self, user_id: str) -> None:
        """Take a person's plan away outright (their data stays; they just fall back to the free allowance, if any)."""
        with self.database.transaction() as conn:
            if conn.execute('SELECT 1 FROM users WHERE id=?', (user_id,)).fetchone() is None:
                problem(404, 'user_not_found', '用户不存在。')
            conn.execute('UPDATE users SET plan_id=NULL, plan_expires_at=NULL,plan_quota_bytes=NULL,plan_generation=plan_generation+1 WHERE id=?', (user_id,))

    def attach_checkout(self, order_id: str, session_id: str) -> None:
        with self.database.transaction() as conn:
            order = conn.execute('SELECT provider_ref FROM orders WHERE id=?', (order_id,)).fetchone()
            if order is None:
                problem(404, 'order_not_found', '订单不存在。')
            if order['provider_ref'] and order['provider_ref'] != session_id:
                problem(409, 'checkout_mismatch', '支付会话与已绑定记录不一致。')
            conn.execute('UPDATE orders SET provider_ref=? WHERE id=?', (session_id, order_id))
        from .payments import reconcile
        reconcile(self.database)

    def abandon_online_order(self, order_id: str) -> None:
        with self.database.transaction() as conn:
            conn.execute("UPDATE orders SET status='canceled', decided_at=?, decided_by='system', note='支付页面没有创建成功' WHERE id=? AND status='pending'", (clock.now_iso(), order_id))

    def orders(self, user_id: str | None = None, status: str | None = None, limit: int = 200) -> list[dict]:
        where, args = [], []
        if user_id:
            where.append('o.user_id=?'); args.append(user_id)
        if status:
            where.append('o.status=?'); args.append(status)
        sql = 'SELECT o.*, u.username FROM orders o JOIN users u ON u.id=o.user_id' + (' WHERE ' + ' AND '.join(where) if where else '') + ' ORDER BY o.created_at DESC LIMIT ?'
        return [{**public_order(r), 'username': r['username']} for r in self.database.all(sql, (*args, limit))]

    def decide(self, order_id: str, confirm: bool, admin_id: str) -> dict:
        with self.database.transaction() as conn:
            order = conn.execute('SELECT * FROM orders WHERE id=?', (order_id,)).fetchone()
            if order is None:
                problem(404, 'order_not_found', '订单不存在。')
            if order['status'] != 'pending':
                problem(409, 'order_decided', '这个订单已经处理过了。')
            if confirm:
                plan = conn.execute('SELECT * FROM plans WHERE id=?', (order['plan_id'],)).fetchone()
                if plan is None:
                    problem(409, 'plan_not_found', '订单对应的套餐已不存在。')
                self._grant(conn, order['user_id'], plan, order['id'])
            conn.execute('UPDATE orders SET status=?, decided_at=?, decided_by=? WHERE id=?', ('paid' if confirm else 'rejected', clock.now_iso(), admin_id, order_id))
        return public_order(self.database.one('SELECT * FROM orders WHERE id=?', (order_id,)))

    def cancel(self, order_id: str, user_id: str) -> dict:
        with self.database.transaction() as conn:
            order = conn.execute('SELECT * FROM orders WHERE id=? AND user_id=?', (order_id, user_id)).fetchone()
            if order is None:
                problem(404, 'order_not_found', '订单不存在。')
            if order['status'] != 'pending':
                problem(409, 'order_decided', '这个订单已经处理过了，不能取消。')
            conn.execute("UPDATE orders SET status='canceled', decided_at=?, decided_by=? WHERE id=?", (clock.now_iso(), user_id, order_id))
        return public_order(self.database.one('SELECT * FROM orders WHERE id=?', (order_id,)))

    # -- codes --------------------------------------------------------------------------------------------------------
    def create_codes(self, kind: str, count: int, admin_id: str, plan_id: str | None = None, max_uses: int = 1, expires_days: int | None = None, note: str = '') -> list[str]:
        if kind == 'redeem':
            self.plan(plan_id or '')
        expires = clock.iso(clock.now_dt() + timedelta(days=expires_days)) if expires_days else None
        codes: list[str] = []
        with self.database.transaction() as conn:
            for _ in range(count):
                code = new_code()
                conn.execute('INSERT INTO codes(code_hash,kind,plan_id,hint,max_uses,uses,expires_at,note,created_at,created_by) VALUES (?,?,?,?,?,0,?,?,?,?)',
                             (code_hash(code), kind, plan_id if kind == 'redeem' else None, normalise_code(code)[-4:], max_uses, expires, note[:200], clock.now_iso(), admin_id))
                codes.append(code)
        return codes

    def codes(self, kind: str) -> list[dict]:
        rows = self.database.all('SELECT * FROM codes WHERE kind=? ORDER BY created_at DESC LIMIT 500', (kind,))
        return [{'hint': r['hint'], 'plan_id': r['plan_id'], 'max_uses': r['max_uses'], 'uses': r['uses'], 'expires_at': r['expires_at'], 'note': r['note'], 'created_at': r['created_at']} for r in rows]

    def code_is_valid(self, kind: str, code: str) -> bool:
        """Read-only: would this code be accepted right now? (Used to refuse an invite before anything else is looked at.)"""
        row = self.database.one('SELECT * FROM codes WHERE code_hash=? AND kind=?', (code_hash(code), kind))
        return row is not None and row['uses'] < row['max_uses'] and (row['expires_at'] is None or row['expires_at'] > clock.now_iso())

    @staticmethod
    def consume(conn: sqlite3.Connection, kind: str, code: str, user_id: str):
        """Use one use of a code inside the caller's transaction. Returns the code row, or raises a generic error."""
        digest, now = code_hash(code), clock.now_iso()
        row = conn.execute('SELECT * FROM codes WHERE code_hash=? AND kind=?', (digest, kind)).fetchone()
        valid = row is not None and row['uses'] < row['max_uses'] and (row['expires_at'] is None or row['expires_at'] > now)
        if valid and conn.execute('SELECT 1 FROM code_uses WHERE code_hash=? AND user_id=?', (digest, user_id)).fetchone():
            problem(409, 'code_already_used', '你已经使用过这个码了。')
        if not valid:
            problem(422, 'invalid_code', '这个码无效、已用完或已过期。')  # One message for all three: no hints for guessers.
        changed = conn.execute('UPDATE codes SET uses=uses+1 WHERE code_hash=? AND uses<max_uses', (digest,)).rowcount
        if changed != 1:
            problem(422, 'invalid_code', '这个码无效、已用完或已过期。')
        conn.execute('INSERT INTO code_uses(code_hash,user_id,used_at) VALUES (?,?,?)', (digest, user_id, now))
        return row

    def redeem(self, user_id: str, code: str) -> dict:
        with self.database.transaction() as conn:
            row = self.consume(conn, 'redeem', code, user_id)
            plan = conn.execute('SELECT * FROM plans WHERE id=?', (row['plan_id'],)).fetchone()
            if plan is None:
                problem(409, 'plan_not_found', '这个码对应的套餐已不存在，请联系管理员。')
            order_id = self._record(conn, user_id, plan, 'paid', 'redeem', f'兑换码 …{row["hint"]}', None)
            self._grant(conn, user_id, plan, order_id)
        return public_order(self.database.one('SELECT * FROM orders WHERE id=?', (order_id,)))

    # -- entitlement --------------------------------------------------------------------------------------------------
    def entitlement(self, user, used_bytes: int = 0, settings: dict | None = None) -> dict:
        cfg = settings or get_all(self.database)
        plan = self.database.one('SELECT * FROM plans WHERE id=?', (user['plan_id'],)) if user['plan_id'] else None
        now = clock.now_dt()
        expires = clock.parse(user['plan_expires_at'])
        plan_active = plan is not None and (expires is None or expires > now)
        grace_ends = expires + timedelta(days=cfg['grace_days']) if plan is not None and expires is not None and not plan_active else None
        free = 0 if cfg['storage_paid_required'] else cfg['free_quota_mb'] * MB
        override = user['quota_override_bytes']
        if override is not None:
            quota, state = override, 'custom'
        elif plan_active:
            purchased_quota = user['plan_quota_bytes'] if user['plan_quota_bytes'] is not None else plan['quota_bytes']
            quota, state = max(purchased_quota, free), 'active'
        elif plan is not None:
            quota, state = free, 'grace' if grace_ends and now < grace_ends else 'expired'
        else:
            quota, state = free, 'free' if free > 0 else 'unpaid'
        enabled = bool(cfg['storage_enabled'])
        can_write = enabled and quota > 0 and state in ('active', 'custom', 'free') and used_bytes < quota
        if enabled and state in ('grace', 'expired') and free > 0 and used_bytes < free:
            can_write = True  # An expired plan falls back to the free allowance if there is one.
        return {
            'state': state if enabled else 'disabled', 'storage_enabled': enabled, 'quota_bytes': quota, 'used_bytes': used_bytes,
            'plan': public_plan(plan) if plan is not None else None, 'plan_expires_at': user['plan_expires_at'],
            'grace_ends_at': clock.iso(grace_ends) if grace_ends else None,
            'can_read': enabled, 'can_write': can_write,
        }
