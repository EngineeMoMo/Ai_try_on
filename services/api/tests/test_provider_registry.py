"""The provider registry: adding a paid vendor must not need a single change in jobs, budget, the worker or the schema.

`TestVendor` below is a made-up second cloud vendor with its own unit (fen) and its own limit. Every test here would fail if any part of the service
still assumed that "the only paid provider is FASHN".
"""
from __future__ import annotations

from dataclasses import replace
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app
from app.providers import Providers, ProviderAdapter, ProviderError, ProviderResult, ProviderSpec
from app.worker import Worker

TOKEN = 'test-only-token-not-for-deployment-12345'
HEADERS = {'Authorization': 'Bearer ' + TOKEN}


def png(color='blue') -> bytes:
    output = BytesIO()
    Image.new('RGB', (64, 96), color).save(output, 'PNG')
    return output.getvalue()


class TestVendor(ProviderAdapter):
    __test__ = False  # not a pytest class
    spec = ProviderSpec(
        id='test-vendor', name='Test vendor', location='cloud', kind='async', unit='fen', cost_per_job=20,
        privacy='Tests only', price_note='0.20 yuan per image', release_codes=frozenset({'vendor_rejected'}),
    )

    def __init__(self, settings):
        super().__init__(settings)
        self.submits, self.polls = 0, 0
        self.submit_error: ProviderError | None = None
        self.polls_before_done = 0

    def readiness(self):
        return True, self.settings.budget_limit(self.spec.id) > 0, '未配置测试额度。'

    def submit(self, person, garment, category):
        self.submits += 1
        if self.submit_error:
            raise self.submit_error
        return 'vendor-remote-1'

    def status(self, remote_id):
        self.polls += 1
        if self.polls <= self.polls_before_done:
            return 'running', None
        return 'succeeded', ProviderResult(png('red'), cost=self.spec.cost_per_job)


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setattr('app.worker.time.sleep', lambda seconds: None)  # polling waits are not what is under test
    settings = Settings(data_dir=tmp_path, access_token=TOKEN, provider_limits={'test-vendor': 50})
    vendor = TestVendor(settings)
    providers = Providers(settings, extra=(vendor,))
    app = create_app(settings, providers)
    with TestClient(app, headers=HEADERS) as client:
        yield client, app.state, vendor, providers


def request_body(client, key='vendor-request-0001', provider='test-vendor', consent=True):
    def upload(kind):
        response = client.post('/api/media', data={'kind': kind}, files={'file': ('p.png', png(), 'image/png')})
        assert response.status_code == 201, response.text
        return response.json()['id']
    return {'provider_id': provider, 'mode': 'photo_tryon', 'person_media_id': upload('person_image'), 'garment_media_id': upload('garment_image'),
            'category': 'tops', 'duration_seconds': 5, 'idempotency_key': key, 'consent': {'subject_authorized': True, 'cloud_processing': consent}}


def run_worker(state, providers):
    return Worker(state.settings, state.database, state.media, providers).run_once()


def job(client, job_id):
    return client.get('/api/jobs/' + job_id).json()


def test_new_vendor_is_listed_with_its_own_unit_and_price(world):
    client, _, _, _ = world
    listed = {p['id']: p for p in client.get('/api/capabilities').json()['providers']}
    assert set(listed) == {'local-catvton', 'fashn', 'test-vendor'}
    assert listed['test-vendor']['unit'] == 'fen' and listed['test-vendor']['cost_per_job'] == 20
    assert listed['test-vendor']['modes'][0]['available'] is True
    assert listed['fashn']['modes'][0]['available'] is False  # no key and no limit: a different vendor's budget does not leak in


def test_estimate_uses_the_vendors_unit_and_requires_cloud_consent(world):
    client, _, _, _ = world
    body = request_body(client)
    estimate = client.post('/api/jobs/estimate', json={k: v for k, v in body.items() if k not in ('consent', 'idempotency_key')}).json()
    assert estimate['can_submit'] is True
    assert estimate['estimate'] == {'amount': 20, 'unit': 'fen'} and estimate['requires_cloud_consent'] is True


def test_unknown_or_malformed_provider_ids_are_refused(world):
    client, _, _, _ = world
    assert client.post('/api/jobs', json=request_body(client, 'unknown-vendor-0001', provider='no-such-vendor')).status_code == 422
    assert client.post('/api/jobs/estimate', json={**{k: v for k, v in request_body(client, 'x-0000001').items() if k not in ('consent', 'idempotency_key')}, 'provider_id': 'no-such-vendor'}).json()['detail']['code'] == 'provider_unknown'
    for bad in ('A', '../etc', 'x' * 50, 'has space', ''):
        assert client.post('/api/jobs', json=request_body(client, 'bad-vendor-0001', provider=bad)).status_code == 422


def test_cloud_consent_is_demanded_for_any_cloud_vendor(world):
    client, _, vendor, _ = world
    response = client.post('/api/jobs', json=request_body(client, consent=False))
    assert response.status_code == 422 and response.json()['detail']['code'] == 'cloud_consent_required'
    assert vendor.submits == 0


def test_full_lifecycle_with_cost_in_the_vendors_unit(world):
    client, state, vendor, providers = world
    created = client.post('/api/jobs', json=request_body(client)).json()
    assert created['status'] == 'queued' and created['estimated_cost'] == {'amount': 20, 'unit': 'fen'}
    vendor.polls_before_done = 2  # running, running, then done: the worker keeps polling the known remote id
    assert run_worker(state, providers)
    done = job(client, created['id'])
    assert done['status'] == 'succeeded' and done['actual_cost'] == {'amount': 20, 'unit': 'fen'}
    assert vendor.submits == 1 and vendor.polls == 3
    assert client.get('/api/media/' + done['output_media_ids'][0]).headers['content-type'] == 'image/png'


def test_each_vendor_has_its_own_budget_and_ledger(world):
    client, state, vendor, _ = world
    first = client.post('/api/jobs', json=request_body(client, 'budget-job-000001'))
    second = client.post('/api/jobs', json=request_body(client, 'budget-job-000002'))
    assert (first.status_code, second.status_code) == (201, 201)  # 2 x 20 = 40 of 50
    third = client.post('/api/jobs', json=request_body(client, 'budget-job-000003'))
    assert third.status_code in (409, 503) and 'budget' in third.text.lower() or '额度' in third.text
    assert state.jobs.budget_used('household', provider_id='test-vendor') == 40
    assert state.jobs.budget_used('household', provider_id='fashn') == 0
    budget = client.get('/api/budget').json()
    assert budget['limit'] == 0  # the original FASHN-shaped keys are unchanged
    assert budget['providers'] == [{'id': 'fashn', 'unit': 'credit', 'limit': 0, 'reserved_or_spent': 0, 'available': 0},
                                   {'id': 'test-vendor', 'unit': 'fen', 'limit': 50, 'reserved_or_spent': 40, 'available': 10}]


def test_known_rejection_releases_the_reservation_unknown_failure_keeps_it(world):
    client, state, vendor, providers = world
    vendor.submit_error = ProviderError('vendor_rejected', 'rejected')
    rejected = client.post('/api/jobs', json=request_body(client, 'reject-job-0000001')).json()
    run_worker(state, providers)
    assert job(client, rejected['id'])['status'] == 'failed'
    assert state.jobs.budget_used('household', provider_id='test-vendor') == 0  # the vendor said it will not bill this: released

    vendor.submit_error = ProviderError('vendor_weird_error', 'something we cannot classify')
    odd = client.post('/api/jobs', json=request_body(client, 'weird-job-00000001')).json()
    run_worker(state, providers)
    assert job(client, odd['id'])['status'] == 'failed'
    assert state.jobs.budget_used('household', provider_id='test-vendor') == 20  # not known to be free: money stays reserved


def test_uncertain_submit_is_never_repeated(world):
    client, state, vendor, providers = world
    vendor.submit_error = ProviderError('vendor_timeout', 'unsure if it arrived', uncertain=True)
    created = client.post('/api/jobs', json=request_body(client, 'uncertain-job-0001')).json()
    run_worker(state, providers)
    assert job(client, created['id'])['status'] == 'submission_unknown'
    run_worker(state, providers)
    assert vendor.submits == 1


def test_a_vendor_removed_after_queueing_fails_cleanly_and_frees_the_reservation(world):
    client, state, vendor, _ = world
    created = client.post('/api/jobs', json=request_body(client, 'removed-job-0000001')).json()
    without_vendor = Providers(state.settings)  # the operator took the vendor out of the registry
    run_worker(state, without_vendor)
    failed = job(client, created['id'])
    assert failed['status'] == 'failed' and failed['error']['code'] == 'unsupported_provider'
    assert state.jobs.budget_used('household', provider_id='test-vendor') == 0
    assert vendor.submits == 0


def test_duplicate_provider_ids_are_rejected(tmp_path):
    settings = Settings(data_dir=tmp_path, access_token=TOKEN)
    with pytest.raises(ValueError, match='Duplicate provider id'):
        Providers(settings, extra=(TestVendor(settings), TestVendor(settings)))


def test_budget_environment_variables_map_to_provider_ids(monkeypatch, tmp_path):
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path))
    monkeypatch.setenv('YIXU_BUDGET_ALIYUN_AITRYON', '500')
    monkeypatch.setenv('YIXU_CLOUD_CREDIT_LIMIT', '7')
    settings = Settings.from_env()
    assert settings.budget_limit('aliyun-aitryon') == 500
    assert settings.budget_limit('fashn') == 7          # FASHN keeps its original variable
    assert settings.budget_limit('never-configured') == 0
    monkeypatch.setenv('YIXU_BUDGET_ALIYUN_AITRYON', 'lots')
    with pytest.raises(ValueError, match='YIXU_BUDGET_ALIYUN_AITRYON'):
        Settings.from_env()
    assert replace(settings, provider_limits={}).budget_limit('aliyun-aitryon') == 0
