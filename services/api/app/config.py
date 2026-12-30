from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse


def _int_env(name: str, default: int, minimum: int = 0, maximum: int = 10_000_000) -> int:
    raw = os.environ.get(name, '').strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ValueError(f'{name} must be a whole number.') from None
    if not minimum <= value <= maximum:
        raise ValueError(f'{name} must be between {minimum} and {maximum}.')
    return value


def _secret(name: str, file_name: str | None = None) -> str:
    """A secret from NAME, or from the file named by NAME_FILE (Docker/Compose secrets). Never logged."""
    value = os.environ.get(name, '')
    path_value = os.environ.get(file_name or f'{name}_FILE', '')
    if not value and path_value:
        path = Path(path_value).resolve()
        if path.stat().st_size > 4096:
            raise ValueError(f'The file for {name} is too large.')
        # utf-8-sig: Windows editors may save "UTF-8 with BOM". The mark is not white space, so strip() leaves it, and a key that
        # starts with it cannot go into a request header: the first paid job would end as "result unknown" with nothing sent.
        value = path.read_text(encoding='utf-8-sig').strip()
    return value


def _provider_keys() -> dict:
    names = {n[:-5] if n.endswith('_FILE') else n for n in os.environ if n.startswith('YIXU_KEY_')}
    keys = {name[len('YIXU_KEY_'):].lower().replace('_', '-'): _secret(name) for name in names}
    return {provider: key for provider, key in keys.items() if key}


# The page of the Android app (apps/android-shell) comes out of the app's own package, under the address that Android keeps for
# pages inside an app. No site on the internet can have this address, so a web page somewhere else cannot use the entry. The app asks
# this server from that page, and a browser engine lets a page read the answer of another address only when the server names it here.
APP_ORIGIN = 'https://appassets.androidplatform.net'
# Pages that may read this server's answers besides the pages it serves itself: the development server of the web app, and the Android app.
DEFAULT_ORIGINS = ('http://localhost:5173', 'http://127.0.0.1:5173', APP_ORIGIN)


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    access_token: str = ''
    owner: str = 'household'
    local_model_url: str = ''
    local_model_token: str = ''
    fashn_key: str = ''
    cloud_credit_limit: int = 0
    # Spending limits for additional paid providers, in that provider's own unit (see ProviderSpec.unit), keyed by provider id.
    # Set with YIXU_BUDGET_<ID> where the id is upper-cased and - becomes _ (aliyun-aitryon -> YIXU_BUDGET_ALIYUN_AITRYON). FASHN keeps YIXU_CLOUD_CREDIT_LIMIT.
    provider_limits: dict = field(default_factory=dict, compare=False)
    # API keys for additional providers, keyed by provider id: YIXU_KEY_<ID> or YIXU_KEY_<ID>_FILE (Docker secret). Never printed (repr=False).
    provider_keys: dict = field(default_factory=dict, compare=False, repr=False)
    origins: tuple[str, ...] = DEFAULT_ORIGINS
    max_image_bytes: int = 15 * 1024 * 1024
    max_pixels: int = 36_000_000
    max_video_bytes: int = 50 * 1024 * 1024
    # Storage governance. 0 days = keep forever; 0 quota = unlimited.
    retention_days: int = 30
    unattached_media_hours: int = 24
    media_total_quota_bytes: int = 10 * 1024 * 1024 * 1024  # everyone's try-on material together (the per-owner quota alone would multiply with every account)
    media_quota_bytes: int = 2 * 1024 * 1024 * 1024
    media_disk_reserve_bytes: int = 64 * 1024 * 1024
    # Abuse protection, per client address. 0 disables a limit.
    rate_limit_per_minute: int = 240
    # Signed-in people syncing a big wardrobe send one request per photo, so the vault has its own, higher, per-person limit.
    vault_limit_per_minute: int = 1200
    upload_limit_per_minute: int = 20
    auth_failure_limit: int = 10
    auth_failure_window_seconds: int = 600
    # Only set behind a reverse proxy you control, so the rightmost X-Forwarded-For hop is the real client.
    trust_proxy: bool = False
    # A request that carries the correct access token is never blocked by the wrong-token lockout or by other people's
    # request volume (behind Docker or a proxy every visitor shares one address, so otherwise a stranger could lock the owner out).
    lockout_exempts_valid_token: bool = True
    # Cloud object storage credentials. Never stored in the database or shown in the admin console; the rest is set there.
    s3_access_key_id: str = ''
    s3_secret_access_key: str = ''
    s3_allow_private: bool = False  # Needed for a MinIO on your own network; public https endpoints never need it.
    # Online payment (Stripe Checkout). Keys only from the environment or secret files; the public address is where the person returns to.
    stripe_secret_key: str = ''
    stripe_webhook_secret: str = ''
    public_url: str = ''
    # Optional built H5 app (index.html + assets) served by the API itself, so app and API share one HTTPS origin.
    web_root: Path | None = None

    def api_key(self, provider_id: str) -> str:
        return self.fashn_key if provider_id == 'fashn' else self.provider_keys.get(provider_id, '')

    def budget_limit(self, provider_id: str) -> int:
        """The operator's spending cap for a paid provider; 0 means it cannot be used."""
        return self.cloud_credit_limit if provider_id == 'fashn' else int(self.provider_limits.get(provider_id, 0))

    @classmethod
    def from_env(cls) -> 'Settings':
        token = _secret('YIXU_ACCESS_TOKEN')
        data_dir = Path(os.environ.get('YIXU_DATA_DIR', str(Path(__file__).resolve().parents[1] / '.data'))).resolve()
        model_url = os.environ.get('YIXU_LOCAL_MODEL_URL', '').rstrip('/')
        if model_url:
            parsed = urlparse(model_url)
            if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ('', '/'):
                raise ValueError('YIXU_LOCAL_MODEL_URL must be a valid administrator-configured origin.')
            allowed_http = {h.strip().lower() for h in os.environ.get('YIXU_LOCAL_MODEL_HTTP_HOSTS', '').split(',') if h.strip()}
            if any(h in ('*', '0.0.0.0') or '/' in h or ':' in h and not h.startswith('[') and h.count(':') > 1 for h in allowed_http):
                raise ValueError('YIXU_LOCAL_MODEL_HTTP_HOSTS must list exact host names, for example host.docker.internal.')
            if parsed.scheme == 'http' and parsed.hostname.lower() not in {'localhost', '127.0.0.1', '::1'} | allowed_http:
                raise ValueError('Unencrypted model connections are allowed only on loopback, or on a host you list in YIXU_LOCAL_MODEL_HTTP_HOSTS (for example host.docker.internal when the model runs on the Docker host).')
        web_root_value = os.environ.get('YIXU_WEB_ROOT', '').strip()
        web_root = Path(web_root_value).resolve() if web_root_value else None
        if web_root is not None and not (web_root / 'index.html').is_file():
            raise ValueError('YIXU_WEB_ROOT must point to the built H5 folder containing index.html. Run npm run build first.')
        return cls(
            data_dir=data_dir,
            access_token=token,
            owner=os.environ.get('YIXU_OWNER_ID', 'household'),
            local_model_url=model_url,
            local_model_token=_secret('YIXU_LOCAL_MODEL_TOKEN'),
            fashn_key=_secret('FASHN_API_KEY'),
            cloud_credit_limit=max(0, int(os.environ.get('YIXU_CLOUD_CREDIT_LIMIT', '0'))),
            provider_limits={name[len('YIXU_BUDGET_'):].lower().replace('_', '-'): _int_env(name, 0) for name in os.environ if name.startswith('YIXU_BUDGET_')},
            provider_keys=_provider_keys(),
            origins=tuple(x.strip() for x in os.environ.get('YIXU_ALLOWED_ORIGINS', ','.join(DEFAULT_ORIGINS)).split(',') if x.strip()),
            retention_days=_int_env('YIXU_RETENTION_DAYS', 30, maximum=3650),
            unattached_media_hours=_int_env('YIXU_UNATTACHED_MEDIA_HOURS', 24, minimum=1, maximum=24 * 365),
            media_quota_bytes=_int_env('YIXU_MEDIA_QUOTA_MB', 2048, maximum=10_000_000) * 1024 * 1024,
            media_total_quota_bytes=_int_env('YIXU_MEDIA_TOTAL_QUOTA_MB', 10240, maximum=100_000_000) * 1024 * 1024,
            media_disk_reserve_bytes=_int_env('YIXU_MEDIA_DISK_RESERVE_MB', 64, maximum=1_000_000) * 1024 * 1024,
            rate_limit_per_minute=_int_env('YIXU_RATE_LIMIT_PER_MINUTE', 240, maximum=100_000),
            vault_limit_per_minute=_int_env('YIXU_VAULT_LIMIT_PER_MINUTE', 1200, maximum=1_000_000),
            upload_limit_per_minute=_int_env('YIXU_UPLOAD_LIMIT_PER_MINUTE', 20, maximum=100_000),
            auth_failure_limit=_int_env('YIXU_AUTH_FAILURE_LIMIT', 10, maximum=1000),
            trust_proxy=os.environ.get('YIXU_TRUST_PROXY', '').strip().lower() in ('1', 'true', 'yes'),
            s3_access_key_id=_secret('YIXU_S3_ACCESS_KEY_ID'),
            s3_secret_access_key=_secret('YIXU_S3_SECRET_ACCESS_KEY'),
            s3_allow_private=os.environ.get('YIXU_S3_ALLOW_PRIVATE_ENDPOINTS', '').strip().lower() in ('1', 'true', 'yes'),
            lockout_exempts_valid_token=os.environ.get('YIXU_LOCKOUT_EXEMPTS_VALID_TOKEN', '1').strip().lower() in ('1', 'true', 'yes'),
            stripe_secret_key=_secret('YIXU_STRIPE_SECRET_KEY'),
            stripe_webhook_secret=_secret('YIXU_STRIPE_WEBHOOK_SECRET'),
            public_url=os.environ.get('YIXU_PUBLIC_URL', '').strip().rstrip('/'),
            web_root=web_root,
        )
