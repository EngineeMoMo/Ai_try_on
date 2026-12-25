"""End to end: real API + real worker + this model service, one photo try-on job from upload to downloaded result.

    services/api/.venv/Scripts/python.exe services/local-models/fashn-vton/e2e_through_api.py

Everything runs on loopback with a temporary data folder and a throw-away token. It uses the upstream example person photo (a synthetic model
that ships with the Apache-2.0 code) and one of the project's sample garment illustrations, so no personal photos are involved. Also checks that
when the model service is down the API reports the photo mode as unavailable instead of pretending.
"""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import time
from io import BytesIO
from pathlib import Path

import httpx
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
API_PY = ROOT / 'services' / 'api' / '.venv' / 'Scripts' / 'python.exe'
MODEL_PY = HERE / '.venv' / 'Scripts' / 'python.exe'
MODEL_PORT, API_PORT = 9100, 8100
TOKEN = 'e2e-throwaway-token-0123456789abcdef'
HEADERS = {'Authorization': f'Bearer {TOKEN}'}


def wait(url: str, until, headers=None, seconds=180):
    end = time.time() + seconds
    while time.time() < end:
        try:
            response = httpx.get(url, headers=headers, timeout=5)
            if until(response):
                return response
        except httpx.HTTPError:
            pass
        time.sleep(1)
    raise SystemExit(f'timed out waiting for {url}')


def check(condition: bool, message: str) -> None:
    print(('PASS  ' if condition else 'FAIL  ') + message, flush=True)
    if not condition:
        raise SystemExit(1)


def main() -> None:
    data = tempfile.mkdtemp(prefix='yixu-model-e2e-')
    env = {**os.environ, 'YIXU_DATA_DIR': data, 'YIXU_ACCESS_TOKEN': TOKEN, 'PYTHONPATH': str(ROOT / 'services' / 'api'),
           'YIXU_LOCAL_MODEL_URL': f'http://127.0.0.1:{MODEL_PORT}', 'YIXU_RATE_LIMIT_PER_MINUTE': '0', 'YIXU_UPLOAD_LIMIT_PER_MINUTE': '0'}
    processes: list[subprocess.Popen] = []

    def start(args, cwd, extra=None):
        process = subprocess.Popen(args, cwd=cwd, env={**env, **(extra or {})}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        processes.append(process)
        return process

    try:
        model = start([str(MODEL_PY), 'server.py'], HERE, {'YIXU_MODEL_PORT': str(MODEL_PORT)})
        start([str(API_PY), str(ROOT / 'tools' / 'run-api.py'), '--port', str(API_PORT)], ROOT)
        api = f'http://127.0.0.1:{API_PORT}'
        wait(f'{api}/api/health', lambda r: r.status_code == 200)
        loading = httpx.get(f'http://127.0.0.1:{MODEL_PORT}/health', timeout=5)
        print('model service early health:', loading.json(), flush=True)
        health = wait(f'http://127.0.0.1:{MODEL_PORT}/health', lambda r: r.json().get('ready') is True)
        check(health.json()['modes'] == ['photo_tryon'], 'model service reports ready for photo_tryon')

        providers = httpx.get(f'{api}/api/capabilities', headers=HEADERS, timeout=10).json()['providers']
        local = next(p for p in providers if p['id'] == 'local-catvton')
        photo = next(m for m in local['modes'] if m['mode'] == 'photo_tryon')
        check(photo['available'] is True and not any(m['available'] for m in local['modes'] if m['mode'] != 'photo_tryon'), 'API shows only the photo mode as available')

        person = Image.open(HERE / 'third-party' / 'fashn-vton-1.5' / 'examples' / 'data' / 'model.webp').convert('RGB')
        garment = Image.open(HERE / 'evaluation' / 'illustrations' / 'knit.png').convert('RGB')

        def upload(image, kind):
            buffer = BytesIO(); image.save(buffer, 'PNG')
            response = httpx.post(f'{api}/api/media', headers=HEADERS, data={'kind': kind}, files={'file': ('x.png', buffer.getvalue(), 'image/png')}, timeout=60)
            check(response.status_code == 201, f'uploaded {kind}')
            return response.json()['id']

        person_id, garment_id = upload(person, 'person_image'), upload(garment, 'garment_image')
        body = {'provider_id': 'local-catvton', 'mode': 'photo_tryon', 'person_media_id': person_id, 'garment_media_id': garment_id, 'category': 'tops', 'duration_seconds': 5}
        estimate = httpx.post(f'{api}/api/jobs/estimate', headers=HEADERS, json=body, timeout=30).json()
        check(estimate['can_submit'] is True and estimate['estimate'] is None, 'estimate: can submit, no cloud cost')
        no_consent = httpx.post(f'{api}/api/jobs', headers=HEADERS, json={**body, 'idempotency_key': 'e2e-no-consent-0001', 'consent': {'subject_authorized': False}}, timeout=30)
        check(no_consent.status_code == 422, 'submitting without the person\'s consent is refused')
        job = httpx.post(f'{api}/api/jobs', headers=HEADERS, json={**body, 'idempotency_key': 'e2e-tryon-0001', 'consent': {'subject_authorized': True}}, timeout=30).json()
        check(job['status'] == 'queued', 'job queued')

        started = time.time()
        worker = subprocess.run([str(API_PY), '-m', 'app.worker', '--once'], cwd=ROOT / 'services' / 'api', env=env, capture_output=True, timeout=900)
        check(worker.returncode == 0, f'worker finished the job in {time.time() - started:.0f}s')
        done = httpx.get(f'{api}/api/jobs/{job["id"]}', headers=HEADERS, timeout=30).json()
        check(done['status'] == 'succeeded' and len(done['output_media_ids']) == 1, f'job status {done["status"]}')
        result = httpx.get(f'{api}/api/media/{done["output_media_ids"][0]}', headers=HEADERS, timeout=60)
        image = Image.open(BytesIO(result.content))
        out = HERE / 'evaluation' / 'api-result.png'
        out.write_bytes(result.content)
        check(result.headers['content-type'] == 'image/png' and image.size == (576, 864), f'result is a {image.size} PNG from the API ({out.name})')

        model.terminate(); model.wait(timeout=20)
        time.sleep(1)
        providers = httpx.get(f'{api}/api/capabilities', headers=HEADERS, timeout=15).json()['providers']
        photo = next(m for p in providers if p['id'] == 'local-catvton' for m in p['modes'] if m['mode'] == 'photo_tryon')
        check(photo['available'] is False and '没有启动' in (photo['reason'] or ''), f'model service stopped: API says unavailable ({photo["reason"]})')
        refused = httpx.post(f'{api}/api/jobs', headers=HEADERS, json={**body, 'idempotency_key': 'e2e-tryon-0002', 'consent': {'subject_authorized': True}}, timeout=30)
        check(refused.status_code == 503, 'a new job is refused with 503 while the model is down')
        print('\nALL CHECKS PASSED')
    finally:
        for process in processes:
            if process.poll() is None:
                process.terminate()
        for process in processes:
            try:
                process.wait(timeout=20)
            except subprocess.TimeoutExpired:
                process.kill()


if __name__ == '__main__':
    sys.exit(main())
