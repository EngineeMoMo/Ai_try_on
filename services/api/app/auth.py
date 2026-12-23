"""Who is calling? Two kinds of credential share the Authorization header:

* the household access token (existing behaviour: try-on jobs for one household), and
* a login session token ("ys_...") issued to an account.

Admin and account endpoints accept sessions only. The household token is never an administrator.
"""
from __future__ import annotations

import hmac
from dataclasses import dataclass

from fastapi import Request

from .media import problem


@dataclass(frozen=True)
class Principal:
    kind: str          # 'household' | 'user'
    id: str            # the owner id used by jobs and media
    role: str          # 'household' | 'user' | 'admin'
    username: str
    token: str
    accepted_at: str | None = None


def _bearer(authorization: str | None) -> str:
    prefix, _, value = (authorization or '').partition(' ')
    return value.strip() if prefix.lower() == 'bearer' else ''


def resolve(request: Request, authorization: str | None) -> Principal | None:
    token = _bearer(authorization)
    if not token:
        return None
    settings = request.app.state.settings
    if len(settings.access_token) >= 24 and hmac.compare_digest(token.encode(), settings.access_token.encode()):
        return Principal('household', settings.owner, 'household', 'household', token)
    user = request.app.state.accounts.user_for_token(token)
    return Principal('user', user['id'], user['role'], user['username'], token, user['accepted_at']) if user is not None else None


def require_session(request: Request) -> Principal:
    principal = resolve(request, request.headers.get('authorization'))
    if principal is None:
        problem(401, 'unauthorized', '访问口令或登录已失效。')
    if principal.kind != 'user':
        problem(403, 'account_required', '这个操作需要登录账号。')
    return principal


def require_agreement(principal: Principal) -> Principal:
    if principal.kind == 'user' and principal.accepted_at is None:
        problem(403, 'agreement_required', '尚未确认当前版本的《衣序用户协议》。请刷新页面或重新登录，阅读并确认后再试。')
    return principal


def require_user(request: Request) -> Principal:
    return require_agreement(require_session(request))


def require_admin(request: Request) -> Principal:
    principal = require_session(request)
    if principal.role != 'admin':
        problem(403, 'admin_required', '需要管理员账号。')
    return require_agreement(principal)
