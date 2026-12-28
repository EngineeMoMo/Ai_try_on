from __future__ import annotations

import json
from dataclasses import replace
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app
from app.security import AuditLog, RateLimiter

TOKEN = 'test-only-token-not-for-deployment-12345'
HEADERS = {'Authorization': 'Bearer ' + TOKEN}


def png(size=(64, 64), color='blue'):
    output = BytesIO()
    Image.new('RGB', size, color).save(output, 'PNG')
    return output.getvalue()


def make_client(tmp_path, **overrides):
    settings = replace(Settings(data_dir=tmp_path, access_token=TOKEN, cloud_credit_limit=0), **overrides)
    app = create_app(settings)
    return TestClient(app), app


def audit_lines(tmp_path):
    path = tmp_path / 'audit' / 'audit.jsonl'
    return [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines()] if path.exists() else []


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def test_rate_limiter_window_and_independent_clients():
    clock = Clock()
    limiter = RateLimiter(clock)
    assert [limiter.check('a', 'all', 3) for _ in range(3)] == [0.0, 0.0, 0.0]
    assert limiter.check('a', 'all', 3) > 0
    assert limiter.check('b', 'all', 3) == 0.0
    clock.now += 61
    assert limiter.check('a', 'all', 3) == 0.0


def test_rate_limiter_disabled_with_zero_limit():
    limiter = RateLimiter(Clock())
    assert all(limiter.check('a', 'all', 0) == 0.0 for _ in range(1000))
    assert limiter.locked_out('a', 0, 600) == 0.0


def test_auth_lockout_expires():
    clock = Clock()
    limiter = RateLimiter(clock)
    for _ in range(3):
        limiter.record_failure('a', 600)
    assert limiter.locked_out('a', 3, 600) > 0
    assert limiter.locked_out('b', 3, 600) == 0
    clock.now += 601
    assert limiter.locked_out('a', 3, 600) == 0


def test_tracked_clients_are_bounded(monkeypatch):
    import app.security as security
    monkeypatch.setattr(security, 'MAX_TRACKED_CLIENTS', 50)
    limiter = RateLimiter(Clock())
    for index in range(500):
        limiter.check(f'client-{index}', 'all', 10)
    assert len(limiter._hits) <= 50


def test_request_rate_limit_returns_429_with_retry_after(tmp_path):
    client, _ = make_client(tmp_path, rate_limit_per_minute=5)
    with client:
        codes = [client.get('/api/jobs', headers=HEADERS).status_code for _ in range(7)]
        assert codes[:5] == [200] * 5
        assert codes[5:] == [429, 429]
        blocked = client.get('/api/jobs', headers=HEADERS)
        assert int(blocked.headers['retry-after']) >= 1
        assert blocked.json()['detail']['code'] == 'rate_limited'
        assert blocked.headers['cache-control'] == 'no-store'


def test_repeated_wrong_tokens_lock_out_wrong_tokens_but_not_the_owner(tmp_path):
    client, _ = make_client(tmp_path, auth_failure_limit=3)
    with client:
        for _ in range(3):
            assert client.get('/api/jobs', headers={'Authorization': 'Bearer wrong'}).status_code == 401
        locked = client.get('/api/jobs', headers={'Authorization': 'Bearer another-wrong-guess'})
        assert locked.status_code == 429
        assert locked.json()['detail']['code'] == 'too_many_auth_failures'
        assert client.get('/api/jobs').status_code == 429  # No token at all is treated the same.
        assert client.get('/api/jobs', headers=HEADERS).status_code == 200  # A stranger sharing the address cannot lock the owner out.
        assert client.get('/api/health').status_code == 200  # Liveness checks are never locked out.


def test_strict_mode_locks_out_the_right_token_too(tmp_path):
    client, _ = make_client(tmp_path, auth_failure_limit=3, lockout_exempts_valid_token=False)
    with client:
        for _ in range(3):
            assert client.get('/api/jobs', headers={'Authorization': 'Bearer wrong'}).status_code == 401
        assert client.get('/api/jobs', headers=HEADERS).status_code == 429


def test_strangers_cannot_use_up_the_owners_request_budget(tmp_path):
    client, _ = make_client(tmp_path, rate_limit_per_minute=3)
    with client:
        assert [client.get('/api/jobs', headers={'Authorization': 'Bearer wrong'}).status_code for _ in range(5)] == [401, 401, 401, 429, 429]
        assert client.get('/api/jobs', headers=HEADERS).status_code == 200
        # The owner still has a limit of their own.
        assert [client.get('/api/jobs', headers=HEADERS).status_code for _ in range(3)] == [200, 200, 429]


def test_failed_upload_authentication_counts_toward_lockout(tmp_path):
    client, _ = make_client(tmp_path, auth_failure_limit=2)
    with client:
        for _ in range(2):
            assert client.post('/api/media', data={'kind': 'person_image'}, files={'file': ('a.png', png(), 'image/png')}, headers={'Authorization': 'Bearer wrong'}).status_code == 401
        assert client.get('/api/jobs', headers={'Authorization': 'Bearer wrong'}).status_code == 429


def test_upload_limit_is_separate_from_general_limit(tmp_path):
    client, _ = make_client(tmp_path, upload_limit_per_minute=2)
    with client:
        def upload():
            return client.post('/api/media', data={'kind': 'garment_image'}, files={'file': ('a.png', png(), 'image/png')}, headers=HEADERS).status_code
        assert [upload(), upload(), upload()] == [201, 201, 429]
        assert client.get('/api/jobs', headers=HEADERS).status_code == 200


def test_proxy_headers_ignored_unless_trusted(tmp_path):
    client, _ = make_client(tmp_path, rate_limit_per_minute=2)
    with client:
        statuses = [client.get('/api/jobs', headers={**HEADERS, 'X-Forwarded-For': f'203.0.113.{index}'}).status_code for index in range(3)]
        assert statuses == [200, 200, 429]  # Spoofed headers cannot mint fresh budgets.


def test_trusted_proxy_uses_rightmost_hop_so_clients_are_separate(tmp_path):
    client, app = make_client(tmp_path, rate_limit_per_minute=1, trust_proxy=True)
    client = TestClient(app, client=('127.0.0.1', 50000))  # The proxy runs on this host.
    with client:
        def call(chain):
            return client.get('/api/jobs', headers={**HEADERS, 'X-Forwarded-For': chain}).status_code
        assert call('198.51.100.1, 10.0.0.5') == 200
        assert call('198.51.100.99, 10.0.0.5') == 429  # Client-supplied left entries do not matter.
        assert call('198.51.100.1, 10.0.0.6') == 200


def test_cors_headers_present_on_rejections(tmp_path):
    client, _ = make_client(tmp_path, rate_limit_per_minute=1)
    origin = {'Origin': 'http://localhost:5173'}
    with client:
        client.get('/api/jobs', headers={**HEADERS, **origin})
        blocked = client.get('/api/jobs', headers={**HEADERS, **origin})
        assert blocked.status_code == 429
        assert blocked.headers['access-control-allow-origin'] == 'http://localhost:5173'


def test_audit_log_records_access_but_never_secrets_or_names(tmp_path):
    client, _ = make_client(tmp_path)
    with client:
        client.get('/api/jobs', headers={'Authorization': 'Bearer super-secret-wrong-guess'})
        client.post('/api/media', data={'kind': 'garment_image'}, files={'file': ('my-private-name.png', png(), 'image/png')}, headers=HEADERS)
        client.get('/api/health')
    raw = (tmp_path / 'audit' / 'audit.jsonl').read_text(encoding='utf-8')
    for secret in (TOKEN, 'super-secret-wrong-guess', 'my-private-name', 'Bearer'):
        assert secret not in raw
    events = audit_lines(tmp_path)
    assert [e['event'] for e in events] == ['auth_failure', 'request']
    assert events[1]['method'] == 'POST' and events[1]['path'] == '/api/media' and events[1]['status'] == 201
    assert all('/api/health' != e.get('path') for e in events)


def test_audit_log_rotates_and_keeps_bounded_files(tmp_path):
    log = AuditLog(tmp_path / 'audit', max_bytes=400, keep=3)
    for index in range(100):
        log.record('request', n=index, filler='x' * 20)
    files = sorted(p.name for p in (tmp_path / 'audit').iterdir())
    assert files == ['audit.jsonl', 'audit.jsonl.1', 'audit.jsonl.2']
    assert all(p.stat().st_size <= 400 for p in (tmp_path / 'audit').iterdir())


def test_audit_failure_never_breaks_requests(tmp_path):
    client, _ = make_client(tmp_path)
    with client:
        (tmp_path / 'audit').rmdir() if (tmp_path / 'audit').exists() else None
        (tmp_path / 'audit').write_text('this is a file, not a directory')
        assert client.get('/api/jobs', headers=HEADERS).status_code == 200


def test_storage_quota_blocks_uploads_and_reports_usage(tmp_path):
    one = len(png())
    client, _ = make_client(tmp_path, media_quota_bytes=int(one * 2.5))
    with client:
        def upload():
            return client.post('/api/media', data={'kind': 'garment_image'}, files={'file': ('a.png', png(), 'image/png')}, headers=HEADERS)
        first, second = upload(), upload()
        assert (first.status_code, second.status_code) == (201, 201)
        refused = upload()
        assert refused.status_code == 507
        assert refused.json()['detail']['code'] == 'storage_quota_exceeded'
        usage = client.get('/api/storage', headers=HEADERS).json()
        assert usage['media_count'] == 2 and usage['used_bytes'] == one * 2 and usage['quota_bytes'] == int(one * 2.5)
        # Failed upload leaves no file behind.
        assert len(list((tmp_path / 'media').iterdir())) == 2
        # Freeing space lets uploads through again.
        assert client.delete('/api/media/' + first.json()['id'], headers=HEADERS).status_code == 204
        assert upload().status_code == 201


def test_zero_quota_means_unlimited(tmp_path):
    client, _ = make_client(tmp_path, media_quota_bytes=0)
    with client:
        for _ in range(3):
            assert client.post('/api/media', data={'kind': 'garment_image'}, files={'file': ('a.png', png(), 'image/png')}, headers=HEADERS).status_code == 201


def test_settings_from_env_validates(monkeypatch, tmp_path):
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path))
    monkeypatch.setenv('YIXU_RETENTION_DAYS', '7')
    monkeypatch.setenv('YIXU_MEDIA_QUOTA_MB', '100')
    monkeypatch.setenv('YIXU_TRUST_PROXY', 'yes')
    settings = Settings.from_env()
    assert (settings.retention_days, settings.media_quota_bytes, settings.trust_proxy) == (7, 100 * 1024 * 1024, True)
    monkeypatch.setenv('YIXU_RETENTION_DAYS', '-1')
    with pytest.raises(ValueError, match='YIXU_RETENTION_DAYS'):
        Settings.from_env()
    monkeypatch.setenv('YIXU_RETENTION_DAYS', 'soon')
    with pytest.raises(ValueError, match='whole number'):
        Settings.from_env()


def test_proxy_header_ignored_when_peer_is_public(tmp_path):
    client, app = make_client(tmp_path, rate_limit_per_minute=1, trust_proxy=True)
    client = TestClient(app, client=('8.8.8.8', 50000))  # A public address cannot vouch for anyone.
    with client:
        def call(address):
            return client.get('/api/jobs', headers={**HEADERS, 'X-Forwarded-For': address}).status_code
        assert call('203.0.113.1') == 200
        assert call('203.0.113.2') == 429


def test_malformed_forwarded_address_falls_back_to_the_peer(tmp_path):
    client, app = make_client(tmp_path, rate_limit_per_minute=1, trust_proxy=True)
    client = TestClient(app, client=('127.0.0.1', 50000))
    with client:
        def call(chain):
            return client.get('/api/jobs', headers={**HEADERS, 'X-Forwarded-For': chain}).status_code
        assert call('not-an-ip') == 200
        assert call('<script>') == 429  # Same peer bucket, nothing attacker-controlled is trusted.


def test_secrets_can_come_from_files(monkeypatch, tmp_path):
    token_file, key_file = tmp_path / 'token', tmp_path / 'fashn'
    token_file.write_text('file-based-token-0123456789abcdef\n', encoding='utf-8')
    key_file.write_text('  fashn-secret-from-file \n', encoding='utf-8')
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path / 'data'))
    for name in ('YIXU_ACCESS_TOKEN', 'FASHN_API_KEY', 'YIXU_LOCAL_MODEL_TOKEN'):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv('YIXU_ACCESS_TOKEN_FILE', str(token_file))
    monkeypatch.setenv('FASHN_API_KEY_FILE', str(key_file))
    settings = Settings.from_env()
    assert settings.access_token == 'file-based-token-0123456789abcdef'
    assert settings.fashn_key == 'fashn-secret-from-file'
    monkeypatch.setenv('FASHN_API_KEY', 'from-environment')  # An explicit value wins over the file.
    assert Settings.from_env().fashn_key == 'from-environment'
    big = tmp_path / 'big'
    big.write_text('x' * 5000)
    monkeypatch.setenv('YIXU_LOCAL_MODEL_TOKEN_FILE', str(big))
    with pytest.raises(ValueError, match='too large'):
        Settings.from_env()


def test_a_secret_file_saved_with_a_byte_order_mark_gives_the_same_secret(monkeypatch, tmp_path):
    # Notepad's "UTF-8 with BOM" and Windows PowerShell's Set-Content -Encoding UTF8 both write the mark.
    key_file = tmp_path / 'fashn'
    key_file.write_bytes(b'\xef\xbb\xbf' + b'fashn-secret-from-notepad\r\n')
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path / 'data'))
    monkeypatch.setenv('YIXU_ACCESS_TOKEN', 'token-for-this-test-0123456789abcdef')
    monkeypatch.delenv('FASHN_API_KEY', raising=False)
    monkeypatch.setenv('FASHN_API_KEY_FILE', str(key_file))
    key = Settings.from_env().fashn_key
    assert key == 'fashn-secret-from-notepad'
    ('Bearer ' + key).encode('ascii')  # It can go into a request header.


def test_database_contention_returns_503_not_an_anonymous_500(tmp_path, monkeypatch):
    import sqlite3
    from app.database import Database
    client, _ = make_client(tmp_path)
    with client:
        real = Database.transaction

        def busy(self):
            raise sqlite3.OperationalError('database is locked')
        monkeypatch.setattr(Database, 'transaction', busy)
        response = client.post('/api/media', data={'kind': 'garment_image'}, files={'file': ('a.png', png(), 'image/png')}, headers=HEADERS)
        assert response.status_code == 503
        assert response.json()['detail']['code'] == 'database_busy' and response.headers['retry-after'] == '2'
        assert list((tmp_path / 'media').iterdir()) == []  # The half-written file is removed.
        monkeypatch.setattr(Database, 'transaction', real)
        assert client.post('/api/media', data={'kind': 'garment_image'}, files={'file': ('a.png', png(), 'image/png')}, headers=HEADERS).status_code == 201
        assert any(e['event'] == 'database_busy' for e in audit_lines(tmp_path))


def test_model_url_http_needs_loopback_or_an_explicit_host(monkeypatch, tmp_path):
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path))
    monkeypatch.delenv('YIXU_LOCAL_MODEL_HTTP_HOSTS', raising=False)
    monkeypatch.setenv('YIXU_LOCAL_MODEL_URL', 'http://127.0.0.1:9000')
    assert Settings.from_env().local_model_url == 'http://127.0.0.1:9000'
    monkeypatch.setenv('YIXU_LOCAL_MODEL_URL', 'http://host.docker.internal:9000')
    with pytest.raises(ValueError, match='YIXU_LOCAL_MODEL_HTTP_HOSTS'):
        Settings.from_env()
    monkeypatch.setenv('YIXU_LOCAL_MODEL_HTTP_HOSTS', 'host.docker.internal')
    assert Settings.from_env().local_model_url == 'http://host.docker.internal:9000'
    # Only the exact host is allowed, never a neighbour or a different name.
    monkeypatch.setenv('YIXU_LOCAL_MODEL_URL', 'http://192.168.1.20:9000')
    with pytest.raises(ValueError, match='YIXU_LOCAL_MODEL_HTTP_HOSTS'):
        Settings.from_env()
    monkeypatch.setenv('YIXU_LOCAL_MODEL_URL', 'https://models.example.com')
    assert Settings.from_env().local_model_url == 'https://models.example.com'


def test_model_http_host_list_rejects_wildcards(monkeypatch, tmp_path):
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path))
    monkeypatch.setenv('YIXU_LOCAL_MODEL_URL', 'http://anything:9000')
    for bad in ('*', '0.0.0.0', 'http://host.docker.internal'):
        monkeypatch.setenv('YIXU_LOCAL_MODEL_HTTP_HOSTS', bad)
        with pytest.raises(ValueError, match='exact host names'):
            Settings.from_env()


def test_each_process_writes_its_own_audit_file_and_the_reader_merges_them(tmp_path):
    from app.security import read_audit
    directory = tmp_path / 'audit'
    api, worker = AuditLog(directory), AuditLog(directory, name='audit-worker')
    api.record('request', n=1)
    worker.record('retention_sweep', n=2)
    api.record('request', n=3)
    assert sorted(p.name for p in directory.iterdir()) == ['audit-worker.jsonl', 'audit.jsonl']
    events = [json.loads(line) for line in read_audit(directory, 10)]
    assert sorted(e['n'] for e in events) == [1, 2, 3]
    assert len(read_audit(directory, 2)) == 2
    assert read_audit(tmp_path / 'missing') == []
