"""One clock for everything that expires (sessions, plans, codes), so tests can move time without sleeping."""
from __future__ import annotations

from datetime import datetime, timezone


def now_dt() -> datetime:
    return datetime.now(timezone.utc)


def iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat(timespec='seconds')


def now_iso() -> str:
    return iso(now_dt())


def parse(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value else None
