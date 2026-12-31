from __future__ import annotations

from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

TOKEN = 'test-only-token-not-for-deployment-12345'
HEADERS = {'Authorization': 'Bearer ' + TOKEN}


@pytest.fixture
def web(tmp_path):
    root = tmp_path / 'web'
    (root / 'assets').mkdir(parents=True)
    (root / 'index.html').write_text('<!doctype html><title>yixu</title>', encoding='utf-8')
    (root / 'assets' / 'index-abc123.js').write_text('console.log(1)', encoding='utf-8')
    (root / 'sw.js').write_text('// service worker', encoding='utf-8')
    return root


def client_for(tmp_path, web_root, **overrides):
    settings = replace(Settings(data_dir=tmp_path / 'data', access_token=TOKEN, web_root=web_root), **overrides)
    return TestClient(create_app(settings))


def test_app_and_api_share_one_origin(tmp_path, web):
    with client_for(tmp_path, web) as client:
        page = client.get('/')
        assert page.status_code == 200 and 'yixu' in page.text
        assert client.get('/api/health').json()['status'] == 'ok'
        assert client.get('/api/jobs').status_code == 401  # API routes still win over the static mount.
        assert client.get('/api/jobs', headers=HEADERS).status_code == 200


def test_cache_policy_differs_for_shell_bundles_and_private_api(tmp_path, web):
    with client_for(tmp_path, web) as client:
        assert client.get('/').headers['cache-control'] == 'no-cache'
        assert client.get('/sw.js').headers['cache-control'] == 'no-cache'
        assert client.get('/assets/index-abc123.js').headers['cache-control'] == 'public, max-age=31536000, immutable'
        assert client.get('/api/jobs', headers=HEADERS).headers['cache-control'] == 'no-store'
        for path in ('/', '/api/health'):
            headers = client.get(path).headers
            assert headers['x-frame-options'] == 'DENY' and headers['x-content-type-options'] == 'nosniff'


@pytest.mark.parametrize('name, kind', [
    ('index.html', 'text/html'), ('app.js', 'javascript'), ('app.css', 'text/css'), ('manifest.webmanifest', 'application/manifest+json'),
    ('piece.webp', 'image/webp'), ('icon.png', 'image/png'), ('logo.svg', 'image/svg+xml'),
])
def test_every_file_of_the_app_says_what_it_is(tmp_path, web, name, kind):
    # Neither Python nor the Docker image knows .webp by itself, and next to "nosniff" a wrong kind counts.
    (web / 'assets' / name).write_bytes(b'x' * 40)
    with client_for(tmp_path, web) as client:
        assert kind in client.get(f'/assets/{name}').headers['content-type']


def test_static_files_do_not_use_up_api_limits_or_fill_the_audit_log(tmp_path, web):
    with client_for(tmp_path, web, rate_limit_per_minute=2) as client:
        assert all(client.get('/').status_code == 200 for _ in range(10))
        assert client.get('/api/jobs', headers=HEADERS).status_code == 200
        audit = (tmp_path / 'data' / 'audit' / 'audit.jsonl').read_text(encoding='utf-8')
        assert '"path":"/"' not in audit


def test_path_traversal_cannot_leave_web_root(tmp_path, web):
    (tmp_path / 'secret.txt').write_text('top secret', encoding='utf-8')
    with client_for(tmp_path, web) as client:
        for path in ('/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/..%2f..%2fsecret.txt'):
            response = client.get(path)
            assert 'top secret' not in response.text


def test_api_only_mode_has_no_static_routes(tmp_path):
    with client_for(tmp_path, None) as client:
        assert client.get('/').status_code == 404


def test_web_root_must_contain_the_built_app(tmp_path, monkeypatch):
    empty = tmp_path / 'empty'
    empty.mkdir()
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path / 'd'))
    monkeypatch.setenv('YIXU_WEB_ROOT', str(empty))
    with pytest.raises(ValueError, match='index.html'):
        Settings.from_env()
    (empty / 'index.html').write_text('x')
    assert Settings.from_env().web_root == empty.resolve()


def test_content_security_policy_on_app_and_api(tmp_path, web):
    with client_for(tmp_path, web) as client:
        page = client.get('/').headers['content-security-policy']
        for needed in ("default-src 'self'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "object-src 'none'"):
            assert needed in page
        assert "'unsafe-inline'" not in page.split('script-src')[1].split(';')[0]  # Inline script never allowed.
        api = client.get('/api/health').headers['content-security-policy']
        assert "default-src 'none'" in api and 'sandbox' in api


def test_admin_console_is_served_with_a_strict_policy_and_no_inline_script(tmp_path):
    with client_for(tmp_path, None) as client:
        page = client.get('/admin/')
        assert page.status_code == 200 and '管理后台' in page.text
        assert '<script>' not in page.text and 'onclick' not in page.text  # Only the external admin.js.
        assert client.get('/admin/admin.js').status_code == 200 and client.get('/admin/admin.css').status_code == 200
        policy = page.headers['content-security-policy']
        assert "script-src 'self'" in policy and "connect-src 'self'" in policy and "frame-ancestors 'none'" in policy
        assert page.headers['x-frame-options'] == 'DENY'
        js = client.get('/admin/admin.js').text
        assert 'innerHTML' not in js.replace("不使用 innerHTML", '')  # Data is written with textContent only.


# ---- the app's text files are sent compressed when the browser comes straight to this server ----

PROGRAM = ('export const wardrobe = { garments: [], outfits: [], plans: [] };\n' * 400).encode()


def varies(response) -> bool:
    """Whatever keeps a copy is told that the answer depends on the encoding asked for (next to the origin, which CORS adds)."""
    return 'Accept-Encoding' in [part.strip() for part in response.headers['vary'].split(',')]


@pytest.fixture
def big_web(web):
    (web / 'assets' / 'app-def456.js').write_bytes(PROGRAM)
    (web / 'assets' / 'photo-0a1b2c.png').write_bytes(b'\x89PNG' + bytes(range(256)) * 40)
    return web


def test_program_files_are_sent_gzip_compressed_to_browsers_that_accept_it(tmp_path, big_web):
    import gzip
    with client_for(tmp_path, big_web) as client:
        with client.stream('GET', '/assets/app-def456.js', headers={'Accept-Encoding': 'gzip, deflate, br'}) as packed:
            sent = b''.join(packed.iter_raw())
            assert packed.headers['content-encoding'] == 'gzip' and varies(packed)
            assert int(packed.headers['content-length']) == len(sent) < len(PROGRAM) // 10
            assert gzip.decompress(sent) == PROGRAM
            assert 'javascript' in packed.headers['content-type']
            # What the header middleware adds is still there.
            assert packed.headers['cache-control'] == 'public, max-age=31536000, immutable' and packed.headers['x-content-type-options'] == 'nosniff'
        plain = client.get('/assets/app-def456.js', headers={'Accept-Encoding': 'identity'})
        assert 'content-encoding' not in plain.headers and plain.content == PROGRAM and varies(plain)
        assert 'content-encoding' not in client.get('/assets/app-def456.js', headers={'Accept-Encoding': 'gzip;q=0, identity'}).headers
        # The two forms of one file never share a tag.
        assert plain.headers['etag'] != packed.headers['etag']


def test_small_files_pictures_parts_of_files_and_api_answers_are_left_as_they_are(tmp_path, big_web):
    with client_for(tmp_path, big_web) as client:
        gzip_please = {'Accept-Encoding': 'gzip'}
        assert 'content-encoding' not in client.get('/assets/index-abc123.js', headers=gzip_please).headers
        picture = client.get('/assets/photo-0a1b2c.png', headers=gzip_please)
        assert 'content-encoding' not in picture.headers and picture.content.startswith(b'\x89PNG')
        part = client.get('/assets/app-def456.js', headers={**gzip_please, 'Range': 'bytes=0-9'})
        assert part.status_code == 206 and 'content-encoding' not in part.headers and part.content == PROGRAM[:10]
        assert 'content-encoding' not in client.head('/assets/app-def456.js', headers=gzip_please).headers
        for path in ('/api/health', '/api/config'):
            assert 'content-encoding' not in client.get(path, headers=gzip_please).headers
        assert 'content-encoding' not in client.get('/api/jobs', headers={**HEADERS, **gzip_please}).headers


def test_a_compressed_file_is_not_sent_again_until_it_changes(tmp_path, big_web):
    import gzip
    import os
    with client_for(tmp_path, big_web) as client:
        gzip_please = {'Accept-Encoding': 'gzip'}
        first = client.get('/assets/app-def456.js', headers=gzip_please)
        again = client.get('/assets/app-def456.js', headers={**gzip_please, 'If-None-Match': first.headers['etag']})
        assert again.status_code == 304 and again.content == b'' and varies(again)
        assert again.headers['cache-control'] == 'public, max-age=31536000, immutable'
        # The tag of the plain form does not answer for the compressed one.
        plain = client.get('/assets/app-def456.js', headers={'Accept-Encoding': 'identity'})
        assert client.get('/assets/app-def456.js', headers={**gzip_please, 'If-None-Match': plain.headers['etag']}).status_code == 200
        # A new build of the same name: the copy kept in memory is not used for it.
        changed = PROGRAM.replace(b'wardrobe', b'closet')
        target = big_web / 'assets' / 'app-def456.js'
        target.write_bytes(changed)
        os.utime(target, ns=(target.stat().st_atime_ns, target.stat().st_mtime_ns + 5_000_000_000))
        with client.stream('GET', '/assets/app-def456.js', headers={**gzip_please, 'If-None-Match': first.headers['etag']}) as fresh:
            assert fresh.status_code == 200 and gzip.decompress(b''.join(fresh.iter_raw())) == changed


def test_accept_encoding_is_read_the_way_browsers_write_it():
    from app.webfiles import accepts_gzip
    assert accepts_gzip('gzip, deflate, br, zstd') and accepts_gzip('br;q=1.0, GZIP;q=0.8') and accepts_gzip('gzip; q=0.001')
    assert not accepts_gzip('') and not accepts_gzip('identity') and not accepts_gzip('br, deflate') and not accepts_gzip('gzip;q=0') and not accepts_gzip('gzip; q=0.0')
