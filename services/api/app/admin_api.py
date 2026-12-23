"""Administrator endpoints (role=admin sessions only). Every change is written to the audit log, without secrets."""
from __future__ import annotations

import json
from typing import Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from . import appsettings, clock
from .auth import Principal, require_admin
from .billing import MB
from .media import problem
from .security import read_audit


class NewUser(BaseModel):
    model_config = ConfigDict(extra='forbid')
    username: str = Field(max_length=64)
    password: str = Field(max_length=256)


class UserPatch(BaseModel):
    model_config = ConfigDict(extra='forbid')
    status: Literal['active', 'disabled'] | None = None
    quota_override_mb: int | None = Field(default=None, ge=0, le=10_000_000)
    clear_quota_override: bool = False


class PasswordReset(BaseModel):
    model_config = ConfigDict(extra='forbid')
    new_password: str = Field(max_length=256)


class ResolveJob(BaseModel):
    model_config = ConfigDict(extra='forbid')
    confirmed: Literal[True]
    note: str = Field(min_length=5, max_length=300)
    actual_cost: int | None = Field(default=None, ge=0, le=1_000_000_000)


class ReviewPayment(BaseModel):
    model_config = ConfigDict(extra='forbid')
    confirmed: Literal[True]
    note: str = Field(min_length=5, max_length=300)


PAYMENT_REVIEW_RESULTS = ('paid_account_inactive', 'manual_review', 'amount_mismatch', 'partial_refund_ignored')
PAYMENT_QUEUE = "status='pending' OR (result IN ('paid_account_inactive','manual_review','amount_mismatch','partial_refund_ignored') AND (reviewed_at IS NULL OR reviewed_result<>result))"


class Grant(BaseModel):
    model_config = ConfigDict(extra='forbid')
    plan_id: str = Field(max_length=40)
    note: str = Field(default='', max_length=300)


class PlanBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=60)
    price_minor: int = Field(default=0, ge=0, le=100_000_000)
    currency: str = Field(default='', max_length=3)
    description: str = Field(default='', max_length=300)
    price_text: str = Field(default='', max_length=60)
    quota_mb: int = Field(ge=1, le=10_000_000)
    duration_days: int = Field(ge=0, le=3650)
    sort: int = Field(default=0, ge=-1000, le=1000)


class PlanPatch(BaseModel):
    model_config = ConfigDict(extra='forbid')
    price_minor: int | None = Field(default=None, ge=0, le=100_000_000)
    currency: str | None = Field(default=None, max_length=3)
    name: str | None = Field(default=None, min_length=1, max_length=60)
    description: str | None = Field(default=None, max_length=300)
    price_text: str | None = Field(default=None, max_length=60)
    quota_mb: int | None = Field(default=None, ge=1, le=10_000_000)
    duration_days: int | None = Field(default=None, ge=0, le=3650)
    active: bool | None = None
    sort: int | None = Field(default=None, ge=-1000, le=1000)


class CodeBatch(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal['redeem', 'invite']
    count: int = Field(ge=1, le=200)
    plan_id: str | None = Field(default=None, max_length=40)
    max_uses: int = Field(default=1, ge=1, le=10_000)
    expires_days: int | None = Field(default=None, ge=1, le=3650)
    note: str = Field(default='', max_length=200)


def build_router() -> APIRouter:
    router = APIRouter(prefix='/api/admin')

    def log(request: Request, admin: Principal, action: str, **fields: Any) -> None:
        request.app.state.audit.record('admin', actor=admin.username, action=action, **fields)

    @router.get('/jobs/unknown')
    def unknown_jobs(request: Request, admin: Principal = Depends(require_admin)):
        state = request.app.state
        return {'jobs': [{**state.jobs.public(row), 'owner': row['owner']} for row in state.database.all("SELECT * FROM jobs WHERE status='submission_unknown' ORDER BY created_at LIMIT 200")]}

    @router.get('/operations')
    def operations(request: Request, admin: Principal = Depends(require_admin)):
        state, current = request.app.state, clock.now_dt()

        def queue(table, where, stamp, columns):
            summary = dict(state.database.one(f'SELECT COUNT(*) AS count,MIN({stamp}) AS oldest_at FROM {table} WHERE {where}'))
            summary['oldest_age_seconds'] = max(0, int((current - clock.parse(summary['oldest_at'])).total_seconds())) if summary['oldest_at'] else 0
            summary['items'] = [dict(row) for row in state.database.all(f'SELECT {columns} FROM {table} WHERE {where} ORDER BY {stamp} LIMIT 100')]
            return summary
        return {
            'unknown_jobs': queue('jobs', "status='submission_unknown'", 'updated_at', 'id,owner,provider_id,updated_at,remote_id IS NOT NULL AS has_remote'),
            'deletions': queue('object_deletions', '1=1', 'created_at', 'id,owner,backend,created_at,retry_at,attempts,reserved_bytes'),
            'payments': queue('payment_events', PAYMENT_QUEUE, 'received_at', 'id,status,result,order_id,payment_ref,received_at,attempts'),
            'pending_uploads': queue('vault_blobs', "status='pending'", 'created_at', 'blob_id,user_id,backend,created_at,size_bytes'),
        }

    @router.post('/operations/retry')
    def retry_operations(request: Request, admin: Principal = Depends(require_admin)):
        from .payments import reconcile
        state = request.app.state
        result = {'deletions': state.vault.deletions.process(limit=100), 'payments_processed': reconcile(state.database, limit=100)}
        log(request, admin, 'operations.retry', **result)
        return result

    @router.post('/operations/payments/{event_id}/review')
    def review_payment(event_id: str, body: ReviewPayment, request: Request, admin: Principal = Depends(require_admin)):
        with request.app.state.database.transaction() as connection:
            event = connection.execute('SELECT status,result FROM payment_events WHERE id=?', (event_id,)).fetchone()
            if event is None:
                problem(404, 'event_not_found', '支付事件不存在。')
            if event['status'] != 'processed' or event['result'] not in PAYMENT_REVIEW_RESULTS:
                problem(409, 'event_not_reviewable', '未匹配的支付事件仍须对账，不能标记为处理完成。')
            connection.execute('UPDATE payment_events SET reviewed_at=?,reviewed_by=?,review_note=?,reviewed_result=result WHERE id=?', (clock.now_iso(), admin.id, body.note, event_id))
        log(request, admin, 'payment.reviewed', event_id=event_id, note=body.note)
        return {'reviewed': True}

    @router.post('/jobs/{job_id}/resume-status')
    def resume_job(job_id: str, request: Request, admin: Principal = Depends(require_admin)):
        state = request.app.state
        row = state.database.one('SELECT owner FROM jobs WHERE id=?', (job_id,))
        if row is None:
            problem(404, 'job_not_found', '任务不存在。')
        result = state.jobs.resume_status(job_id, row['owner'])
        log(request, admin, 'job_status_resumed', job=job_id)
        return result

    @router.post('/jobs/{job_id}/resolve')
    def resolve_job(job_id: str, body: ResolveJob, request: Request, admin: Principal = Depends(require_admin)):
        state = request.app.state
        row = state.database.one('SELECT owner FROM jobs WHERE id=?', (job_id,))
        if row is None:
            problem(404, 'job_not_found', '任务不存在。')
        log(request, admin, 'job_resolution_requested', job=job_id, note=body.note, actual_cost=body.actual_cost)
        result = state.jobs.resolve_unknown(job_id, row['owner'], body.actual_cost)
        log(request, admin, 'job_resolved', job=job_id, actual_cost=body.actual_cost)
        return result

    @router.get('/overview')
    def overview(request: Request, admin: Principal = Depends(require_admin)):
        db = request.app.state.database
        count = lambda sql, *a: db.one(sql, a)['n']  # noqa: E731
        return {
            'users': count('SELECT COUNT(*) AS n FROM users'), 'active_users': count("SELECT COUNT(*) AS n FROM users WHERE status='active'"),
            'admins': count("SELECT COUNT(*) AS n FROM users WHERE role='admin'"),
            'pending_orders': count("SELECT COUNT(*) AS n FROM orders WHERE status='pending'"), 'paid_orders': count("SELECT COUNT(*) AS n FROM orders WHERE status='paid'"),
            'plans': count('SELECT COUNT(*) AS n FROM plans'), 'storage_used_bytes': request.app.state.vault_total_used(),
            'settings': appsettings.get_all(db),
        }

    # -- settings --------------------------------------------------------------------------------------------------
    @router.get('/settings')
    def get_settings(request: Request, admin: Principal = Depends(require_admin)):
        return {'settings': appsettings.get_all(request.app.state.database), 'secrets_configured': request.app.state.secrets_configured(), 's3_ready': request.app.state.stores.s3_configured()}

    @router.put('/settings')
    def put_settings(body: dict[str, Any], request: Request, admin: Principal = Depends(require_admin)):
        state = request.app.state
        try:
            appsettings.update(state.database, body)  # Validates each value before anything is written.
        except appsettings.SettingConflict as error:
            problem(409, 'storage_identity_in_use', str(error))
        except appsettings.SettingError as error:
            problem(422, 'invalid_setting', str(error))
        cfg = appsettings.get_all(state.database)
        # A cloud backend may only be selected while it is complete and its address is safe; otherwise fall back and say why.
        if cfg['backend'] == 's3':
            try:
                state.stores.build_s3()
            except ValueError as error:
                appsettings.update(state.database, {'backend': 'local'})
                problem(422, 'storage_not_ready', f'没有切换到云存储：{error}')
        log(request, admin, 'settings.update', keys=sorted(body))
        return {'settings': appsettings.get_all(state.database)}

    @router.post('/storage/test')
    def test_storage(request: Request, admin: Principal = Depends(require_admin)):
        """Write, read back and delete a small test object in the configured cloud storage."""
        from .s3 import StorageError
        state = request.app.state
        try:
            result = state.stores.build_s3().probe()
        except (ValueError, StorageError) as error:
            log(request, admin, 'storage.test', ok=False)
            return {'ok': False, 'message': str(error)}
        log(request, admin, 'storage.test', ok=True)
        return result

    # -- users -----------------------------------------------------------------------------------------------------
    def user_view(request: Request, row) -> dict:
        state = request.app.state
        return {**state.accounts.public(row), 'plan_id': row['plan_id'], 'plan_expires_at': row['plan_expires_at'], 'quota_override_bytes': row['quota_override_bytes'],
                'entitlement': state.billing.entitlement(row, state.vault_used(row['id']))}

    @router.get('/users')
    def list_users(request: Request, admin: Principal = Depends(require_admin), q: str = ''):
        rows = request.app.state.database.all('SELECT * FROM users WHERE username LIKE ? ORDER BY created_at DESC LIMIT 500', (f'%{q.strip()[:32]}%',))
        return {'users': [user_view(request, r) for r in rows]}

    @router.post('/users', status_code=201)
    def create_user(body: NewUser, request: Request, admin: Principal = Depends(require_admin)):
        user = request.app.state.accounts.create_user(body.username, body.password, 'user')
        log(request, admin, 'user.create', target=user['username'])
        return {'user': user}

    @router.patch('/users/{user_id}')
    def patch_user(user_id: str, body: UserPatch, request: Request, admin: Principal = Depends(require_admin)):
        state = request.app.state
        row = state.accounts.get(user_id)
        if body.status is not None:
            state.accounts.set_status(user_id, body.status, admin_token=admin.token)
            log(request, admin, 'user.status', target=row['username'], status=body.status)
        if body.clear_quota_override or body.quota_override_mb is not None:
            value = None if body.clear_quota_override else body.quota_override_mb * MB
            with state.database.transaction() as conn:
                conn.execute('UPDATE users SET quota_override_bytes=? WHERE id=?', (value, user_id))
            log(request, admin, 'user.quota', target=row['username'], quota_override_bytes=value)
        return {'user': user_view(request, state.accounts.get(user_id))}

    @router.delete('/users/{user_id}/vault')
    def purge_user_vault(user_id: str, request: Request, admin: Principal = Depends(require_admin)):
        row = request.app.state.accounts.get(user_id)
        removed = request.app.state.vault.purge(user_id)
        log(request, admin, 'user.vault_purge', target=row['username'], blobs=removed['blobs'])
        return removed

    @router.post('/users/{user_id}/password', status_code=204)
    def reset_password(user_id: str, body: PasswordReset, request: Request, admin: Principal = Depends(require_admin)):
        row = request.app.state.accounts.get(user_id)
        request.app.state.accounts.set_password(user_id, body.new_password, admin_token=admin.token)
        log(request, admin, 'user.password_reset', target=row['username'])

    @router.post('/users/{user_id}/reset-code')
    def issue_reset_code(user_id: str, request: Request, admin: Principal = Depends(require_admin)):
        """A one-time code the person can use (instead of the old password) to choose a new password. Shown once; only its hash is kept."""
        row = request.app.state.accounts.get(user_id)
        code, expires = request.app.state.accounts.issue_reset_code(user_id, admin.id, admin_token=admin.token)
        log(request, admin, 'user.reset_code', target=row['username'])
        return {'code': code, 'expires_at': expires, 'username': row['username']}

    @router.post('/users/{user_id}/revoke-plan')
    def revoke_plan(user_id: str, request: Request, admin: Principal = Depends(require_admin)):
        row = request.app.state.accounts.get(user_id)
        request.app.state.billing.revoke_plan(user_id)
        log(request, admin, 'plan.revoke', target=row['username'])
        return {'user': user_view(request, request.app.state.accounts.get(user_id))}

    @router.post('/users/{user_id}/grant')
    def grant(user_id: str, body: Grant, request: Request, admin: Principal = Depends(require_admin)):
        order = request.app.state.billing.admin_grant(user_id, body.plan_id, body.note, admin.id)
        log(request, admin, 'plan.grant', target=user_id, plan=order['plan_name'])
        return {'order': order, 'user': user_view(request, request.app.state.accounts.get(user_id))}

    # -- plans -----------------------------------------------------------------------------------------------------
    @router.get('/plans')
    def list_plans(request: Request, admin: Principal = Depends(require_admin)):
        return {'plans': request.app.state.billing.plans()}

    @router.post('/plans', status_code=201)
    def create_plan(body: PlanBody, request: Request, admin: Principal = Depends(require_admin)):
        plan = request.app.state.billing.create_plan(body.name.strip(), body.quota_mb * MB, body.duration_days, body.price_text.strip(), body.description.strip(), body.sort, body.price_minor, body.currency)
        log(request, admin, 'plan.create', plan=plan['name'])
        return {'plan': plan}

    @router.patch('/plans/{plan_id}')
    def patch_plan(plan_id: str, body: PlanPatch, request: Request, admin: Principal = Depends(require_admin)):
        patch = body.model_dump(exclude_none=True)
        if 'quota_mb' in patch:
            patch['quota_bytes'] = patch.pop('quota_mb') * MB
        plan = request.app.state.billing.update_plan(plan_id, patch)
        log(request, admin, 'plan.update', plan=plan['name'], keys=sorted(patch))
        return {'plan': plan}

    @router.delete('/plans/{plan_id}', status_code=204)
    def delete_plan(plan_id: str, request: Request, admin: Principal = Depends(require_admin)):
        request.app.state.billing.delete_plan(plan_id)
        log(request, admin, 'plan.delete', plan=plan_id)

    # -- orders ----------------------------------------------------------------------------------------------------
    @router.get('/orders')
    def list_orders(request: Request, admin: Principal = Depends(require_admin), status: Literal['pending', 'paid', 'rejected', 'canceled'] | None = None):
        return {'orders': request.app.state.billing.orders(status=status)}

    @router.post('/orders/{order_id}/confirm')
    def confirm_order(order_id: str, request: Request, admin: Principal = Depends(require_admin)):
        order = request.app.state.billing.decide(order_id, True, admin.id)
        log(request, admin, 'order.confirm', order=order_id, plan=order['plan_name'])
        return {'order': order}

    @router.post('/orders/{order_id}/refund')
    def refund_order(order_id: str, request: Request, admin: Principal = Depends(require_admin)):
        """Record that a paid order was refunded and take back the plan it granted. (Money itself is returned in Stripe's dashboard or offline.)"""
        result = request.app.state.billing.refund(order_id)
        log(request, admin, 'order.refund', order=order_id, outcome=result['outcome'])
        return result

    @router.post('/orders/{order_id}/reject')
    def reject_order(order_id: str, request: Request, admin: Principal = Depends(require_admin)):
        order = request.app.state.billing.decide(order_id, False, admin.id)
        log(request, admin, 'order.reject', order=order_id)
        return {'order': order}

    # -- codes -----------------------------------------------------------------------------------------------------
    @router.get('/codes')
    def list_codes(request: Request, admin: Principal = Depends(require_admin), kind: Literal['redeem', 'invite'] = 'redeem'):
        return {'codes': request.app.state.billing.codes(kind)}

    @router.post('/codes', status_code=201)
    def create_codes(body: CodeBatch, request: Request, admin: Principal = Depends(require_admin)):
        if body.kind == 'redeem' and not body.plan_id:
            problem(422, 'plan_required', '兑换码需要选择一个套餐。')
        codes = request.app.state.billing.create_codes(body.kind, body.count, admin.id, body.plan_id, body.max_uses, body.expires_days, body.note)
        log(request, admin, 'codes.create', kind=body.kind, count=body.count)
        # The plain codes are shown once, here. Only their hashes are stored.
        return {'codes': codes}

    # -- audit -----------------------------------------------------------------------------------------------------
    @router.get('/audit')
    def audit(request: Request, admin: Principal = Depends(require_admin), tail: int = 100):
        lines = read_audit(request.app.state.settings.data_dir / 'audit', max(1, min(tail, 500)))
        events = []
        for line in lines:
            try:
                events.append(json.loads(line))
            except ValueError:
                continue
        return {'events': events}

    return router
