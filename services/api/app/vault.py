"""The vault: per-user encrypted photos and wardrobe data, with quota and read-only rules from the user's plan.

Everything stored here is ciphertext made in the user's browser. The server never has the key, so it cannot read, resize,
re-encode or moderate it; it only stores, counts and returns bytes.
"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
from datetime import timedelta

from fastapi import HTTPException

from . import clock
from .appsettings import get_all
from .billing import Billing
from .blobstore import BlobMissing, LocalBlobStore, object_key
from .database import Database
from .deletions import DeletionQueue
from .disk import require_disk_capacity
from .media import problem
from .ownership import require_active_owner
from .s3 import S3BlobStore, StorageError

BLOB_ID = re.compile(r'^[A-Za-z0-9_-]{1,80}$')
MAX_STATE_BYTES = 16 * 1024 * 1024
MAX_ENVELOPE_BYTES = 8 * 1024
PENDING_MAX_AGE = timedelta(hours=1)
GC_GRACE = timedelta(hours=1)
MAX_REFERENCES_BYTES = 2 * 1024 * 1024
MAX_BLOB_CHECKS = 4
HEX = re.compile(r'^[0-9a-f]+$')


def valid_blob_id(blob_id: str) -> str:
    if not BLOB_ID.match(blob_id):
        problem(422, 'invalid_blob_id', '素材编号格式无效。')
    return blob_id


def validate_envelope(envelope: object) -> dict:
    """The wrapped data key. The server checks its shape only; it cannot open it."""
    if not isinstance(envelope, dict) or len(json.dumps(envelope)) > MAX_ENVELOPE_BYTES:
        problem(422, 'invalid_envelope', '密钥信封格式无效。')
    expected = {'v': int, 'kdf': str, 'iterations': int, 'salt': str, 'nonce': str, 'wrapped': str}
    if set(envelope) - set(expected) - {'recovery'}:
        problem(422, 'invalid_envelope', '密钥信封格式无效。')
    for key, kind in expected.items():
        if not isinstance(envelope.get(key), kind) or isinstance(envelope.get(key), bool):
            problem(422, 'invalid_envelope', '密钥信封格式无效。')
    if envelope['kdf'] != 'pbkdf2-sha256' or not 100_000 <= envelope['iterations'] <= 5_000_000 or envelope['v'] != 1:
        problem(422, 'invalid_envelope', '密钥信封参数不被接受（需要 PBKDF2-SHA256，10 万到 500 万次迭代）。')
    for key in ('salt', 'nonce', 'wrapped'):
        if not HEX.match(envelope[key]) or not 16 <= len(envelope[key]) <= 512:
            problem(422, 'invalid_envelope', '密钥信封格式无效。')
    if 'recovery' in envelope and not (isinstance(envelope['recovery'], str) and HEX.match(envelope['recovery']) and 16 <= len(envelope['recovery']) <= 512):
        problem(422, 'invalid_envelope', '密钥信封格式无效。')
    return envelope


class Vault:
    def __init__(self, database: Database, stores, billing: Billing, backend_for_new, disk_reserve_bytes: int = 64 * 1024 * 1024):
        self.database, self.stores, self.billing, self._backend_for_new = database, stores, billing, backend_for_new
        self.disk_reserve_bytes = disk_reserve_bytes
        self._verified: dict[tuple, float] = {}
        self._verification_lock = Lock()
        self.deletions = DeletionQueue(database, database.path.parent / 'media', stores)

    def epoch(self, user_id: str) -> int:
        row = self.database.one('SELECT epoch FROM vault_epochs WHERE user_id=?', (user_id,))
        return row['epoch'] if row else 0

    @staticmethod
    def _require_epoch(conn: sqlite3.Connection, user_id: str, expected: int) -> None:
        row = conn.execute('SELECT epoch FROM vault_epochs WHERE user_id=?', (user_id,)).fetchone()
        if expected != (row['epoch'] if row else 0):
            problem(409, 'vault_reset', '云存储已在另一台设备清空，请重新设置或解锁后同步。')

    # -- accounting -------------------------------------------------------------------------------------------------
    @staticmethod
    def _used(conn: sqlite3.Connection, user_id: str) -> int:
        blobs = conn.execute('SELECT COALESCE(SUM(size_bytes),0) AS n FROM vault_blobs WHERE user_id=?', (user_id,)).fetchone()['n']
        state = conn.execute('SELECT COALESCE(SUM(size_bytes),0) AS n FROM vault_state WHERE user_id=?', (user_id,)).fetchone()['n']
        return int(blobs + state)

    def used_bytes(self, user_id: str) -> int:
        connection = self.database.connect()
        try:
            return self._used(connection, user_id)
        finally:
            connection.close()

    def total_used(self) -> int:
        row = self.database.one('SELECT (SELECT COALESCE(SUM(size_bytes),0) FROM vault_blobs) + (SELECT COALESCE(SUM(size_bytes),0) FROM vault_state) AS n')
        return int(row['n'])

    def _require_write(self, conn: sqlite3.Connection, user_id: str, adding: int, reducing: bool = False) -> None:
        require_active_owner(conn, user_id)
        user = conn.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
        if user is None:
            problem(404, 'user_not_found', '账号不存在。')
        used = self._used(conn, user_id)
        ent = self.billing.entitlement(user, used, get_all(self.database))
        if not ent['storage_enabled']:
            problem(403, 'storage_disabled', '管理员没有开启云存储。')
        if reducing and adding <= 0:
            return
        if ent['state'] == 'unpaid':
            problem(403, 'plan_required', '开通套餐后才能使用云存储。')
        if ent['state'] in ('grace', 'expired') and ent['quota_bytes'] <= 0:
            problem(403, 'plan_expired', '套餐已过期，只能读取和下载，续费后才能继续保存。')
        if used + adding > ent['quota_bytes']:
            problem(507, 'storage_quota_exceeded', '云存储空间不足。可以删除不需要的照片、升级套餐，或联系管理员。')

    def require_read(self, user_id: str) -> None:
        if not get_all(self.database)['storage_enabled']:
            problem(403, 'storage_disabled', '管理员没有开启云存储。')

    # -- key envelope -----------------------------------------------------------------------------------------------
    def get_key(self, user_id: str) -> dict | None:
        row = self.database.one('SELECT k.envelope,k.version,COALESCE(e.epoch,0) AS epoch FROM vault_keys k LEFT JOIN vault_epochs e ON e.user_id=k.user_id WHERE k.user_id=?', (user_id,))
        return {'envelope': json.loads(row['envelope']), 'version': row['version'], 'epoch': row['epoch']} if row else None

    def put_key(self, user_id: str, envelope: dict, expected_version: int, expected_epoch: int = 0) -> int:
        """Create (expected 0) or replace (expected = current) the wrapped key. Compare-and-set, so two devices cannot silently overwrite each other."""
        validate_envelope(envelope)
        with self.database.transaction() as conn:
            require_active_owner(conn, user_id)
            self._require_epoch(conn, user_id, expected_epoch)
            row = conn.execute('SELECT version FROM vault_keys WHERE user_id=?', (user_id,)).fetchone()
            current = row['version'] if row else 0
            if current != expected_version:
                problem(409, 'key_conflict', '云存储的密钥已在别处设置过，请重新读取。')
            version = current + 1
            require_disk_capacity(conn, self.database.path.parent, self.disk_reserve_bytes, len(json.dumps(envelope).encode()) * 2)
            conn.execute('INSERT INTO vault_keys(user_id,envelope,version,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET envelope=excluded.envelope, version=excluded.version, updated_at=excluded.updated_at',
                         (user_id, json.dumps(envelope), version, clock.now_iso()))
        return version

    # -- blobs ------------------------------------------------------------------------------------------------------
    def list_blobs(self, user_id: str) -> list[dict]:
        rows = self.database.all("SELECT * FROM vault_blobs WHERE user_id=? AND status='ready' ORDER BY created_at", (user_id,))
        return self._verify_blobs(rows, True)

    def list_blob_page(self, user_id: str, after: str = '', limit: int = 200, verify: bool = False) -> dict:
        rows = self.database.all("SELECT * FROM vault_blobs WHERE user_id=? AND status='ready' AND blob_id>? ORDER BY blob_id LIMIT ?", (user_id, after, limit + 1))
        page = rows[:limit]
        return {'blobs': self._verify_blobs(page, verify), 'next': page[-1]['blob_id'] if len(rows) > limit else None, 'epoch': self.epoch(user_id)}

    def _verify_blobs(self, rows, force: bool) -> list[dict]:
        if not rows:
            return []
        try:
            stores = {name: self.stores[name] for name in {row['backend'] for row in rows}}

            def exists(row):
                store = stores[row['backend']]
                identity = tuple(getattr(store, field, None) for field in ('endpoint', 'region', 'bucket', 'path_style', 'prefix'))
                key = (row['backend'], identity, row['object_key'], row['sha256'], row['size_bytes'])
                with self._verification_lock:
                    checked = self._verified.get(key, 0)
                if not force and isinstance(store, S3BlobStore) and checked and time.monotonic() - checked < 60:
                    return True
                present = store.exists(row['object_key'])
                with self._verification_lock:
                    if present and len(self._verified) < 20000:
                        self._verified[key] = time.monotonic()
                    elif not present:
                        self._verified.pop(key, None)
                return present
            with ThreadPoolExecutor(max_workers=min(MAX_BLOB_CHECKS, len(rows))) as executor:
                present = executor.map(exists, rows)
                return [{'id': row['blob_id'], 'size': row['size_bytes'], 'sha256': row['sha256'], 'created_at': row['created_at']} for row, exists in zip(rows, present) if exists]
        except (StorageError, KeyError, OSError):
            problem(502, 'storage_unavailable', '云存储暂时无法核对文件，请稍后重试。')

    def put_blob(self, user_id: str, blob_id: str, data: bytes, max_bytes: int, expected_epoch: int = 0, expected_version: int | None = None) -> dict:
        valid_blob_id(blob_id)
        if not data:
            problem(422, 'empty_blob', '没有内容。')
        if len(data) > max_bytes:
            problem(413, 'blob_too_large', f'单个文件（加密后）不能超过 {max_bytes // (1024 * 1024)}MB。')
        digest = hashlib.sha256(data).hexdigest()
        key = object_key(user_id, blob_id) + '/' + uuid.uuid4().hex
        created_at = clock.now_iso()
        existing = self.database.one('SELECT * FROM vault_blobs WHERE user_id=? AND blob_id=?', (user_id, blob_id))
        try:
            present = existing is not None and (existing['status'] != 'ready' or self.stores[existing['backend']].exists(existing['object_key']))
            if not present:
                backend_name = self._backend_for_new()
                store = self.stores[backend_name]
        except (StorageError, KeyError, OSError):
            problem(502, 'storage_unavailable', '云存储暂时无法核对文件，请稍后重试。')
        # Reserve first (quota and uniqueness, atomically), then write the object, then mark ready.
        with self.database.transaction() as conn:
            require_active_owner(conn, user_id)
            self._require_epoch(conn, user_id, expected_epoch)
            current_blob = conn.execute('SELECT * FROM vault_blobs WHERE user_id=? AND blob_id=?', (user_id, blob_id)).fetchone()
            if (dict(existing) if existing is not None else None) != (dict(current_blob) if current_blob is not None else None):
                problem(409, 'blob_changed', '这份素材已在其他请求中变化，请重新核对后同步。')
            if existing is not None:
                if existing['status'] != 'ready':
                    problem(409, 'blob_pending', '这份素材尚在上传，请稍后重新同步。')
                if present:
                    problem(409, 'blob_exists', '这份素材已经在云端了。')
                state = conn.execute('SELECT version FROM vault_state WHERE user_id=?', (user_id,)).fetchone()
                current = state['version'] if state else 0
                if expected_version != current:
                    raise VersionConflict(current)
            adding = len(data) - (existing['size_bytes'] if existing else 0)
            self._require_write(conn, user_id, adding, reducing=existing is not None and adding <= 0)
            if isinstance(store, LocalBlobStore):
                require_disk_capacity(conn, store.root, self.disk_reserve_bytes, len(data))
            if isinstance(store, S3BlobStore):
                cfg = get_all(self.database)
                selected = (store.endpoint, store.region, store.bucket, store.path_style, store.prefix)
                configured = (cfg['s3_endpoint'].rstrip('/'), cfg['s3_region'], cfg['s3_bucket'], cfg['s3_path_style'], cfg['s3_prefix'].strip('/'))
                if selected != configured:
                    problem(409, 'storage_changed', '存储配置已变化，请重新同步。')
            if existing:
                conn.execute('DELETE FROM vault_blobs WHERE user_id=? AND blob_id=?', (user_id, blob_id))
            conn.execute("INSERT INTO vault_blobs(user_id,blob_id,backend,object_key,size_bytes,sha256,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)", (user_id, blob_id, backend_name, key, len(data), digest, created_at))
        try:
            store.put(key, data)
        except Exception as error:
            with self.database.transaction() as conn:
                removed = conn.execute("DELETE FROM vault_blobs WHERE user_id=? AND blob_id=? AND object_key=? AND status='pending'", (user_id, blob_id, key)).rowcount
                if removed and existing:
                    conn.execute('INSERT INTO vault_blobs(user_id,blob_id,backend,object_key,size_bytes,sha256,status,created_at) VALUES (?,?,?,?,?,?,?,?)', tuple(existing[field] for field in ('user_id', 'blob_id', 'backend', 'object_key', 'size_bytes', 'sha256', 'status', 'created_at')))
                deletion = self.deletions.enqueue(conn, user_id, backend_name, key, reserved_bytes=len(data))
                conn.execute('UPDATE object_deletions SET retry_at=? WHERE id=?', (clock.now_iso(), deletion))
            self.deletions.process(identifier=deletion)
            if isinstance(error, (StorageError, KeyError)):
                problem(502, 'storage_unavailable', '云存储暂时写不进去，这次没有保存，请稍后重试。')
            raise
        with self.database.transaction() as conn:
            try:
                require_active_owner(conn, user_id)
                self._require_epoch(conn, user_id, expected_epoch)
            except HTTPException:
                conn.execute("DELETE FROM vault_blobs WHERE user_id=? AND blob_id=? AND object_key=? AND status='pending'", (user_id, blob_id, key))
                changed = 0
            else:
                changed = conn.execute("UPDATE vault_blobs SET status='ready' WHERE user_id=? AND blob_id=? AND object_key=? AND status='pending'", (user_id, blob_id, key)).rowcount
            if changed != 1:
                deletion = self.deletions.enqueue(conn, user_id, backend_name, key, reserved_bytes=len(data))
                conn.execute('UPDATE object_deletions SET retry_at=? WHERE id=?', (clock.now_iso(), deletion))
        if changed != 1:
            # The reservation vanished while the object was being written (the person deleted it, or the account was purged): the bytes are
            # no longer counted against any quota, so they must not stay behind.
            self.deletions.process(identifier=deletion)
            problem(409, 'upload_cancelled', '这份素材在上传过程中被删除了，没有保存。')
        return {'id': blob_id, 'size': len(data), 'sha256': digest, 'created_at': created_at}

    def get_blob(self, user_id: str, blob_id: str) -> tuple[bytes, dict]:
        valid_blob_id(blob_id)
        row = self.database.one("SELECT * FROM vault_blobs WHERE user_id=? AND blob_id=? AND status='ready'", (user_id, blob_id))
        if row is None:
            problem(404, 'blob_not_found', '云端没有这份素材。')
        try:
            return self.stores[row['backend']].get(row['object_key']), {'sha256': row['sha256'], 'size': row['size_bytes']}
        except BlobMissing:
            problem(404, 'blob_missing', '云端的这份素材文件丢失了，请从另一台设备重新上传。')
        except (StorageError, KeyError):
            problem(502, 'storage_unavailable', '云存储暂时读不出来，请稍后重试。')

    def delete_blob(self, user_id: str, blob_id: str, expected_version: int | None = None, expected_epoch: int = 0) -> None:
        valid_blob_id(blob_id)
        with self.database.transaction() as conn:
            self._require_epoch(conn, user_id, expected_epoch)
            row = conn.execute('SELECT * FROM vault_blobs WHERE user_id=? AND blob_id=?', (user_id, blob_id)).fetchone()
            if row is None:
                problem(404, 'blob_not_found', '云端没有这份素材。')
            state = conn.execute('SELECT version,blob_ids FROM vault_state WHERE user_id=?', (user_id,)).fetchone()
            if expected_version is not None and expected_version != (state['version'] if state else 0):
                raise VersionConflict(state['version'] if state else 0)
            if state is not None:
                if state['blob_ids'] is None:
                    problem(409, 'references_unknown', '请先用新版客户端同步引用清单，再回收云端照片。')
                if blob_id in json.loads(state['blob_ids']):
                    problem(409, 'blob_referenced', '当前云端衣橱仍引用这份素材，不能删除。')
                if clock.parse(row['created_at']) + GC_GRACE > clock.now_dt():
                    problem(409, 'blob_recent', '新上传的素材暂不回收，等待其他设备完成提交。')
            deletion = self.deletions.enqueue(conn, user_id, row['backend'], row['object_key'], clock.iso(clock.parse(row['created_at']) + PENDING_MAX_AGE) if row['status'] == 'pending' else None, row['size_bytes'] if row['status'] == 'pending' else 0)
            conn.execute('DELETE FROM vault_blobs WHERE user_id=? AND blob_id=?', (user_id, blob_id))
        self.deletions.process(identifier=deletion)

    # -- the wardrobe document --------------------------------------------------------------------------------------
    def get_state(self, user_id: str):
        return self.database.one('SELECT s.version,s.ciphertext,s.size_bytes,s.device_id,s.updated_at,COALESCE(e.epoch,0) AS epoch FROM vault_state s LEFT JOIN vault_epochs e ON e.user_id=s.user_id WHERE s.user_id=?', (user_id,))

    def put_state(self, user_id: str, data: bytes, expected_version: int, device_id: str, blob_ids: list[str] | None = None, expected_epoch: int = 0) -> int:
        if not data:
            problem(422, 'empty_state', '没有内容。')
        if len(data) > MAX_STATE_BYTES:
            problem(413, 'state_too_large', '衣橱数据太大，无法保存到云端。')
        with self.database.transaction() as conn:
            self._require_epoch(conn, user_id, expected_epoch)
            row = conn.execute('SELECT version, size_bytes, blob_ids FROM vault_state WHERE user_id=?', (user_id,)).fetchone()
            current = row['version'] if row else 0
            if current != expected_version:
                raise VersionConflict(current)
            protocol = conn.execute('SELECT protocol FROM vault_epochs WHERE user_id=?', (user_id,)).fetchone()
            if blob_ids is None and protocol and protocol['protocol'] >= 2:
                problem(409, 'protocol_upgrade_required', '请更新客户端后再同步云端衣橱。')
            if blob_ids is not None:
                if not conn.execute('SELECT 1 FROM vault_keys WHERE user_id=?', (user_id,)).fetchone():
                    problem(409, 'vault_locked', '请先设置云存储密钥。')
                if len(blob_ids) > 20000 or any(not isinstance(identifier, str) for identifier in blob_ids):
                    problem(422, 'invalid_references', '素材引用清单无效。')
                references = sorted({valid_blob_id(identifier) for identifier in blob_ids})
                ready = {item['blob_id'] for item in conn.execute("SELECT blob_id FROM vault_blobs WHERE user_id=? AND status='ready'", (user_id,))}
                if not set(references).issubset(ready):
                    problem(409, 'missing_blob', '部分云端照片已变化，请重新上传后再保存衣橱。')
                conn.execute('INSERT INTO vault_epochs(user_id,epoch,protocol) VALUES (?,?,2) ON CONFLICT(user_id) DO UPDATE SET protocol=2', (user_id, expected_epoch))
            adding = len(data) - (row['size_bytes'] if row else 0)
            reducing = bool(row and row['blob_ids'] is not None and blob_ids is not None and adding <= 0 and set(references).issubset(json.loads(row['blob_ids'])) and (adding < 0 or set(references) < set(json.loads(row['blob_ids']))))
            self._require_write(conn, user_id, adding, reducing=reducing)
            require_disk_capacity(conn, self.database.path.parent, self.disk_reserve_bytes, len(data) * 2)
            version = current + 1
            conn.execute('INSERT INTO vault_state(user_id,version,ciphertext,size_bytes,device_id,updated_at,blob_ids) VALUES (?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET version=excluded.version, ciphertext=excluded.ciphertext, size_bytes=excluded.size_bytes, device_id=excluded.device_id, updated_at=excluded.updated_at, blob_ids=excluded.blob_ids',
                         (user_id, version, data, len(data), device_id, clock.now_iso(), json.dumps(references) if blob_ids is not None else None))
        return version

    # -- removal ----------------------------------------------------------------------------------------------------
    def purge(self, user_id: str, expected_epoch: int | None = None, expected_version: int | None = None) -> dict:
        """Delete everything this user has in the vault. Always allowed, whatever the plan or the storage switch."""
        with self.database.transaction() as conn:
            if expected_epoch is not None:
                self._require_epoch(conn, user_id, expected_epoch)
            state_row = conn.execute('SELECT version FROM vault_state WHERE user_id=?', (user_id,)).fetchone()
            version = state_row['version'] if state_row else 0
            if expected_version is not None and expected_version != version:
                raise VersionConflict(version)
            conn.execute('INSERT INTO vault_epochs(user_id,epoch) VALUES (?,1) ON CONFLICT(user_id) DO UPDATE SET epoch=epoch+1', (user_id,))
            epoch = conn.execute('SELECT epoch FROM vault_epochs WHERE user_id=?', (user_id,)).fetchone()['epoch']
            rows = conn.execute('SELECT * FROM vault_blobs WHERE user_id=?', (user_id,)).fetchall()
            deletions = [self.deletions.enqueue(conn, user_id, row['backend'], row['object_key'], clock.iso(clock.parse(row['created_at']) + PENDING_MAX_AGE) if row['status'] == 'pending' else None, row['size_bytes'] if row['status'] == 'pending' else 0) for row in rows]
            conn.execute('DELETE FROM vault_blobs WHERE user_id=?', (user_id,))
            state = conn.execute('DELETE FROM vault_state WHERE user_id=?', (user_id,)).rowcount
            key = conn.execute('DELETE FROM vault_keys WHERE user_id=?', (user_id,)).rowcount
        for deletion in deletions:
            self.deletions.process(identifier=deletion)
        return {'blobs': len(rows), 'state': state, 'key': key, 'epoch': epoch, 'pending_deletions': self.deletions.pending(user_id)}

    def collect_garbage(self, limit: int = 100) -> int:
        removed = 0
        cutoff = clock.iso(clock.now_dt() - GC_GRACE)
        rows = self.database.all("SELECT b.user_id,b.blob_id,s.version,s.blob_ids FROM vault_blobs b JOIN vault_state s ON s.user_id=b.user_id WHERE b.status='ready' AND b.created_at<=? AND s.blob_ids IS NOT NULL AND NOT EXISTS (SELECT 1 FROM json_each(s.blob_ids) WHERE value=b.blob_id) LIMIT ?", (cutoff, limit))
        for row in rows:
            if row['blob_id'] in json.loads(row['blob_ids']):
                continue
            try:
                self.delete_blob(row['user_id'], row['blob_id'], row['version'], self.epoch(row['user_id']))
            except (VersionConflict, HTTPException):
                continue
            removed += 1
        return removed

    def migrate(self, target: str, limit: int = 0, dry_run: bool = False) -> dict:
        """Move finished objects to another backend. Each object is copied, checked against its recorded SHA-256, then switched over
        and only then removed from the old place, so an interruption at any point leaves every object readable from one place."""
        report = {'moved': 0, 'already': 0, 'failed': 0, 'would_move': 0, 'bytes': 0}
        if target not in self.stores:
            problem(422, 'backend_unavailable', f'目标存储「{target}」没有配置好。')
        rows = self.database.all("SELECT * FROM vault_blobs WHERE status='ready' AND backend<>? ORDER BY created_at", (target,))
        report['already'] = self.database.one("SELECT COUNT(*) AS n FROM vault_blobs WHERE status='ready' AND backend=?", (target,))['n']
        for row in rows:
            if limit and report['moved'] + report['would_move'] >= limit:
                break
            if dry_run:
                report['would_move'] += 1
                report['bytes'] += row['size_bytes']
                continue
            target_key = object_key(row['user_id'], row['blob_id']) + '/' + uuid.uuid4().hex
            fallback = None
            try:
                with self.database.transaction() as conn:
                    target_store = self.stores[target]
                    if isinstance(target_store, LocalBlobStore):
                        require_disk_capacity(conn, target_store.root, self.disk_reserve_bytes, row['size_bytes'])
                    fallback = self.deletions.enqueue(conn, row['user_id'], target, target_key, reserved_bytes=row['size_bytes'])
                    conn.execute('UPDATE object_deletions SET retry_at=? WHERE id=?', (clock.iso(clock.now_dt() + PENDING_MAX_AGE), fallback))
                data = self.stores[row['backend']].get(row['object_key'])
                if hashlib.sha256(data).hexdigest() != row['sha256']:
                    raise ValueError('checksum mismatch')
                target_store.put(target_key, data)
                if hashlib.sha256(target_store.get(target_key)).hexdigest() != row['sha256']:
                    raise ValueError('target checksum mismatch')
                with self.database.transaction() as conn:
                    changed = conn.execute("UPDATE vault_blobs SET backend=?,object_key=? WHERE user_id=? AND blob_id=? AND backend=? AND object_key=? AND status='ready'", (target, target_key, row['user_id'], row['blob_id'], row['backend'], row['object_key'])).rowcount
                    if changed:
                        conn.execute('DELETE FROM object_deletions WHERE id=?', (fallback,))
                        source_deletion = self.deletions.enqueue(conn, row['user_id'], row['backend'], row['object_key'])
                if changed:
                    self.deletions.process(identifier=source_deletion)
                    report['moved'] += 1
                    report['bytes'] += row['size_bytes']
                else:
                    raise ValueError('source changed during migration')
            except Exception:  # noqa: BLE001 - one bad object must not stop the rest; it stays where it was, still readable.
                if fallback:
                    with self.database.transaction() as conn:
                        conn.execute('UPDATE object_deletions SET retry_at=? WHERE id=?', (clock.now_iso(), fallback))
                    self.deletions.process(identifier=fallback)
                report['failed'] += 1
        return report

    def check(self, deep: bool = False, delete_orphans: bool = False, min_age_seconds: int = 3600, limit: int = 0) -> dict:
        """Compare the database with what the storage backends really hold. Read-only unless `delete_orphans`, which removes only objects no
        row refers to AND older than `min_age_seconds` (so an upload in progress is never touched). Shallow: existence (and size on local disk).
        `deep`: also reads every object back and checks its SHA-256 (slow, and on cloud storage it downloads everything)."""
        report: dict = {'rows': 0, 'checked': 0, 'missing': [], 'size_mismatch': [], 'checksum_mismatch': [], 'unreadable': 0, 'backends_unavailable': [],
                        'stale_pending': 0, 'orphans': 0, 'orphan_bytes': 0, 'orphan_examples': [], 'deleted_orphans': 0, 'orphans_unlisted': []}
        rows = self.database.all('SELECT * FROM vault_blobs ORDER BY created_at')
        report['rows'] = len(rows)
        cutoff = clock.iso(clock.now_dt() - PENDING_MAX_AGE)
        report['stale_pending'] = sum(1 for r in rows if r['status'] == 'pending' and r['created_at'] < cutoff)
        known: dict[str, set[str]] = {}
        for deletion in self.database.all("SELECT backend,object_key FROM object_deletions WHERE backend<>'media'"):
            if deletion['backend'] in self.stores:
                known.setdefault(deletion['backend'], set()).add(self.stores[deletion['backend']].ident(deletion['object_key']))
        for row in rows:
            known.setdefault(row['backend'], set())
            if row['backend'] not in self.stores:
                if row['backend'] not in report['backends_unavailable']:
                    report['backends_unavailable'].append(row['backend'])
                continue
            store = self.stores[row['backend']]
            known[row['backend']].add(store.ident(row['object_key']))
            if row['status'] != 'ready' or (limit and report['checked'] >= limit):
                continue
            report['checked'] += 1
            who = {'user': row['user_id'], 'blob': row['blob_id'], 'backend': row['backend']}
            try:
                if deep:
                    data = store.get(row['object_key'])
                    if len(data) != row['size_bytes']:
                        report['size_mismatch'].append(who)
                    elif hashlib.sha256(data).hexdigest() != row['sha256']:
                        report['checksum_mismatch'].append(who)
                elif not store.exists(row['object_key']):
                    report['missing'].append(who)
            except BlobMissing:
                report['missing'].append(who)
            except Exception:  # noqa: BLE001 - one unreadable object must not stop the report.
                report['unreadable'] += 1
        now = time.time()
        for name in ('local', 's3'):
            if name not in self.stores:
                continue
            store = self.stores[name]
            try:
                listing = store.list_objects()
            except Exception:  # noqa: BLE001
                report['orphans_unlisted'].append(name)
                continue
            for item in listing:
                if not item['temp'] and item['ident'] in known.get(name, set()):
                    continue
                if name == 's3' and not item['ident'].startswith('u/'):
                    continue  # Not ours.
                report['orphans'] += 1
                report['orphan_bytes'] += item['size']
                if len(report['orphan_examples']) < 20:
                    report['orphan_examples'].append({'backend': name, 'ident': item['ident'][:80], 'size': item['size'], 'age_hours': int((now - item['modified']) // 3600)})
                if delete_orphans and now - item['modified'] >= min_age_seconds:
                    try:
                        store.delete_ident(item['ident'])
                        report['deleted_orphans'] += 1
                    except Exception:  # noqa: BLE001
                        pass
        return report

    def sweep_pending(self) -> int:
        """Reservations whose upload never finished (the process died mid-write) are released after an hour."""
        cutoff = clock.iso(clock.now_dt() - PENDING_MAX_AGE)
        with self.database.transaction() as conn:
            rows = conn.execute("SELECT * FROM vault_blobs WHERE status='pending' AND created_at < ?", (cutoff,)).fetchall()
            deletions = [self.deletions.enqueue(conn, row['user_id'], row['backend'], row['object_key'], reserved_bytes=row['size_bytes']) for row in rows]
            conn.execute("DELETE FROM vault_blobs WHERE status='pending' AND created_at < ?", (cutoff,))
        for deletion in deletions:
            self.deletions.process(identifier=deletion)
        return len(rows)


def build_vault(settings, database: Database, transport=None, resolver=None) -> Vault:
    """The vault with the storage backends this deployment has configured (local disk always; cloud storage when set up)."""
    from .stores import StoreRegistry
    registry = StoreRegistry(settings, database, transport, resolver)
    return Vault(database, registry, Billing(database), registry.backend_for_new, settings.media_disk_reserve_bytes)


class VersionConflict(Exception):
    def __init__(self, current: int):
        super().__init__('version conflict')
        self.current = current
