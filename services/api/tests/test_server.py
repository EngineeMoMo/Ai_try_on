"""Run the real uvicorn server: a test client skips the proxy-header handling that caused the bypass."""
from __future__ import annotations

import socket
import threading
import time
from dataclasses import replace

import httpx
import pytest
import uvicorn

from app.config import Settings
from app.main import create_app
from app.server import server_options

TOKEN = 'test-only-token-not-for-deployment-12345'
HEADERS = {'Authorization': 'Bearer ' + TOKEN}


@pytest.fixture
def live(tmp_path):
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        port = probe.getsockname()[1]
    settings = replace(Settings(data_dir=tmp_path, access_token=TOKEN), rate_limit_per_minute=3, auth_failure_limit=3)
    server = uvicorn.Server(uvicorn.Config(create_app(settings), log_level='error', **server_options('127.0.0.1', port)))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.05)
    yield f'http://127.0.0.1:{port}'
    server.should_exit = True
    thread.join(timeout=10)


def test_server_options_never_trust_proxy_headers():
    options = server_options()
    assert options['proxy_headers'] is False and options['server_header'] is False and options['access_log'] is False
    assert options['host'] == '127.0.0.1'


def test_rotating_forwarded_for_cannot_dodge_the_rate_limit(live):
    codes = [httpx.get(live + '/api/jobs', headers={**HEADERS, 'X-Forwarded-For': f'203.0.113.{i}'}).status_code for i in range(5)]
    assert codes == [200, 200, 200, 429, 429]


def test_rotating_forwarded_for_cannot_dodge_the_wrong_token_lockout(live):
    for i in range(3):
        assert httpx.get(live + '/api/jobs', headers={'Authorization': 'Bearer wrong', 'X-Forwarded-For': f'198.51.100.{i}'}).status_code == 401
    # Rotating the header does not reset the count, and the owner (right token) is still let through.
    assert httpx.get(live + '/api/jobs', headers={'Authorization': 'Bearer wrong', 'X-Forwarded-For': '198.51.100.99'}).status_code == 429
    assert httpx.get(live + '/api/jobs', headers={**HEADERS, 'X-Forwarded-For': '198.51.100.99'}).status_code == 200


def test_server_banner_is_hidden(live):
    assert 'server' not in httpx.get(live + '/api/health').headers
