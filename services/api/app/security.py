"""Abuse protection and an append-only access log. Neither ever records tokens, bodies or file names."""
from __future__ import annotations

import ipaddress
import json
import threading
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

MAX_TRACKED_CLIENTS = 10_000


class RateLimiter:
    """Sliding-window counters per client key, held in memory (a restart resets them)."""

    def __init__(self, clock: Callable[[], float] = time.monotonic):
        self.clock = clock
        self._hits: dict[tuple[str, str], deque[float]] = {}
        self._failures: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    @staticmethod
    def _prune(queue: deque[float], window: float, now: float) -> None:
        while queue and now - queue[0] >= window:
            queue.popleft()

    @staticmethod
    def _evict(table: dict, now: float, window: float, keep_heavy: bool = False) -> None:
        if len(table) < MAX_TRACKED_CLIENTS:
            return
        for key in [k for k, q in table.items() if not q or now - q[-1] >= window]:
            del table[key]
        if len(table) >= MAX_TRACKED_CLIENTS:  # Still full of live entries: drop the oldest instead of growing.
            # Flooding with throw-away keys must not push out a lockout that is really counting: drop the entry with the fewest hits first.
            del table[min(table, key=lambda k: len(table[k])) if keep_heavy else next(iter(table))]

    def check(self, client: str, bucket: str, limit: int, window: float = 60.0) -> float:
        """Count one request; return 0 if allowed, otherwise seconds until a slot frees."""
        if limit <= 0:
            return 0.0
        now = self.clock()
        with self._lock:
            key = (client, bucket)
            self._evict(self._hits, now, window)
            queue = self._hits.setdefault(key, deque())
            self._prune(queue, window, now)
            if len(queue) >= limit:
                return max(1.0, window - (now - queue[0]))
            queue.append(now)
            return 0.0

    def locked_out(self, client: str, limit: int, window: float) -> float:
        """Seconds a client stays blocked after too many failed authentications; 0 if not blocked."""
        if limit <= 0:
            return 0.0
        now = self.clock()
        with self._lock:
            queue = self._failures.get(client)
            if not queue:
                return 0.0
            self._prune(queue, window, now)
            if len(queue) >= limit:
                return max(1.0, window - (now - queue[0]))
            return 0.0

    def clear(self, client: str) -> None:
        with self._lock:
            self._failures.pop(client, None)

    def record_failure(self, client: str, window: float) -> None:
        now = self.clock()
        with self._lock:
            self._evict(self._failures, now, window, keep_heavy=True)
            queue = self._failures.setdefault(client, deque())
            self._prune(queue, window, now)
            queue.append(now)


def read_audit(directory: Path, tail: int = 50) -> list[str]:
    """The newest `tail` events from every process's live audit file, oldest first (rotated copies are not read)."""
    rows: list[tuple[str, str]] = []
    for path in sorted(directory.glob('audit*.jsonl')):
        try:
            for line in path.read_text(encoding='utf-8').splitlines():
                if line.strip():
                    rows.append((line[7:32] if line.startswith('{"ts":"') else '', line))
        except OSError:
            continue
    rows.sort(key=lambda row: row[0])
    return [line for _, line in rows[-max(1, tail):]]


class AuditLog:
    """JSON-lines access log with size-based rotation. Logging failures never break a request."""

    def __init__(self, directory: Path, max_bytes: int = 5 * 1024 * 1024, keep: int = 4, name: str = 'audit'):
        # One file per process (api: audit, worker: audit-worker, maintenance command: audit-tools): two processes rotating the same
        # file could lose a line, and a lock inside one process cannot protect against the other.
        self.path = directory / f'{name}.jsonl'
        self.max_bytes, self.keep = max_bytes, keep
        self._lock = threading.Lock()
        try:
            directory.mkdir(parents=True, exist_ok=True)
        except OSError:
            pass

    def _rotate(self) -> None:
        # `keep` counts every file, the live one included: audit.jsonl plus keep-1 rotated copies.
        oldest = self.path.with_name(f'{self.path.name}.{self.keep - 1}')
        if oldest.exists():
            oldest.unlink()
        for index in range(self.keep - 2, 0, -1):
            older = self.path.with_name(f'{self.path.name}.{index}')
            if older.exists():
                older.replace(self.path.with_name(f'{self.path.name}.{index + 1}'))
        self.path.replace(self.path.with_name(f'{self.path.name}.1'))

    def record(self, event: str, **fields: object) -> None:
        entry = {'ts': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'event': event, **fields}
        try:
            line = json.dumps(entry, ensure_ascii=False, separators=(',', ':')) + '\n'
            with self._lock:
                if self.path.exists() and self.path.stat().st_size + len(line.encode()) > self.max_bytes:
                    self._rotate()
                with self.path.open('a', encoding='utf-8') as handle:
                    handle.write(line)
        except OSError:
            pass


def _is_private_peer(host: str) -> bool:
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_private


def client_address(request, trust_proxy: bool) -> str:
    peer = request.client.host if request.client else 'unknown'
    if trust_proxy and _is_private_peer(peer):
        forwarded = request.headers.get('x-forwarded-for', '')
        # Only a proxy on this host or private network may vouch for a client address, and it appends the address
        # it actually saw; anything to its left is client-controlled. A public peer's header is never believed.
        last = forwarded.rsplit(',', 1)[-1].strip()
        try:
            return str(ipaddress.ip_address(last))
        except ValueError:
            pass
    return peer
