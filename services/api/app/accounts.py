"""Accounts: password hashing, users, and login sessions. Standard library only (scrypt)."""
from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import sqlite3
import uuid
from datetime import timedelta

from . import agreement, clock
from .database import Database
from .media import problem

SCRYPT_N, SCRYPT_R, SCRYPT_P = 2 ** 15, 8, 1  # ~100 ms and 32 MB per hash. Tests lower N; the cost is stored in each hash.
SCRYPT_MAXMEM = 128 * 1024 * 1024
USERNAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$')
SESSION_PREFIX = 'ys_'
USER_SESSION_DAYS, ADMIN_SESSION_HOURS = 30, 12
TOUCH_EVERY = timedelta(minutes=10)


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def hash_password(password: str, n: int | None = None) -> str:
    n = n or SCRYPT_N
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=n, r=SCRYPT_R, p=SCRYPT_P, maxmem=SCRYPT_MAXMEM, dklen=32)
    return f'scrypt${n}${SCRYPT_R}${SCRYPT_P}${_b64(salt)}${_b64(digest)}'


def verify_password(stored: str, password: str) -> bool:
    try:
        scheme, n, r, p, salt, expected = stored.split('$')
        if scheme != 'scrypt':
            return False
        digest = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p), maxmem=SCRYPT_MAXMEM, dklen=32)
        return hmac.compare_digest(digest, base64.b64decode(expected))
    except (ValueError, TypeError):
        return False


_dummy: str | None = None


def _dummy_hash() -> str:
    global _dummy
    if _dummy is None:
        _dummy = hash_password('timing-equaliser-not-a-real-password')
    return _dummy


def validate_username(username: str) -> str:
    username = username.strip()
    if not USERNAME.match(username):
        problem(422, 'invalid_username', '用户名需要 3 到 32 位，以字母或数字开头，只能包含字母、数字、下划线、点和短横线。')
    return username


def validate_password(password: str, username: str = '') -> None:
    if len(password) < 10:
        problem(422, 'weak_password', '密码至少 10 个字符。')
    if len(password) > 128:
        problem(422, 'weak_password', '密码不能超过 128 个字符。')
    if username and password.lower() == username.lower():
        problem(422, 'weak_password', '密码不能和用户名相同。')


RESET_MAX_FAILURES = 5


def _code_digest(code: str) -> str:
    from .billing import code_hash
    return code_hash(code)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Accounts:
    def __init__(self, database: Database):
        self.database = database

    # -- users ---------------------------------------------------------------------------------------------------
    def create_user(self, username: str, password: str, role: str = 'user', connection: sqlite3.Connection | None = None, password_hash: str | None = None) -> dict:
        username = validate_username(username)
        validate_password(password, username)
        user_id, stamp = uuid.uuid4().hex, clock.now_iso()
        # Slow on purpose: callers that already hold a transaction pass `password_hash` computed beforehand.
        password_hash = password_hash or hash_password(password)

        def insert(conn: sqlite3.Connection) -> None:
            try:
                conn.execute('INSERT INTO users(id,username,password_hash,role,status,created_at) VALUES (?,?,?,?,?,?)', (user_id, username, password_hash, role, 'active', stamp))
            except sqlite3.IntegrityError:
                problem(409, 'username_taken', '这个用户名已被使用。')

        if connection is not None:
            insert(connection)
        else:
            with self.database.transaction() as conn:
                insert(conn)
        # Built from what was inserted: with an outer transaction the row is not visible to other connections yet.
        return {'id': user_id, 'username': username, 'role': role, 'status': 'active', 'created_at': stamp, 'last_login_at': None, 'auth_version': 0}

    def get(self, user_id: str):
        row = self.database.one('SELECT * FROM users WHERE id=?', (user_id,))
        if row is None:
            problem(404, 'user_not_found', '用户不存在。')
        return row

    def by_username(self, username: str):
        return self.database.one('SELECT * FROM users WHERE username=?', (username.strip(),))

    def has_admin(self) -> bool:
        return self.database.one("SELECT 1 FROM users WHERE role='admin' AND status='active' LIMIT 1") is not None

    def authenticate(self, username: str, password: str):
        """The user row if the credentials are right and the account is active, else None. Same work either way."""
        row = self.by_username(username)
        ok = verify_password(row['password_hash'] if row else _dummy_hash(), password)
        return row if row is not None and ok and row['status'] == 'active' else None

    @staticmethod
    def _require_session(conn: sqlite3.Connection, token: str, user_id: str | None = None, role: str | None = None):
        user = conn.execute('SELECT u.*,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?', (token_hash(token),)).fetchone()
        if user is None or user['status'] != 'active' or user['deleted_at'] is not None or clock.parse(user['expires_at']) <= clock.now_dt() or user_id is not None and user['id'] != user_id:
            problem(401, 'authentication_changed', '账号验证状态已变化，请重新登录。')
        if role is not None and user['role'] != role:
            problem(403, 'admin_required', '需要管理员账号。')
        return user

    def set_password(self, user_id: str, password: str, keep_token: str | None = None, *, verified_version: int | None = None, admin_token: str | None = None) -> None:
        user = self.get(user_id)
        validate_password(password, user['username'])
        new_hash = hash_password(password)
        with self.database.transaction() as conn:
            current = conn.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
            if current is None or current['deleted_at'] is not None:
                problem(409, 'account_deleted', '账号正在删除或已删除。')
            if keep_token is not None:
                self._require_session(conn, keep_token, user_id=user_id)
                if verified_version is None or current['auth_version'] != verified_version:
                    problem(401, 'authentication_changed', '账号验证状态已变化，请重新登录。')
            if admin_token is not None:
                self._require_session(conn, admin_token, role='admin')
                if current['role'] == 'admin':
                    problem(409, 'admin_use_cli', '管理员账号不能在后台重置密码，请在服务器上用 admin_cli reset-password。')
            conn.execute('UPDATE users SET password_hash=?,auth_version=auth_version+1 WHERE id=?', (new_hash, user_id))
            # A changed password ends every other session (a stolen one stops working); the caller keeps theirs.
            conn.execute('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', (user_id, token_hash(keep_token or '')))
            conn.execute('DELETE FROM password_resets WHERE user_id=?', (user_id,))  # A pending reset code is spent once the password has changed.

    def accept_agreement(self, user_id: str, token: str, version: str) -> None:
        if version != agreement.VERSION:
            problem(409, 'agreement_changed', '用户协议已更新，请阅读新版本后重新勾选。')
        with self.database.transaction() as conn:
            self._require_session(conn, token, user_id=user_id)
            conn.execute('''INSERT INTO user_agreements(user_id,version,accepted_at) VALUES (?,?,?)
                            ON CONFLICT(user_id,version) DO NOTHING''', (user_id, version, clock.now_iso()))

    def anonymize(self, user_id: str) -> None:
        """Account deletion: nothing identifying is kept. Orders stay (they are the administrator's payment records) but point at an empty shell."""
        with self.database.transaction() as conn:
            conn.execute("UPDATE users SET username=?, password_hash='!', status='disabled', plan_id=NULL, plan_expires_at=NULL, plan_quota_bytes=NULL, plan_generation=plan_generation+1, quota_override_bytes=NULL, deleted_at=? WHERE id=?", ('deleted-' + user_id[:8], clock.now_iso(), user_id))
            conn.execute('DELETE FROM sessions WHERE user_id=?', (user_id,))
            conn.execute('DELETE FROM password_resets WHERE user_id=?', (user_id,))
            conn.execute('DELETE FROM code_uses WHERE user_id=?', (user_id,))
            conn.execute('DELETE FROM user_agreements WHERE user_id=?', (user_id,))
            conn.execute("UPDATE orders SET status='canceled', decided_at=?, decided_by=? WHERE user_id=? AND status='pending'", (clock.now_iso(), user_id, user_id))

    def set_status(self, user_id: str, status: str, *, admin_token: str | None = None) -> None:
        with self.database.transaction() as conn:
            if admin_token is not None:
                actor = self._require_session(conn, admin_token, role='admin')
                if actor['id'] == user_id and status != 'active':
                    problem(409, 'cannot_disable_self', '不能停用自己的管理员账号。')
            user = conn.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
            if user is None:
                problem(404, 'user_not_found', '没有这个账号。')
            if user['role'] == 'admin' and user['status'] == 'active' and status != 'active' and not conn.execute("SELECT 1 FROM users WHERE role='admin' AND status='active' AND id<>? LIMIT 1", (user_id,)).fetchone():
                problem(409, 'last_admin', '这是最后一个启用的管理员，不能停用。')
            if status == 'active' and (conn.execute('SELECT 1 FROM account_deletions WHERE user_id=?', (user_id,)).fetchone() or conn.execute('SELECT 1 FROM users WHERE id=? AND deleted_at IS NOT NULL', (user_id,)).fetchone()):
                problem(409, 'account_deleted', '正在删除或已删除的账号不能重新启用。')
            conn.execute('UPDATE users SET status=?,auth_version=auth_version+1 WHERE id=?', (status, user_id))
            if status != 'active':
                conn.execute('DELETE FROM sessions WHERE user_id=?', (user_id,))
                conn.execute('DELETE FROM password_resets WHERE user_id=?', (user_id,))
                pending = [row['id'] for row in conn.execute(
                    "SELECT id FROM jobs WHERE owner=? AND status IN ('queued','running','cancel_requested') AND attempt_started=0 AND remote_id IS NULL",
                    (user_id,),
                )]
                if pending:
                    marks = ','.join('?' for _ in pending)
                    conn.execute(
                        f"UPDATE jobs SET status='canceled',cancel_requested=1,actual_cost=0,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id IN ({marks})",
                        (clock.now_iso(), *pending),
                    )
                    conn.execute(f"UPDATE budget_reservations SET state='released',actual_cost=0 WHERE job_id IN ({marks})", pending)
                    conn.execute(f'DELETE FROM media_reservations WHERE job_id IN ({marks})', pending)

    # -- one-time reset codes (no e-mail: an administrator hands the code over) -------------------------------------------
    def issue_reset_code(self, user_id: str, admin_id: str, hours: int = 1, *, admin_token: str | None = None) -> tuple[str, str]:
        """A fresh single-use code for this person, valid for a short time. Replaces any earlier one. Only its hash is stored."""
        from .billing import new_code
        code, now = new_code(), clock.now_dt()
        expires = clock.iso(now + timedelta(hours=hours))
        with self.database.transaction() as conn:
            if admin_token is not None:
                self._require_session(conn, admin_token, user_id=admin_id, role='admin')
            user = conn.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
            if user is None:
                problem(404, 'user_not_found', '没有这个账号。')
            if user['role'] == 'admin':
                problem(409, 'admin_use_cli', '管理员账号不能用重置码，请在服务器上用 admin_cli reset-password。')
            if user['status'] != 'active' or user['deleted_at'] is not None:
                problem(409, 'user_disabled', '这个账号已停用或已删除。')
            conn.execute('INSERT INTO password_resets(user_id,code_hash,expires_at,created_by,created_at,failures) VALUES (?,?,?,?,?,0) ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, created_by=excluded.created_by, created_at=excluded.created_at, failures=0',
                         (user_id, _code_digest(code), expires, admin_id, clock.iso(now)))
        return code, expires

    def redeem_reset_code(self, username: str, code: str, new_password: str) -> str | None:
        """Set a new password if the code is right, unused and not expired. One generic failure for every reason, so nothing can be
        learned about which accounts exist. Five wrong tries burn the code. Ends every session of the account. Returns the user id or None."""
        user = self.by_username(username)
        digest = _code_digest(code)
        if user is not None and user['role'] != 'admin' and user['status'] == 'active':
            with self.database.transaction() as conn:
                user = conn.execute('SELECT * FROM users WHERE id=?', (user['id'],)).fetchone()
                if user is None or user['role'] == 'admin' or user['status'] != 'active' or user['deleted_at'] is not None:
                    return None
                row = conn.execute('SELECT * FROM password_resets WHERE user_id=?', (user['id'],)).fetchone()
                if row is not None:
                    live = clock.parse(row['expires_at']) > clock.now_dt()
                    if live and hmac.compare_digest(row['code_hash'], digest):
                        validate_password(new_password, user['username'])  # a weak password leaves the code unspent
                        new_hash = hash_password(new_password)
                        conn.execute('UPDATE users SET password_hash=?,auth_version=auth_version+1 WHERE id=?', (new_hash, user['id']))
                        conn.execute('DELETE FROM sessions WHERE user_id=?', (user['id'],))
                        conn.execute('DELETE FROM password_resets WHERE user_id=?', (user['id'],))
                        return user['id']
                    if not live or row['failures'] + 1 >= RESET_MAX_FAILURES:
                        conn.execute('DELETE FROM password_resets WHERE user_id=?', (user['id'],))
                    else:
                        conn.execute('UPDATE password_resets SET failures=failures+1 WHERE user_id=?', (user['id'],))
        else:
            hmac.compare_digest(digest, digest)
        return None

    @staticmethod
    def public(row) -> dict:
        return {'id': row['id'], 'username': row['username'], 'role': row['role'], 'status': row['status'], 'created_at': row['created_at'], 'last_login_at': row['last_login_at']}

    # -- sessions ------------------------------------------------------------------------------------------------
    def create_session(self, user) -> tuple[str, str]:
        token = SESSION_PREFIX + secrets.token_urlsafe(32)
        now = clock.now_dt()
        lifetime = timedelta(hours=ADMIN_SESSION_HOURS) if user['role'] == 'admin' else timedelta(days=USER_SESSION_DAYS)
        expires = clock.iso(now + lifetime)
        with self.database.transaction() as conn:
            current = conn.execute('SELECT * FROM users WHERE id=?', (user['id'],)).fetchone()
            if current is None or current['status'] != 'active' or current['deleted_at'] is not None or current['auth_version'] != user['auth_version'] or current['role'] != user['role']:
                problem(401, 'authentication_changed', '账号验证状态已变化，请重新登录。')
            conn.execute('INSERT INTO sessions(token_hash,user_id,created_at,expires_at,last_seen_at) VALUES (?,?,?,?,?)', (token_hash(token), user['id'], clock.iso(now), expires, clock.iso(now)))
            conn.execute('UPDATE users SET last_login_at=? WHERE id=?', (clock.iso(now), user['id']))
            conn.execute('DELETE FROM sessions WHERE expires_at < ?', (clock.iso(now),))  # Keep the table small.
        return token, expires

    def user_for_token(self, token: str):
        """The active user behind a session token, or None. Expired sessions are removed when seen."""
        if not token.startswith(SESSION_PREFIX) or len(token) > 200:
            return None
        digest = token_hash(token)
        row = self.database.one('''SELECT s.expires_at, s.last_seen_at, u.*, a.accepted_at FROM sessions s JOIN users u ON u.id=s.user_id
                                   LEFT JOIN user_agreements a ON a.user_id=u.id AND a.version=? WHERE s.token_hash=?''', (agreement.VERSION, digest))
        if row is None:
            return None
        now = clock.now_dt()
        if clock.parse(row['expires_at']) <= now:
            return None
        if row['status'] != 'active':
            return None
        if now - clock.parse(row['last_seen_at']) > TOUCH_EVERY:
            conn = None
            try:
                conn = self.database.connect(timeout=0)
                conn.execute('UPDATE sessions SET last_seen_at=? WHERE token_hash=?', (clock.iso(now), digest))
            except sqlite3.OperationalError as error:
                if 'locked' not in str(error).lower() and 'busy' not in str(error).lower():
                    raise
            finally:
                if conn is not None:
                    conn.close()
        return row

    def revoke(self, token: str) -> None:
        with self.database.transaction() as conn:
            conn.execute('DELETE FROM sessions WHERE token_hash=?', (token_hash(token),))

    def revoke_others(self, user_id: str, keep_token: str) -> None:
        with self.database.transaction() as conn:
            conn.execute('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', (user_id, token_hash(keep_token)))
