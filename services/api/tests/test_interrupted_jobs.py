"""What happens to a try-on job when the worker or the model stops halfway.

A free model on this computer: there is no bill and no remote result, so the job has failed. It can be deleted, and the person can simply generate again.
A cloud or paid service: it may have taken the job, so the outcome stays unknown and is never submitted a second time.
"""
from __future__ import annotations

import time

import pytest

from app.providers import ProviderError, Providers
from app.worker import Worker
from test_api import payload, runtime  # noqa: F401  (runtime is a fixture)


def worker_for(state, providers):
    return Worker(state.settings, state.database, state.media, providers)


def leave_running(state, job_id, lease_until=0):
    with state.database.transaction() as db:
        db.execute("UPDATE jobs SET status='running',attempt_started=1,lease_owner='dead-worker',lease_until=? WHERE id=?", (lease_until, job_id))


def job(client, job_id):
    return client.get('/api/jobs/' + job_id).json()


def reserved(state):
    return state.media.usage(state.settings.owner)['reserved_bytes']


def test_interrupted_local_job_fails_can_be_deleted_and_generated_again(runtime):  # noqa: F811
    client, state, providers = runtime
    body = payload(client)
    first = client.post('/api/jobs', json=body).json()
    leave_running(state, first['id'])
    assert reserved(state) > 0
    assert worker_for(state, providers).run_once() is False
    assert providers.local_calls == 0  # it is never generated again on its own
    stopped = job(client, first['id'])
    assert stopped['status'] == 'failed' and stopped['error']['code'] == 'worker_interrupted'
    assert '可以重新生成' in stopped['error']['message']
    assert reserved(state) == 0

    second = client.post('/api/jobs', json={**body, 'idempotency_key': 'generate-again-00001'}).json()
    assert worker_for(state, providers).run_once() is True
    assert job(client, second['id'])['status'] == 'succeeded' and providers.local_calls == 1
    assert client.delete('/api/jobs/' + first['id']).status_code == 200


def test_a_job_whose_worker_is_still_alive_is_left_alone(runtime):  # noqa: F811
    client, state, providers = runtime
    created = client.post('/api/jobs', json=payload(client)).json()
    leave_running(state, created['id'], lease_until=time.time() + 30)
    assert worker_for(state, providers).run_once() is False
    assert job(client, created['id'])['status'] == 'running' and reserved(state) > 0


@pytest.mark.parametrize('failure', [ProviderError('local_connection', '本地推理连接中断', uncertain=True), ValueError('broken reply'), RuntimeError('anything else')])
def test_local_model_that_breaks_off_leaves_a_failed_job(runtime, failure):  # noqa: F811
    client, state, providers = runtime
    created = client.post('/api/jobs', json=payload(client)).json()

    def break_off():
        raise failure
    providers.on_local = break_off
    assert worker_for(state, providers).run_once() is True
    stopped = job(client, created['id'])
    assert stopped['status'] == 'failed' and stopped['error']['message']
    assert reserved(state) == 0
    assert client.delete('/api/jobs/' + created['id']).status_code == 200


def test_local_jobs_an_older_version_left_unknown_are_settled_and_cloud_ones_are_not(runtime):  # noqa: F811
    client, state, providers = runtime
    local = client.post('/api/jobs', json=payload(client)).json()
    cloud = client.post('/api/jobs', json=payload(client, provider='fashn', key='cloud-request-0001')).json()
    with state.database.transaction() as db:
        db.execute("UPDATE jobs SET status='submission_unknown',attempt_started=1,error_code='worker_interrupted',error_message='old wording',lease_owner=NULL,lease_until=NULL")
    before = dict(state.database.one('SELECT * FROM jobs WHERE id=?', (cloud['id'],)))
    worker_for(state, providers).run_once()
    assert job(client, local['id'])['status'] == 'failed'
    assert dict(state.database.one('SELECT * FROM jobs WHERE id=?', (cloud['id'],))) == before
    assert client.delete('/api/jobs/' + cloud['id']).status_code == 409
    assert (providers.local_calls, providers.cloud_calls) == (0, 0)
    assert state.jobs.budget_used(state.settings.owner) == 1


def test_a_provider_that_is_no_longer_configured_stays_unknown(runtime):  # noqa: F811
    client, state, _ = runtime
    created = client.post('/api/jobs', json=payload(client)).json()
    leave_running(state, created['id'])
    without = Providers(state.settings)
    del without.adapters['local-catvton']
    worker_for(state, without).run_once()
    assert job(client, created['id'])['status'] == 'submission_unknown'


def test_interrupted_local_jobs_do_not_fill_the_queue_for_ever(runtime):  # noqa: F811
    client, state, providers = runtime
    body = payload(client)
    for number in range(20):
        assert client.post('/api/jobs', json={**body, 'idempotency_key': f'stuck-request-{number:04}'}).status_code == 201
    with state.database.transaction() as db:
        db.execute("UPDATE jobs SET status='running',attempt_started=1,lease_owner='dead-worker',lease_until=0")
    assert client.post('/api/jobs', json={**body, 'idempotency_key': 'one-too-many-0001'}).status_code == 429
    worker_for(state, providers).run_once()
    assert client.post('/api/jobs', json={**body, 'idempotency_key': 'one-too-many-0001'}).status_code == 201
