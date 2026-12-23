"""A top and a bottom in one try-on job: two calls to a free local model, the second one on the picture the first one made."""
from __future__ import annotations

from io import BytesIO

import pytest
from PIL import Image

from app.providers import ProviderError, ProviderResult, ProviderSpec
from app.worker import Worker
from test_api import image_bytes, payload, runtime  # noqa: F401  (runtime is a fixture)


def upload(client, color, kind='garment_image'):
    response = client.post('/api/media', data={'kind': kind}, files={'file': ('photo.png', image_bytes(color), 'image/png')})
    assert response.status_code == 201, response.text
    return response.json()['id']


def pair(client, **changes):
    return {**payload(client), 'garment_media_id': upload(client, 'red'), 'bottoms_media_id': upload(client, 'black'), **changes}


def estimate(client, body):
    return client.post('/api/jobs/estimate', json={key: value for key, value in body.items() if key not in ('consent', 'idempotency_key')})


def color_of(data: bytes):
    with Image.open(BytesIO(data)) as image:
        return image.convert('RGB').getpixel((0, 0))


@pytest.fixture
def calls(runtime, monkeypatch):  # noqa: F811
    """Records what the model was asked, and answers with a different colour each time."""
    _, _, providers = runtime
    seen = []

    def run(provider_id, person, garment, category):
        seen.append((color_of(person), color_of(garment), category))
        return ProviderResult(image_bytes('yellow' if len(seen) == 1 else 'green'))
    monkeypatch.setattr(providers, 'run', run)
    return seen


def test_bottom_first_then_the_top_on_that_picture_and_one_result(runtime, calls):  # noqa: F811
    client, state, providers = runtime
    body = pair(client)
    assert estimate(client, body).json()['can_submit'] is True
    created = client.post('/api/jobs', json=body).json()
    assert created['input']['bottoms_media_id'] == body['bottoms_media_id']
    assert client.delete('/api/media/' + body['bottoms_media_id']).status_code == 409  # still needed by the job
    assert Worker(state.settings, state.database, state.media, providers).run_once() is True
    blue, black, yellow, red, green = (0, 0, 255), (0, 0, 0), (255, 255, 0), (255, 0, 0), (0, 128, 0)
    assert calls == [(blue, black, 'bottoms'), (yellow, red, 'tops')]
    done = client.get('/api/jobs/' + created['id']).json()
    assert done['status'] == 'succeeded' and len(done['output_media_ids']) == 1
    assert color_of(client.get('/api/media/' + done['output_media_ids'][0]).content) == green
    removed = client.delete('/api/jobs/' + created['id']).json()['unreferenced_media_ids']
    assert set(removed) == {body['person_media_id'], body['garment_media_id'], body['bottoms_media_id'], done['output_media_ids'][0]}


def test_when_the_second_garment_fails_there_is_no_half_finished_result(runtime, monkeypatch):  # noqa: F811
    client, state, providers = runtime
    asked = []

    def run(provider_id, person, garment, category):
        asked.append(category)
        if category == 'tops':
            raise ProviderError('local_generation_failed', '本地模型返回错误')
        return ProviderResult(image_bytes('yellow'))
    monkeypatch.setattr(providers, 'run', run)
    created = client.post('/api/jobs', json=pair(client)).json()
    Worker(state.settings, state.database, state.media, providers).run_once()
    failed = client.get('/api/jobs/' + created['id']).json()
    assert asked == ['bottoms', 'tops'] and failed['status'] == 'failed' and failed['output_media_ids'] == []
    assert state.database.one("SELECT 1 FROM media WHERE kind='tryon_result'") is None
    assert state.media.usage(state.settings.owner)['reserved_bytes'] == 0


@pytest.mark.parametrize('changes', [{'category': 'bottoms'}, {'category': 'one-pieces'}, {'mode': 'video_tryon'}])
def test_only_a_top_can_be_combined_with_a_bottom(runtime, changes):  # noqa: F811
    client, _, _ = runtime
    refused = client.post('/api/jobs', json=pair(client, **changes))
    assert refused.status_code == 422 and refused.json()['detail']['code'] == 'invalid_pair'


def test_the_bottom_is_checked_like_every_other_photo(runtime):  # noqa: F811
    client, _, _ = runtime
    assert client.post('/api/jobs', json=pair(client, bottoms_media_id=upload(client, 'blue', 'person_image'))).json()['detail']['code'] == 'media_kind_mismatch'
    assert client.post('/api/jobs', json=pair(client, bottoms_media_id='not-mine')).status_code == 404
    assert client.post('/api/jobs', json=pair(client, bottoms_media_id='../../etc/passwd')).status_code == 422


def test_a_paid_service_never_gets_two_garments_for_the_price_of_one(runtime):  # noqa: F811
    client, state, providers = runtime
    body = pair(client, provider_id='fashn', consent={'subject_authorized': True, 'cloud_processing': True})
    answer = estimate(client, body).json()
    assert answer['can_submit'] is False and '分开试' in answer['reason']
    assert client.post('/api/jobs', json=body).status_code == 503
    assert client.get('/api/jobs').json()['jobs'] == [] and providers.cloud_calls == 0 and state.jobs.budget_used(state.settings.owner) == 0


def test_only_free_services_that_answer_at_once_offer_pairs(runtime):  # noqa: F811
    _, state, providers = runtime
    offered = {provider.spec.id: {mode['mode']: mode['pairs'] for mode in provider.describe()['modes']} for provider in providers.adapters.values()}
    assert offered == {'local-catvton': {'photo_tryon': True, 'video_tryon': False, 'image_to_video': False},
                       'fashn': {'photo_tryon': False, 'video_tryon': False, 'image_to_video': False}}
    assert ProviderSpec('paid-sync', 'x', 'cloud', 'sync', '', '', cost_per_job=1).supports_pair is False


def test_a_single_garment_is_stored_exactly_as_before(runtime):  # noqa: F811
    client, _, _ = runtime
    created = client.post('/api/jobs', json=payload(client)).json()
    assert set(created['input']) == {'provider_id', 'mode', 'person_media_id', 'garment_media_id', 'category', 'duration_seconds'}
