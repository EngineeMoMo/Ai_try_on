"""Account endpoints: public configuration, registration, login, and the signed-in user's own plan, orders and codes."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from . import agreement, appsettings
from .auth import Principal, require_session, require_user
from .billing import MB
from .media import problem
from .security import client_address

LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW = 5, 15 * 60
LOGIN_FAILURE_ALL_LIMIT = 30
LOGIN_ATTEMPTS_PER_MINUTE = 60
REGISTER_PER_HOUR = 10


class Credentials(BaseModel):
    model_config = ConfigDict(extra='forbid')
    username: str = Field(max_length=64)
    password: str = Field(max_length=256)


class Registration(Credentials):
    invite_code: str = Field(default='', max_length=64)


class AgreementAcceptance(BaseModel):
    model_config = ConfigDict(extra='forbid')
    version: str = Field(min_length=1, max_length=64)
    accepted: StrictBool


class PasswordChange(BaseModel):
    model_config = ConfigDict(extra='forbid')
    current_password: str = Field(max_length=256)
    new_password: str = Field(max_length=256)


class DeleteAccount(BaseModel):
    model_config = ConfigDict(extra='forbid')
    password: str = Field(max_length=256)


class OrderRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    plan_id: str = Field(min_length=1, max_length=40)
    note: str = Field(default='', max_length=300)


class ResetPassword(BaseModel):
    model_config = ConfigDict(extra='forbid')
    username: str = Field(max_length=64)
    code: str = Field(min_length=4, max_length=64)
    new_password: str = Field(max_length=256)


class RedeemRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    code: str = Field(min_length=4, max_length=64)


def build_router() -> APIRouter:
    router = APIRouter()

    def throttle(request: Request, bucket: str, limit: int, window: float = 60.0) -> None:
        client = client_address(request, request.app.state.settings.trust_proxy)
        wait = request.app.state.login_limiter.check(client, bucket, limit, window)
        if wait:
            request.app.state.audit.record('rate_limited', ip=client, path=request.url.path[:200], bucket=bucket)
            problem(429, 'rate_limited', '操作过于频繁，请稍后再试。')

    @router.get('/api/public/config')
    def public_config(request: Request):
        state = request.app.state
        cfg = appsettings.get_all(state.database)
        return {
            'accounts': state.accounts.has_admin(), 'registration': cfg['registration'],
            'storage': {'enabled': cfg['storage_enabled'], 'paid_required': cfg['storage_paid_required'], 'free_quota_bytes': cfg['free_quota_mb'] * MB, 'max_blob_bytes': cfg['max_blob_mb'] * MB},
            'plans': state.billing.plans(active_only=True),
            'payments': {'enabled': cfg['payments_enabled'] and state.stripe.ready, 'provider': 'stripe'},
        }

    @router.post('/api/auth/register', status_code=201)
    def register(body: Registration, request: Request):
        state = request.app.state
        throttle(request, 'register', REGISTER_PER_HOUR, 3600)
        mode = appsettings.get_all(state.database)['registration']
        if mode == 'closed':
            problem(403, 'registration_closed', '目前不开放注册，请联系管理员开通账号。')
        if mode == 'invite' and not body.invite_code.strip():
            problem(422, 'invite_required', '注册需要邀请码。')
        if mode == 'invite' and not state.billing.code_is_valid('invite', body.invite_code):
            problem(422, 'invalid_code', '这个码无效、已用完或已过期。')  # Before any account is looked at: strangers cannot probe which names exist.
        from .accounts import hash_password, validate_password, validate_username
        username = validate_username(body.username)
        validate_password(body.password, username)
        password_hash = hash_password(body.password)
        with state.database.transaction() as conn:
            user = state.accounts.create_user(username, body.password, 'user', connection=conn, password_hash=password_hash)
            if mode == 'invite':
                state.billing.consume(conn, 'invite', body.invite_code, user['id'])
        state.audit.record('register', ip=client_address(request, state.settings.trust_proxy), mode=mode)
        return {'user': user}

    @router.post('/api/auth/login')
    def login(body: Credentials, request: Request):
        state = request.app.state
        client = client_address(request, state.settings.trust_proxy)
        throttle(request, 'login', LOGIN_ATTEMPTS_PER_MINUTE)
        name = body.username.strip().lower()
        # Two counters: failures from this address against this name (so a stranger cannot lock the owner out from elsewhere), and a much higher
        # total per name across all addresses (so a spread-out guessing campaign still stops).
        keys = (f'user:{client}:{name}', f'userall:{name}')
        if state.login_limiter.locked_out(keys[0], LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW) or state.login_limiter.locked_out(keys[1], LOGIN_FAILURE_ALL_LIMIT, LOGIN_FAILURE_WINDOW):
            problem(429, 'too_many_login_failures', '这个账号登录失败次数过多，请稍后再试。')
        user = state.accounts.authenticate(body.username, body.password)
        if user is None:
            for key in keys:
                state.login_limiter.record_failure(key, LOGIN_FAILURE_WINDOW)
            state.audit.record('login_failed', ip=client)  # Never the name or password typed: people mistype one into the other.
            problem(401, 'invalid_credentials', '用户名或密码不正确。')
        for key in keys:
            state.login_limiter.clear(key)
        token, expires = state.accounts.create_session(user)
        state.audit.record('login', ip=client, role=user['role'])
        return {'token': token, 'expires_at': expires, 'user': state.accounts.public(user)}

    @router.post('/api/auth/reset-password', status_code=204)
    def reset_password(body: ResetPassword, request: Request):
        """Set a new password with a one-time code an administrator handed over. Needs no sign-in (the person cannot sign in)."""
        state = request.app.state
        client = client_address(request, state.settings.trust_proxy)
        throttle(request, 'reset', 20)
        name = body.username.strip().lower()
        keys = (f'reset:{client}:{name}', f'resetall:{name}')
        if state.login_limiter.locked_out(keys[0], 8, LOGIN_FAILURE_WINDOW) or state.login_limiter.locked_out(keys[1], 40, LOGIN_FAILURE_WINDOW):
            problem(429, 'too_many_login_failures', '尝试次数过多，请稍后再试。')
        user_id = state.accounts.redeem_reset_code(body.username, body.code, body.new_password)
        if user_id is None:
            for key in keys:
                state.login_limiter.record_failure(key, LOGIN_FAILURE_WINDOW)
            state.audit.record('reset_failed', ip=client)
            problem(422, 'invalid_reset', '重置码无效、已过期或已用过。请联系管理员重新生成。')
        for key in (f'user:{client}:{name}', f'userall:{name}'):
            state.login_limiter.clear(key)  # An earlier lockout must not keep the person out of the new password.
        state.audit.record('password_reset_by_code', ip=client)

    @router.post('/api/auth/logout', status_code=204)
    def logout(request: Request, principal: Principal = Depends(require_session)):
        request.app.state.accounts.revoke(principal.token)

    @router.get('/api/me')
    def me(request: Request, principal: Principal = Depends(require_session)):
        state = request.app.state
        user = state.accounts.get(principal.id)
        profile = {'user': state.accounts.public(user), 'agreement': {'version': agreement.VERSION, 'sections': agreement.SECTIONS, 'accepted_at': principal.accepted_at}}
        if principal.accepted_at is None:
            return profile
        cfg = appsettings.get_all(state.database)
        return {
            **profile,
            'entitlement': state.billing.entitlement(user, state.vault_used(principal.id), cfg),
            'plans': state.billing.plans(active_only=True),
            'orders': [{**{k: v for k, v in o.items() if k not in ('user_id', 'username')}, 'decided_by': ('user' if o['decided_by'] == principal.id else o['decided_by'] if o['decided_by'] in (None, 'stripe', 'system') else 'admin')} for o in state.billing.orders(user_id=principal.id, limit=20)],  # never an administrator's id
        }

    @router.post('/api/me/agreement', status_code=204)
    def accept_agreement(body: AgreementAcceptance, request: Request, principal: Principal = Depends(require_session)):
        if not body.accepted:
            problem(422, 'agreement_not_accepted', '请主动勾选同意后再继续。')
        request.app.state.accounts.accept_agreement(principal.id, principal.token, body.version)

    @router.post('/api/me/password', status_code=204)
    def change_password(body: PasswordChange, request: Request, principal: Principal = Depends(require_user)):
        state = request.app.state
        throttle(request, 'password', 10)
        user = state.accounts.get(principal.id)
        from .accounts import verify_password
        if not verify_password(user['password_hash'], body.current_password):
            problem(403, 'wrong_password', '当前密码不正确。')
        state.accounts.set_password(principal.id, body.new_password, keep_token=principal.token, verified_version=user['auth_version'])
        state.audit.record('password_changed')

    @router.post('/api/me/delete', status_code=204)
    def delete_account(body: DeleteAccount, request: Request, principal: Principal = Depends(require_session)):
        """Delete the account and everything it stored on the server. Needs the password; cannot be undone."""
        from .accounts import verify_password
        state = request.app.state
        throttle(request, 'delete', 5, 3600)
        user = state.accounts.get(principal.id)
        if not verify_password(user['password_hash'], body.password):
            problem(403, 'wrong_password', '密码不正确。')
        state.account_removal.begin(principal.id, user['password_hash'])
        finished = state.account_removal.process(principal.id)
        pending = state.vault.deletions.pending(principal.id)
        state.audit.record('account_deleted', cleanup_pending=not finished or pending > 0)
        if not finished or pending:
            return JSONResponse(status_code=202, content={'deletion_pending': True, 'message': '账号已停用，剩余数据正在后台删除。'})

    @router.post('/api/me/checkout', status_code=201)
    def checkout(body: OrderRequest, request: Request, principal: Principal = Depends(require_user)):
        """Start an online payment for a plan. The reply holds the address of the payment page; nothing is granted until the payment service confirms."""
        from .payments import PaymentError
        state = request.app.state
        throttle(request, 'checkout', 10, 3600)
        if not appsettings.get_all(state.database)['payments_enabled'] or not state.stripe.ready:
            problem(409, 'payments_off', '目前没有开通在线支付。')
        begun = state.billing.begin_online_order(principal.id, body.plan_id)
        order = begun['order']
        try:
            nonce = state.database.one('SELECT checkout_nonce FROM orders WHERE id=?', (order['id'],))['checkout_nonce']
            session = state.stripe.create_checkout(order['id'], begun['plan_name'], order['amount_minor'], order['currency'], nonce)
        except PaymentError as error:
            state.billing.abandon_online_order(order['id'])
            state.audit.record('checkout_failed', order=order['id'])
            problem(502, 'payment_unavailable', str(error))
        state.billing.attach_checkout(order['id'], session['id'])
        state.audit.record('checkout_created', order=order['id'])
        return {'url': session['url'], 'order_id': order['id']}

    @router.post('/api/me/orders', status_code=201)
    def apply_for_plan(body: OrderRequest, request: Request, principal: Principal = Depends(require_user)):
        throttle(request, 'order', 10, 3600)
        return request.app.state.billing.apply(principal.id, body.plan_id, body.note)

    @router.delete('/api/me/orders/{order_id}')
    def cancel_order(order_id: str, request: Request, principal: Principal = Depends(require_user)):
        return request.app.state.billing.cancel(order_id, principal.id)

    @router.post('/api/me/redeem')
    def redeem(body: RedeemRequest, request: Request, principal: Principal = Depends(require_user)):
        state = request.app.state
        throttle(request, 'redeem', 10)
        # Wrong codes also count toward the per-account guess limit so a code cannot be brute-forced.
        key = 'redeem:' + principal.id
        if state.login_limiter.locked_out(key, 10, 3600):
            problem(429, 'rate_limited', '兑换尝试过多，请一小时后再试。')
        try:
            order = state.billing.redeem(principal.id, body.code)
        except Exception as error:
            if getattr(error, 'status_code', 0) == 422:
                state.login_limiter.record_failure(key, 3600)
            raise
        return order

    return router
