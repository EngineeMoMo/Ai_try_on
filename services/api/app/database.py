from __future__ import annotations

import hashlib
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

SCHEMA = '''
CREATE TABLE IF NOT EXISTS media (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL,
 path TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL,
 width INTEGER, height INTEGER, duration_seconds REAL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, provider_id TEXT NOT NULL, mode TEXT NOT NULL,
 status TEXT NOT NULL, input_json TEXT NOT NULL, fingerprint TEXT NOT NULL,
 idempotency_key TEXT NOT NULL, consent_json TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 output_json TEXT NOT NULL DEFAULT '[]', error_code TEXT, error_message TEXT,
 cancel_requested INTEGER NOT NULL DEFAULT 0, remote_id TEXT,
 reserved_cost INTEGER NOT NULL DEFAULT 0, actual_cost INTEGER,
 lease_owner TEXT, lease_until REAL, attempt_started INTEGER NOT NULL DEFAULT 0,
 UNIQUE(owner, idempotency_key)
);
CREATE INDEX IF NOT EXISTS jobs_status_idx ON jobs(status, created_at);
CREATE INDEX IF NOT EXISTS media_owner_idx ON media(owner);
CREATE TABLE IF NOT EXISTS job_media (
 job_id TEXT NOT NULL REFERENCES jobs(id), media_id TEXT NOT NULL REFERENCES media(id),
 role TEXT NOT NULL, PRIMARY KEY(job_id, media_id, role)
);
CREATE TABLE IF NOT EXISTS budget_reservations (
 job_id TEXT PRIMARY KEY, owner TEXT NOT NULL, provider_id TEXT NOT NULL,
 reserved_cost INTEGER NOT NULL, actual_cost INTEGER,
 state TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS budget_owner_idx ON budget_reservations(owner, provider_id);
CREATE TABLE IF NOT EXISTS media_reservations (
 job_id TEXT PRIMARY KEY, owner TEXT NOT NULL, size_bytes INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('user','admin')), status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
 created_at TEXT NOT NULL, last_login_at TEXT, plan_id TEXT, plan_expires_at TEXT, quota_override_bytes INTEGER, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE TABLE IF NOT EXISTS user_agreements (
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, version TEXT NOT NULL, accepted_at TEXT NOT NULL,
 PRIMARY KEY(user_id, version)
);
CREATE TABLE IF NOT EXISTS settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plans (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price_text TEXT NOT NULL DEFAULT '',
 quota_bytes INTEGER NOT NULL, duration_days INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
 sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, price_minor INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS orders (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), plan_id TEXT NOT NULL, plan_name TEXT NOT NULL,
 price_text TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK(status IN ('pending','paid','rejected','canceled')),
 source TEXT NOT NULL CHECK(source IN ('application','admin_grant','redeem')), note TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT,
 provider TEXT NOT NULL DEFAULT '', provider_ref TEXT NOT NULL DEFAULT '', amount_minor INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT '',
 payment_ref TEXT NOT NULL DEFAULT '', refunded_at TEXT
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status, created_at);
CREATE TABLE IF NOT EXISTS password_resets (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, code_hash TEXT NOT NULL, expires_at TEXT NOT NULL,
 created_by TEXT NOT NULL, created_at TEXT NOT NULL, failures INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS codes (
 code_hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('redeem','invite')), plan_id TEXT, hint TEXT NOT NULL,
 max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, expires_at TEXT, note TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL, created_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS code_uses (
 code_hash TEXT NOT NULL REFERENCES codes(code_hash), user_id TEXT NOT NULL REFERENCES users(id), used_at TEXT NOT NULL,
 PRIMARY KEY(code_hash, user_id)
);
CREATE TABLE IF NOT EXISTS vault_keys (
 user_id TEXT PRIMARY KEY REFERENCES users(id), envelope TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS vault_blobs (
 user_id TEXT NOT NULL REFERENCES users(id), blob_id TEXT NOT NULL, backend TEXT NOT NULL, object_key TEXT NOT NULL,
 size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','ready')), created_at TEXT NOT NULL,
 PRIMARY KEY(user_id, blob_id)
);
CREATE INDEX IF NOT EXISTS vault_blobs_status_idx ON vault_blobs(status, created_at);
CREATE TABLE IF NOT EXISTS vault_state (
 user_id TEXT PRIMARY KEY REFERENCES users(id), version INTEGER NOT NULL, ciphertext BLOB NOT NULL, size_bytes INTEGER NOT NULL,
 device_id TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS job_requests (
 owner TEXT NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
 job_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(owner, request_key)
);
CREATE TABLE IF NOT EXISTS vault_epochs (
 user_id TEXT PRIMARY KEY REFERENCES users(id), epoch INTEGER NOT NULL DEFAULT 0, protocol INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS object_deletions (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, backend TEXT NOT NULL, object_key TEXT NOT NULL,
 created_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, retry_at TEXT NOT NULL,
 reserved_bytes INTEGER NOT NULL DEFAULT 0,
 UNIQUE(backend, object_key)
);
CREATE INDEX IF NOT EXISTS object_deletions_retry_idx ON object_deletions(retry_at);
CREATE TABLE IF NOT EXISTS account_deletions (
 user_id TEXT PRIMARY KEY REFERENCES users(id), created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payment_events (
 id TEXT PRIMARY KEY, payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
 order_id TEXT NOT NULL DEFAULT '', payment_ref TEXT NOT NULL DEFAULT '',
 received_at TEXT NOT NULL, updated_at TEXT NOT NULL, result TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS payment_events_status_idx ON payment_events(status, received_at);
CREATE TABLE IF NOT EXISTS entitlement_periods (
 user_id TEXT NOT NULL REFERENCES users(id), generation INTEGER NOT NULL, plan_id TEXT NOT NULL,
 started_at TEXT NOT NULL, baseline_expiry TEXT, baseline_permanent INTEGER NOT NULL DEFAULT 0, baseline_quota INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id, generation)
);
CREATE TABLE IF NOT EXISTS order_grants (
 id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
 user_id TEXT NOT NULL REFERENCES users(id), plan_id TEXT NOT NULL, generation INTEGER NOT NULL,
 duration_days INTEGER NOT NULL, quota_bytes INTEGER NOT NULL, granted_at TEXT NOT NULL, revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS order_grants_period_idx ON order_grants(user_id, generation, id);
'''


class Database:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        connection = self.connect()
        try:
            version = connection.execute('PRAGMA user_version').fetchone()[0]
            if version > 10:
                raise RuntimeError('Database schema is newer than this application; refusing to modify it.')
            connection.executescript(SCHEMA)
            # Older databases lack columns added later; add them in place (existing rows keep their data).
            for table, column, ddl in (('users', 'deleted_at', 'TEXT'), ('plans', 'price_minor', 'INTEGER NOT NULL DEFAULT 0'), ('plans', 'currency', "TEXT NOT NULL DEFAULT ''"),
                                       ('orders', 'provider', "TEXT NOT NULL DEFAULT ''"), ('orders', 'provider_ref', "TEXT NOT NULL DEFAULT ''"),
                                       ('orders', 'amount_minor', 'INTEGER NOT NULL DEFAULT 0'), ('orders', 'currency', "TEXT NOT NULL DEFAULT ''"),
                                       ('orders', 'payment_ref', "TEXT NOT NULL DEFAULT ''"), ('orders', 'refunded_at', 'TEXT'),
                                       ('orders', 'duration_days', 'INTEGER'), ('orders', 'quota_bytes', 'INTEGER'),
                                       ('orders', 'snapshot_legacy', 'INTEGER NOT NULL DEFAULT 0'),
                                       ('orders', 'checkout_nonce', "TEXT NOT NULL DEFAULT ''"),
                                       ('users', 'plan_generation', 'INTEGER NOT NULL DEFAULT 0'),
                                       ('users', 'plan_quota_bytes', 'INTEGER'), ('vault_state', 'blob_ids', 'TEXT'),
                                       ('users', 'auth_version', 'INTEGER NOT NULL DEFAULT 0'),
                                       ('object_deletions', 'reserved_bytes', 'INTEGER NOT NULL DEFAULT 0'),
                                       ('payment_events', 'reviewed_at', 'TEXT'),
                                       ('payment_events', 'reviewed_by', "TEXT NOT NULL DEFAULT ''"),
                                       ('payment_events', 'review_note', "TEXT NOT NULL DEFAULT ''"),
                                       ('payment_events', 'reviewed_result', "TEXT NOT NULL DEFAULT ''")):
                if column not in {row[1] for row in connection.execute(f'PRAGMA table_info({table})')}:
                    connection.execute(f'ALTER TABLE {table} ADD COLUMN {column} {ddl}')
            connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS orders_provider_ref_idx ON orders(provider, provider_ref) WHERE provider_ref <> ''")
            connection.execute('BEGIN IMMEDIATE')
            if version < 7:
                connection.execute('''UPDATE orders SET snapshot_legacy=1,
                    duration_days=(SELECT duration_days FROM plans WHERE id=orders.plan_id),
                    quota_bytes=(SELECT quota_bytes FROM plans WHERE id=orders.plan_id)
                    WHERE duration_days IS NULL''')
                connection.execute('''UPDATE users SET plan_quota_bytes=(SELECT quota_bytes FROM plans WHERE id=users.plan_id)
                    WHERE plan_id IS NOT NULL AND plan_quota_bytes IS NULL''')
            if version < 3:
                receipts = connection.execute('SELECT * FROM job_requests').fetchall()
                for receipt in receipts:
                    job = connection.execute('SELECT idempotency_key FROM jobs WHERE id=?', (receipt['job_id'],)).fetchone()
                    key = job['idempotency_key'] if job else receipt['request_key']
                    digest = hashlib.sha256(key.encode()).hexdigest()
                    if digest != receipt['request_key']:
                        connection.execute('DELETE FROM job_requests WHERE owner=? AND request_key=?', (receipt['owner'], receipt['request_key']))
                        connection.execute('INSERT OR IGNORE INTO job_requests VALUES (?,?,?,?,?)', (receipt['owner'], digest, receipt['fingerprint'], receipt['job_id'], receipt['created_at']))
            for job in connection.execute('SELECT owner,idempotency_key,fingerprint,id,created_at FROM jobs').fetchall():
                digest = hashlib.sha256(job['idempotency_key'].encode()).hexdigest()
                connection.execute('INSERT OR IGNORE INTO job_requests VALUES (?,?,?,?,?)', (job['owner'], digest, job['fingerprint'], job['id'], job['created_at']))
            connection.execute('PRAGMA user_version = 10')
            connection.commit()
        finally:
            connection.close()

    def connect(self, timeout: float = 10) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=timeout, isolation_level=None)
        try:
            connection.row_factory = sqlite3.Row
            connection.execute('PRAGMA journal_mode=WAL')
            connection.execute('PRAGMA foreign_keys=ON')
            connection.execute(f'PRAGMA busy_timeout={int(timeout * 1000)}')
            return connection
        except BaseException:
            connection.close()
            raise

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        connection = self.connect()
        try:
            connection.execute('BEGIN IMMEDIATE')
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()

    def one(self, query: str, args: tuple = ()):
        connection = self.connect()
        try:
            return connection.execute(query, args).fetchone()
        finally:
            connection.close()

    def all(self, query: str, args: tuple = ()):
        connection = self.connect()
        try:
            return connection.execute(query, args).fetchall()
        finally:
            connection.close()
