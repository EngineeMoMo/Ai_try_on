from __future__ import annotations

import base64
import json
from dataclasses import dataclass, field
from typing import Literal
from urllib.parse import urlparse

import httpx

from .config import Settings

MODES = ('photo_tryon', 'video_tryon', 'image_to_video')
CATEGORIES = ['tops', 'bottoms', 'one-pieces']


class ProviderError(Exception):
    def __init__(self, code: str, message: str, uncertain: bool = False):
        super().__init__(message)
        self.code, self.uncertain = code, uncertain


@dataclass
class ProviderResult:
    data: bytes
    mime: str = 'image/png'
    cost: int = 0


@dataclass(frozen=True)
class ProviderSpec:
    """Everything the rest of the service needs to know about a try-on provider, so jobs, budget and the worker never mention a vendor by name.

    kind        'sync'  : one call returns the image (local model).
                'async' : submit returns a remote id, then the result is polled (cloud services). A known remote id is only ever polled, never submitted again.
    cost_per_job  whole units of `unit` reserved per job. 0 means free (local). Anything above 0 is paid: it needs the person's separate cloud consent
                and an operator budget, and its reservation is kept unless the failure is one of `release_codes` (a failure the vendor is known not to bill).
    """
    id: str
    name: str
    location: Literal['local', 'cloud']
    kind: Literal['sync', 'async']
    privacy: str
    price_note: str
    unit: str = 'credit'
    cost_per_job: int = 0
    release_codes: frozenset[str] = field(default_factory=frozenset)

    @property
    def paid(self) -> bool:
        return self.cost_per_job > 0

    @property
    def needs_cloud_consent(self) -> bool:
        return self.location == 'cloud'

    @property
    def interruption_is_failure(self) -> bool:
        """A free model on this computer that answers in the same call: when that call is cut off there is no bill and no remote result to collect
        later, so the job has simply failed and may be generated again. Everywhere else the outcome stays unknown until somebody has checked it."""
        return self.location == 'local' and self.kind == 'sync' and not self.paid

    @property
    def supports_pair(self) -> bool:
        """A top and a bottom in one job are two calls in a row, the second on the picture the first one made. That is only offered where a second call
        costs nothing and leaves no second remote id to keep track of."""
        return self.kind == 'sync' and not self.paid


class ProviderAdapter:
    """One vendor or model. Subclass, set `spec`, and implement `readiness` plus either `run` (sync) or `submit` and `status` (async)."""
    spec: ProviderSpec

    def __init__(self, settings: Settings):
        self.settings = settings

    def readiness(self) -> tuple[bool, bool, str]:
        """(configured, ready, reason shown when not ready). `ready` may do a quick, bounded health check."""
        raise NotImplementedError

    def describe(self) -> dict:
        configured, ready, reason = self.readiness()
        return {
            'id': self.spec.id, 'name': self.spec.name, 'location': self.spec.location, 'configured': configured,
            'modes': [{'mode': mode, 'available': ready if mode == 'photo_tryon' else False,
                       'reason': (None if ready else reason) if mode == 'photo_tryon' else '尚未接入经过实测的视频模型，本模式暂不可用。',
                       'categories': CATEGORIES if mode == 'photo_tryon' else [],
                       'pairs': mode == 'photo_tryon' and self.spec.supports_pair,
                       'max_duration_seconds': 10 if mode == 'video_tryon' else 5 if mode == 'image_to_video' else None,
                       'max_bytes': self.settings.max_video_bytes if mode == 'video_tryon' else self.settings.max_image_bytes} for mode in MODES],
            'privacy': self.spec.privacy, 'price_note': self.spec.price_note,
            'unit': self.spec.unit, 'cost_per_job': self.spec.cost_per_job,
        }

    def run(self, person: bytes, garment: bytes, category: str) -> ProviderResult:
        raise ProviderError('unsupported_mode', '该服务商不是同步服务商。')

    def submit(self, person: bytes, garment: bytes, category: str) -> str:
        raise ProviderError('unsupported_mode', '该服务商不是异步服务商。')

    def status(self, remote_id: str) -> tuple[str, ProviderResult | None]:
        raise ProviderError('unsupported_mode', '该服务商不是异步服务商。')

    @staticmethod
    def bounded(response: httpx.Response, limit: int) -> bytes:
        """Read a response body but stop at `limit` bytes: a vendor must not be able to fill the disk or memory."""
        chunks, size = [], 0
        for chunk in response.iter_bytes():
            size += len(chunk)
            if size > limit:
                raise ProviderError('output_too_large', '模型输出超过大小限制。', uncertain=True)
            chunks.append(chunk)
        return b''.join(chunks)


    def fetch_image(self, url: str, allowed_host_suffixes: tuple[str, ...]) -> bytes:
        """Download a result image a vendor returned as a link. The vendor chooses the link, so it is treated as untrusted: https only, no credentials in the
        address, the host must be (a subdomain of) one the adapter's author listed, no redirects, PNG/JPEG only, size capped. Use this and never a bare httpx.get."""
        parsed = urlparse(url)
        host = (parsed.hostname or '').lower()
        allowed = any(host == suffix or host.endswith('.' + suffix) for suffix in allowed_host_suffixes)
        if parsed.scheme != 'https' or parsed.username or parsed.password or not host or not allowed:
            raise ProviderError('vendor_output_url_rejected', '服务商返回的结果地址不在允许的范围内，未下载。', uncertain=True)
        try:
            with httpx.Client(timeout=60, follow_redirects=False, trust_env=False) as client:
                with client.stream('GET', url) as response:
                    if response.status_code != 200:
                        raise ProviderError('vendor_output_unavailable', '结果图片暂时无法下载或已过期。', uncertain=True)
                    if response.headers.get('content-type', '').split(';')[0].strip().lower() not in ('image/png', 'image/jpeg'):
                        raise ProviderError('vendor_output_invalid', '服务商返回的结果不是 PNG 或 JPEG 图片。', uncertain=True)
                    return self.bounded(response, self.settings.max_image_bytes)
        except httpx.HTTPError as error:
            raise ProviderError('vendor_output_unavailable', '下载结果图片时连接中断。', uncertain=True) from error


class LocalModelAdapter(ProviderAdapter):
    """A model server on this computer (see docs/local-ai.md). The id is historical: it now fronts whichever local photo model is running."""
    spec = ProviderSpec(
        id='local-catvton', name='本地照片模型', location='local', kind='sync',
        privacy='仅发送给你配置的本地模型服务，不自动转云。', price_note='本地运算，不收取云API费用；耗时需要本机实测。',
    )

    def _headers(self) -> dict[str, str]:
        return {'Authorization': f'Bearer {self.settings.local_model_token}'} if self.settings.local_model_token else {}

    def readiness(self) -> tuple[bool, bool, str]:
        configured = bool(self.settings.local_model_url)
        ready, reason = False, '尚未部署本地照片模型；配置模型服务后才能生成。'
        if configured:
            try:
                with httpx.Client(timeout=3, follow_redirects=False, trust_env=False) as client:
                    response = client.get(self.settings.local_model_url + '/health', headers=self._headers())
                    response.raise_for_status()
                    info = response.json()
                    if not isinstance(info, dict):
                        raise ValueError('Invalid health response')
                    modes = info.get('modes')
                    ready = info.get('ready') is True and isinstance(modes, list) and 'photo_tryon' in modes
                    reason = str(info.get('reason') or '本地模型尚未加载完成。')[:300]
            except (httpx.HTTPError, ValueError):
                reason = '本地模型服务未连接，请检查电脑上的模型进程。'
        return configured, ready, reason

    def run(self, person: bytes, garment: bytes, category: str) -> ProviderResult:
        if not self.settings.local_model_url:
            raise ProviderError('local_not_configured', '本地模型未配置。')
        try:
            with httpx.Client(timeout=httpx.Timeout(600, connect=5), follow_redirects=False, trust_env=False) as client:
                with client.stream('POST', self.settings.local_model_url + '/photo', headers=self._headers(), data={'category': category}, files={'person': ('person.png', person, 'image/png'), 'garment': ('garment.png', garment, 'image/png')}) as response:
                    if response.status_code == 429:
                        raise ProviderError('local_busy', '本地模型繁忙，这次未开始生成，请稍后再试。')
                    if response.status_code != 200:
                        raise ProviderError('local_generation_failed', '本地模型返回错误，请检查模型进程；未自动转云。')
                    if response.headers.get('content-type', '').split(';')[0] not in ('image/png', 'image/jpeg'):
                        raise ProviderError('local_invalid_output', '本地模型没有返回图片。')
                    return ProviderResult(self.bounded(response, self.settings.max_image_bytes))
        except httpx.HTTPError as error:
            raise ProviderError('local_connection', '本地推理连接中断；电脑可能仍在计算，请检查模型状态后再试。', uncertain=True) from error


class FashnAdapter(ProviderAdapter):
    spec = ProviderSpec(
        id='fashn', name='FASHN 照片试穿（可选）', location='cloud', kind='async', unit='credit', cost_per_job=1,
        privacy='第三方云处理，可能涉及境外传输。请求记录不自动删除；输出有保留期。', price_note='v1.6为1 credit/张。人民币单价以服务商账户实时账单为准。',
        release_codes=frozenset({'cloud_not_configured', 'cloud_submit_rejected', 'cloud_generation_failed', 'unsupported_mode'}),
    )

    def readiness(self) -> tuple[bool, bool, str]:
        configured = bool(self.settings.fashn_key)
        return configured, bool(configured and self.settings.budget_limit(self.spec.id) > 0), '未配置FASHN密钥或测试额度为0。'

    def submit(self, person: bytes, garment: bytes, category: str) -> str:
        if not self.settings.fashn_key:
            raise ProviderError('cloud_not_configured', '云端密钥未配置。')
        payload = {'model_name': 'tryon-v1.6', 'inputs': {
            'model_image': 'data:image/png;base64,' + base64.b64encode(person).decode(),
            'garment_image': 'data:image/png;base64,' + base64.b64encode(garment).decode(),
            'category': category, 'return_base64': True, 'num_samples': 1, 'moderation_level': 'conservative',
        }}
        try:
            with httpx.Client(timeout=45, follow_redirects=False) as client:
                response = client.post('https://api.fashn.ai/v1/run', headers={'Authorization': 'Bearer ' + self.settings.fashn_key}, json=payload)
                if response.status_code >= 500:
                    raise ProviderError('cloud_submit_unknown', '云端提交结果未知，可能已创建任务；不会自动重试扣费。', uncertain=True)
                if response.status_code >= 400:
                    raise ProviderError('cloud_submit_rejected', '云端拒绝请求，请检查额度、密钥和素材。')
                info = response.json()
                if not isinstance(info, dict):
                    raise ProviderError('cloud_submit_unknown', '云端返回格式无效，提交状态需核对。', uncertain=True)
                remote_id = info.get('id')
                if not isinstance(remote_id, str) or not remote_id or len(remote_id) > 160:
                    raise ProviderError('cloud_submit_unknown', '云端未返回有效任务编号，需要人工核对。', uncertain=True)
                return remote_id
        except (httpx.HTTPError, ValueError) as error:
            raise ProviderError('cloud_submit_unknown', '提交时网络中断，结果未知；请核对云端账单，不要重复生成。', uncertain=True) from error

    def status(self, remote_id: str) -> tuple[str, ProviderResult | None]:
        if not remote_id or not remote_id.isascii() or not all(c.isalnum() or c in '-_' for c in remote_id):
            raise ProviderError('invalid_remote_id', '云任务编号格式无效。')
        with httpx.Client(timeout=30, follow_redirects=False) as client:
            with client.stream('GET', 'https://api.fashn.ai/v1/status/' + remote_id, headers={'Authorization': 'Bearer ' + self.settings.fashn_key}) as response:
                if response.status_code >= 400:
                    raise ProviderError('cloud_status_unavailable', '暂时无法查询云任务状态，请稍后再查，不要重复提交。', uncertain=True)
                info = json.loads(self.bounded(response, self.settings.max_image_bytes * 2))
        if not isinstance(info, dict):
            raise ProviderError('cloud_status_invalid', '云端任务状态格式无效，请稍后核对。', uncertain=True)
        status = info.get('status')
        if status == 'failed':
            raise ProviderError('cloud_generation_failed', '云端生成失败；按当前官方规则失败预测不消耗credit，实际以账单为准。')
        if status in ('starting', 'in_queue', 'processing'):
            return 'running', None
        if status != 'completed':
            raise ProviderError('cloud_status_unknown', '云端返回未知任务状态，暂停查询并保留预算。', uncertain=True)
        outputs = info.get('output', [])
        if not isinstance(outputs, list) or not outputs or not isinstance(outputs[0], str):
            raise ProviderError('cloud_output_missing', '云端结果缺失或已过期。', uncertain=True)
        data_uri = outputs[0]
        if not data_uri.startswith(('data:image/png;base64,', 'data:image/jpeg;base64,')):
            raise ProviderError('cloud_output_format', '服务未返回请求的base64图片；为保护隐私，不下载任意外部链接。', uncertain=True)
        try:
            data = base64.b64decode(data_uri.split(',', 1)[1], validate=True)
        except ValueError as error:
            raise ProviderError('cloud_output_invalid', '云端图片编码损坏。', uncertain=True) from error
        if len(data) > self.settings.max_image_bytes:
            raise ProviderError('cloud_output_too_large', '云端结果过大，未保存。', uncertain=True)
        return 'succeeded', ProviderResult(data, cost=self.spec.cost_per_job)


class Providers:
    """The registry. Jobs, budget and the worker only ever talk to this, by provider id."""

    def __init__(self, settings: Settings, extra: tuple[ProviderAdapter, ...] = ()):
        self.settings = settings
        self.adapters: dict[str, ProviderAdapter] = {}
        for adapter in (LocalModelAdapter(settings), FashnAdapter(settings), *extra):
            if adapter.spec.id in self.adapters:
                raise ValueError(f'Duplicate provider id: {adapter.spec.id}')
            self.adapters[adapter.spec.id] = adapter

    def spec(self, provider_id: str) -> ProviderSpec | None:
        adapter = self.adapters.get(provider_id)
        return adapter.spec if adapter else None

    def specs(self) -> list[ProviderSpec]:
        return [adapter.spec for adapter in self.adapters.values()]

    def capabilities(self) -> list[dict]:
        return [adapter.describe() for adapter in self.adapters.values()]

    def _adapter(self, provider_id: str) -> ProviderAdapter:
        adapter = self.adapters.get(provider_id)
        if adapter is None:
            raise ProviderError('unsupported_provider', '未配置该模型服务。')
        return adapter

    def run(self, provider_id: str, person: bytes, garment: bytes, category: str) -> ProviderResult:
        return self._adapter(provider_id).run(person, garment, category)

    def submit(self, provider_id: str, person: bytes, garment: bytes, category: str) -> str:
        return self._adapter(provider_id).submit(person, garment, category)

    def status(self, provider_id: str, remote_id: str) -> tuple[str, ProviderResult | None]:
        return self._adapter(provider_id).status(remote_id)
