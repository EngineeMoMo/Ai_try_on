"""Run the API with safe server settings. Used by `tools/run-api.py` and by the Docker image.

Why this exists instead of a bare `uvicorn app.main:app`:
  * proxy_headers is OFF. uvicorn would otherwise rewrite the client address from a client-supplied
    X-Forwarded-For whenever the TCP peer is loopback, which lets anyone rotate that header to dodge the
    rate limit and the wrong-token lockout. The app's own `client_address()` is the single place that decides
    when a forwarded address may be believed (YIXU_TRUST_PROXY, and only from a private/loopback peer).
  * the Server header is hidden and access logging is off (the audit log is the access record).
  * the bind address defaults to loopback; containers opt in with YIXU_HOST=0.0.0.0 and must publish the port
    to the host's loopback only.
"""
from __future__ import annotations

import os

import uvicorn

from .config import Settings
from .main import create_app


def server_options(host: str | None = None, port: int | None = None) -> dict:
    return {
        'host': host or os.environ.get('YIXU_HOST', '127.0.0.1'),
        'port': port or int(os.environ.get('YIXU_PORT', '8000')),
        'proxy_headers': False,
        'server_header': False,
        'access_log': False,
    }


def main() -> None:
    settings = Settings.from_env()
    if len(settings.access_token) < 24:
        raise SystemExit('Set YIXU_ACCESS_TOKEN or YIXU_ACCESS_TOKEN_FILE (24+ characters) before starting.')
    uvicorn.run(create_app(settings), **server_options())


if __name__ == '__main__':
    main()
