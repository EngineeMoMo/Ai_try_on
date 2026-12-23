"""Vault endpoints: the signed-in user's encrypted photos, wardrobe document and wrapped key. Accounts only."""
from __future__ import annotations

import re
import json
import struct
from typing import Any

from fastapi import APIRouter, Depends, Request, Query
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from . import appsettings
from .auth import Principal, require_user
from .billing import MB
from .media import problem
from .vault import MAX_STATE_BYTES, MAX_REFERENCES_BYTES, VersionConflict

DEVICE_ID = re.compile(r'^[A-Za-z0-9_-]{1,64}$')


def expected_epoch(request: Request) -> int:
    try:
        epoch = int(request.headers.get('x-vault-epoch', '0'))
    except ValueError:
        problem(422, 'epoch_required', '云存储代次无效。')
    if not 0 <= epoch <= 1_000_000_000_000:
        problem(422, 'epoch_required', '云存储代次无效。')
    return epoch


class KeyBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    envelope: dict[str, Any]
    expected_version: int = Field(ge=0, le=1_000_000)


async def read_capped(request: Request, limit: int) -> bytes:
    """Read the request body, refusing early on a declared size and again while streaming. Runs after authentication."""
    declared = request.headers.get('content-length')
    try:
        if declared is not None and int(declared) > limit:
            problem(413, 'too_large', '内容超过大小限制。')
    except ValueError:
        problem(400, 'bad_length', 'Content-Length 无效。')
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            problem(413, 'too_large', '内容超过大小限制。')
        chunks.append(chunk)
    return b''.join(chunks)


def build_router() -> APIRouter:
    router = APIRouter(prefix='/api/vault')

    @router.get('/status')
    def status(request: Request, principal: Principal = Depends(require_user)):
        state = request.app.state
        user = state.accounts.get(principal.id)
        cfg = appsettings.get_all(state.database)
        key = state.vault.get_key(principal.id)
        meta = state.vault.get_state(principal.id)
        return {
            'entitlement': state.billing.entitlement(user, state.vault.used_bytes(principal.id), cfg),
            'has_key': key is not None, 'key_version': key['version'] if key else 0,
            'state_version': meta['version'] if meta else 0, 'state_updated_at': meta['updated_at'] if meta else None,
            'max_blob_bytes': cfg['max_blob_mb'] * MB,
            'epoch': state.vault.epoch(principal.id), 'protocol': 2,
        }

    @router.get('/key')
    def get_key(request: Request, principal: Principal = Depends(require_user)):
        request.app.state.vault.require_read(principal.id)
        key = request.app.state.vault.get_key(principal.id)
        if key is None:
            problem(404, 'key_not_found', '还没有设置云存储的密钥。')
        return key

    @router.put('/key')
    def put_key(body: KeyBody, request: Request, principal: Principal = Depends(require_user)):
        state = request.app.state
        state.vault.require_read(principal.id)
        version = state.vault.put_key(principal.id, body.envelope, body.expected_version, expected_epoch(request))
        state.audit.record('vault_key', version=version)
        return {'version': version}

    @router.get('/blobs')
    def list_blobs(request: Request, principal: Principal = Depends(require_user), after: str = Query(default='', max_length=80, pattern=r'^[A-Za-z0-9_-]*$'), limit: int | None = Query(default=None, ge=1, le=500), verify: bool = False):
        request.app.state.vault.require_read(principal.id)
        if limit is not None:
            return request.app.state.vault.list_blob_page(principal.id, after, limit, verify)
        return {'blobs': request.app.state.vault.list_blobs(principal.id)}

    @router.put('/blobs/{blob_id}', status_code=201)
    async def put_blob(blob_id: str, request: Request, principal: Principal = Depends(require_user)):
        state = request.app.state
        await run_in_threadpool(state.vault.require_read, principal.id)
        limit = (await run_in_threadpool(appsettings.get_all, state.database))['max_blob_mb'] * MB
        data = await read_capped(request, limit)
        try:
            version = request.headers.get('x-vault-expected-version')
            version = int(version) if version is not None else None
            if version is not None and version < 0:
                raise ValueError()
        except ValueError:
            problem(422, 'version_required', '云存储版本无效。')
        try:
            return await run_in_threadpool(state.vault.put_blob, principal.id, blob_id, data, limit, expected_epoch(request), version)
        except VersionConflict as conflict:
            return JSONResponse(status_code=409, content={'detail': {'code': 'version_conflict', 'current_version': conflict.current}})

    @router.get('/blobs/{blob_id}')
    def get_blob(blob_id: str, request: Request, principal: Principal = Depends(require_user)):
        state = request.app.state
        state.vault.require_read(principal.id)
        data, meta = state.vault.get_blob(principal.id, blob_id)
        return Response(data, media_type='application/octet-stream', headers={'X-Vault-Sha256': meta['sha256'], 'Cache-Control': 'no-store'})

    @router.delete('/blobs/{blob_id}', status_code=204)
    def delete_blob(blob_id: str, request: Request, principal: Principal = Depends(require_user)):
        request.app.state.vault.require_read(principal.id)
        try:
            version = request.headers.get('x-vault-expected-version')
            version = int(version) if version is not None else None
            if version is not None and version < 0:
                raise ValueError()
        except ValueError:
            problem(422, 'version_required', '云存储版本无效。')
        try:
            request.app.state.vault.delete_blob(principal.id, blob_id, version, expected_epoch(request))
        except VersionConflict as conflict:
            return JSONResponse(status_code=409, content={'detail': {'code': 'version_conflict', 'current_version': conflict.current}})

    @router.get('/state')
    def get_state(request: Request, principal: Principal = Depends(require_user)):
        request.app.state.vault.require_read(principal.id)
        row = request.app.state.vault.get_state(principal.id)
        if row is None:
            problem(404, 'state_not_found', '云端还没有衣橱数据。')
        return Response(bytes(row['ciphertext']), media_type='application/octet-stream', headers={'X-Vault-Version': str(row['version']), 'X-Vault-Epoch': str(row['epoch']), 'X-Vault-Device': row['device_id'], 'X-Vault-Updated': row['updated_at'], 'Cache-Control': 'no-store'})

    @router.put('/state')
    async def put_state(request: Request, principal: Principal = Depends(require_user)):
        state = request.app.state
        await run_in_threadpool(state.vault.require_read, principal.id)
        try:
            expected = int(request.headers.get('x-vault-expected-version', ''))
        except ValueError:
            problem(422, 'version_required', '需要 X-Vault-Expected-Version（第一次保存用 0）。')
        device = request.headers.get('x-vault-device', '')
        if expected < 0 or not DEVICE_ID.match(device):
            problem(422, 'bad_headers', '版本号或设备编号无效。')
        protocol = request.headers.get('x-vault-protocol', '1')
        if protocol not in ('1', '2'):
            problem(422, 'invalid_protocol', '云存储协议无效。')
        data = await read_capped(request, MAX_STATE_BYTES + MAX_REFERENCES_BYTES + 4 if protocol == '2' else MAX_STATE_BYTES)
        blob_ids = None
        if protocol == '2':
            if len(data) < 4:
                problem(422, 'invalid_references', '素材引用清单无效。')
            length = struct.unpack('>I', data[:4])[0]
            if length > MAX_REFERENCES_BYTES or length > len(data) - 4:
                problem(422, 'invalid_references', '素材引用清单无效。')
            try:
                blob_ids = json.loads(data[4:4 + length])
            except ValueError:
                problem(422, 'invalid_references', '素材引用清单无效。')
            if not isinstance(blob_ids, list):
                problem(422, 'invalid_references', '素材引用清单无效。')
            data = data[4 + length:]
        try:
            version = await run_in_threadpool(state.vault.put_state, principal.id, data, expected, device, blob_ids, expected_epoch(request))
        except VersionConflict as conflict:
            return JSONResponse(status_code=409, content={'detail': {'code': 'version_conflict', 'message': '云端的衣橱数据已被另一台设备更新。', 'current_version': conflict.current}}, headers={'Cache-Control': 'no-store'})
        return {'version': version}

    @router.delete('', status_code=200)
    def purge(request: Request, principal: Principal = Depends(require_user)):
        """Delete everything this account has in the vault. Always allowed."""
        epoch = expected_epoch(request) if 'x-vault-epoch' in request.headers else None
        try:
            version = request.headers.get('x-vault-expected-version')
            version = int(version) if version is not None else None
            if version is not None and version < 0:
                raise ValueError()
        except ValueError:
            problem(422, 'version_required', '云存储版本无效。')
        try:
            removed = request.app.state.vault.purge(principal.id, epoch, version)
        except VersionConflict as conflict:
            return JSONResponse(status_code=409, content={'detail': {'code': 'version_conflict', 'message': '云端已更新，请同步完整的本机副本后重试。', 'current_version': conflict.current}})
        request.app.state.audit.record('vault_purge', blobs=removed['blobs'])
        return removed

    return router
