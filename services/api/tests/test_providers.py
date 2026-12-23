from __future__ import annotations

import base64
import json
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from PIL import Image

from app.config import Settings
from app.providers import Providers, ProviderError


def provider_with_transport(monkeypatch, handler, tmp_path, **settings):
    client = httpx.Client
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr('app.providers.httpx.Client', lambda **kwargs: client(transport=transport, **kwargs))
    return Providers(Settings(data_dir=tmp_path, **settings))


def png():
    output = BytesIO()
    Image.new('RGB', (64, 64), 'blue').save(output, 'PNG')
    return output.getvalue()


def test_local_busy_is_a_definite_rejection_without_generation(monkeypatch, tmp_path):
    provider = provider_with_transport(monkeypatch, lambda request: httpx.Response(429, headers={'Retry-After': '3'}), tmp_path, local_model_url='http://127.0.0.1:9000')
    with pytest.raises(ProviderError) as rejected:
        provider.run('local-catvton', png(), png(), 'tops')
    assert rejected.value.code == 'local_busy'
    assert rejected.value.uncertain is False


def test_fashn_submit_uses_verified_contract(monkeypatch, tmp_path):
    def handler(request):
        assert request.method == 'POST'
        assert str(request.url) == 'https://api.fashn.ai/v1/run'
        assert request.headers['authorization'] == 'Bearer fake-test-key'
        body = json.loads(request.content)
        assert body['model_name'] == 'tryon-v1.6'
        assert body['inputs']['return_base64'] is True
        assert body['inputs']['num_samples'] == 1
        assert body['inputs']['category'] == 'tops'
        assert body['inputs']['model_image'].startswith('data:image/png;base64,')
        return httpx.Response(200, json={'id': 'remote-test-id'})
    provider = provider_with_transport(monkeypatch, handler, tmp_path, fashn_key='fake-test-key')
    assert provider.submit('fashn', png(), png(), 'tops') == 'remote-test-id'


def test_cloud_submit_network_failure_is_not_retried(monkeypatch, tmp_path):
    calls = []
    def handler(request):
        calls.append(request)
        raise httpx.ReadTimeout('test timeout', request=request)
    provider = provider_with_transport(monkeypatch, handler, tmp_path, fashn_key='fake-test-key')
    with pytest.raises(ProviderError) as error:
        provider.submit('fashn', png(), png(), 'tops')
    assert error.value.uncertain is True
    assert len(calls) == 1


def test_cloud_result_base64_decoded_without_external_fetch(monkeypatch, tmp_path):
    image = png()
    def handler(request):
        assert request.method == 'GET'
        assert request.url.path == '/v1/status/remote-test-id'
        return httpx.Response(200, json={'status': 'completed', 'output': ['data:image/png;base64,' + base64.b64encode(image).decode()]})
    provider = provider_with_transport(monkeypatch, handler, tmp_path, fashn_key='fake-test-key')
    status, result = provider.status('fashn', 'remote-test-id')
    assert status == 'succeeded'
    assert result.data == image


def test_cloud_result_does_not_fetch_arbitrary_urls(monkeypatch, tmp_path):
    calls = []
    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(200, json={'status': 'completed', 'output': ['http://127.0.0.1/private']})
    provider = provider_with_transport(monkeypatch, handler, tmp_path, fashn_key='fake-test-key')
    with pytest.raises(ProviderError, match='base64'):
        provider.status('fashn', 'remote-test-id')
    assert len(calls) == 1


def test_unknown_remote_status_does_not_loop_forever(monkeypatch, tmp_path):
    provider = provider_with_transport(monkeypatch, lambda request: httpx.Response(200, json={'status': 'unrecognized'}), tmp_path, fashn_key='fake-test-key')
    with pytest.raises(ProviderError) as error:
        provider.status('fashn', 'remote-test-id')
    assert error.value.uncertain is True


def test_malformed_health_is_unavailable_not_a_crash(monkeypatch, tmp_path):
    provider = provider_with_transport(monkeypatch, lambda request: httpx.Response(200, json={'ready': True, 'modes': None}), tmp_path, local_model_url='http://127.0.0.1:8188')
    assert not provider.capabilities()[0]['modes'][0]['available']


def test_local_photo_requires_real_image_response(monkeypatch, tmp_path):
    def handler(request):
        assert request.url.path == '/photo'
        assert b'name="person"' in request.content and b'name="garment"' in request.content
        return httpx.Response(200, json={'fake': True})
    provider = provider_with_transport(monkeypatch, handler, tmp_path, local_model_url='http://127.0.0.1:8188')
    with pytest.raises(ProviderError, match='没有返回图片'):
        provider.run('local-catvton', png(), png(), 'tops')


def test_private_token_file_and_model_origin_validation(monkeypatch, tmp_path):
    token = tmp_path / 'access-token.txt'
    token.write_text('private-test-token-with-32-characters', encoding='utf-8')
    monkeypatch.delenv('YIXU_ACCESS_TOKEN', raising=False)
    monkeypatch.setenv('YIXU_ACCESS_TOKEN_FILE', str(token))
    assert Settings.from_env().access_token == token.read_text()
    monkeypatch.setenv('YIXU_LOCAL_MODEL_URL', 'http://192.168.1.2:9000')
    with pytest.raises(ValueError, match='loopback'):
        Settings.from_env()
    monkeypatch.setenv('YIXU_LOCAL_MODEL_URL', 'http://127.0.0.1:9000/private')
    with pytest.raises(ValueError, match='origin'):
        Settings.from_env()
