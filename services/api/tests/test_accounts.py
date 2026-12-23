from __future__ import annotations

import io
import json
from dataclasses import replace
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from app import accounts, clock
from app.admin_cli import main as cli_main
from app.config import Settings
from app.main import create_app

from helpers import HEAD, HOUSEHOLD, PASSWORD, World, bearer  # noqa: E402


# --- passwords -------------------------------------------------------------------------------------------------------
def test_password_hash_roundtrip_and_cost_is_stored_in_the_hash():
    stored = accounts.hash_password('a long enough password')
    assert stored.startswith('scrypt$1024$') and 'a long enough password' not in stored
    assert accounts.verify_password(stored, 'a long enough password')
    assert not accounts.verify_password(stored, 'a long enough passworD')
    assert accounts.hash_password('same') != accounts.hash_password('same')  # Fresh salt each time.
    assert not accounts.verify_password('garbage', 'x') and not accounts.verify_password('scrypt$x$y', 'x')


def test_a_hash_made_with_other_costs_still_verifies(monkeypatch):
    monkeypatch.setattr(accounts, 'SCRYPT_N', 2 ** 12)
    stored = accounts.hash_password('another long password')
    monkeypatch.setattr(accounts, 'SCRYPT_N', 2 ** 10)
    assert accounts.verify_password(stored, 'another long password')


@pytest.mark.parametrize('name', ['ab', '-start', 'has space', 'x' * 33, 'bad/char'])
def test_bad_usernames_are_rejected(world, name):
    admin = world.admin()
    assert world.client.post('/api/admin/users', json={'username': name, 'password': PASSWORD}, headers=admin).status_code == 422


def test_weak_passwords_are_rejected(world):
    admin = world.admin()
    for password in ('short', 'x' * 129, 'sameasuser1'):
        name = 'sameasuser1'
        assert world.client.post('/api/admin/users', json={'username': name, 'password': password}, headers=admin).status_code == 422


def test_usernames_are_unique_ignoring_case(world):
    admin = world.admin()
    assert world.client.post('/api/admin/users', json={'username': 'Alice1', 'password': PASSWORD}, headers=admin).status_code == 201
    assert world.client.post('/api/admin/users', json={'username': 'alice1', 'password': PASSWORD}, headers=admin).status_code == 409
    assert world.login('ALICE1').status_code == 200  # Sign-in is case-insensitive too.


# --- command line -----------------------------------------------------------------------------------------------------
def test_cli_creates_the_first_admin_and_never_echoes_the_password(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path))
    monkeypatch.setattr('sys.stdin', io.StringIO(PASSWORD + '\n'))
    assert cli_main(['create-admin', 'root', '--password-stdin']) == 0
    out = capsys.readouterr().out
    assert 'root' in out and PASSWORD not in out
    monkeypatch.setattr('sys.stdin', io.StringIO('x\n'))
    assert cli_main(['create-user', 'weakone', '--password-stdin']) == 1  # Same rules as the API.
    monkeypatch.setattr('sys.stdin', io.StringIO(PASSWORD + '\n'))
    assert cli_main(['create-user', 'root', '--password-stdin']) == 1  # Taken.
    cli_main(['list'])
    assert 'root\tadmin\tactive' in capsys.readouterr().out
    audit = (tmp_path / 'audit' / 'audit-tools.jsonl').read_text(encoding='utf-8')
    assert PASSWORD not in audit and 'create-admin' in audit


def test_cli_promote_and_reset_password_end_old_sessions(tmp_path, monkeypatch):
    app = create_app(Settings(data_dir=tmp_path, access_token=HOUSEHOLD))
    with TestClient(app) as client:
        w = World(client, app)
        w.add('carol')
        old = w.token('carol')
        monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path))
        assert cli_main(['promote', 'carol']) == 0
        assert client.get('/api/me', headers=old).status_code == 401
        monkeypatch.setattr('sys.stdin', io.StringIO('brand new password\n'))
        assert cli_main(['reset-password', 'carol', '--password-stdin']) == 0
        assert w.login('carol').status_code == 401 and w.login('carol', 'brand new password').json()['user']['role'] == 'admin'


# --- sign-in, sessions -------------------------------------------------------------------------------------------------
def test_login_returns_a_session_that_opens_me_and_logout_closes_it(world):
    world.add('dave')
    response = world.login('dave')
    assert response.status_code == 200 and response.json()['token'].startswith('ys_')
    headers = bearer(response.json()['token'])
    me = world.client.get('/api/me', headers=headers).json()
    assert me['user']['username'] == 'dave' and me['agreement']['accepted_at'] is None
    assert 'entitlement' not in me and 'orders' not in me
    assert 'password_hash' not in json.dumps(me)
    assert world.client.post('/api/auth/logout', headers=headers).status_code == 204
    assert world.client.get('/api/me', headers=headers).status_code == 401


def test_wrong_password_and_unknown_user_look_the_same(world):
    world.add('erin')
    a, b = world.login('erin', 'not the password'), world.login('nobody', 'not the password')
    assert (a.status_code, b.status_code) == (401, 401) and a.json() == b.json()


def test_sessions_are_stored_only_as_hashes(world):
    world.add('frank')
    token = world.login('frank').json()['token']
    stored = [r['token_hash'] for r in world.state.database.all('SELECT token_hash FROM sessions')]
    assert token not in stored and accounts.token_hash(token) in stored


def test_login_locks_one_username_not_the_whole_address(world):
    world.add('gina')
    world.add('hank')
    for _ in range(5):
        assert world.login('gina', 'wrong wrong wrong').status_code == 401
    locked = world.login('gina')  # Even the right password: the name is cooling off.
    assert locked.status_code == 429 and locked.json()['detail']['code'] == 'too_many_login_failures'
    assert world.login('hank').status_code == 200  # Others on the same address are unaffected.


def test_successful_login_resets_the_failure_count(world):
    world.add('ivan')
    for _ in range(4):
        world.login('ivan', 'wrong wrong wrong')
    assert world.login('ivan').status_code == 200
    for _ in range(4):
        world.login('ivan', 'wrong wrong wrong')
    assert world.login('ivan').status_code == 200


def test_address_lockout_never_blocks_signing_in_or_reading_public_config(tmp_path):
    settings = Settings(data_dir=tmp_path, access_token=HOUSEHOLD, auth_failure_limit=3)
    app = create_app(settings)
    with TestClient(app) as client:
        w = World(client, app)
        w.add('jane')
        for _ in range(3):
            assert client.get('/api/jobs', headers={'Authorization': 'Bearer wrong'}).status_code == 401
        assert client.get('/api/jobs', headers={'Authorization': 'Bearer wrong'}).status_code == 429
        assert client.get('/api/public/config').status_code == 200
        assert w.login('jane').status_code == 200


def test_login_attempts_are_rate_limited_per_address(world):
    codes = {world.login(f'nobody{i}', 'whatever whatever').status_code for i in range(65)}
    assert 429 in codes


def test_session_expiry_user_30_days_admin_12_hours(world, warp):
    world.add('kate')
    user, admin = world.token('kate'), world.admin()
    warp(hours=13)
    assert world.client.get('/api/me', headers=admin).status_code == 401
    assert world.client.get('/api/me', headers=user).status_code == 200
    warp(days=31)
    assert world.client.get('/api/me', headers=user).status_code == 401


def test_disabling_or_changing_the_password_ends_sessions(world):
    world.add('liam')
    admin = world.admin()
    keep, other = world.token('liam'), world.token('liam')
    assert world.client.post('/api/me/password', json={'current_password': 'wrong one here', 'new_password': 'a fresh long password'}, headers=keep).status_code == 403
    assert world.client.post('/api/me/password', json={'current_password': PASSWORD, 'new_password': 'a fresh long password'}, headers=keep).status_code == 204
    assert world.client.get('/api/me', headers=keep).status_code == 200      # The session that changed it stays.
    assert world.client.get('/api/me', headers=other).status_code == 401     # Any other one is gone.
    assert world.login('liam').status_code == 401 and world.login('liam', 'a fresh long password').status_code == 200
    uid = world.state.accounts.by_username('liam')['id']
    assert world.client.patch(f'/api/admin/users/{uid}', json={'status': 'disabled'}, headers=admin).status_code == 200
    assert world.client.get('/api/me', headers=keep).status_code == 401
    assert world.login('liam', 'a fresh long password').status_code == 401


# --- registration ------------------------------------------------------------------------------------------------------
def set_registration(world, admin, mode):
    assert world.client.put('/api/admin/settings', json={'registration': mode}, headers=admin).status_code == 200


def test_registration_is_closed_by_default_and_public_config_says_so(world):
    assert world.client.get('/api/public/config').json()['accounts'] is False  # No administrator yet: accounts are off.
    world.admin()
    config = world.client.get('/api/public/config').json()
    assert config['accounts'] is True and config['registration'] == 'closed' and config['storage']['enabled'] is False
    assert world.client.post('/api/auth/register', json={'username': 'newbie1', 'password': PASSWORD}).status_code == 403


def test_open_registration_creates_a_plain_user(world):
    admin = world.admin()
    set_registration(world, admin, 'open')
    response = world.client.post('/api/auth/register', json={'username': 'newbie1', 'password': PASSWORD})
    assert response.status_code == 201 and response.json()['user']['role'] == 'user'
    assert world.login('newbie1').status_code == 200
    assert world.client.post('/api/auth/register', json={'username': 'newbie1', 'password': PASSWORD}).status_code == 409


def test_invite_registration_needs_a_valid_unused_code(world, warp):
    admin = world.admin()
    set_registration(world, admin, 'invite')
    code = world.client.post('/api/admin/codes', json={'kind': 'invite', 'count': 1, 'max_uses': 1, 'expires_days': 7}, headers=admin).json()['codes'][0]
    register = lambda name, c: world.client.post('/api/auth/register', json={'username': name, 'password': PASSWORD, 'invite_code': c})  # noqa: E731
    assert register('guest01', '').status_code == 422
    assert register('guest01', 'AAAA-BBBB-CCCC').status_code == 422
    assert world.state.accounts.by_username('guest01') is None  # A failed invite leaves no half-made account.
    assert register('guest01', code.lower().replace('-', ' ').replace(' ', '-')).status_code == 201  # Typed in lower case still works.
    assert register('guest02', code).status_code == 422  # Used up.
    code2 = world.client.post('/api/admin/codes', json={'kind': 'invite', 'count': 1, 'expires_days': 1}, headers=admin).json()['codes'][0]
    warp(days=2)
    assert register('guest03', code2).status_code == 422  # Expired.


def test_registration_is_rate_limited(world):
    admin = world.admin()
    set_registration(world, admin, 'open')
    codes = [world.client.post('/api/auth/register', json={'username': f'spam{i:03d}', 'password': PASSWORD}).status_code for i in range(12)]
    assert codes[:10] == [201] * 10 and set(codes[10:]) == {429}


# --- who may do what ---------------------------------------------------------------------------------------------------
ADMIN_GETS = ['/api/admin/overview', '/api/admin/settings', '/api/admin/users', '/api/admin/plans', '/api/admin/orders', '/api/admin/codes', '/api/admin/audit']


def test_only_admin_sessions_reach_admin_endpoints(world):
    world.add('mallory')
    user, admin = world.token('mallory'), world.admin()
    for path in ADMIN_GETS:
        assert world.client.get(path).status_code == 401, path
        assert world.client.get(path, headers=user).status_code == 403, path
        assert world.client.get(path, headers=HEAD).status_code == 403, path  # The household token is never an administrator.
        assert world.client.get(path, headers=admin).status_code == 200, path
    assert world.client.put('/api/admin/settings', json={'storage_enabled': True}, headers=user).status_code == 403
    assert appsettings_value(world, 'storage_enabled') is False


def appsettings_value(world, key):
    from app import appsettings
    return appsettings.get_all(world.state.database)[key]


def test_account_endpoints_need_a_session_not_the_household_token(world):
    for path in ('/api/me',):
        assert world.client.get(path, headers=HEAD).status_code == 403
    assert world.client.post('/api/me/redeem', json={'code': 'AAAA-BBBB'}, headers=HEAD).status_code == 403


def test_existing_household_flows_still_work_with_accounts_present(world):
    world.admin()
    assert world.client.get('/api/capabilities', headers=HEAD).status_code == 200
    user = world.token(world.add('nora')['username'])
    assert world.client.get('/api/capabilities', headers=user).status_code == 200  # Accounts can use the try-on service too.


# --- administrator actions -----------------------------------------------------------------------------------------------
def test_admin_cannot_disable_self_or_the_last_admin(world):
    admin = world.admin('solo')
    me = world.state.accounts.by_username('solo')['id']
    assert world.client.patch(f'/api/admin/users/{me}', json={'status': 'disabled'}, headers=admin).status_code == 409
    second = world.add('second', 'admin')
    assert world.client.patch(f"/api/admin/users/{second['id']}", json={'status': 'disabled'}, headers=admin).status_code == 200  # Not the last one.
    # With only 'solo' left, disabling it is refused whoever asks.
    other = world.add('third', 'admin')
    third_headers = world.token('third')
    assert world.client.patch(f'/api/admin/users/{me}', json={'status': 'disabled'}, headers=third_headers).status_code == 200
    assert world.client.patch(f"/api/admin/users/{other['id']}", json={'status': 'disabled'}, headers=third_headers).status_code == 409


def test_admin_password_reset_signs_the_user_out_and_is_audited_without_the_password(world, tmp_path):
    admin = world.admin()
    user = world.add('olga')
    session = world.token('olga')
    assert world.client.post(f"/api/admin/users/{user['id']}/password", json={'new_password': 'reset by the admin'}, headers=admin).status_code == 204
    assert world.client.get('/api/me', headers=session).status_code == 401
    assert world.login('olga', 'reset by the admin').status_code == 200
    log = (tmp_path / 'audit' / 'audit.jsonl').read_text(encoding='utf-8')
    assert 'user.password_reset' in log and 'reset by the admin' not in log and PASSWORD not in log


def test_settings_are_validated_and_applied_immediately(world):
    admin = world.admin()
    bad = [{'storage_enabled': 'yes'}, {'registration': 'whenever'}, {'grace_days': -1}, {'max_blob_mb': 0}, {'nope': 1}, {'free_quota_mb': True}]
    for patch in bad:
        assert world.client.put('/api/admin/settings', json=patch, headers=admin).status_code == 422, patch
    ok = world.client.put('/api/admin/settings', json={'storage_enabled': True, 'free_quota_mb': 50, 'registration': 'invite'}, headers=admin)
    assert ok.status_code == 200 and ok.json()['settings']['storage_enabled'] is True
    assert world.client.get('/api/public/config').json()['storage']['enabled'] is True


def test_overview_counts(world):
    admin = world.admin()
    world.add('pat01'); world.add('pat02')
    overview = world.client.get('/api/admin/overview', headers=admin).json()
    assert (overview['users'], overview['admins'], overview['pending_orders']) == (3, 1, 0)


# --- plans, orders, codes, entitlement ----------------------------------------------------------------------------------
def enable_storage(world, admin, **extra):
    assert world.client.put('/api/admin/settings', json={'storage_enabled': True, **extra}, headers=admin).status_code == 200


def user_state(world, headers) -> dict:
    return world.client.get('/api/me', headers=headers).json()['entitlement']


def test_plan_crud_and_public_listing_hides_inactive_plans(world):
    admin = world.admin()
    a, b = world.plan(admin, 'Basic', 100, 30, price_text='¥9 / 月', sort=1), world.plan(admin, 'Pro', 500, 365, sort=2)
    assert a['quota_bytes'] == 100 * 1024 * 1024
    assert [p['name'] for p in world.client.get('/api/public/config').json()['plans']] == ['Basic', 'Pro']
    assert world.client.patch(f"/api/admin/plans/{b['id']}", json={'active': False, 'quota_mb': 600}, headers=admin).json()['plan']['quota_bytes'] == 600 * 1024 * 1024
    assert [p['name'] for p in world.client.get('/api/public/config').json()['plans']] == ['Basic']
    assert world.client.delete(f"/api/admin/plans/{b['id']}", headers=admin).status_code == 204
    assert world.client.patch('/api/admin/plans/missing', json={'name': 'x'}, headers=admin).status_code == 404
    assert world.client.post('/api/admin/plans', json={'name': '', 'quota_mb': 1, 'duration_days': 1}, headers=admin).status_code == 422


def test_application_flow_pending_confirm_grants_the_plan(world, warp):
    admin = world.admin()
    plan = world.plan(admin, 'Basic', 100, 30)
    enable_storage(world, admin)
    world.add('pam')
    user = world.token('pam')
    assert user_state(world, user)['state'] == 'unpaid' and user_state(world, user)['can_write'] is False
    order = world.client.post('/api/me/orders', json={'plan_id': plan['id'], 'note': '微信已付'}, headers=user)
    assert order.status_code == 201 and order.json()['status'] == 'pending'
    assert world.client.post('/api/me/orders', json={'plan_id': plan['id']}, headers=user).status_code == 409  # One at a time.
    assert world.client.get('/api/admin/overview', headers=admin).json()['pending_orders'] == 1
    assert world.client.post(f"/api/admin/orders/{order.json()['id']}/confirm", headers=admin).json()['order']['status'] == 'paid'
    state = user_state(world, user)
    assert state['state'] == 'active' and state['can_write'] and state['quota_bytes'] == 100 * 1024 * 1024
    assert world.client.post(f"/api/admin/orders/{order.json()['id']}/confirm", headers=admin).status_code == 409  # Decided once.


def test_reject_and_cancel_do_not_grant(world):
    admin = world.admin()
    plan = world.plan(admin)
    enable_storage(world, admin)
    world.add('quinn')
    user = world.token('quinn')
    first = world.client.post('/api/me/orders', json={'plan_id': plan['id']}, headers=user).json()
    assert world.client.post(f"/api/admin/orders/{first['id']}/reject", headers=admin).json()['order']['status'] == 'rejected'
    second = world.client.post('/api/me/orders', json={'plan_id': plan['id']}, headers=user).json()
    assert world.client.delete(f"/api/me/orders/{second['id']}", headers=user).json()['status'] == 'canceled'
    assert world.client.delete(f"/api/me/orders/{second['id']}", headers=user).status_code == 409
    assert user_state(world, user)['state'] == 'unpaid'
    other = world.token(world.add('rick')['username'])
    assert world.client.delete(f"/api/me/orders/{first['id']}", headers=other).status_code == 404  # Not theirs.


def test_inactive_plans_cannot_be_applied_for(world):
    admin = world.admin()
    plan = world.plan(admin)
    world.client.patch(f"/api/admin/plans/{plan['id']}", json={'active': False}, headers=admin)
    user = world.token(world.add('sam01')['username'])
    assert world.client.post('/api/me/orders', json={'plan_id': plan['id']}, headers=user).status_code == 409


def test_grant_renewal_extends_from_the_current_expiry_and_a_new_plan_starts_now(world, warp):
    admin = world.admin()
    basic, pro = world.plan(admin, 'Basic', 100, 30), world.plan(admin, 'Pro', 500, 90)
    enable_storage(world, admin)
    uid = world.add('tina1')['id']
    world.client.post(f'/api/admin/users/{uid}/grant', json={'plan_id': basic['id']}, headers=admin)
    user = world.token('tina1')
    first = clock.parse(user_state(world, user)['plan_expires_at'])
    warp(days=10)
    admin = world.token('boss')  # The administrator's own 12-hour session has ended by now.
    world.client.post(f'/api/admin/users/{uid}/grant', json={'plan_id': basic['id']}, headers=admin)
    assert clock.parse(user_state(world, user)['plan_expires_at']) == first + timedelta(days=30)  # 20 days left + 30.
    world.client.post(f'/api/admin/users/{uid}/grant', json={'plan_id': pro['id']}, headers=admin)
    user = world.token('tina1')
    state = user_state(world, user)
    assert state['plan']['name'] == 'Pro' and clock.parse(state['plan_expires_at']) - clock.now_dt() < timedelta(days=90, minutes=1)


def test_permanent_plan_never_expires(world, warp):
    admin = world.admin()
    forever = world.plan(admin, 'Forever', 10, 0)
    enable_storage(world, admin)
    uid = world.add('uma01')['id']
    world.client.post(f'/api/admin/users/{uid}/grant', json={'plan_id': forever['id']}, headers=admin)
    warp(days=5000)
    assert user_state(world, world.token('uma01'))['state'] == 'active'


def test_expiry_goes_active_then_grace_then_expired_and_reads_stay_open(world, warp):
    admin = world.admin()
    plan = world.plan(admin, 'Basic', 100, 30)
    enable_storage(world, admin, grace_days=60)
    uid = world.add('vera1')['id']
    world.client.post(f'/api/admin/users/{uid}/grant', json={'plan_id': plan['id']}, headers=admin)
    warp(days=29)
    assert user_state(world, world.token('vera1'))['state'] == 'active'
    warp(days=2)
    grace = user_state(world, world.token('vera1'))
    assert grace['state'] == 'grace' and grace['can_write'] is False and grace['can_read'] is True and grace['grace_ends_at']
    warp(days=61)
    expired = user_state(world, world.token('vera1'))
    assert expired['state'] == 'expired' and expired['can_write'] is False and expired['can_read'] is True  # Data stays reachable.


def test_free_allowance_applies_only_when_payment_is_not_required(world):
    admin = world.admin()
    enable_storage(world, admin, free_quota_mb=20, storage_paid_required=True)
    user = world.token(world.add('wade1')['username'])
    assert user_state(world, user)['state'] == 'unpaid' and user_state(world, user)['quota_bytes'] == 0
    world.client.put('/api/admin/settings', json={'storage_paid_required': False}, headers=admin)
    free = user_state(world, user)
    assert free['state'] == 'free' and free['quota_bytes'] == 20 * 1024 * 1024 and free['can_write']


def test_storage_switched_off_disables_everything(world):
    admin = world.admin()
    plan = world.plan(admin)
    uid = world.add('xena1')['id']
    world.client.post(f'/api/admin/users/{uid}/grant', json={'plan_id': plan['id']}, headers=admin)
    state = user_state(world, world.token('xena1'))
    assert state['state'] == 'disabled' and state['can_read'] is False and state['can_write'] is False


def test_admin_quota_override_beats_the_plan(world):
    admin = world.admin()
    enable_storage(world, admin)
    uid = world.add('yuri1')['id']
    user = world.token('yuri1')
    assert world.client.patch(f'/api/admin/users/{uid}', json={'quota_override_mb': 7}, headers=admin).status_code == 200
    state = user_state(world, user)
    assert state['state'] == 'custom' and state['quota_bytes'] == 7 * 1024 * 1024 and state['can_write']
    world.client.patch(f'/api/admin/users/{uid}', json={'clear_quota_override': True}, headers=admin)
    assert user_state(world, user)['state'] == 'unpaid'


def test_redeem_codes_grant_once_per_user_and_stop_when_used_up(world, warp):
    admin = world.admin()
    plan = world.plan(admin, 'Basic', 100, 30)
    enable_storage(world, admin)
    code = world.client.post('/api/admin/codes', json={'kind': 'redeem', 'count': 1, 'plan_id': plan['id'], 'max_uses': 2, 'expires_days': 10}, headers=admin).json()['codes'][0]
    assert world.client.post('/api/admin/codes', json={'kind': 'redeem', 'count': 1}, headers=admin).status_code == 422  # Needs a plan.
    users = [world.token(world.add(f'user{i}a')['username']) for i in range(3)]
    redeem = lambda headers, c: world.client.post('/api/me/redeem', json={'code': c}, headers=headers)  # noqa: E731
    assert redeem(users[0], code).status_code == 200 and user_state(world, users[0])['state'] == 'active'
    assert redeem(users[0], code).status_code == 409                      # Same user twice.
    assert redeem(users[1], code.lower()).status_code == 200              # Case and dashes do not matter.
    assert redeem(users[2], code).status_code == 422                      # Used up.
    listed = world.client.get('/api/admin/codes', headers=admin).json()['codes'][0]
    assert listed['uses'] == 2 and 'code' not in listed and len(listed['hint']) == 4


def test_codes_are_stored_only_as_hashes_and_expire(world, warp):
    admin = world.admin()
    plan = world.plan(admin)
    code = world.client.post('/api/admin/codes', json={'kind': 'redeem', 'count': 1, 'plan_id': plan['id'], 'expires_days': 1}, headers=admin).json()['codes'][0]
    stored = json.dumps([dict(r) for r in world.state.database.all('SELECT * FROM codes')])
    assert code not in stored and code.replace('-', '') not in stored
    user = world.token(world.add('zack1')['username'])
    warp(days=2)
    assert world.client.post('/api/me/redeem', json={'code': code}, headers=user).status_code == 422


def test_guessing_redeem_codes_is_limited_per_account(world):
    world.admin()
    user = world.token(world.add('abel1')['username'])
    results = [world.client.post('/api/me/redeem', json={'code': f'WRONG-GUESS-{i:03d}'}, headers=user).status_code for i in range(14)]
    assert results[:10] == [422] * 10 and set(results[10:]) == {429}


def test_plans_in_use_cannot_be_deleted(world):
    admin = world.admin()
    plan = world.plan(admin)
    uid = world.add('beth1')['id']
    world.client.post(f'/api/admin/users/{uid}/grant', json={'plan_id': plan['id']}, headers=admin)
    assert world.client.delete(f"/api/admin/plans/{plan['id']}", headers=admin).status_code == 409


def test_orders_list_filters_and_shows_the_user(world):
    admin = world.admin()
    plan = world.plan(admin)
    user = world.token(world.add('carl1')['username'])
    world.client.post('/api/me/orders', json={'plan_id': plan['id'], 'note': 'x'}, headers=user)
    pending = world.client.get('/api/admin/orders?status=pending', headers=admin).json()['orders']
    assert len(pending) == 1 and pending[0]['username'] == 'carl1' and pending[0]['plan_name'] == 'Basic'
    assert world.client.get('/api/admin/orders?status=paid', headers=admin).json()['orders'] == []
    assert world.client.get('/api/admin/orders?status=bogus', headers=admin).status_code == 422


def test_schema_version_and_old_database_upgrade(tmp_path):
    import sqlite3
    from app.database import Database
    path = tmp_path / 'old.db'
    connection = sqlite3.connect(path)
    connection.execute('PRAGMA user_version=3')
    connection.close()
    database = Database(path)
    assert database.one('PRAGMA user_version')[0] == 10
    assert database.one("SELECT name FROM sqlite_master WHERE name='users'") is not None
    with pytest.raises(RuntimeError, match='newer'):
        sqlite3.connect(tmp_path / 'future.db').execute('PRAGMA user_version=99').connection.close()
        Database(tmp_path / 'future.db')
