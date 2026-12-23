import pytest

from app import accounts


@pytest.fixture(autouse=True)
def cheap_password_hashing(monkeypatch):
    # Production uses scrypt N=2**15 (~100 ms). Tests create many users; the cost is stored per hash, so this is safe.
    monkeypatch.setattr(accounts, 'SCRYPT_N', 2 ** 10)


from dataclasses import replace  # noqa: E402
from datetime import timedelta  # noqa: E402

from fastapi.testclient import TestClient  # noqa: E402

from app import clock  # noqa: E402
from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from helpers import HOUSEHOLD, World  # noqa: E402


@pytest.fixture
def world(tmp_path):
    app = create_app(replace(Settings(data_dir=tmp_path, access_token=HOUSEHOLD)))
    with TestClient(app) as client:
        yield World(client, app)


@pytest.fixture
def warp(monkeypatch):
    """Move the shared clock forward: warp(days=40)."""
    real = clock.now_dt
    offset = {'delta': timedelta()}
    monkeypatch.setattr(clock, 'now_dt', lambda: real() + offset['delta'])

    def move(**kwargs):
        offset['delta'] += timedelta(**kwargs)
    return move
