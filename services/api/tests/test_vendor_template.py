"""The vendor adapter template (docs/examples/vendor_adapter_template.py) kept honest: each rule in docs/commercial-api-integration.md section 4.2 is checked here,
so a copy of the template starts life already obeying them. A real vendor's tests should have the same shape."""
from __future__ import annotations

import importlib.util
import json
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app
from app.providers import Providers, ProviderError
from app.worker import Worker

REAL_CLIENT = httpx.Client  # the genuine class, captured once: tests that patch httpx.Client more than once must not wrap an earlier patch
TEMPLATE = Path(__file__).resolve().parents[3] / 'docs' / 'examples' / 'vendor_adapter_template.py'
TOKEN = 'test-only-token-not-for-deployment-12345'
HEADERS = {'Authorization': 'Bearer ' + TOKEN}
RESULT_URL = 'https://results.example-vendor.invalid/out/abc.png'


def load_template():
    spec = importlib.util.spec_from_file_location('vendor_adapter_template', TEMPLATE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


template = load_template()


def png(color='blue') -> bytes:
    output = BytesIO()
    Image.new('RGB', (64, 96), color).save(output, 'PNG')
    return output.getvalue()


def settings(tmp_path, **kwargs):
    return Settings(data_dir=tmp_path, access_token=TOKEN, provider_keys={'example-vendor': 'vendor-secret-key'}, provider_limits={'example-vendor': 100}, **kwargs)


def adapter_with(monkeypatch, tmp_path, handler, **kwargs):
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(httpx, 'Client', lambda **kw: REAL_CLIENT(transport=transport, **kw))
    return template.ExampleVendorAdapter(settings(tmp_path, **kwargs))


def refuse_everything(request):
    raise AssertionError(f'unexpected request {request.url}')


# ---- submit -----------------------------------------------------------------------------------------------------------------------------

def test_submit_uses_the_key_and_sends_one_request(monkeypatch, tmp_path):
    seen = []

    def handler(request):
        seen.append(request)
        assert request.method == 'POST' and str(request.url) == 'https://api.example-vendor.invalid/v1/tryon'
        assert request.headers['authorization'] == 'Bearer vendor-secret-key'
        body = json.loads(request.content)
        assert body['category'] == 'tops' and body['person_image'] and body['garment_image']
        return httpx.Response(200, json={'task_id': 'task-123'})
    assert adapter_with(monkeypatch, tmp_path, handler).submit(png(), png(), 'tops') == 'task-123'
    assert len(seen) == 1


def test_network_failure_on_submit_is_uncertain_and_never_retried(monkeypatch, tmp_path):
    calls = []

    def handler(request):
        calls.append(request)
        raise httpx.ReadTimeout('timeout', request=request)
    with pytest.raises(ProviderError) as error:
        adapter_with(monkeypatch, tmp_path, handler).submit(png(), png(), 'tops')
    assert error.value.uncertain is True and len(calls) == 1


def test_server_error_is_uncertain_but_a_clear_refusal_is_known_and_releasable(monkeypatch, tmp_path):
    with pytest.raises(ProviderError) as unsure:
        adapter_with(monkeypatch, tmp_path, lambda r: httpx.Response(503)).submit(png(), png(), 'tops')
    assert unsure.value.uncertain is True
    adapter = adapter_with(monkeypatch, tmp_path, lambda r: httpx.Response(400, json={'error': 'bad image'}))
    with pytest.raises(ProviderError) as refused:
        adapter.submit(png(), png(), 'tops')
    assert refused.value.uncertain is False and refused.value.code in adapter.spec.release_codes


@pytest.mark.parametrize('body', [b'not json', b'{}', b'{"task_id": ""}', b'{"task_id": 7}', b'{"task_id": "has space"}', b'{"task_id": "../../etc"}', json.dumps({'task_id': 'x' * 200}).encode()])
def test_malformed_submit_responses_are_uncertain(monkeypatch, tmp_path, body):
    with pytest.raises(ProviderError) as error:
        adapter_with(monkeypatch, tmp_path, lambda r: httpx.Response(200, content=body)).submit(png(), png(), 'tops')
    assert error.value.uncertain is True


def test_without_a_key_nothing_is_sent(monkeypatch, tmp_path):
    adapter = adapter_with(monkeypatch, tmp_path, refuse_everything)
    adapter.settings = Settings(data_dir=tmp_path, access_token=TOKEN)
    with pytest.raises(ProviderError) as error:
        adapter.submit(png(), png(), 'tops')
    assert error.value.code in adapter.spec.release_codes


# ---- status and result ----------------------------------------------------------------------------------------------------------------

def status_handler(state, extra=None, image=None, content_type='image/png', image_status=200):
    def handler(request):
        if request.url.host == 'api.example-vendor.invalid':
            assert request.method == 'GET' and request.url.path == '/v1/tryon/task-123'
            return httpx.Response(200, json={'state': state, **(extra or {})})
        return httpx.Response(image_status, content=image if image is not None else png('red'), headers={'content-type': content_type})
    return handler


def test_running_then_done_returns_the_image_and_the_cost(monkeypatch, tmp_path):
    assert adapter_with(monkeypatch, tmp_path, status_handler('running')).status('task-123') == ('running', None)
    state, result = adapter_with(monkeypatch, tmp_path, status_handler('succeeded', {'result_url': RESULT_URL})).status('task-123')
    assert state == 'succeeded' and Image.open(BytesIO(result.data)).size == (64, 96) and result.cost == 20


def test_failed_generation_is_a_known_failure_that_releases_the_reservation(monkeypatch, tmp_path):
    adapter = adapter_with(monkeypatch, tmp_path, status_handler('failed'))
    with pytest.raises(ProviderError) as error:
        adapter.status('task-123')
    assert error.value.uncertain is False and error.value.code in adapter.spec.release_codes


@pytest.mark.parametrize('handler', [lambda r: httpx.Response(200, json={'state': 'brand-new-state'}), lambda r: httpx.Response(200, content=b'<html>'),
                                     lambda r: httpx.Response(500), lambda r: httpx.Response(200, json={'state': 'succeeded'})])
def test_unknown_or_broken_status_is_uncertain_so_polling_stops_and_money_stays_reserved(monkeypatch, tmp_path, handler):
    with pytest.raises(ProviderError) as error:
        adapter_with(monkeypatch, tmp_path, handler).status('task-123')
    assert error.value.uncertain is True


def test_status_never_creates_a_task(monkeypatch, tmp_path):
    methods = []
    adapter_with(monkeypatch, tmp_path, lambda r: (methods.append(r.method), httpx.Response(200, json={'state': 'running'}))[1]).status('task-123')
    assert methods == ['GET']


@pytest.mark.parametrize('remote_id', ['', 'a b', '../x', 'x/y', 'é', 'x' * 161])
def test_remote_ids_are_validated_before_they_reach_a_url(monkeypatch, tmp_path, remote_id):
    with pytest.raises(ProviderError):
        adapter_with(monkeypatch, tmp_path, refuse_everything).status(remote_id)


@pytest.mark.parametrize('url', ['http://results.example-vendor.invalid/a.png', 'https://evil.invalid/a.png', 'https://results.example-vendor.invalid.evil.invalid/a.png',
                                 'https://user:pw@results.example-vendor.invalid/a.png', 'https://127.0.0.1/a.png', 'https://localhost/a.png', 'file:///etc/passwd', 'https:///a.png'])
def test_result_links_outside_the_allowed_hosts_are_never_fetched(monkeypatch, tmp_path, url):
    fetched = []

    def handler(request):
        if request.url.host == 'api.example-vendor.invalid':
            return httpx.Response(200, json={'state': 'succeeded', 'result_url': url})
        fetched.append(str(request.url))
        return httpx.Response(200, content=png(), headers={'content-type': 'image/png'})
    with pytest.raises(ProviderError) as error:
        adapter_with(monkeypatch, tmp_path, handler).status('task-123')
    assert error.value.uncertain is True and fetched == []


def test_result_image_must_be_a_real_bounded_png_without_redirects(monkeypatch, tmp_path):
    done = {'result_url': RESULT_URL}
    for handler in (status_handler('succeeded', done, content_type='text/html'), status_handler('succeeded', done, image_status=404), status_handler('succeeded', done, image_status=302)):
        with pytest.raises(ProviderError) as error:
            adapter_with(monkeypatch, tmp_path, handler).status('task-123')
        assert error.value.uncertain is True
    with pytest.raises(ProviderError, match='大小'):
        adapter_with(monkeypatch, tmp_path, status_handler('succeeded', done, image=b'\x00' * 5000), max_image_bytes=1000).status('task-123')


def test_a_subdomain_of_an_allowed_host_is_accepted(monkeypatch, tmp_path):
    done = {'result_url': 'https://eu.results.example-vendor.invalid/a.png'}
    assert adapter_with(monkeypatch, tmp_path, status_handler('succeeded', done)).status('task-123')[0] == 'succeeded'


# ---- the template as a registered provider, through the real API and worker ------------------------------------------------------------

def test_a_copy_of_the_template_runs_a_whole_job(monkeypatch, tmp_path):
    state = {'submitted': 0}

    def handler(request):
        if request.url.host == 'api.example-vendor.invalid' and request.method == 'POST':
            state['submitted'] += 1
            return httpx.Response(200, json={'task_id': 'task-123'})
        return status_handler('succeeded', {'result_url': RESULT_URL})(request)
    s = settings(tmp_path)
    real, transport = REAL_CLIENT, httpx.MockTransport(handler)
    providers = Providers(s, extra=(template.ExampleVendorAdapter(s),))
    app = create_app(s, providers)
    with TestClient(app, headers=HEADERS) as client:
        # TestClient is itself an httpx client: patch only after it exists, and only what the adapter creates afterwards.
        monkeypatch.setattr('app.providers.httpx.Client', lambda **kw: real(transport=transport, **kw))
        monkeypatch.setattr(httpx, 'Client', lambda **kw: real(transport=transport, **kw))
        monkeypatch.setattr('app.worker.time.sleep', lambda seconds: None)

        def upload(kind):
            response = client.post('/api/media', data={'kind': kind}, files={'file': ('p.png', png(), 'image/png')})
            return response.json()['id']
        body = {'provider_id': 'example-vendor', 'mode': 'photo_tryon', 'person_media_id': upload('person_image'), 'garment_media_id': upload('garment_image'), 'category': 'tops',
                'duration_seconds': 5, 'idempotency_key': 'template-job-00001', 'consent': {'subject_authorized': True, 'cloud_processing': True}}
        listed = {p['id']: p for p in client.get('/api/capabilities').json()['providers']}
        assert listed['example-vendor']['modes'][0]['available'] is True
        created = client.post('/api/jobs', json=body).json()
        assert created['estimated_cost'] == {'amount': 20, 'unit': 'fen'}
        Worker(app.state.settings, app.state.database, app.state.media, providers).run_once()
        done = client.get('/api/jobs/' + created['id']).json()
        assert done['status'] == 'succeeded' and done['actual_cost'] == {'amount': 20, 'unit': 'fen'} and state['submitted'] == 1
        assert app.state.jobs.budget_used('household', provider_id='example-vendor') == 20


# ---- configuration ----------------------------------------------------------------------------------------------------------------------

def test_keys_come_from_environment_variables_or_secret_files_and_are_never_in_repr(monkeypatch, tmp_path):
    secret = tmp_path / 'key.txt'
    secret.write_text('  file-key-value \n', encoding='utf-8')
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path))
    monkeypatch.setenv('YIXU_KEY_EXAMPLE_VENDOR_FILE', str(secret))
    monkeypatch.setenv('YIXU_KEY_OTHER_THING', 'env-key-value')
    loaded = Settings.from_env()
    assert loaded.api_key('example-vendor') == 'file-key-value' and loaded.api_key('other-thing') == 'env-key-value'
    assert loaded.api_key('nobody') == ''
    assert 'file-key-value' not in repr(loaded) and 'env-key-value' not in repr(loaded)
