"""Administrator-editable settings, stored in the database so a change applies at once, without a restart.

Secrets (cloud-storage keys, API keys) are deliberately NOT here: they come from environment variables or secret files,
so they never sit in the database, a backup of it, or the admin screen.
"""
from __future__ import annotations

import json
import re
from typing import Any

from . import clock
from .database import Database

# key -> default. Validation lives in `coerce`.
DEFAULTS: dict[str, Any] = {
    'registration': 'closed',          # closed | invite | open
    'storage_enabled': False,          # master switch for server storage
    'storage_paid_required': True,     # a plan is needed to use it (free_quota_mb is the exception)
    'free_quota_mb': 0,                # storage everyone may use without a plan
    'grace_days': 60,                  # after a plan expires: read-only, user data is never deleted automatically
    'max_blob_mb': 25,                 # largest single encrypted photo
    'backend': 'local',                # local | s3
    's3_endpoint': '',                 # https://s3.amazonaws.com, https://oss-cn-hangzhou.aliyuncs.com, https://<account>.r2.cloudflarestorage.com ...
    's3_region': '',
    's3_bucket': '',
    's3_path_style': True,             # bucket in the path (MinIO, R2, most self-hosted); off = bucket in the host name (AWS virtual-hosted style)
    's3_prefix': '',
    'payments_enabled': False,         # online payment (Stripe); needs the keys and public address from the environment as well
}
CHOICES = {'registration': ('closed', 'invite', 'open'), 'backend': ('local', 's3')}
INT_RANGES = {'free_quota_mb': (0, 10_000_000), 'grace_days': (0, 3650), 'max_blob_mb': (1, 200)}
TEXT_RULES = {  # key -> (pattern, what a valid value looks like)
    's3_endpoint': (r'^(https?://[A-Za-z0-9.:\[\]-]{1,200})?/?$', '地址形如 https://s3.example.com'),
    's3_region': (r'^([a-z0-9-]{2,40})?$', '区域形如 us-east-1、oss-cn-hangzhou'),
    's3_bucket': (r'^([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])?$', '存储桶名只能是小写字母、数字、点和短横线（3 到 63 位）'),
    's3_prefix': (r'^[A-Za-z0-9._/-]{0,60}$', '前缀只能含字母、数字、点、下划线、短横线和斜杠'),
}


class SettingError(ValueError):
    pass


class SettingConflict(SettingError):
    pass


def coerce(key: str, value: Any) -> Any:
    if key not in DEFAULTS:
        raise SettingError(f'未知的设置项：{key}')
    default = DEFAULTS[key]
    if isinstance(default, bool):
        if not isinstance(value, bool):
            raise SettingError(f'{key} 需要 true 或 false。')
        return value
    if key in TEXT_RULES:
        pattern, hint = TEXT_RULES[key]
        if not isinstance(value, str) or not re.match(pattern, value.strip()):
            raise SettingError(f'{key} 格式不对：{hint}。')
        if key == 's3_prefix' and (any(part in ('.', '..') for part in value.strip().split('/')) or '//' in value):
            raise SettingError(f'{key} 不能包含 . 或 .. 这样的路径段，也不能有连续的斜杠。')
        return value.strip()
    if key in CHOICES:
        if value not in CHOICES[key]:
            raise SettingError(f'{key} 只能是：{"、".join(CHOICES[key])}。')
        return value
    low, high = INT_RANGES[key]
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise SettingError(f'{key} 需要 {low} 到 {high} 之间的整数。')
    return value


def get_all(database: Database) -> dict[str, Any]:
    values = dict(DEFAULTS)
    for row in database.all('SELECT key, value FROM settings_kv'):
        if row['key'] in DEFAULTS:
            try:
                values[row['key']] = coerce(row['key'], json.loads(row['value']))
            except (ValueError, SettingError):
                pass  # A damaged row falls back to the safe default instead of breaking every request.
    return values


def update(database: Database, patch: dict[str, Any]) -> dict[str, Any]:
    cleaned = {key: coerce(key, value) for key, value in patch.items()}
    stamp = clock.now_iso()
    with database.transaction() as connection:
        identity = {'s3_endpoint', 's3_region', 's3_bucket', 's3_path_style', 's3_prefix'}
        current = dict(DEFAULTS)
        for row in connection.execute('SELECT key,value FROM settings_kv'):
            try:
                current[row['key']] = coerce(row['key'], json.loads(row['value']))
            except ValueError:
                continue
        changed = any(key in identity and value != current.get(key, DEFAULTS[key]) for key, value in cleaned.items())
        if changed and (connection.execute("SELECT 1 FROM vault_blobs WHERE backend='s3' LIMIT 1").fetchone() or connection.execute("SELECT 1 FROM object_deletions WHERE backend='s3' LIMIT 1").fetchone()):
            raise SettingConflict('现有对象或待删除任务仍使用当前 S3 配置。请先迁移到本地并完成清理，再修改存储桶、地址或前缀。')
        for key, value in cleaned.items():
            connection.execute('INSERT INTO settings_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at', (key, json.dumps(value), stamp))
    return get_all(database)
