"""The payment service's webhook. Nothing else here: starting a payment is /api/me/checkout in accounts_api."""
from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from .payments import fulfil, parse_event, verify_signature
from .security import client_address

MAX_WEBHOOK_BYTES = 64 * 1024


def build_router() -> APIRouter:
    router = APIRouter()

    @router.post('/api/payments/stripe/webhook')
    async def stripe_webhook(request: Request):
        state = request.app.state
        client = client_address(request, state.settings.trust_proxy)
        if state.login_limiter.check(client, 'webhook', 300, 60.0):
            return JSONResponse(status_code=429, content={'detail': 'rate_limited'}, headers={'Retry-After': '30'})
        if not state.stripe.ready:
            return JSONResponse(status_code=404, content={'detail': 'not_found'})
        # Read at most the limit: a body sent in chunks has no Content-Length for the general size check to look at.
        chunks, size = [], 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_WEBHOOK_BYTES:
                return JSONResponse(status_code=413, content={'detail': 'too_large'})
            chunks.append(chunk)
        payload = b''.join(chunks)
        # Not 401: a forged call must not count as a wrong access token against this address.
        if not verify_signature(payload, request.headers.get('stripe-signature', ''), state.stripe.webhook_secret):
            state.audit.record('webhook_bad_signature', ip=client)
            return JSONResponse(status_code=400, content={'detail': 'invalid_signature'})
        event = parse_event(payload)
        if event is None:
            return JSONResponse(status_code=400, content={'detail': 'invalid_payload'})
        outcome = fulfil(state.database, event)
        state.audit.record('payment_event', type=str(event.get('type'))[:60], **{k: str(v)[:60] for k, v in outcome.items()})
        return {'received': True}

    return router
