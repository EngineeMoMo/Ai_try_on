from app import agreement, clock
from app.database import Database
from helpers import HEAD, PASSWORD, bearer


def test_new_account_needs_explicit_consent_and_can_decline(world):
    world.add('reader')
    headers = bearer(world.login('reader').json()['token'])
    profile = world.client.get('/api/me', headers=headers).json()
    assert set(profile) == {'user', 'agreement'}
    terms = profile['agreement']
    assert terms['accepted_at'] is None and terms['sections'] and all(section['title'] and section['text'] for section in terms['sections'])
    for method, path in [('GET', '/api/jobs'), ('POST', '/api/media'), ('GET', '/api/vault/status'), ('POST', '/api/me/orders')]:
        response = world.client.request(method, path, headers=headers)
        assert response.status_code == 403 and response.json()['detail']['code'] == 'agreement_required'
    assert world.client.get('/api/jobs', headers=HEAD).status_code == 200
    url = '/api/me/agreement'
    for invalid in [{}, {'accepted': False}, {'accepted': 'true'}, {'accepted': 1}, {'accepted': True, 'accepted_at': 'now'}]:
        assert world.client.post(url, headers=headers, json={'version': terms['version'], **invalid}).status_code == 422
    body = {'accepted': True, 'version': terms['version']}
    assert world.client.post(url, headers=HEAD, json=body).status_code == 403
    assert world.client.post(url, json=body).status_code == 401
    assert world.client.post('/api/auth/logout', headers=headers).status_code == 204
    assert world.client.post(url, headers=headers, json=body).status_code == 401
    assert not world.state.database.all('SELECT * FROM user_agreements')


def test_receipt_is_per_account_and_version_and_keeps_first_server_timestamp(world, warp, monkeypatch):
    user = world.add('reader')
    world.add('another')
    headers = bearer(world.login('reader').json()['token'])
    version = world.client.get('/api/me', headers=headers).json()['agreement']['version']
    url, body = '/api/me/agreement', {'accepted': True, 'version': version}
    assert world.client.post(url, headers=headers, json=body).status_code == 204
    stamp = world.client.get('/api/me', headers=headers).json()['agreement']['accepted_at']
    assert clock.parse(stamp).tzinfo is not None
    warp(minutes=1)
    fresh = bearer(world.login('reader').json()['token'])
    assert world.client.post(url, headers=fresh, json=body).status_code == 204
    assert world.client.get('/api/me', headers=fresh).json()['agreement']['accepted_at'] == stamp
    assert world.client.get('/api/jobs', headers=fresh).status_code == 200
    other = bearer(world.login('another').json()['token'])
    assert world.client.get('/api/me', headers=other).json()['agreement']['accepted_at'] is None
    monkeypatch.setattr(agreement, 'VERSION', 'next-version')
    assert world.client.get('/api/me', headers=headers).json()['agreement']['accepted_at'] is None
    assert world.client.get('/api/jobs', headers=fresh).status_code == 403
    assert world.client.post(url, headers=fresh, json=body).status_code == 409
    assert world.client.post(url, headers=fresh, json={**body, 'version': 'next-version'}).status_code == 204
    assert world.client.get('/api/jobs', headers=headers).status_code == 200
    receipts = world.state.database.all('SELECT * FROM user_agreements WHERE user_id=? ORDER BY accepted_at', (user['id'],))
    assert [row['version'] for row in receipts] == [version, 'next-version']
    assert receipts[0]['accepted_at'] == stamp and clock.parse(receipts[1]['accepted_at']) > clock.parse(stamp)
    assert world.client.post('/api/me/delete', headers=fresh, json={'password': PASSWORD}).status_code == 204
    assert not world.state.database.all('SELECT * FROM user_agreements WHERE user_id=?', (user['id'],))


def test_pre_upgrade_session_must_confirm_and_can_delete_without_consent(world):
    world.add('existing')
    headers = world.token('existing')
    database = world.state.database
    with database.transaction() as connection:
        connection.execute('DROP TABLE user_agreements')
        connection.execute('PRAGMA user_version=9')
    assert Database(database.path).one('PRAGMA user_version')[0] == 10
    assert world.client.get('/api/me', headers=headers).json()['agreement']['accepted_at'] is None
    assert world.client.get('/api/jobs', headers=headers).status_code == 403
    assert world.client.post('/api/me/delete', headers=headers, json={'password': PASSWORD}).status_code == 204


def test_admin_console_also_requires_current_agreement(world):
    world.add('operator', 'admin')
    headers = bearer(world.login('operator').json()['token'])
    assert world.client.get('/api/admin/overview', headers=headers).json()['detail']['code'] == 'agreement_required'
    assert world.client.post('/api/me/agreement', headers=headers, json={'accepted': True, 'version': agreement.VERSION}).status_code == 204
    assert world.client.get('/api/admin/overview', headers=headers).status_code == 200
