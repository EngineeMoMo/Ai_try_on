from __future__ import annotations

import hmac
import asyncio
from pathlib import Path
import mimetypes
import sqlite3
import time
from contextlib import asynccontextmanager
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, File, Form, Header, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from . import accounts_api, admin_api, payments_api, vault_api
from .accounts import Accounts
from .auth import require_agreement, resolve
from .billing import Billing
from .config import Settings
from .database import Database
from .jobs import Jobs
from .payments import Stripe
from .media import MediaStore, problem
from .providers import Providers
from .retention import Retention
from .schemas import JobInput, JobRequest, JobLookup
from .security import AuditLog, RateLimiter, client_address
from .vault import build_vault
from .webfiles import CompressedFiles

mimetypes.add_type('application/manifest+json', '.webmanifest')
mimetypes.add_type('image/webp', '.webp')  # Not in Python's own table (3.12); without it the pictures go out as "some file".

# API replies are data, never documents: nothing may load or run from them.
API_CSP = "default-src 'none'; frame-ancestors 'none'; sandbox"
# The app may talk only to its own origin (so injected script cannot send the access token elsewhere), load only its own
# script, and never be framed. Inline styles are allowed because the UI framework sets style attributes.
APP_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"


def create_app(settings: Settings | None = None, providers: Providers | None = None, s3_transport=None, resolver=None, stripe_transport=None) -> FastAPI:
    settings = settings or Settings.from_env()
    limiter = RateLimiter()
    login_limiter = RateLimiter()  # Sign-in attempts are counted apart from API traffic, so strangers cannot block them.
    audit = AuditLog(settings.data_dir / 'audit')

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        database = Database(settings.data_dir / 'wardrobe.db')
        media = MediaStore(settings, database)
        selected_providers = providers or Providers(settings)
        app.state.settings = settings
        app.state.database = database
        app.state.media = media
        app.state.providers = selected_providers
        app.state.jobs = Jobs(settings, database, media, selected_providers)
        app.state.limiter = limiter
        app.state.audit = audit
        app.state.accounts = Accounts(database)
        app.state.billing = Billing(database)
        app.state.login_limiter = login_limiter
        app.state.stripe = Stripe(settings.stripe_secret_key, settings.stripe_webhook_secret, settings.public_url, stripe_transport)
        app.state.vault = build_vault(settings, database, s3_transport, resolver)
        app.state.stores = app.state.vault.stores
        app.state.vault_used = app.state.vault.used_bytes
        app.state.vault_total_used = app.state.vault.total_used
        app.state.retention = Retention(settings, database, media, app.state.jobs, app.state.vault)
        app.state.account_removal = app.state.retention.removal
        app.state.secrets_configured = lambda: {'s3_access_key_id': bool(settings.s3_access_key_id), 's3_secret_access_key': bool(settings.s3_secret_access_key), 's3_allow_private_endpoints': settings.s3_allow_private,
                                                     'stripe_secret_key': bool(settings.stripe_secret_key), 'stripe_webhook_secret': bool(settings.stripe_webhook_secret), 'public_url': bool(settings.public_url), 'payments_ready': app.state.stripe.ready}
        async def maintain():
            while True:
                await asyncio.sleep(60)
                try:
                    await run_in_threadpool(app.state.retention.sweep_if_due, 60)
                except Exception:
                    audit.record('maintenance_failed')

        maintenance = asyncio.create_task(maintain())
        try:
            yield
        finally:
            maintenance.cancel()
            try:
                await maintenance
            except asyncio.CancelledError:
                pass

    app = FastAPI(title='衣序 · 私有试穿服务', version='0.1.0', lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    def owner(request: Request) -> str:
        principal = resolve(request, request.headers.get('authorization'))
        if principal is None:
            if len(settings.access_token) < 24 and not request.app.state.accounts.has_admin():
                problem(503, 'authentication_not_configured', '服务端尚未设置至少24字符的访问口令。')
            problem(401, 'unauthorized', '访问口令无效。')
        return require_agreement(principal).id

    @app.middleware('http')
    async def private_headers_and_limits(request: Request, call_next):
        upload_owner = None
        # Authenticate uploads before multipart parsing or spooling to disk.
        if request.url.path == '/api/media' and request.method == 'POST':
            from fastapi import HTTPException
            try:
                upload_owner = await run_in_threadpool(owner, request)
            except sqlite3.OperationalError as error:
                return await database_busy(request, error)
            except HTTPException as error:
                return JSONResponse(status_code=error.status_code, content={'detail': error.detail}, headers={'Cache-Control': 'no-store'})
        content_length = request.headers.get('content-length')
        path = request.url.path
        # Every method that carries a body is capped before the framework reads it (a PUT/PATCH was once parsed in full, unauthenticated).
        # The vault's photo/state uploads and the payment webhook enforce their own limits while streaming, after authentication / on a fixed size.
        self_capped = path.startswith(('/api/vault/blobs/', '/api/payments/')) or path == '/api/vault/state'
        if request.method in ('POST', 'PUT', 'PATCH') and not self_capped:
            limit = settings.max_video_bytes + 1024 * 1024 if path == '/api/media' else 64 * 1024
            try:
                if content_length is None and (path == '/api/media' or request.headers.get('transfer-encoding')):
                    return JSONResponse(status_code=411, content={'detail': '这个请求需要 Content-Length（不接受分块上传），未接收内容。'})
                if content_length is not None and (int(content_length) < 0 or int(content_length) > limit):
                    return JSONResponse(status_code=413, content={'detail': '请求超过大小限制。'})
            except ValueError:
                return JSONResponse(status_code=400, content={'detail': 'Content-Length无效。'})
        reservation = None
        if upload_owner is not None:
            try:
                reservation = await run_in_threadpool(request.app.state.media.reserve_upload, upload_owner, int(content_length or 0))
            except sqlite3.OperationalError as error:
                return await database_busy(request, error)
            except HTTPException as error:
                return JSONResponse(status_code=error.status_code, content={'detail': error.detail}, headers={'Cache-Control': 'no-store'})
        try:
            response = await call_next(request)
        finally:
            if reservation is not None:
                try:
                    await run_in_threadpool(request.app.state.media.release_upload, reservation)
                except sqlite3.OperationalError:
                    await run_in_threadpool(audit.record, 'upload_reservation_cleanup_pending')
        if request.url.path.startswith('/api/'):
            response.headers['Cache-Control'] = 'no-store'
            response.headers['Content-Security-Policy'] = API_CSP
        else:
            response.headers['Content-Security-Policy'] = APP_CSP
            # The built app is public code with no secrets: let the browser reuse hashed bundles, but always revalidate the shell and service worker.
            response.headers['Cache-Control'] = 'public, max-age=31536000, immutable' if request.url.path.startswith('/assets/') else 'no-cache'
        response.headers['X-Frame-Options'] = 'DENY'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'no-referrer'
        return response

    @app.middleware('http')
    async def abuse_protection_and_audit(request: Request, call_next):
        # Registered after the header/size middleware so it runs first and also sees its early 401/413 replies.
        path, client = request.url.path, client_address(request, settings.trust_proxy)
        if not path.startswith('/api/'):
            return await call_next(request)  # The public app shell is neither rate limited nor audited.
        started = time.monotonic()
        wait, code, message = 0.0, '', ''
        # Requests with the right token are counted apart from everyone else's, so a stranger sharing the address (Docker gateway,
        # reverse proxy) can neither lock the owner out nor use up the owner's request budget.
        try:
            principal = await run_in_threadpool(resolve, request, request.headers.get('authorization'))
        except sqlite3.OperationalError as error:
            return await database_busy(request, error)
        owner_request = settings.lockout_exempts_valid_token and principal is not None
        # Signed-in people are counted one by one: behind Docker or a proxy everybody shares one network address.
        # (The one shared household token stays counted per address, as before.)
        who = principal.id if owner_request and principal.kind == 'user' else client
        sign_in_path = path.startswith(('/api/auth/', '/api/public/', '/api/payments/'))  # Own limits apply; a stranger's wrong guesses must not block them.
        kind = 'owner' if owner_request else 'anon'
        if path != '/api/health' and not owner_request and not sign_in_path:
            wait = limiter.locked_out(client, settings.auth_failure_limit, settings.auth_failure_window_seconds)
            code, message = 'too_many_auth_failures', '访问口令错误次数过多，已暂时拒绝来自此地址的请求，请稍后再试。'
        if not wait:
            in_vault = path.startswith('/api/vault')
            wait = limiter.check(who, f'{"vault" if in_vault else "all"}:{kind}', settings.vault_limit_per_minute if in_vault else settings.rate_limit_per_minute)
            code, message = 'rate_limited', '请求过于频繁，请稍后再试。'
        if not wait and path == '/api/media' and request.method == 'POST':
            wait = limiter.check(who, f'upload:{kind}', settings.upload_limit_per_minute)
            code, message = 'upload_rate_limited', '上传过于频繁，请稍后再试。'
        if wait:
            audit.record(code, ip=client, method=request.method, path=path[:200])
            return JSONResponse(status_code=429, content={'detail': {'code': code, 'message': message}}, headers={'Retry-After': str(int(wait) + 1), 'Cache-Control': 'no-store'})
        response = await call_next(request)
        if response.status_code == 401 and not sign_in_path:
            limiter.record_failure(client, settings.auth_failure_window_seconds)
            audit.record('auth_failure', ip=client, method=request.method, path=path[:200])
        elif path != '/api/health':
            audit.record('request', ip=client, method=request.method, path=path[:200], status=response.status_code, ms=int((time.monotonic() - started) * 1000))
        return response

    # Outermost, so every reply (including 401/413/429 from the middleware above) carries CORS headers the browser app can read.
    app.add_middleware(CORSMiddleware, allow_origins=list(settings.origins), allow_methods=['GET', 'POST', 'PUT', 'DELETE', 'PATCH'], allow_headers=['Authorization', 'Content-Type', 'X-Vault-Expected-Version', 'X-Vault-Device', 'X-Vault-Epoch', 'X-Vault-Protocol'], expose_headers=['Retry-After', 'X-Vault-Version', 'X-Vault-Sha256', 'X-Vault-Device', 'X-Vault-Updated', 'X-Vault-Epoch'])

    @app.exception_handler(sqlite3.OperationalError)
    async def database_busy(request: Request, error: sqlite3.OperationalError):
        # Two processes (API and worker) share one SQLite file. Under heavy contention a writer can wait past the busy
        # timeout; say "busy, retry" instead of an anonymous 500 so clients and people know the request did not apply.
        audit.record('database_busy', path=request.url.path[:200], locked='locked' in str(error).lower())
        return JSONResponse(status_code=503, content={'detail': {'code': 'database_busy', 'message': '服务正忙，这次请求没有生效，请稍后重试。'}}, headers={'Retry-After': '2', 'Cache-Control': 'no-store'})

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, error: RequestValidationError):
        # Pydantic's default response can echo user inputs; never echo tokens or payloads.
        return JSONResponse(status_code=422, content={'detail': {'code': 'invalid_request', 'message': '提交的内容不对，请重新选择后再试。'}})

    app.include_router(accounts_api.build_router())
    app.include_router(admin_api.build_router())
    app.include_router(vault_api.build_router())
    app.include_router(payments_api.build_router())

    @app.get('/api/health')
    def health():
        return {'status': 'ok', 'service': 'yixu-api', 'version': '0.1.0', 'authentication_configured': len(settings.access_token) >= 24}

    @app.get('/api/capabilities')
    def capabilities(request: Request, current_owner: str = Depends(owner)):
        return {'providers': request.app.state.providers.capabilities()}

    @app.get('/api/budget')
    def budget(request: Request, current_owner: str = Depends(owner)):
        jobs, providers = request.app.state.jobs, request.app.state.providers
        used = jobs.budget_used(current_owner)
        # The first four keys are the original FASHN-only shape; `providers` lists every paid provider in its own unit.
        paid = []
        for spec in providers.specs():
            if spec.paid:
                spent = jobs.budget_used(current_owner, provider_id=spec.id)
                paid.append({'id': spec.id, 'unit': spec.unit, 'limit': settings.budget_limit(spec.id), 'reserved_or_spent': spent, 'available': max(0, settings.budget_limit(spec.id) - spent)})
        return {'unit': 'credit', 'limit': settings.cloud_credit_limit, 'reserved_or_spent': used, 'available': max(0, settings.cloud_credit_limit - used), 'providers': paid}

    @app.get('/api/storage')
    def storage(request: Request, current_owner: str = Depends(owner)):
        return {**request.app.state.media.usage(current_owner), 'retention_days': settings.retention_days, 'unattached_media_hours': settings.unattached_media_hours}

    @app.post('/api/media', status_code=201)
    async def upload_media(request: Request, file: Annotated[UploadFile, File()], kind: Annotated[Literal['person_image', 'garment_image', 'person_video'], Form()], current_owner: str = Depends(owner)):
        limit = settings.max_video_bytes if kind == 'person_video' else settings.max_image_bytes
        data = bytearray()
        try:
            while chunk := await file.read(1024 * 1024):
                data.extend(chunk)
                if len(data) > limit:
                    problem(413, 'media_too_large', '文件太大了。')
        finally:
            await file.close()
        if kind == 'person_video':
            return await run_in_threadpool(request.app.state.media.save_video, bytes(data), current_owner)
        return await run_in_threadpool(request.app.state.media.save_image, bytes(data), kind, current_owner)

    @app.get('/api/media/{media_id}')
    def get_media(media_id: str, request: Request, current_owner: str = Depends(owner)):
        media = request.app.state.media
        row = media.get(media_id, current_owner)
        return FileResponse(media.file(row), media_type=row['mime_type'], headers={'Cache-Control': 'no-store'})

    @app.get('/api/media/{media_id}/info')
    def media_info(media_id: str, request: Request, current_owner: str = Depends(owner)):
        media = request.app.state.media
        return media.public(media.get(media_id, current_owner))

    @app.delete('/api/media/{media_id}', status_code=204)
    def delete_media(media_id: str, request: Request, current_owner: str = Depends(owner)):
        request.app.state.media.delete(media_id, current_owner)
        return Response(status_code=204)

    @app.post('/api/jobs/estimate')
    def estimate(body: JobInput, request: Request, current_owner: str = Depends(owner)):
        return request.app.state.jobs.estimate(body, current_owner)

    @app.post('/api/jobs', status_code=201)
    def submit(body: JobRequest, request: Request, current_owner: str = Depends(owner)):
        return request.app.state.jobs.submit(body, current_owner)

    @app.post('/api/jobs/lookup')
    def lookup_job(body: JobLookup, request: Request, current_owner: str = Depends(owner)):
        return request.app.state.jobs.lookup(body.idempotency_key, current_owner, body.input)

    @app.get('/api/jobs')
    def list_jobs(request: Request, current_owner: str = Depends(owner)):
        return {'jobs': request.app.state.jobs.list(current_owner)}

    @app.get('/api/jobs/{job_id}')
    def get_job(job_id: str, request: Request, current_owner: str = Depends(owner)):
        jobs = request.app.state.jobs
        return jobs.public(jobs.get(job_id, current_owner))

    @app.post('/api/jobs/{job_id}/cancel')
    def cancel_job(job_id: str, request: Request, current_owner: str = Depends(owner)):
        return request.app.state.jobs.cancel(job_id, current_owner)

    @app.post('/api/jobs/{job_id}/resume-status')
    def resume_status(job_id: str, request: Request, current_owner: str = Depends(owner)):
        return request.app.state.jobs.resume_status(job_id, current_owner)

    @app.delete('/api/jobs/{job_id}')
    def delete_job(job_id: str, request: Request, current_owner: str = Depends(owner)):
        return {'unreferenced_media_ids': request.app.state.jobs.delete(job_id, current_owner), 'note': '仅删除自建服务任务记录；第三方记录按服务商保留政策处理。'}

    # The administrator console: static files only (it holds no data; everything it shows comes from the admin API).
    app.mount('/admin', CompressedFiles(directory=Path(__file__).parent / 'adminui', html=True), name='admin')
    if settings.web_root is not None:
        # Registered last so every /api route wins; the app uses hash routing, so no history fallback is needed.
        app.mount('/', CompressedFiles(directory=settings.web_root, html=True), name='web')
    return app

