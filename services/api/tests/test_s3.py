from __future__ import annotations

import hashlib
import hmac
import json
import re
import socket
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote

import httpx
import httpcore
import pytest
from fastapi.testclient import TestClient

from app import clock
from app.blobstore import BlobMissing
from app.config import Settings
from app.main import create_app
from app.s3 import S3BlobStore, StorageError, _PinnedNetworkBackend, canonical_query, sign, signing_key, uri_encode, validate_endpoint
from helpers import HOUSEHOLD, World
from test_vault import ENVELOPE, put_blob, subscribe  # noqa: F401  (subscribe/put_blob are shared helpers)

AK, SK = 'AKIAEXAMPLEKEY0001', 'super-secret-key-that-must-never-leak-0123456789'
AWS_AK, AWS_SK = 'AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'


# ---- a small S3 that really checks signatures -----------------------------------------------------------------------
class FakeS3:
    def __init__(self, access_key=AK, secret=SK, bucket='yixu-bucket', path_style=True):
        self.access_key, self.secret, self.bucket, self.path_style = access_key, secret, bucket, path_style
        self.objects: dict[str, bytes] = {}
        self.requests: list[httpx.Request] = []
        self.down = False
        self.redirect = False
        self.modified: dict[str, str] = {}

    def key_of(self, request: httpx.Request) -> str:
        path = unquote(request.url.path)
        if self.path_style:
            assert path.startswith(f'/{self.bucket}/'), path
            return path[len(self.bucket) + 2:]
        assert request.url.host.startswith(self.bucket + '.'), request.url.host
        return path[1:]

    def _xml(self, status: int, code: str) -> httpx.Response:
        return httpx.Response(status, text=f'<?xml version="1.0"?><Error><Code>{code}</Code><Message>nope</Message></Error>', headers={'content-type': 'application/xml'})

    def verify(self, request: httpx.Request) -> str | None:
        """None if the signature is valid, else the S3 error code. Recomputes the signature the way AWS does."""
        auth = request.headers.get('authorization', '')
        match = re.match(r'AWS4-HMAC-SHA256 Credential=([^/]+)/(\d{8})/([^/]+)/s3/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$', auth)
        if not match:
            return 'InvalidRequest'
        access_key, date, region, signed, signature = match.groups()
        if access_key != self.access_key:
            return 'InvalidAccessKeyId'
        stamp = request.headers['x-amz-date']
        if abs(datetime.strptime(stamp, '%Y%m%dT%H%M%SZ').replace(tzinfo=timezone.utc) - clock.now_dt()) > timedelta(minutes=5):
            return 'RequestTimeTooSkewed'
        body = request.content
        if request.headers['x-amz-content-sha256'] != hashlib.sha256(body).hexdigest():
            return 'XAmzContentSHA256Mismatch'
        names = signed.split(';')
        headers = ''.join(f'{n}:{" ".join(request.headers[n].split())}\n' for n in names)
        canonical = '\n'.join([request.method, request.url.raw_path.decode().split('?')[0], canonical_query(dict(request.url.params)), headers, signed, request.headers['x-amz-content-sha256']])
        scope = f'{date}/{region}/s3/aws4_request'
        to_sign = '\n'.join(['AWS4-HMAC-SHA256', stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
        expected = hmac.new(signing_key(self.secret, date, region), to_sign.encode(), hashlib.sha256).hexdigest()
        return None if hmac.compare_digest(expected, signature) else 'SignatureDoesNotMatch'

    page_size = 2

    def listing(self, request: httpx.Request) -> httpx.Response:
        prefix = request.url.params.get('prefix', '')
        keys = sorted(k for k in self.objects if k.startswith(prefix))
        start = int(request.url.params.get('continuation-token', '0') or 0)
        page = keys[start:start + self.page_size]
        more = start + self.page_size < len(keys)
        items = ''.join(f'<Contents><Key>{k}</Key><LastModified>{self.modified.get(k, "2020-01-01T00:00:00.000Z")}</LastModified><Size>{len(self.objects[k])}</Size></Contents>' for k in page)
        body = f'<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>{self.bucket}</Name><IsTruncated>{"true" if more else "false"}</IsTruncated>' + (f'<NextContinuationToken>{start + self.page_size}</NextContinuationToken>' if more else '') + items + '</ListBucketResult>'
        return httpx.Response(200, text=body, headers={'content-type': 'application/xml'})

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.down:
            raise httpx.ConnectError('connection refused')
        if self.redirect:
            return httpx.Response(307, headers={'location': 'http://169.254.169.254/latest/meta-data/'})
        error = self.verify(request)
        if error:
            return self._xml(403, error)
        if request.method == 'GET' and request.url.params.get('list-type') == '2':
            return self.listing(request)
        key = self.key_of(request)
        if request.method == 'PUT':
            self.objects[key] = request.content
            return httpx.Response(200)
        if key not in self.objects:
            return self._xml(404, 'NoSuchKey') if request.method != 'HEAD' else httpx.Response(404)
        if request.method == 'GET':
            return httpx.Response(200, content=self.objects[key])
        if request.method == 'HEAD':
            return httpx.Response(200)
        if request.method == 'DELETE':
            del self.objects[key]
            return httpx.Response(204)
        return self._xml(405, 'MethodNotAllowed')


def make_store(fake: FakeS3, **kw) -> S3BlobStore:
    options = dict(endpoint='https://s3.example.com', region='us-east-1', bucket=fake.bucket, access_key=fake.access_key, secret_key=fake.secret, path_style=fake.path_style)
    return S3BlobStore(**{**options, **kw}, transport=httpx.MockTransport(fake))


# ---- SigV4 itself ---------------------------------------------------------------------------------------------------
def test_sigv4_matches_the_published_aws_examples():
    moment = datetime(2013, 5, 24, tzinfo=timezone.utc)
    got = sign('GET', 'examplebucket.s3.amazonaws.com', '/test.txt', {}, {'Range': 'bytes=0-9'}, hashlib.sha256(b'').hexdigest(), moment, AWS_AK, AWS_SK, 'us-east-1')
    assert got['Authorization'].endswith('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
    body = b'Welcome to Amazon S3.'
    put = sign('PUT', 'examplebucket.s3.amazonaws.com', '/' + uri_encode('test$file.text'), {}, {'Date': 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY'}, hashlib.sha256(body).hexdigest(), moment, AWS_AK, AWS_SK, 'us-east-1')
    assert put['Authorization'].endswith('Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd')
    assert 'SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class' in put['Authorization']


def test_uri_encoding_rules():
    assert uri_encode('a b/c$d') == 'a%20b/c%24d'
    assert uri_encode('蓝/衬衫') == '%E8%93%9D/%E8%A1%AC%E8%A1%AB'
    assert uri_encode('keep-_.~/ok') == 'keep-_.~/ok'
    assert uri_encode('a/b', keep_slash=False) == 'a%2Fb'
    assert canonical_query({'b': '2', 'a': '1 2'}) == 'a=1%202&b=2'


# ---- endpoint safety ------------------------------------------------------------------------------------------------
def resolver(*addresses):
    return lambda host, port, type=None: [(2, 1, 6, '', (a, port)) for a in addresses]


@pytest.mark.parametrize('url', ['https://s3.amazonaws.com', 'https://oss-cn-hangzhou.aliyuncs.com/', 'https://acct.r2.cloudflarestorage.com'])
def test_public_https_endpoints_are_accepted(url):
    assert validate_endpoint(url, resolver=resolver('52.216.1.1')).startswith('https://')


@pytest.mark.parametrize('url', ['ftp://x.com', 'https://user:pw@x.com', 'https://x.com/bucket', 'https://x.com?a=1', 'https://x.com#f', 'x.com', 'https://'])
def test_malformed_endpoints_are_rejected(url):
    with pytest.raises(ValueError):
        validate_endpoint(url, resolver=resolver('52.216.1.1'))


def test_internal_addresses_are_rejected_by_default():
    for host, ip in [('localhost', None), ('10.0.0.5', None), ('192.168.1.9', None), ('172.16.3.3', None), ('127.0.0.1', None), ('[::1]', None), ('internal.corp', '10.1.2.3')]:
        with pytest.raises(ValueError, match='内网|内部'):
            validate_endpoint(f'https://{host}', resolver=resolver(ip or '127.0.0.1'))


def test_cloud_metadata_and_link_local_are_always_rejected():
    for host in ('169.254.169.254', '169.254.1.1', '[fd00:ec2::254]', '[fe80::1]'):
        with pytest.raises(ValueError, match='内部或保留'):
            validate_endpoint(f'https://{host}', allow_private=True, resolver=resolver('127.0.0.1'))
    with pytest.raises(ValueError, match='内部或保留'):
        validate_endpoint('https://sneaky.example.com', allow_private=True, resolver=resolver('169.254.169.254'))  # A name that points at the metadata service.


def test_private_endpoints_allowed_only_when_the_operator_says_so_and_http_only_there():
    assert validate_endpoint('http://minio.lan:9000', True, resolver=resolver('192.168.1.20')) == 'http://minio.lan:9000'
    assert validate_endpoint('https://minio.lan', True, resolver=resolver('10.0.0.8')) == 'https://minio.lan'
    with pytest.raises(ValueError, match='https'):
        validate_endpoint('http://public.example.com', True, resolver=resolver('52.1.1.1'))
    with pytest.raises(ValueError, match='内网'):
        validate_endpoint('http://minio.lan:9000', False, resolver=resolver('192.168.1.20'))


def test_a_name_that_resolves_to_both_public_and_private_is_rejected():
    with pytest.raises(ValueError, match='内网'):
        validate_endpoint('https://mixed.example.com', resolver=resolver('52.1.1.1', '10.0.0.1'))


def test_virtual_host_bucket_name_is_validated_too():
    def resolve(host, port, **kwargs):
        address = '52.1.1.1' if host == 'storage.example.com' else '127.0.0.1'
        return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', (address, port))]

    with pytest.raises(ValueError, match='内网'):
        validate_endpoint('https://storage.example.com', resolver=resolve, extra_hosts=('review-bucket.storage.example.com',))


def test_tcp_connect_uses_the_exact_address_that_was_validated(monkeypatch):
    resolutions, connections = [], []

    def resolve(host, port, **kwargs):
        resolutions.append((host, port))
        return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', ('52.216.1.1', port))]

    def stop(address, timeout=None, source_address=None):
        connections.append(address)
        raise ConnectionRefusedError('isolated test')

    monkeypatch.setattr(socket, 'create_connection', stop)
    backend = _PinnedNetworkBackend('https', False, resolve)
    with pytest.raises(httpcore.ConnectError):
        backend.connect_tcp('storage.example.com', 443)
    assert resolutions == [('storage.example.com', 443)]
    assert connections == [('52.216.1.1', 443)]


def test_tcp_connect_rejects_a_private_dns_answer_before_socket_creation(monkeypatch):
    connections = []

    def stop(address, timeout=None, source_address=None):
        connections.append(address)
        raise ConnectionRefusedError('isolated test')

    monkeypatch.setattr(socket, 'create_connection', stop)
    backend = _PinnedNetworkBackend('https', False, resolver('127.0.0.1'))
    with pytest.raises(httpcore.ConnectError, match='内网'):
        backend.connect_tcp('storage.example.com', 443)
    assert connections == []


def test_unresolvable_name_gives_a_plain_message():
    def broken(*a, **k):
        import socket
        raise socket.gaierror('nope')
    with pytest.raises(ValueError, match='解析不了'):
        validate_endpoint('https://nonexistent.example.invalid', resolver=broken)


# ---- the store ------------------------------------------------------------------------------------------------------
def test_put_get_exists_delete_roundtrip_with_signatures_checked_by_the_fake():
    fake = FakeS3(); store = make_store(fake)
    store.put('u/user1/blob-1', b'ciphertext')
    assert store.exists('u/user1/blob-1') and not store.exists('u/user1/other')
    assert store.get('u/user1/blob-1') == b'ciphertext'
    store.delete('u/user1/blob-1'); store.delete('u/user1/blob-1')  # Deleting twice is fine.
    assert not store.exists('u/user1/blob-1')
    with pytest.raises(BlobMissing):
        store.get('u/user1/blob-1')
    assert {r.method for r in fake.requests} == {'PUT', 'GET', 'HEAD', 'DELETE'}


def test_path_style_and_virtual_hosted_style_address_the_bucket_correctly():
    path = FakeS3(path_style=True); make_store(path).put('k/1', b'x')
    assert path.requests[0].url.host == 's3.example.com' and path.requests[0].url.path == '/yixu-bucket/k/1'
    host = FakeS3(path_style=False); make_store(host).put('k/1', b'x')
    assert host.requests[0].url.host == 'yixu-bucket.s3.example.com' and host.requests[0].url.path == '/k/1'


def test_prefix_and_unusual_keys():
    fake = FakeS3(); store = make_store(fake, prefix='/yixu/prod/')
    store.put('u/用户 1/照片$1.bin', b'x')
    assert list(fake.objects) == ['yixu/prod/u/用户 1/照片$1.bin']
    assert store.get('u/用户 1/照片$1.bin') == b'x'


def test_wrong_credentials_give_a_short_reason_and_never_leak_the_secret():
    fake = FakeS3(); store = make_store(fake, secret_key='the-wrong-secret-key-value-123456789')
    with pytest.raises(StorageError) as error:
        store.put('k', b'x')
    assert str(error.value) == '云存储返回错误：SignatureDoesNotMatch'
    assert 'wrong-secret' not in str(error.value) and SK not in str(error.value)
    with pytest.raises(StorageError, match='InvalidAccessKeyId'):
        make_store(fake, access_key='AKIANOTTHEKEY00000').put('k', b'x')


def test_unreachable_storage_is_a_storage_error_not_a_crash():
    fake = FakeS3(); fake.down = True
    with pytest.raises(StorageError, match='连不上'):
        make_store(fake).put('k', b'x')


def test_redirects_are_never_followed():
    fake = FakeS3(); fake.redirect = True
    with pytest.raises(StorageError):
        make_store(fake).get('k')
    assert len(fake.requests) == 1  # It did not go on to the address in the Location header.


def test_probe_writes_reads_and_cleans_up():
    fake = FakeS3(); result = make_store(fake).probe()
    assert result['ok'] is True and fake.objects == {}
    assert all('_yixu_probe/' in unquote(r.url.path) for r in fake.requests)


def test_probe_reports_a_bad_bucket_and_a_bad_region_format_is_refused():
    fake = FakeS3(); fake.bucket = 'other-bucket'
    with pytest.raises(AssertionError):
        make_store(fake, bucket='yixu-bucket').probe()  # The fake notices the request went to the wrong bucket.
    with pytest.raises(ValueError):
        make_store(FakeS3(), bucket='Bad_Bucket!')
    with pytest.raises(ValueError):
        make_store(FakeS3(), region='US EAST')


# ---- through the whole app --------------------------------------------------------------------------------------------
@pytest.fixture
def cloud(tmp_path):
    fake = FakeS3()
    settings = Settings(data_dir=tmp_path, access_token=HOUSEHOLD, s3_access_key_id=AK, s3_secret_access_key=SK)
    app = create_app(settings, s3_transport=httpx.MockTransport(fake), resolver=resolver('52.216.1.1'))
    with TestClient(app) as client:
        world = World(client, app)
        admin = world.admin()
        yield world, admin, fake


S3_SETTINGS = {'s3_endpoint': 'https://s3.example.com', 's3_region': 'us-east-1', 's3_bucket': 'yixu-bucket', 's3_path_style': True}


def use_s3(world, admin):
    assert world.client.put('/api/admin/settings', json={**S3_SETTINGS, 'backend': 's3'}, headers=admin).status_code == 200


def test_the_console_can_test_the_connection_and_switch_to_cloud_storage(cloud):
    world, admin, fake = cloud
    assert world.client.get('/api/admin/settings', headers=admin).json()['s3_ready'] is False
    refused = world.client.put('/api/admin/settings', json={'backend': 's3'}, headers=admin)
    assert refused.status_code == 422 and refused.json()['detail']['code'] == 'storage_not_ready'
    assert world.client.get('/api/admin/settings', headers=admin).json()['settings']['backend'] == 'local'  # Fell back; nothing half-applied.
    assert world.client.put('/api/admin/settings', json=S3_SETTINGS, headers=admin).status_code == 200
    assert world.client.post('/api/admin/storage/test', headers=admin).json()['ok'] is True
    use_s3(world, admin)
    assert world.client.get('/api/admin/settings', headers=admin).json()['settings']['backend'] == 's3'


def test_secrets_never_appear_in_settings_responses_the_database_or_the_audit_log(cloud, tmp_path):
    world, admin, fake = cloud
    use_s3(world, admin)
    world.client.post('/api/admin/storage/test', headers=admin)
    page = world.client.get('/api/admin/settings', headers=admin)
    assert {k: v for k, v in page.json()['secrets_configured'].items() if k.startswith('s3_')} == {'s3_access_key_id': True, 's3_secret_access_key': True, 's3_allow_private_endpoints': False}
    everything = page.text + world.client.get('/api/admin/audit?tail=500', headers=admin).text
    everything += ''.join(str(dict(r)) for r in world.state.database.all('SELECT * FROM settings_kv'))
    for secret in (SK, AK):
        assert secret not in everything
    assert SK not in (tmp_path / 'audit' / 'audit.jsonl').read_text(encoding='utf-8')


def test_a_failing_test_connection_explains_without_leaking(tmp_path):
    fake = FakeS3(secret='not-the-configured-secret-0000000000000')
    app = create_app(Settings(data_dir=tmp_path, access_token=HOUSEHOLD, s3_access_key_id=AK, s3_secret_access_key=SK), s3_transport=httpx.MockTransport(fake), resolver=resolver('52.216.1.1'))
    with TestClient(app) as client:
        world = World(client, app); admin = world.admin()
        client.put('/api/admin/settings', json=S3_SETTINGS, headers=admin)
        result = client.post('/api/admin/storage/test', headers=admin).json()
        assert result == {'ok': False, 'message': '云存储返回错误：SignatureDoesNotMatch'}


def test_unsafe_or_incomplete_cloud_settings_are_refused(cloud):
    world, admin, fake = cloud
    bad = [{'s3_endpoint': 'ftp://x'}, {'s3_bucket': 'Bad Bucket'}, {'s3_region': 'US EAST 1'}, {'s3_prefix': '../../etc'}, {'s3_path_style': 'yes'}]
    for patch in bad:
        assert world.client.put('/api/admin/settings', json=patch, headers=admin).status_code == 422, patch
    # A well-formed address that points at the metadata service is rejected when the backend is switched on.
    world.client.put('/api/admin/settings', json={**S3_SETTINGS, 's3_endpoint': 'https://169.254.169.254'}, headers=admin)
    result = world.client.put('/api/admin/settings', json={'backend': 's3'}, headers=admin)
    assert result.status_code == 422 and '内部或保留' in result.json()['detail']['message']
    assert world.client.post('/api/admin/storage/test', headers=admin).json()['ok'] is False
    assert fake.requests == []  # Nothing was ever sent to that address.


def test_users_data_goes_to_the_cloud_and_comes_back_and_none_of_it_is_on_local_disk(cloud, tmp_path):
    world, admin, fake = cloud
    use_s3(world, admin)
    user = subscribe(world, 'cloud01', 5, admin)
    assert put_blob(world, user, 'photo-1', b'ENCRYPTED-PHOTO').status_code == 201
    uid = world.state.accounts.by_username('cloud01')['id']
    key = world.state.database.one("SELECT object_key FROM vault_blobs WHERE user_id=? AND blob_id='photo-1'", (uid,))['object_key']
    assert key.startswith(f'u/{uid}/photo-1/')
    assert list(fake.objects) == [key] and fake.objects[key] == b'ENCRYPTED-PHOTO'
    assert not [p for p in (tmp_path / 'vault').rglob('*') if p.is_file()]
    assert world.client.get('/api/vault/blobs/photo-1', headers=user).content == b'ENCRYPTED-PHOTO'
    assert world.state.database.one("SELECT backend FROM vault_blobs WHERE blob_id='photo-1'")['backend'] == 's3'
    assert world.client.delete('/api/vault/blobs/photo-1', headers=user).status_code == 204 and fake.objects == {}


def test_switching_backends_leaves_old_data_readable_where_it_is(cloud):
    world, admin, fake = cloud
    user = subscribe(world, 'mix01', 5, admin)
    put_blob(world, user, 'on-disk', b'local')
    use_s3(world, admin)
    put_blob(world, user, 'in-cloud', b'cloud')
    world.client.put('/api/admin/settings', json={'backend': 'local'}, headers=admin)
    put_blob(world, user, 'disk-again', b'local2')
    assert [world.client.get(f'/api/vault/blobs/{b}', headers=user).content for b in ('on-disk', 'in-cloud', 'disk-again')] == [b'local', b'cloud', b'local2']


def test_cloud_outage_is_a_clear_error_and_frees_the_reservation(cloud):
    world, admin, fake = cloud
    use_s3(world, admin)
    user = subscribe(world, 'down01', 1, admin)
    put_blob(world, user, 'ok', b'x' * 1000)
    fake.down = True
    failed = put_blob(world, user, 'during-outage', b'x' * 1000)
    assert failed.status_code == 502 and failed.json()['detail']['code'] == 'storage_unavailable'
    assert world.client.get('/api/vault/blobs/ok', headers=user).json()['detail']['code'] == 'storage_unavailable'
    uid = world.state.accounts.by_username('down01')['id']
    assert world.state.vault.used_bytes(uid) == 1000  # The failed upload is not counted against the quota.
    fake.down = False
    assert put_blob(world, user, 'during-outage', b'x' * 1000).status_code == 201


def test_removing_the_credentials_falls_back_to_local_for_new_data(cloud, tmp_path):
    world, admin, fake = cloud
    use_s3(world, admin)
    world.state.stores.settings = replace(world.state.stores.settings, s3_secret_access_key='')
    assert world.state.stores.backend_for_new() == 'local'
    user = subscribe(world, 'nocreds1', 5, admin)
    assert put_blob(world, user, 'b', b'x').status_code == 201
    assert world.state.database.one("SELECT backend FROM vault_blobs WHERE blob_id='b'")['backend'] == 'local'


# ---- migration -----------------------------------------------------------------------------------------------------------
def fill(world, admin, count=5):
    user = subscribe(world, 'move01', 20, admin)
    for i in range(count):
        put_blob(world, user, f'b{i}', f'payload-{i}'.encode() * 10)
    return user


def test_migrate_to_cloud_dry_run_then_real_and_data_stays_readable(cloud, tmp_path):
    world, admin, fake = cloud
    user = fill(world, admin)
    use_s3(world, admin)
    assert world.state.vault.migrate('s3', dry_run=True)['would_move'] == 5 and fake.objects == {}
    report = world.state.vault.migrate('s3')
    assert report['moved'] == 5 and report['failed'] == 0 and len(fake.objects) == 5
    assert not [p for p in (tmp_path / 'vault').rglob('*') if p.is_file()]  # Old copies removed only after the switch.
    assert world.client.get('/api/vault/blobs/b3', headers=user).content == b'payload-3' * 10
    assert world.state.vault.migrate('s3') == {'moved': 0, 'already': 5, 'failed': 0, 'would_move': 0, 'bytes': 0}


def test_migration_is_resumable_and_works_back_to_local(cloud):
    world, admin, fake = cloud
    user = fill(world, admin)
    use_s3(world, admin)
    assert world.state.vault.migrate('s3', limit=2)['moved'] == 2
    assert {r['backend'] for r in world.state.database.all('SELECT backend FROM vault_blobs')} == {'local', 's3'}
    assert all(world.client.get(f'/api/vault/blobs/b{i}', headers=user).status_code == 200 for i in range(5))  # Mixed state is fine.
    assert world.state.vault.migrate('s3')['moved'] == 3
    assert world.state.vault.migrate('local')['moved'] == 5 and fake.objects == {}


def test_a_damaged_object_is_not_moved_and_does_not_stop_the_others(cloud, tmp_path):
    world, admin, fake = cloud
    user = fill(world, admin, 3)
    use_s3(world, admin)
    victim = next(p for p in (tmp_path / 'vault').rglob('*') if p.is_file())
    victim.write_bytes(b'bit rot')
    report = world.state.vault.migrate('s3')
    assert report['moved'] == 2 and report['failed'] == 1
    assert victim.exists() and len(fake.objects) == 2  # The damaged one stays where it was; nothing was deleted on a failed check.


def test_migrating_to_an_unconfigured_cloud_is_refused(world):
    with pytest.raises(Exception, match='没有配置好|422'):
        world.state.vault.migrate('s3')


def test_cli_migrate_dry_run_reports(tmp_path, monkeypatch, capsys):
    from app.maintenance import main as maintenance
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path))
    monkeypatch.setattr('sys.argv', ['maintenance', 'migrate-storage', '--to', 'local', '--dry-run'])
    maintenance()
    assert '"would_move": 0' in capsys.readouterr().out


def test_settings_from_env_reads_cloud_secrets_from_files(monkeypatch, tmp_path):
    (tmp_path / 'ak').write_text('FILEKEYID\n'); (tmp_path / 'sk').write_text('file-secret-value\n')
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path / 'd'))
    monkeypatch.setenv('YIXU_S3_ACCESS_KEY_ID_FILE', str(tmp_path / 'ak')); monkeypatch.setenv('YIXU_S3_SECRET_ACCESS_KEY_FILE', str(tmp_path / 'sk'))
    monkeypatch.setenv('YIXU_S3_ALLOW_PRIVATE_ENDPOINTS', '1')
    settings = Settings.from_env()
    assert (settings.s3_access_key_id, settings.s3_secret_access_key, settings.s3_allow_private) == ('FILEKEYID', 'file-secret-value', True)


# ---- consistency check -----------------------------------------------------------------------------------------------------
def inventory_world(cloud):
    world, admin, fake = cloud
    user = subscribe(world, 'chk01', 20, admin)
    for i in range(3):
        put_blob(world, user, f'local{i}', f'local-{i}'.encode() * 20)
    use_s3(world, admin)
    for i in range(3):
        put_blob(world, user, f'cloud{i}', f'cloud-{i}'.encode() * 20)
    return world, admin, fake


def test_check_on_a_healthy_vault_finds_nothing_even_across_two_backends_and_several_list_pages(cloud):
    world, admin, fake = inventory_world(cloud)
    for deep in (False, True):
        report = world.state.vault.check(deep=deep)
        assert report['rows'] == 6 and report['checked'] == 6
        assert report['missing'] == report['size_mismatch'] == report['checksum_mismatch'] == [] and report['orphans'] == 0 and report['orphans_unlisted'] == []
    assert sum(1 for r in fake.requests if r.method == 'GET' and r.url.params.get('list-type') == '2') >= 4  # three objects, two per page, twice (once per run)


def test_check_reports_missing_corrupt_and_orphaned_objects_and_changes_nothing(cloud, tmp_path):
    world, admin, fake = inventory_world(cloud)
    vault = world.state.vault
    row = lambda blob: world.state.database.one('SELECT * FROM vault_blobs WHERE blob_id=?', (blob,))  # noqa: E731
    del fake.objects[row('cloud0')['object_key']]                                   # a cloud object vanished
    vault.stores['local'].delete(row('local0')['object_key'])                       # a local file vanished
    fake.objects[row('cloud1')['object_key']] = b'tampered bytes!!'                 # a cloud object changed
    fake.objects['u/someone/stray'] = b'left behind'                                # nobody's row points here
    (tmp_path / 'vault' / 'ab').mkdir(parents=True, exist_ok=True)
    (tmp_path / 'vault' / 'ab' / ('f' * 64)).write_bytes(b'orphan on disk')
    before = dict(fake.objects)
    shallow = vault.check()
    assert {m['blob'] for m in shallow['missing']} == {'cloud0', 'local0'} and shallow['checksum_mismatch'] == []
    deep = vault.check(deep=True)
    assert {m['blob'] for m in deep['missing']} == {'cloud0', 'local0'} and [m['blob'] for m in deep['size_mismatch'] + deep['checksum_mismatch']] == ['cloud1']
    assert deep['orphans'] == 2 and deep['orphan_bytes'] == len(b'left behind') + len(b'orphan on disk')
    assert fake.objects == before and (tmp_path / 'vault' / 'ab' / ('f' * 64)).exists()  # reporting deletes nothing


def test_deleting_orphans_spares_recent_objects_and_anything_a_row_points_at(cloud, tmp_path):
    world, admin, fake = inventory_world(cloud)
    vault = world.state.vault
    fake.objects['u/someone/old-stray'] = b'old'
    fake.objects['u/someone/new-stray'] = b'new'
    import time as _time
    fake.modified['u/someone/new-stray'] = _time.strftime('%Y-%m-%dT%H:%M:%S.000Z', _time.gmtime())  # just written: maybe an upload in flight
    report = vault.check(delete_orphans=True)
    assert report['orphans'] == 2 and report['deleted_orphans'] == 1
    assert 'u/someone/old-stray' not in fake.objects and 'u/someone/new-stray' in fake.objects
    assert vault.check()['missing'] == [] and len(fake.objects) == 4  # all real blobs intact


def test_check_survives_an_unreachable_cloud_and_a_removed_backend(cloud):
    world, admin, fake = inventory_world(cloud)
    fake.down = True
    report = world.state.vault.check()
    assert report['unreadable'] == 3 and report['orphans_unlisted'] == ['s3']
    world.state.stores.settings = replace(world.state.stores.settings, s3_secret_access_key='')
    report = world.state.vault.check()
    assert report['backends_unavailable'] == ['s3'] and report['rows'] == 6


def test_check_storage_command_prints_a_report(tmp_path, monkeypatch, capsys):
    import sys
    from app import maintenance
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path)); monkeypatch.setenv('YIXU_ACCESS_TOKEN', HOUSEHOLD)
    monkeypatch.setattr(sys, 'argv', ['maintenance', 'check-storage', '--limit', '5'])
    maintenance.main()
    printed = json.loads(capsys.readouterr().out)
    assert printed['rows'] == 0 and printed['orphans'] == 0
