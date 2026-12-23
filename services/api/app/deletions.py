from __future__ import annotations

import sqlite3
import uuid
from datetime import timedelta
from pathlib import Path

from . import clock
from .database import Database


class DeletionQueue:
    def __init__(self, database: Database, media_directory: Path, stores=None):
        self.database, self.media_directory, self.stores = database, media_directory, stores

    @staticmethod
    def enqueue(connection: sqlite3.Connection, owner: str, backend: str, key: str, retry_at: str | None = None, reserved_bytes: int = 0) -> str:
        identifier, stamp = uuid.uuid4().hex, clock.now_iso()
        connection.execute('''INSERT OR IGNORE INTO object_deletions(id,owner,backend,object_key,created_at,retry_at)
                              VALUES (?,?,?,?,?,?)''', (identifier, owner, backend, key, stamp, retry_at or stamp))
        connection.execute('UPDATE object_deletions SET reserved_bytes=MAX(reserved_bytes,?) WHERE backend=? AND object_key=?', (reserved_bytes, backend, key))
        return connection.execute('SELECT id FROM object_deletions WHERE backend=? AND object_key=?', (backend, key)).fetchone()['id']

    def pending(self, owner: str) -> int:
        return self.database.one('SELECT COUNT(*) AS count FROM object_deletions WHERE owner=?', (owner,))['count']

    def process(self, limit: int = 100, identifier: str | None = None) -> dict:
        where, parameters = 'retry_at<=?', [clock.now_iso()]
        if identifier:
            where += ' AND id=?'; parameters.append(identifier)
        if self.stores is None:
            where += " AND backend='media'"
        rows = self.database.all(f'SELECT * FROM object_deletions WHERE {where} ORDER BY created_at LIMIT ?', (*parameters, limit))
        result = {'deleted': 0, 'failed': 0}
        for candidate in rows:
            storage_error = None
            store = None
            with self.database.transaction() as connection:
                row = connection.execute('SELECT * FROM object_deletions WHERE id=? AND retry_at<=?', (candidate['id'], clock.now_iso())).fetchone()
                if row is None:
                    continue
                connection.execute('UPDATE object_deletions SET retry_at=? WHERE id=?', (clock.iso(clock.now_dt() + timedelta(minutes=5)), row['id']))
                if row['backend'] != 'media':
                    try:
                        store = self.stores[row['backend']]
                    except Exception as error:
                        storage_error = error
            try:
                if storage_error is not None:
                    raise storage_error
                if row['backend'] == 'media':
                    path = (self.media_directory / row['object_key']).resolve()
                    if path.parent != self.media_directory.resolve():
                        raise ValueError('Invalid media deletion target.')
                    path.unlink(missing_ok=True)
                else:
                    store.delete(row['object_key'])
            except Exception:
                retry = clock.iso(clock.now_dt() + timedelta(seconds=min(3600, 2 ** min(row['attempts'] + 1, 12))))
                with self.database.transaction() as connection:
                    connection.execute('UPDATE object_deletions SET attempts=attempts+1,retry_at=? WHERE id=?', (retry, row['id']))
                result['failed'] += 1
            else:
                with self.database.transaction() as connection:
                    connection.execute('DELETE FROM object_deletions WHERE id=?', (row['id'],))
                result['deleted'] += 1
        return result
