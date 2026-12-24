"""Tests for the model service's HTTP layer with a stand-in engine (no GPU, no weights). The real model is exercised by evaluate.py.

    PYTHONPATH=services/local-models/fashn-vton services/api/.venv/Scripts/python.exe -m pytest services/local-models/fashn-vton/tests -q
"""
from __future__ import annotations

from io import BytesIO
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import server


def png(size=(64, 96), colour='blue') -> bytes:
    output = BytesIO()
    Image.new('RGB', size, colour).save(output, 'PNG')
    return output.getvalue()


class FakeEngine:
    def __init__(self, ready=True, error='', fail=False):
        self._ready, self.error, self.fail, self.calls = ready, error, fail, []

    @property
    def ready(self):
        return self._ready

    def reason(self):
        return '' if self._ready else (self.error or '模型正在加载。')

    def generate(self, person, garment, category):
        if self.fail:
            raise RuntimeError('CUDA out of memory at C:\\secret\\path')
        self.calls.append((person.size, garment.size, category))
        return png((10, 20), 'green')


def client(engine=None, token=''):
    server.TOKEN = token
    return TestClient(server.create_app(engine or FakeEngine(), start_loading=False))


def post(c, person=None, garment=None, category='tops', **kwargs):
    files = {'person': ('p.png', person if person is not None else png(), 'image/png'), 'garment': ('g.png', garment if garment is not None else png((80, 80), 'red'), 'image/png')}
    return c.post('/photo', files=files, data={'category': category}, **kwargs)


def test_health_reports_loading_then_ready():
    assert client(FakeEngine(ready=False)).get('/health').json() == {'ready': False, 'modes': [], 'reason': '模型正在加载。'}
    assert client(FakeEngine(ready=True)).get('/health').json() == {'ready': True, 'modes': ['photo_tryon'], 'reason': ''}


@pytest.mark.parametrize('authorization', [None, 'Bearer wrong-token'])
def test_unauthorized_upload_never_enters_multipart_parser(monkeypatch, authorization):
    from starlette.formparsers import MultiPartParser
    async def forbidden_parse(parser):
        pytest.fail('Unauthorized request reached multipart parsing')
    monkeypatch.setattr(MultiPartParser, 'parse', forbidden_parse)
    headers = {'Authorization': authorization} if authorization else {}
    with client(token='isolated-test-token') as connection:
        response = post(connection, person=b'x' * (1024 * 1024 + 1), headers=headers)
    assert response.status_code == 401


def test_health_shows_a_load_failure_without_pretending_to_be_ready():
    body = client(FakeEngine(ready=False, error='FileNotFoundError: Missing weight file')).get('/health').json()
    assert body['ready'] is False and 'Missing weight file' in body['reason']


def test_photo_returns_a_png_and_passes_the_category():
    engine = FakeEngine()
    response = post(client(engine), category='one-pieces')
    assert response.status_code == 200 and response.headers['content-type'] == 'image/png'
    assert Image.open(BytesIO(response.content)).size == (10, 20)
    assert engine.calls == [((64, 96), (80, 120), 'one-pieces')], 'the garment arrives on a page of the shape the model works on, the person as sent'
    assert response.headers['cache-control'] == 'no-store'


def test_photos_of_worn_garments_reach_the_model_as_sent(monkeypatch):
    monkeypatch.setattr(server, 'GARMENT_TYPE', 'model')
    engine = FakeEngine()
    assert post(client(engine)).status_code == 200
    assert engine.calls == [((64, 96), (80, 80), 'tops')]


def test_not_ready_is_503_not_a_fake_result():
    response = post(client(FakeEngine(ready=False)))
    assert response.status_code == 503 and response.headers['content-type'].startswith('application/json')


def test_unknown_category_is_rejected_before_any_work():
    engine = FakeEngine()
    assert post(client(engine), category='hats').status_code == 422
    assert engine.calls == []


def test_corrupt_wrong_format_and_tiny_images_are_rejected():
    c = client()
    assert post(c, person=b'<script>no</script>').status_code == 415
    gif = BytesIO(); Image.new('RGB', (64, 64)).save(gif, 'GIF')
    assert post(c, garment=gif.getvalue()).status_code == 415
    assert post(c, person=png((8, 8))).status_code == 413


def test_oversized_upload_is_refused():
    big = b'\x00' * (server.MAX_IMAGE_BYTES + 10)
    assert post(client(), person=big).status_code in (413,)


def test_post_without_a_length_is_refused():
    c = client()
    assert c.post('/photo', content=b'x', headers={'Content-Length': str(200 * 1024 * 1024)}).status_code == 413


def test_engine_failure_gives_a_plain_500_and_no_internal_details():
    response = post(client(FakeEngine(fail=True)))
    assert response.status_code == 500
    assert 'CUDA' not in response.text and 'secret' not in response.text


def test_token_is_required_when_configured():
    c = client(token='t' * 30)
    assert c.get('/health').status_code == 401
    assert post(c).status_code == 401
    assert c.get('/health', headers={'Authorization': 'Bearer ' + 't' * 30}).status_code == 200
    assert post(c, headers={'Authorization': 'Bearer ' + 't' * 30}).status_code == 200
    assert c.get('/health', headers={'Authorization': 'Bearer wrong'}).status_code == 401


def test_busy_uploads_are_rejected_before_multipart_and_health_stays_responsive(monkeypatch):
    from starlette.formparsers import MultiPartParser
    entered, release = Event(), Event()
    engine = FakeEngine()
    original_generate, original_parse = engine.generate, MultiPartParser.parse
    parsed = []

    def blocked_generate(person, garment, category):
        entered.set()
        assert release.wait(timeout=5)
        return original_generate(person, garment, category)

    async def counted_parse(parser):
        parsed.append(True)
        return await original_parse(parser)

    monkeypatch.setattr(engine, 'generate', blocked_generate)
    monkeypatch.setattr(MultiPartParser, 'parse', counted_parse)
    with client(engine) as connection, ThreadPoolExecutor(max_workers=1) as executor:
        first = executor.submit(post, connection)
        try:
            assert entered.wait(timeout=5)
            assert connection.get('/health').status_code == 200
            response = post(connection)
            assert response.status_code == 429
            assert response.headers['retry-after'] == '3'
            assert len(parsed) == 1
        finally:
            release.set()
        assert first.result(timeout=5).status_code == 200
        assert post(connection).status_code == 200
    assert len(engine.calls) == 2


@pytest.mark.parametrize('failure', ['multipart', 'decode', 'generation'])
def test_admission_is_released_after_failure(failure):
    engine = FakeEngine(fail=failure == 'generation')
    with client(engine) as connection:
        if failure == 'multipart':
            response = connection.post('/photo', content=b'not multipart')
            assert response.status_code == 422
        elif failure == 'decode':
            response = post(connection, person=b'not an image')
            assert response.status_code == 415
        else:
            response = post(connection)
            assert response.status_code == 500
        engine.fail = False
        assert post(connection).status_code == 200


def test_binding_beyond_loopback_needs_a_token(monkeypatch):
    monkeypatch.setenv('YIXU_MODEL_HOST', '0.0.0.0')
    monkeypatch.setattr(server, 'TOKEN', '')
    with pytest.raises(SystemExit, match='TOKEN'):
        server.main()


def test_docs_and_openapi_are_not_exposed():
    c = client()
    assert c.get('/docs').status_code == 404 and c.get('/openapi.json').status_code == 404
