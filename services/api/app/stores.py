"""Chooses where vault objects live, from the administrator's settings and the server's credentials.

`stores['local']` is always there. `stores['s3']` exists only while the settings and credentials describe a usable cloud
storage; otherwise new data quietly goes to local disk instead of failing.
"""
from __future__ import annotations

import time
from urllib.parse import urlparse

import httpx

from . import appsettings
from .blobstore import BlobStore, LocalBlobStore
from .config import Settings
from .database import Database
from .s3 import BUCKET, S3BlobStore, validate_endpoint

ENDPOINT_CHECK_SECONDS = 60


class StoreRegistry:
    def __init__(self, settings: Settings, database: Database, transport: httpx.BaseTransport | None = None, resolver=None):
        self.settings, self.database, self.transport = settings, database, transport
        self.local = LocalBlobStore(settings.data_dir / 'vault')
        self._resolver = resolver
        self._s3: tuple[tuple, S3BlobStore, float] | None = None

    def s3_settings(self) -> dict | None:
        cfg = appsettings.get_all(self.database)
        if not (cfg['s3_endpoint'] and cfg['s3_region'] and cfg['s3_bucket'] and self.settings.s3_access_key_id and self.settings.s3_secret_access_key):
            return None
        return cfg

    def s3_configured(self) -> bool:
        return self.s3_settings() is not None

    def build_s3(self) -> S3BlobStore:
        """The cloud store for the current settings (raises ValueError if the address is unsafe or incomplete)."""
        cfg = self.s3_settings()
        if cfg is None:
            raise ValueError('云存储还没有配置完整：需要地址、区域、存储桶，以及服务端的访问密钥。')
        identity = (cfg['s3_endpoint'], cfg['s3_region'], cfg['s3_bucket'], cfg['s3_path_style'], cfg['s3_prefix'])
        now = time.monotonic()
        if self._s3 and self._s3[0] == identity and now - self._s3[2] < ENDPOINT_CHECK_SECONDS:
            return self._s3[1]
        kwargs = {'resolver': self._resolver} if self._resolver else {}
        if not BUCKET.fullmatch(cfg['s3_bucket']):
            raise ValueError('存储桶名称或区域格式不正确。')
        parsed = urlparse(cfg['s3_endpoint'].strip())
        extra_hosts = (f"{cfg['s3_bucket']}.{parsed.hostname}",) if not cfg['s3_path_style'] and parsed.hostname else ()
        endpoint = validate_endpoint(cfg['s3_endpoint'], self.settings.s3_allow_private, extra_hosts=extra_hosts, **kwargs)
        if self._s3 and self._s3[0] == identity:
            store = self._s3[1]
        else:
            store = S3BlobStore(endpoint, cfg['s3_region'], cfg['s3_bucket'], self.settings.s3_access_key_id, self.settings.s3_secret_access_key,
                                cfg['s3_path_style'], cfg['s3_prefix'], self.transport, allow_private=self.settings.s3_allow_private, resolver=self._resolver)
        self._s3 = (identity, store, now)
        return store

    def __contains__(self, name: str) -> bool:
        if name == 'local':
            return True
        if name != 's3':
            return False
        try:
            self.build_s3()
            return True
        except ValueError:
            return False

    def __getitem__(self, name: str) -> BlobStore:
        if name == 'local':
            return self.local
        if name == 's3':
            try:
                return self.build_s3()
            except ValueError as error:
                raise KeyError('s3') from error
        raise KeyError(name)

    def backend_for_new(self) -> str:
        return 's3' if appsettings.get_all(self.database)['backend'] == 's3' and 's3' in self else 'local'
