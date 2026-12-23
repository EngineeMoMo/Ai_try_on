"""Where encrypted vault objects physically live. The server only ever stores ciphertext it cannot read.

A backend maps an opaque key to bytes. Keys are made by the server (`u/<user id>/<blob id>/<unique reservation>`) and are never used as file
paths directly: the local backend names files by the SHA-256 of the key.
"""
from __future__ import annotations

import hashlib
import os
import re
import secrets
from pathlib import Path
from typing import Protocol


_DIGEST = re.compile(r'[0-9a-f]{64}')


class BlobMissing(Exception):
    pass


class BlobStore(Protocol):
    name: str

    def put(self, key: str, data: bytes) -> None: ...
    def get(self, key: str) -> bytes: ...
    def delete(self, key: str) -> None: ...
    def exists(self, key: str) -> bool: ...
    def ident(self, key: str) -> str: ...
    def list_objects(self) -> list[dict]: ...
    def delete_ident(self, ident: str) -> None: ...


def object_key(user_id: str, blob_id: str) -> str:
    return f'u/{user_id}/{blob_id}'


class LocalBlobStore:
    name = 'local'

    def __init__(self, root: Path):
        self.root = root
        root.mkdir(parents=True, exist_ok=True)

    def _path(self, key: str) -> Path:
        digest = hashlib.sha256(key.encode()).hexdigest()
        return self.root / digest[:2] / digest

    def put(self, key: str, data: bytes) -> None:
        path = self._path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f'{path.name}.{secrets.token_hex(4)}.tmp')
        try:
            with temporary.open('wb') as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)  # A reader sees the old object or the whole new one, never half a write.
        finally:
            temporary.unlink(missing_ok=True)

    def get(self, key: str) -> bytes:
        try:
            return self._path(key).read_bytes()
        except FileNotFoundError as error:
            raise BlobMissing(key) from error

    def delete(self, key: str) -> None:
        self._path(key).unlink(missing_ok=True)

    def exists(self, key: str) -> bool:
        return self._path(key).is_file()

    # -- inventory (for the consistency check) -----------------------------------------------------------------------
    @staticmethod
    def ident(key: str) -> str:
        """What this backend calls the object for `key`: the file name."""
        return hashlib.sha256(key.encode()).hexdigest()

    def list_objects(self) -> list[dict]:
        """Every file under the vault folder: {'ident', 'size', 'modified' (epoch seconds), 'temp'}. Half-written temporaries are flagged."""
        found: list[dict] = []
        for path in self.root.glob('*/*'):
            if not path.is_file():
                continue
            stat = path.stat()
            name = path.name
            found.append({'ident': name, 'size': stat.st_size, 'modified': stat.st_mtime, 'temp': name.endswith('.tmp') or not _DIGEST.fullmatch(name)})
        return found

    def delete_ident(self, ident: str) -> None:
        if not re.fullmatch(r'[0-9a-f]{64}(\.[0-9a-f]{8}\.tmp)?', ident):
            return  # Only names this backend itself creates may be removed.
        (self.root / ident[:2] / ident).unlink(missing_ok=True)
