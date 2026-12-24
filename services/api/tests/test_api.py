from __future__ import annotations

import base64
import json
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from io import BytesIO
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.database import Database
from app.jobs import Jobs
from app.main import create_app
from app.media import MediaStore
from app.providers import CATEGORIES, MODES, ProviderError, ProviderResult, Providers
from app.schemas import JobRequest
from app.worker import Worker

TOKEN = 'test-only-token-not-for-deployment-12345'
HEADERS = {'Authorization': 'Bearer ' + TOKEN}


def image_bytes(color='blue', exif=False):
    image = Image.new('RGB', (128, 192), color)
    output = BytesIO()
    if exif:
        metadata = Image.Exif()
        metadata[270] = 'private-description'
        image.save(output, 'JPEG', exif=metadata)
    else:
        image.save(output, 'PNG')
    return output.getvalue()


class FakeProviders(Providers):
    """Deterministic provider used only for protocol tests, never app runtime."""
    def __init__(self, settings):
        super().__init__(settings)
        self.local_calls = 0
        self.cloud_calls = 0
        self.status_calls = 0
        self.uncertain = False
        self.on_local = None

    def capabilities(self):
        return [{'id': pid, 'name': 'Test provider', 'location': location, 'configured': True,
                 'modes': [{'mode': mode, 'available': mode == 'photo_tryon', 'reason': None if mode == 'photo_tryon' else 'not implemented', 'categories': CATEGORIES, 'max_duration_seconds': None, 'max_bytes': 15_000_000} for mode in MODES],
                 'privacy': 'Tests only', 'price_note': 'No external requests'} for pid, location in [('local-catvton', 'local'), ('fashn', 'cloud')]]

    # The registry calls these three; the fake keeps its original method names so the tests below read as before.
    def run(self, provider_id, person, garment, category):
        return self.local_photo(person, garment, category)

    def submit(self, provider_id, person, garment, category):
        return self.fashn_submit(person, garment, category)

    def status(self, provider_id, remote_id):
        return self.fashn_status(remote_id)

    def local_photo(self, person, garment, category):
        self.local_calls += 1
        if self.on_local:
            self.on_local()
        return ProviderResult(image_bytes('green'))

    def fashn_submit(self, person, garment, category):
        self.cloud_calls += 1
        if self.uncertain:
            raise ProviderError('cloud_submit_unknown', 'test interruption', uncertain=True)
        return 'remote-test-123'

    def fashn_status(self, remote_id):
        self.status_calls += 1
        return 'succeeded', ProviderResult(image_bytes('red'), cost=1)


@pytest.fixture
def runtime(tmp_path):
    settings = Settings(data_dir=tmp_path, access_token=TOKEN, cloud_credit_limit=2)
    providers = FakeProviders(settings)
    app = create_app(settings, providers)
    with TestClient(app, headers=HEADERS) as client:
        yield client, app.state, providers


def payload(client, provider='local-catvton', key='request-test-00001'):
    def upload(kind):
        response = client.post('/api/media', data={'kind': kind}, files={'file': ('photo.png', image_bytes(), 'image/png')})
        assert response.status_code == 201, response.text
        return response.json()['id']
    return {'provider_id': provider, 'mode': 'photo_tryon', 'person_media_id': upload('person_image'),
            'garment_media_id': upload('garment_image'), 'category': 'tops', 'duration_seconds': 5,
            'idempotency_key': key, 'consent': {'subject_authorized': True, 'cloud_processing': provider == 'fashn'}}


def test_health_and_unconfigured_auth(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        assert client.get('/api/health').status_code == 200
        assert client.get('/api/capabilities').status_code == 503
        assert client.post('/api/media', files={'file': ('x.png', b'bad')}, data={'kind': 'person_image'}).status_code == 503


def test_auth_enforced_and_no_cache(runtime):
    client, _, _ = runtime
    assert client.get('/api/jobs', headers={'Authorization': 'Bearer invalid'}).status_code == 401
    assert client.get('/api/jobs').headers['cache-control'] == 'no-store'


def test_media_validated_private_and_metadata_removed(runtime):
    client, state, _ = runtime
    response = client.post('/api/media', files={'file': ('x.jpg', image_bytes(exif=True), 'image/jpeg')}, data={'kind': 'person_image'})
    assert response.status_code == 201
    media_id = response.json()['id']
    result = client.get('/api/media/' + media_id)
    assert result.status_code == 200
    with Image.open(BytesIO(result.content)) as image:
        assert not image.getexif()
        assert 'private-description' not in str(image.info)
    assert client.post('/api/media', files={'file': ('x.png', b'<script>no</script>', 'image/png')}, data={'kind': 'garment_image'}).status_code == 415
    assert client.post('/api/media', files={'file': ('x.png', image_bytes(), 'image/png')}, data={'kind': 'tryon_result'}).status_code == 422
    with pytest.raises(HTTPException) as error:
        state.media.get(media_id, 'another-owner')
    assert error.value.status_code == 404


@pytest.mark.parametrize('mode,transparent,solid', [('RGBA', (200, 30, 30, 0), (20, 60, 200, 255)), ('LA', (40, 0), (90, 255)), ('P', 0, 1)])
def test_a_cut_out_picture_is_laid_on_white(runtime, mode, transparent, solid):
    """The colour hidden under transparent parts must not reach the model as a coloured background."""
    client, _, _ = runtime
    picture, options = Image.new(mode, (120, 160), transparent), {}
    if mode == 'P':
        picture.putpalette([200, 30, 30, 20, 60, 200] + [0] * 762)
        options['transparency'] = 0
    picture.paste(solid, (40, 40, 80, 120))
    output = BytesIO()
    picture.save(output, 'PNG', **options)
    media_id = client.post('/api/media', files={'file': ('cut.png', output.getvalue(), 'image/png')}, data={'kind': 'garment_image'}).json()['id']
    with Image.open(BytesIO(client.get('/api/media/' + media_id).content)) as image:
        assert image.mode == 'RGB' and image.size == (140, 180), 'a trimmed garment gets some white all round'
        assert min(image.getpixel((5, 5))) > 250
        assert max(image.getpixel((60, 80))) < 215 and image.getpixel((60, 80)) != image.getpixel((5, 5))


@pytest.mark.parametrize('kind,alpha', [('person_image', 0), ('garment_image', 255)])
def test_only_garment_cut_outs_get_space_around_them(runtime, kind, alpha):
    client, _, _ = runtime
    picture = Image.new('RGBA', (120, 160), (200, 30, 30, alpha))
    picture.paste((20, 60, 200, 255), (0, 0, 120, 80))
    output = BytesIO()
    picture.save(output, 'PNG')
    media = client.post('/api/media', files={'file': ('p.png', output.getvalue(), 'image/png')}, data={'kind': kind}).json()
    assert (media['width'], media['height']) == (120, 160)


def test_media_size_limit(runtime):
    client, _, _ = runtime
    response = client.post('/api/media', content=b'x', headers={'Content-Length': str(80 * 1024 * 1024)})
    assert response.status_code == 413


def test_video_no_decoder_is_explicit(runtime, monkeypatch):
    import shutil
    client, _, _ = runtime
    monkeypatch.setattr(shutil, 'which', lambda name: None)
    response = client.post('/api/media', files={'file': ('x.mp4', b'0000ftyp0000', 'video/mp4')}, data={'kind': 'person_video'})
    assert response.status_code == 503
    assert response.json()['detail']['code'] == 'video_decoder_unavailable'


def test_real_unconfigured_provider_is_not_fake_success(tmp_path):
    settings = Settings(data_dir=tmp_path, access_token=TOKEN)
    with TestClient(create_app(settings), headers=HEADERS) as client:
        providers = client.get('/api/capabilities').json()['providers']
        assert not any(m['available'] for p in providers for m in p['modes'])
        request = payload(client)
        assert client.post('/api/jobs', json=request).status_code == 503
        assert client.get('/api/jobs').json()['jobs'] == []


def test_idempotent_submit_and_conflict(runtime):
    client, _, _ = runtime
    request = payload(client)
    first = client.post('/api/jobs', json=request)
    assert first.status_code == 201, first.text
    second = client.post('/api/jobs', json=request)
    assert second.json()['id'] == first.json()['id']
    assert len(client.get('/api/jobs').json()['jobs']) == 1
    request['category'] = 'bottoms'
    assert client.post('/api/jobs', json=request).status_code == 409


def test_consent_and_media_kind_validation(runtime):
    client, _, _ = runtime
    request = payload(client, provider='fashn')
    request['consent']['cloud_processing'] = False
    assert client.post('/api/jobs', json=request).status_code == 422
    request['consent']['cloud_processing'] = True
    request['person_media_id'] = request['garment_media_id']
    assert client.post('/api/jobs', json=request).status_code == 422


def test_queued_cancel_releases_budget(runtime):
    client, state, _ = runtime
    request = payload(client, provider='fashn')
    job = client.post('/api/jobs', json=request).json()
    assert state.jobs.budget_used(state.settings.owner) == 1
    assert client.delete('/api/media/' + request['person_media_id']).status_code == 409
    result = client.post(f"/api/jobs/{job['id']}/cancel")
    assert result.json()['status'] == 'canceled'
    assert state.jobs.budget_used(state.settings.owner) == 0


def test_local_worker_real_lifecycle_with_test_provider(runtime):
    client, state, providers = runtime
    request = payload(client)
    job = client.post('/api/jobs', json=request).json()
    worker = Worker(state.settings, state.database, state.media, providers)
    assert worker.run_once()
    assert not worker.run_once()
    result = client.get('/api/jobs/' + job['id']).json()
    assert result['status'] == 'succeeded'
    assert providers.local_calls == 1
    output = client.get('/api/media/' + result['output_media_ids'][0])
    assert output.status_code == 200
    assert output.headers['content-type'] == 'image/png'


def test_running_cancellation_does_not_claim_inference_stopped(runtime):
    client, state, providers = runtime
    request = payload(client)
    job = client.post('/api/jobs', json=request).json()
    providers.on_local = lambda: state.jobs.cancel(job['id'], state.settings.owner)
    Worker(state.settings, state.database, state.media, providers).run_once()
    result = client.get('/api/jobs/' + job['id']).json()
    assert result['status'] == 'succeeded'
    assert result['cancel_requested'] is True


def test_ambiguous_cloud_submit_never_repeated(runtime):
    client, state, providers = runtime
    providers.uncertain = True
    request = payload(client, provider='fashn')
    job = client.post('/api/jobs', json=request).json()
    worker = Worker(state.settings, state.database, state.media, providers)
    worker.run_once()
    assert client.get('/api/jobs/' + job['id']).json()['status'] == 'submission_unknown'
    Worker(state.settings, state.database, state.media, providers).run_once()
    assert providers.cloud_calls == 1
    assert state.jobs.budget_used(state.settings.owner) == 1
    assert client.delete('/api/jobs/' + job['id']).status_code == 409
    assert client.post('/api/jobs/' + job['id'] + '/resume-status').status_code == 409


def test_expired_attempt_without_remote_id_is_unknown(runtime):
    client, state, providers = runtime
    job = client.post('/api/jobs', json=payload(client, provider='fashn')).json()
    with state.database.transaction() as db:
        db.execute("UPDATE jobs SET status='running',attempt_started=1,lease_owner='dead',lease_until=0 WHERE id=?", (job['id'],))
    Worker(state.settings, state.database, state.media, providers).run_once()
    assert client.get('/api/jobs/' + job['id']).json()['status'] == 'submission_unknown'
    assert providers.cloud_calls == 0


def test_known_remote_id_resumes_poll_only_and_budget_survives_delete(runtime):
    client, state, providers = runtime
    request = payload(client, provider='fashn')
    job = client.post('/api/jobs', json=request).json()
    with state.database.transaction() as db:
        db.execute("UPDATE jobs SET status='running',attempt_started=1,remote_id='remote-test-123',lease_owner='dead',lease_until=0 WHERE id=?", (job['id'],))
    Worker(state.settings, state.database, state.media, providers).run_once()
    assert providers.cloud_calls == 0
    assert providers.status_calls == 1
    assert client.get('/api/jobs/' + job['id']).json()['status'] == 'succeeded'
    deletion = client.delete('/api/jobs/' + job['id'])
    assert deletion.status_code == 200
    assert state.jobs.budget_used(state.settings.owner) == 1
    assert client.get('/api/jobs').json()['jobs'] == []
    for media_id in deletion.json()['unreferenced_media_ids']:
        assert client.delete('/api/media/' + media_id).status_code == 204


def test_single_live_worker_claim(runtime):
    client, state, providers = runtime
    client.post('/api/jobs', json=payload(client))
    client.post('/api/jobs', json=payload(client, key='second-request-123'))
    first = Worker(state.settings, state.database, state.media, providers)
    second = Worker(state.settings, state.database, state.media, providers)
    assert first.claim() is not None
    assert second.claim() is None


def test_budget_concurrent_submissions_do_not_overspend(runtime):
    client, state, providers = runtime
    request = payload(client, provider='fashn')
    settings = replace(state.settings, cloud_credit_limit=1)
    jobs = Jobs(settings, state.database, state.media, providers)
    def submit(index):
        body = JobRequest.model_validate({**request, 'idempotency_key': f'concurrent-request-{index}'})
        try:
            return jobs.submit(body, settings.owner)['id']
        except HTTPException:
            return None
    with ThreadPoolExecutor(max_workers=4) as executor:
        results = list(executor.map(submit, range(4)))
    assert len([x for x in results if x]) == 1
    assert jobs.budget_used(settings.owner) == 1


def test_source_video_cannot_use_queued_or_foreign_photo(runtime):
    client, state, _ = runtime
    job = client.post('/api/jobs', json=payload(client)).json()
    response = client.post('/api/jobs/estimate', json={'provider_id': 'local-catvton', 'mode': 'image_to_video', 'source_job_id': job['id'], 'duration_seconds': 5})
    assert response.status_code == 422
    with state.database.transaction() as db:
        db.execute('UPDATE jobs SET owner=? WHERE id=?', ('different-owner', job['id']))
    assert client.get('/api/jobs/' + job['id']).status_code == 404


def test_validation_errors_do_not_echo_input(runtime):
    client, _, _ = runtime
    secret = 'private-string-must-not-be-echoed'
    response = client.post('/api/jobs', json={'provider_id': secret})
    assert response.status_code == 422
    assert secret not in response.text


def test_database_refuses_newer_schema(tmp_path):
    import sqlite3
    path = tmp_path / 'newer.db'
    connection = sqlite3.connect(path)
    connection.execute('PRAGMA user_version=999')
    connection.close()
    with pytest.raises(RuntimeError, match='newer'):
        Database(path)


def test_deleted_request_cannot_be_replayed(runtime):
    client, state, providers = runtime
    request = payload(client, provider='fashn')
    job = client.post('/api/jobs', json=request).json()
    Worker(state.settings, state.database, state.media, providers).run_once()
    assert client.delete('/api/jobs/' + job['id']).status_code == 200
    assert client.post('/api/jobs', json=request).status_code == 410
    assert state.jobs.budget_used(state.settings.owner) == 1
    assert providers.cloud_calls == 1


def test_request_receipt_survives_database_reopen(runtime):
    client, state, _ = runtime
    request = payload(client)
    job = client.post('/api/jobs', json=request).json()
    reopened = Database(state.settings.data_dir / 'wardrobe.db')
    jobs = Jobs(state.settings, reopened, state.media, state.providers)
    result = jobs.submit(JobRequest.model_validate(request), state.settings.owner)
    assert result['id'] == job['id']
    assert len(reopened.all('SELECT * FROM job_requests')) == 1

