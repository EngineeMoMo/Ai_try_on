"""S3-compatible object storage (AWS S3, Alibaba OSS, Tencent COS, Cloudflare R2, MinIO ...) with a small hand-written
SigV4 client, so the image needs no cloud SDK. Only ciphertext ever goes through here.
"""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import re
import socket
import time
from datetime import datetime
from xml.etree import ElementTree
from urllib.parse import quote, urlparse

import httpcore
import httpx

from . import clock
from .blobstore import BlobMissing

ALGORITHM = 'AWS4-HMAC-SHA256'
EMPTY_SHA256 = hashlib.sha256(b'').hexdigest()


class StorageError(Exception):
    """A cloud-storage failure with a short, safe reason (an S3 error code or a status), never a response body or a secret."""


# ---- endpoint safety ------------------------------------------------------------------------------------------------
def _blocked_always(address: ipaddress._BaseAddress) -> bool:
    return address.is_link_local or address.is_multicast or address.is_unspecified or address.is_reserved or str(address) in ('169.254.169.254', 'fd00:ec2::254')


def _private(address: ipaddress._BaseAddress) -> bool:
    return address.is_private or address.is_loopback or not address.is_global  # not is_global also covers shared address space (100.64.0.0/10, used by some cloud metadata services)


def _resolve_addresses(host: str, port: int, resolver) -> list[ipaddress._BaseAddress]:
    try:
        return [ipaddress.ip_address(host)]
    except ValueError:
        if host == 'localhost' or host.endswith('.localhost'):
            return [ipaddress.ip_address('127.0.0.1')]
    try:
        return list(dict.fromkeys(ipaddress.ip_address(info[4][0]) for info in resolver(host, port, type=socket.SOCK_STREAM)))
    except (socket.gaierror, OSError, ValueError, IndexError):
        raise ValueError('云存储地址的域名解析不了，请检查拼写和网络。') from None


def _validate_addresses(addresses: list[ipaddress._BaseAddress], allow_private: bool, scheme: str) -> None:
    if not addresses:
        raise ValueError('云存储地址的域名解析不了，请检查拼写和网络。')
    if any(_blocked_always(address) for address in addresses):
        raise ValueError('这个云存储地址指向的是内部或保留地址，已拒绝。')
    if any(_private(address) for address in addresses) and not allow_private:
        raise ValueError('这个云存储地址在内网或本机。如果确实是你自己的 MinIO，请在服务端设置 YIXU_S3_ALLOW_PRIVATE_ENDPOINTS=1。')
    if scheme == 'http' and not all(_private(address) for address in addresses):
        raise ValueError('公网上的云存储必须使用 https。')


def validate_endpoint(url: str, allow_private: bool = False, resolver=socket.getaddrinfo, extra_hosts: tuple[str, ...] = ()) -> str:
    """The normalised https origin, or ValueError. Stops an administrator-supplied address from reaching internal services or cloud metadata."""
    parsed = urlparse(url.strip())
    if parsed.scheme not in ('https', 'http') or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ('', '/'):
        raise ValueError('云存储地址需要是 https://域名 的形式，不含账号、路径和参数。')
    host = parsed.hostname.lower()
    port = parsed.port or (443 if parsed.scheme == 'https' else 80)
    for target in (host, *extra_hosts):
        _validate_addresses(_resolve_addresses(target.lower(), port, resolver), allow_private, parsed.scheme)
    return f'{parsed.scheme}://{parsed.netloc}'


class _PinnedNetworkBackend(httpcore.SyncBackend):
    def __init__(self, scheme: str, allow_private: bool, resolver=None):
        self.scheme = scheme
        self.allow_private = allow_private
        self.resolver = resolver or socket.getaddrinfo

    def connect_tcp(self, host: str, port: int, timeout: float | None = None, local_address: str | None = None, socket_options=None):
        if isinstance(host, bytes):
            host = host.decode('ascii')
        try:
            addresses = _resolve_addresses(host.lower(), port, self.resolver)
            _validate_addresses(addresses, self.allow_private, self.scheme)
        except ValueError as error:
            raise httpcore.ConnectError(str(error)) from error
        failures = []
        for address in addresses:
            try:
                return super().connect_tcp(str(address), port, timeout, local_address, socket_options)
            except (httpcore.ConnectError, httpcore.ConnectTimeout) as error:
                failures.append(error)
        raise failures[-1]


class _PinnedHTTPTransport(httpx.HTTPTransport):
    def __init__(self, scheme: str, allow_private: bool, resolver=None):
        super().__init__(trust_env=False)
        self._pool._network_backend = _PinnedNetworkBackend(scheme, allow_private, resolver)


# ---- SigV4 -----------------------------------------------------------------------------------------------------------
def _hmac(key: bytes, message: str) -> bytes:
    return hmac.new(key, message.encode(), hashlib.sha256).digest()


def signing_key(secret: str, date: str, region: str, service: str = 's3') -> bytes:
    return _hmac(_hmac(_hmac(_hmac(('AWS4' + secret).encode(), date), region), service), 'aws4_request')


def uri_encode(value: str, keep_slash: bool = True) -> str:
    return quote(value, safe='/~' if keep_slash else '~')


def canonical_query(query: dict[str, str]) -> str:
    return '&'.join(f'{uri_encode(k, False)}={uri_encode(v, False)}' for k, v in sorted(query.items()))


def sign(method: str, host: str, path: str, query: dict[str, str], headers: dict[str, str], payload_hash: str, moment: datetime,
         access_key: str, secret: str, region: str, service: str = 's3') -> dict[str, str]:
    """Headers to send (the given ones plus x-amz-date, x-amz-content-sha256 and Authorization). `path` must already be URI-encoded."""
    stamp, date = moment.strftime('%Y%m%dT%H%M%SZ'), moment.strftime('%Y%m%d')
    signed = {k.lower(): ' '.join(v.split()) for k, v in headers.items()}
    signed.update({'host': host, 'x-amz-date': stamp, 'x-amz-content-sha256': payload_hash})
    names = sorted(signed)
    canonical = '\n'.join([method, path, canonical_query(query), ''.join(f'{n}:{signed[n]}\n' for n in names), ';'.join(names), payload_hash])
    scope = f'{date}/{region}/{service}/aws4_request'
    to_sign = '\n'.join([ALGORITHM, stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    signature = hmac.new(signing_key(secret, date, region, service), to_sign.encode(), hashlib.sha256).hexdigest()
    out = {k: v for k, v in headers.items()}
    out.update({'x-amz-date': stamp, 'x-amz-content-sha256': payload_hash, 'Authorization': f'{ALGORITHM} Credential={access_key}/{scope}, SignedHeaders={";".join(names)}, Signature={signature}'})
    return out


# ---- the store ---------------------------------------------------------------------------------------------------------
BUCKET = re.compile(r'^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$')
REGION = re.compile(r'^[a-z0-9-]{2,40}$')


class S3BlobStore:
    name = 's3'

    def __init__(self, endpoint: str, region: str, bucket: str, access_key: str, secret_key: str, path_style: bool = True, prefix: str = '',
                 transport: httpx.BaseTransport | None = None, timeout: float = 60.0, allow_private: bool = False, resolver=None):
        if not BUCKET.match(bucket) or not REGION.match(region):
            raise ValueError('存储桶名称或区域格式不正确。')
        self.endpoint, self.region, self.bucket, self.path_style = endpoint.rstrip('/'), region, bucket, path_style
        self.access_key, self.secret_key, self.prefix = access_key, secret_key, prefix.strip('/')
        if any(part in ('.', '..', '') for part in self.prefix.split('/') if self.prefix):
            raise ValueError('前缀不能包含 . 或 .. 路径段。')
        parsed = urlparse(self.endpoint)
        self.scheme, self.netloc = parsed.scheme, parsed.netloc
        network_transport = transport if transport is not None else _PinnedHTTPTransport(self.scheme, allow_private, resolver)
        self.client = httpx.Client(timeout=timeout, follow_redirects=False, trust_env=False, transport=network_transport)

    def _target(self, key: str) -> tuple[str, str, str]:
        """(url, host header, encoded path) for one object."""
        full = f'{self.prefix}/{key}' if self.prefix else key
        if self.path_style:
            host, path = self.netloc, '/' + uri_encode(f'{self.bucket}/{full}')
        else:
            host, path = f'{self.bucket}.{self.netloc}', '/' + uri_encode(full)
        return f'{self.scheme}://{host}{path}', host, path

    def _call(self, method: str, key: str, body: bytes = b'', extra: dict[str, str] | None = None) -> httpx.Response:
        url, host, path = self._target(key)
        headers = sign(method, host, path, {}, extra or {}, hashlib.sha256(body).hexdigest() if body else EMPTY_SHA256, clock.now_dt(), self.access_key, self.secret_key, self.region)
        try:
            return self.client.request(method, url, headers=headers, content=body if body else None)
        except httpx.HTTPError as error:
            raise StorageError('连不上云存储服务。') from error

    @staticmethod
    def _fail(response: httpx.Response) -> StorageError:
        code = re.search(r'<Code>([A-Za-z0-9_]{1,60})</Code>', response.text[:4000] if response.headers.get('content-type', '').startswith(('application/xml', 'text/xml')) else '')
        return StorageError(f'云存储返回错误：{code.group(1) if code else response.status_code}')

    def put(self, key: str, data: bytes) -> None:
        response = self._call('PUT', key, data, {'Content-Type': 'application/octet-stream'})
        if response.status_code not in (200, 201, 204):
            raise self._fail(response)

    def get(self, key: str) -> bytes:
        response = self._call('GET', key)
        if response.status_code == 404:
            raise BlobMissing(key)
        if response.status_code != 200:
            raise self._fail(response)
        return response.content

    def delete(self, key: str) -> None:
        response = self._call('DELETE', key)
        if response.status_code not in (200, 202, 204, 404):
            raise self._fail(response)

    def exists(self, key: str) -> bool:
        response = self._call('HEAD', key)
        if response.status_code == 404:
            return False
        if response.status_code != 200:
            raise StorageError(f'云存储返回错误：{response.status_code}')
        return True

    # -- inventory (for the consistency check) -----------------------------------------------------------------------
    @staticmethod
    def ident(key: str) -> str:
        return key

    def list_objects(self, max_pages: int = 1000) -> list[dict]:
        """Everything under this store's `u/` area: {'ident' (the key without our prefix), 'size', 'modified' (epoch), 'temp': False}."""
        base = f'{self.prefix}/' if self.prefix else ''
        found: list[dict] = []
        token = ''
        for _ in range(max_pages):
            query = {'list-type': '2', 'prefix': f'{base}u/'}
            if token:
                query['continuation-token'] = token
            host, path = (self.netloc, '/' + uri_encode(self.bucket)) if self.path_style else (f'{self.bucket}.{self.netloc}', '/')
            headers = sign('GET', host, path, query, {}, EMPTY_SHA256, clock.now_dt(), self.access_key, self.secret_key, self.region)
            try:
                response = self.client.get(f'{self.scheme}://{host}{path}?{canonical_query(query)}', headers=headers)
            except httpx.HTTPError as error:
                raise StorageError('连不上云存储服务。') from error
            if response.status_code != 200:
                raise self._fail(response)
            if len(response.content) > 32 * 1024 * 1024:
                raise StorageError('云存储的清单回复过大。')
            try:
                root = ElementTree.fromstring(response.content)
            except ElementTree.ParseError as error:
                raise StorageError('云存储返回了无法解析的清单。') from error
            local = lambda element: element.tag.rsplit('}', 1)[-1]  # noqa: E731 - names come with or without the XML namespace
            truncated, token = False, ''
            for child in root:
                tag = local(child)
                if tag == 'Contents':
                    fields = {local(x): (x.text or '') for x in child}
                    key = fields.get('Key', '')
                    if base and not key.startswith(base):
                        continue
                    try:
                        modified = datetime.fromisoformat(fields.get('LastModified', '').replace('Z', '+00:00')).timestamp()
                    except ValueError:
                        modified = time.time()  # Unknown age counts as "new": never deletable by the age rule.
                    found.append({'ident': key[len(base):], 'size': int(fields.get('Size', '0') or 0), 'modified': modified, 'temp': False})
                elif tag == 'IsTruncated':
                    truncated = (child.text or '').strip().lower() == 'true'
                elif tag == 'NextContinuationToken':
                    token = child.text or ''
            if not truncated or not token:
                return found
        raise StorageError('云存储的对象太多，清单没有读完。')

    def delete_ident(self, ident: str) -> None:
        if ident.startswith('u/'):
            self.delete(ident)

    def probe(self) -> dict:
        """Write, read back and delete a small object: proves the endpoint, region, bucket and credentials all work."""
        key = f'_yixu_probe/{int(time.time())}-{hashlib.sha256(str(time.monotonic()).encode()).hexdigest()[:8]}'
        payload = b'yixu connection test'
        started = time.monotonic()
        self.put(key, payload)
        try:
            if self.get(key) != payload:
                raise StorageError('读回的内容和写入的不一致。')
        finally:
            self.delete(key)
        return {'ok': True, 'latency_ms': int((time.monotonic() - started) * 1000)}
