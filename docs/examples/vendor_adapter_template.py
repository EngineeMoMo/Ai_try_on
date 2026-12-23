"""Template for a new ASYNCHRONOUS cloud try-on vendor (submit, then poll). Copy to services/api/app/providers_<vendor>.py and replace every TODO
with what the vendor's own documentation says. Read docs/commercial-api-integration.md first, especially "适配器必须遵守的规则".

Everything below is made up (a fictitious vendor on the reserved .invalid domain). It is kept working and tested (tests/test_vendor_template.py) so
that the safety rules it shows do not rot: unsure means uncertain, known refusals release the reservation, results are fetched through
`fetch_image`, ids are validated, sizes and timeouts are bounded.

Register it with one line in Providers.__init__ (providers.py), or in a test: Providers(settings, extra=(ExampleVendorAdapter(settings),)).
Configure it with:   YIXU_KEY_EXAMPLE_VENDOR_FILE=/run/secrets/example_vendor_key     YIXU_BUDGET_EXAMPLE_VENDOR=500   (500 fen = 5 yuan)
"""
from __future__ import annotations

import base64

import httpx

from app.providers import ProviderAdapter, ProviderError, ProviderResult, ProviderSpec

API = 'https://api.example-vendor.invalid'            # TODO: the vendor's base URL (https only)
RESULT_HOSTS = ('results.example-vendor.invalid',)    # TODO: the only hosts result images may be downloaded from (suffix match)


def _valid_id(value: object) -> bool:
    """Vendor ids end up in URLs and in our database: accept only a short plain token."""
    return isinstance(value, str) and 0 < len(value) <= 160 and value.isascii() and all(c.isalnum() or c in '-_' for c in value)


class ExampleVendorAdapter(ProviderAdapter):
    spec = ProviderSpec(
        id='example-vendor',                              # lower-case letters, digits, hyphens. Never change it once jobs exist.
        name='示例厂商 照片试穿',                           # shown to people: say what it is
        location='cloud', kind='async',
        unit='fen', cost_per_job=20,                      # TODO: the vendor's price per image in its smallest billing unit, as an integer
        privacy='第三方云处理。照片会发送到服务商（TODO: 写明所在地区、保留多久、是否用于训练、如何删除）。',   # TODO: from the vendor's terms
        price_note='0.20 元/张（TODO: 以服务商当前价格为准，实际以账单为准）。',
        # ONLY failures the vendor is known not to bill. Anything else keeps the reserved money (see the rules in the doc).
        release_codes=frozenset({'example_rejected', 'example_generation_failed'}),
    )

    def readiness(self):
        key = self.settings.api_key(self.spec.id)
        return bool(key), bool(key and self.settings.budget_limit(self.spec.id) > 0), '未配置服务商密钥或测试额度为0。'

    def _headers(self) -> dict[str, str]:
        return {'Authorization': 'Bearer ' + self.settings.api_key(self.spec.id)}

    def submit(self, person: bytes, garment: bytes, category: str) -> str:
        if not self.settings.api_key(self.spec.id):
            raise ProviderError('example_rejected', '云端密钥未配置。')              # nothing was sent, so the reservation is released
        body = {                                                                 # TODO: the vendor's real request format
            'person_image': base64.b64encode(person).decode(),
            'garment_image': base64.b64encode(garment).decode(),
            'category': category,
        }
        try:
            with httpx.Client(timeout=45, follow_redirects=False) as client:
                response = client.post(f'{API}/v1/tryon', headers=self._headers(), json=body)
        except httpx.HTTPError as error:
            # We cannot know whether the vendor received it. Never retry; the person is told to check the vendor's bill.
            raise ProviderError('example_submit_unknown', '提交时网络中断，结果未知；请核对服务商账单，不要重复生成。', uncertain=True) from error
        if response.status_code >= 500:
            raise ProviderError('example_submit_unknown', '服务商提交结果未知，可能已创建任务；不会自动重试扣费。', uncertain=True)
        if response.status_code >= 400:
            raise ProviderError('example_rejected', '服务商拒绝了请求，请检查额度、密钥和素材。')   # a clear refusal: known not to bill
        try:
            task_id = response.json()['task_id']
        except (ValueError, KeyError, TypeError):
            task_id = None
        if not _valid_id(task_id):
            raise ProviderError('example_submit_unknown', '服务商没有返回有效的任务编号，需要人工核对。', uncertain=True)
        return task_id

    def status(self, remote_id: str) -> tuple[str, ProviderResult | None]:
        if not _valid_id(remote_id):
            raise ProviderError('invalid_remote_id', '服务商任务编号格式无效。')
        try:
            with httpx.Client(timeout=30, follow_redirects=False) as client:
                response = client.get(f'{API}/v1/tryon/{remote_id}', headers=self._headers())
        except httpx.HTTPError as error:
            raise ProviderError('example_status_unavailable', '暂时无法查询任务状态，请稍后再查，不要重复提交。', uncertain=True) from error
        if response.status_code >= 400:
            raise ProviderError('example_status_unavailable', '暂时无法查询任务状态，请稍后再查，不要重复提交。', uncertain=True)
        try:
            info = response.json()
            state = info['state']
        except (ValueError, KeyError, TypeError):
            raise ProviderError('example_status_invalid', '服务商任务状态格式无效，请稍后核对。', uncertain=True) from None
        if state in ('queued', 'running'):                                       # TODO: the vendor's in-progress states
            return 'running', None
        if state == 'failed':
            raise ProviderError('example_generation_failed', '服务商生成失败；按服务商规则失败不计费，实际以账单为准。')
        if state != 'succeeded':
            raise ProviderError('example_status_unknown', '服务商返回未知任务状态，暂停查询并保留预算。', uncertain=True)
        url = info.get('result_url')
        if not isinstance(url, str):
            raise ProviderError('example_output_missing', '服务商结果缺失或已过期。', uncertain=True)
        # The money is spent at this point: a problem fetching the image must keep the reservation, hence uncertain (inside fetch_image).
        return 'succeeded', ProviderResult(self.fetch_image(url, RESULT_HOSTS), cost=self.spec.cost_per_job)
