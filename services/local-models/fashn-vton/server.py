"""Private local photo try-on service for 衣序: the model interface described in docs/local-ai.md, backed by FASHN VTON v1.5.

    GET  /health   -> {"ready": bool, "modes": ["photo_tryon"], "reason": str}
    POST /photo    -> multipart: person, garment (images), category (tops | bottoms | one-pieces); returns image/png

Start it (loopback only; set YIXU_LOCAL_MODEL_URL=http://127.0.0.1:9000 for the main API):

    .venv/Scripts/python.exe server.py

Safety: binds to 127.0.0.1 unless YIXU_MODEL_HOST says otherwise, and then it refuses to start without YIXU_LOCAL_MODEL_TOKEN. Uploads are size
and pixel limited and must decode as JPEG/PNG/WebP. One upload/decode/generation at a time. Extra requests receive 429 before parsing.
Authorized uploads may use temporary multipart files;
unauthorized requests are rejected before parsing. Images are not logged or kept as persistent files.

Licence note: the human parser, which may be used for research or evaluation only, is loaded only with YIXU_FASHN_GARMENT_TYPE=model. The default
(flat-lay) neither loads nor needs it (see docs/tryon-options.md).
"""
from __future__ import annotations

import hmac
import logging
import os
import threading
import time
import warnings
from io import BytesIO

import uvicorn
from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, Response
from PIL import Image, ImageOps, UnidentifiedImageError
from starlette.concurrency import run_in_threadpool

from garment_page import fill_page

MAX_IMAGE_BYTES = 15 * 1024 * 1024
MAX_PIXELS = 36_000_000
CATEGORIES = ('tops', 'bottoms', 'one-pieces')
log = logging.getLogger('yixu.fashn')


def env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        raise SystemExit(f'{name} must be a whole number.') from None


STEPS = env_int('YIXU_FASHN_STEPS', 30)
SEED = env_int('YIXU_FASHN_SEED', 42)
GUIDANCE = float(os.environ.get('YIXU_FASHN_GUIDANCE', '1.5'))
# Wardrobe photos are mostly flat-lay or hanger shots; "model" is for garments worn by a person.
GARMENT_TYPE = os.environ.get('YIXU_FASHN_GARMENT_TYPE', 'flat-lay')
if GARMENT_TYPE not in ('flat-lay', 'model'):
    raise SystemExit('YIXU_FASHN_GARMENT_TYPE must be flat-lay or model.')
TOKEN = os.environ.get('YIXU_LOCAL_MODEL_TOKEN', '')


class Engine:
    """Loads the model in the background so /health can answer while it warms up; generations are serialised."""

    def __init__(self) -> None:
        self.pipeline = None
        self.error = ''
        self.lock = threading.Lock()
        self.loaded_in = 0.0

    def start(self) -> None:
        threading.Thread(target=self._load, name='model-loader', daemon=True).start()

    def _load(self) -> None:
        try:
            from fashn_loader import load_pipeline
            self.pipeline, self.loaded_in = load_pipeline(garment_type=GARMENT_TYPE)
            log.info('model ready after %.1fs on %s (%s garment photos)', self.loaded_in, self.pipeline.device, GARMENT_TYPE)
        except Exception as error:  # reported through /health, never with paths of private data
            self.error = f'{type(error).__name__}: {str(error)[:200]}'
            log.error('model failed to load: %s', self.error)

    @property
    def ready(self) -> bool:
        return self.pipeline is not None

    def reason(self) -> str:
        if self.ready:
            return ''
        return self.error or '模型正在加载。'

    def generate(self, person: Image.Image, garment: Image.Image, category: str) -> bytes:
        import torch
        with self.lock:
            started = time.perf_counter()
            result = self.pipeline(person, garment, category=category, garment_photo_type=GARMENT_TYPE, num_timesteps=STEPS, guidance_scale=GUIDANCE, seed=SEED)
            output = BytesIO()
            result.images[0].save(output, format='PNG')
            if torch.cuda.is_available():
                peak = torch.cuda.max_memory_allocated() / 1024 ** 3
                torch.cuda.empty_cache()
            else:
                peak = 0.0
            log.info('generated %s in %.1fs (peak VRAM %.2f GB)', category, time.perf_counter() - started, peak)
            return output.getvalue()


def decode(upload_bytes: bytes, what: str) -> Image.Image:
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(BytesIO(upload_bytes)) as image:
                if image.format not in ('JPEG', 'PNG', 'WEBP'):
                    raise HTTPException(415, f'{what}不是 JPEG、PNG 或 WebP 图片。')
                if image.width * image.height > MAX_PIXELS or min(image.size) < 32:
                    raise HTTPException(413, f'{what}的尺寸必须至少 32 像素且不超过 3600 万像素。')
                image.load()
                return ImageOps.exif_transpose(image).convert('RGB')
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise HTTPException(415, f'{what}损坏或无法解码。') from None


async def read_limited(upload: UploadFile) -> bytes:
    data = bytearray()
    try:
        while chunk := await upload.read(1024 * 1024):
            data.extend(chunk)
            if len(data) > MAX_IMAGE_BYTES:
                raise HTTPException(413, '图片超过 15MB。')
    finally:
        await upload.close()
    return bytes(data)


def create_app(engine: Engine | None = None, start_loading: bool = True) -> FastAPI:
    engine = engine or Engine()
    app = FastAPI(title='yixu local photo try-on (FASHN VTON v1.5)', docs_url=None, redoc_url=None, openapi_url=None)
    app.state.engine = engine
    admission = threading.BoundedSemaphore(1)

    def authorise(authorization: str | None) -> None:
        if not TOKEN:
            return
        prefix, _, value = (authorization or '').partition(' ')
        if prefix.lower() != 'bearer' or not hmac.compare_digest(value.encode(), TOKEN.encode()):
            raise HTTPException(401, 'unauthorized')

    @app.middleware('http')
    async def limits(request: Request, call_next):
        try:
            authorise(request.headers.get('authorization'))
        except HTTPException:
            return JSONResponse(status_code=401, content={'detail': 'unauthorized'}, headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        length = request.headers.get('content-length')
        if request.method == 'POST' and (length is None or not length.isdigit() or int(length) > 2 * MAX_IMAGE_BYTES + 1024 * 1024):
            return JSONResponse(status_code=413 if length else 411, content={'detail': '请求缺少长度或超过大小限制。'})
        photo_request = request.method == 'POST' and request.url.path.rstrip('/') == '/photo'
        if photo_request and not admission.acquire(blocking=False):
            return JSONResponse(status_code=429, content={'detail': '模型正在处理另一项任务，这次未开始生成，请稍后重试。'}, headers={'Retry-After': '3', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        try:
            response = await call_next(request)
        finally:
            if photo_request:
                admission.release()
        response.headers['Cache-Control'] = 'no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        return response

    @app.get('/health')
    def health(authorization: str | None = Header(default=None)):
        authorise(authorization)
        return {'ready': engine.ready, 'modes': ['photo_tryon'] if engine.ready else [], 'reason': engine.reason()}

    @app.post('/photo')
    async def photo(person: UploadFile = File(), garment: UploadFile = File(), category: str = Form(), authorization: str | None = Header(default=None)):
        authorise(authorization)
        if category not in CATEGORIES:
            raise HTTPException(422, '类别必须是 tops、bottoms 或 one-pieces。')
        if not engine.ready:
            raise HTTPException(503, engine.reason())
        person_bytes, garment_bytes = await read_limited(person), await read_limited(garment)

        def generate():
            with decode(person_bytes, '人物图片') as person_image:
                with decode(garment_bytes, '衣物图片') as garment_image:
                    # In "model" mode the pipeline cuts the garment out of the photo by itself.
                    return engine.generate(person_image, fill_page(garment_image) if GARMENT_TYPE == 'flat-lay' else garment_image, category)

        try:
            png = await run_in_threadpool(generate)
        except HTTPException:
            raise
        except Exception as error:  # the cause stays in this process's log; the caller gets a plain message
            log.exception('generation failed: %s', type(error).__name__)
            raise HTTPException(500, '生成失败，请查看模型服务的日志。') from None
        return Response(content=png, media_type='image/png')

    if start_loading:
        engine.start()
    return app


def main() -> None:
    host = os.environ.get('YIXU_MODEL_HOST', '127.0.0.1')
    port = env_int('YIXU_MODEL_PORT', 9000)
    if host not in ('127.0.0.1', 'localhost', '::1') and len(TOKEN) < 24:
        raise SystemExit('Binding to a non-loopback address needs YIXU_LOCAL_MODEL_TOKEN (24+ characters).')
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(name)s %(message)s')
    uvicorn.run(create_app(), host=host, port=port, proxy_headers=False, server_header=False, access_log=False)


if __name__ == '__main__':
    main()
