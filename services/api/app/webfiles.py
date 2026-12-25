"""The app's own files, sent smaller.

Behind Caddy the proxy compresses. Opened straight from this server (through Tailscale, on the home network, from the
Docker image without a proxy) nothing did, and a first visit downloaded the program at three times the size it needs.
Text files of the built app are therefore gzip-compressed here for browsers that accept it. A file is compressed once and
kept in memory until it changes on disk.

Only static files go through this. Answers of the API are never compressed: they carry private data next to text that
somebody else may have chosen, and the length of a compressed answer says something about what is in it.
"""
from __future__ import annotations

import gzip
import mimetypes
import os
from email.utils import formatdate
from pathlib import Path

from starlette.datastructures import Headers
from starlette.responses import Response
from starlette.staticfiles import NotModifiedResponse, PathLike, StaticFiles
from starlette.types import Scope

TEXT = frozenset({'.html', '.js', '.mjs', '.css', '.json', '.svg', '.webmanifest', '.txt', '.xml', '.map'})
SMALLEST = 1024  # Below this the saving is not worth the work.
LARGEST = 8 * 1024 * 1024  # Nothing of the app comes near this; a stray file of that size is sent as it is.


def accepts_gzip(header: str) -> bool:
    """Whether an Accept-Encoding header names gzip and does not rule it out with a weight of zero."""
    for part in header.lower().split(','):
        coding, _, weight = part.strip().partition(';')
        if coding.strip() == 'gzip':
            return weight.replace(' ', '') not in {'q=0', 'q=0.0', 'q=0.00', 'q=0.000'}
    return False


class CompressedFiles(StaticFiles):
    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self._packed: dict[str, tuple[tuple[int, int], bytes]] = {}

    def _pack(self, full_path: PathLike, stat_result: os.stat_result) -> bytes:
        key, mark = os.fspath(full_path), (stat_result.st_mtime_ns, stat_result.st_size)
        kept = self._packed.get(key)
        if kept is not None and kept[0] == mark:
            return kept[1]
        # mtime=0: the same file always gives the same bytes, whenever the server was started.
        body = gzip.compress(Path(key).read_bytes(), compresslevel=6, mtime=0)
        self._packed[key] = (mark, body)
        return body

    def file_response(self, full_path: PathLike, stat_result: os.stat_result, scope: Scope, status_code: int = 200) -> Response:
        if Path(os.fspath(full_path)).suffix.lower() not in TEXT or not SMALLEST <= stat_result.st_size <= LARGEST:
            return super().file_response(full_path, stat_result, scope, status_code)
        request_headers = Headers(scope=scope)
        if status_code != 200 or scope['method'] != 'GET' or 'range' in request_headers or not accepts_gzip(request_headers.get('accept-encoding', '')):
            response = super().file_response(full_path, stat_result, scope, status_code)
            # The same address has two forms; whatever keeps a copy has to know which one it holds.
            response.headers['Vary'] = 'Accept-Encoding'
            return response
        response = Response(self._pack(full_path, stat_result), media_type=mimetypes.guess_type(os.fspath(full_path))[0] or 'text/plain', headers={
            'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding',
            # Not the tag of the plain file: the two forms must never be taken for each other.
            'ETag': f'"{stat_result.st_mtime_ns:x}-{stat_result.st_size:x}-gzip"',
            'Last-Modified': formatdate(stat_result.st_mtime, usegmt=True),
        })
        if self.is_not_modified(response.headers, request_headers):
            return NotModifiedResponse(response.headers)
        return response
