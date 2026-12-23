from __future__ import annotations

from fastapi.testclient import TestClient
from app import agreement

HOUSEHOLD = 'test-only-token-not-for-deployment-12345'
HEAD = {'Authorization': 'Bearer ' + HOUSEHOLD}
PASSWORD = 'correct horse battery'


def bearer(token: str) -> dict:
    return {'Authorization': f'Bearer {token}'}


def agreed_session(state, user) -> str:
    token, _ = state.accounts.create_session(user)
    state.accounts.accept_agreement(user['id'], token, agreement.VERSION)
    return token


class World:
    def __init__(self, client: TestClient, app):
        self.client, self.app, self.state = client, app, app.state

    def login(self, username: str, password: str = PASSWORD):
        return self.client.post('/api/auth/login', json={'username': username, 'password': password})

    def token(self, username: str, password: str = PASSWORD) -> dict:
        response = self.login(username, password)
        assert response.status_code == 200, response.text
        data = response.json()
        self.state.accounts.accept_agreement(data['user']['id'], data['token'], agreement.VERSION)
        return bearer(data['token'])

    def add(self, username: str, role: str = 'user') -> dict:
        return self.state.accounts.create_user(username, PASSWORD, role)

    def admin(self, name: str = 'boss') -> dict:
        self.add(name, 'admin')
        return self.token(name)

    def plan(self, admin: dict, name='Basic', quota_mb=100, days=30, **extra) -> dict:
        response = self.client.post('/api/admin/plans', json={'name': name, 'quota_mb': quota_mb, 'duration_days': days, **extra}, headers=admin)
        assert response.status_code == 201, response.text
        return response.json()['plan']
