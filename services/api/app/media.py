from __future__ import annotations

import json
import uuid
import warnings
import struct
import shutil
import os
import time
from collections.abc import Callable
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path

from fastapi import HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError

from .config import Settings
from . import clock
from datetime import timedelta
from .database import Database
from .deletions import DeletionQueue
from .disk import require_disk_capacity
from .ownership import require_active_owner


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def problem(status: int, code: str, message: str):
    raise HTTPException(status_code=status, detail={'code': code, 'message': message})


class MediaStore:
    def __init__(self, settings: Settings, database: Database):
        self.settings = settings
        self.database = database
        self.directory = settings.data_dir / 'media'
        self.directory.mkdir(parents=True, exist_ok=True)
        self.deletions = DeletionQueue(database, self.directory)

    def get(self, media_id: str, owner: str):
        row = self.database.one('SELECT * FROM media WHERE id=? AND owner=?', (media_id, owner))
        if row is None:
            problem(404, 'media_not_found', '素材不存在或不属于当前衣橱。')
        return row

    def file(self, row) -> Path:
        path = (self.directory / row['path']).resolve()
        if path.parent != self.directory.resolve() or not path.is_file():
            problem(404, 'media_missing', '素材文件不存在，请重新上传。')
        return path

    def public(self, row) -> dict:
        return {key: row[key] for key in ('id', 'mime_type', 'width', 'height', 'duration_seconds', 'size_bytes')}

    def require_capacity(self, connection, owner: str, size: int) -> None:
        reserved = connection.execute('SELECT COALESCE(SUM(size_bytes),0) AS total FROM media_reservations WHERE owner=?', (owner,)).fetchone()['total']
        used = connection.execute('SELECT COALESCE(SUM(size_bytes),0) AS total FROM media WHERE owner=?', (owner,)).fetchone()['total']
        if self.settings.media_quota_bytes and used + reserved + size > self.settings.media_quota_bytes:
            problem(507, 'storage_quota_exceeded', '素材和待生成结果的存储额度已满，请先清理或取消排队任务。')
        total_reserved = connection.execute('SELECT COALESCE(SUM(size_bytes),0) AS total FROM media_reservations').fetchone()['total']
        total_used = connection.execute('SELECT COALESCE(SUM(size_bytes),0) AS total FROM media').fetchone()['total']
        if self.settings.media_total_quota_bytes and total_used + total_reserved + size > self.settings.media_total_quota_bytes:
            problem(507, 'storage_quota_exceeded', '服务器的素材和待生成结果总空间已满，请稍后重试。')
        require_disk_capacity(connection, self.directory, self.settings.media_disk_reserve_bytes, size)

    def reserve_result(self, connection, job_id: str, owner: str) -> None:
        if connection.execute('SELECT 1 FROM media_reservations WHERE job_id=? AND owner=?', (job_id, owner)).fetchone():
            return
        size = self.settings.max_image_bytes * 3
        self.require_capacity(connection, owner, size)
        connection.execute('INSERT INTO media_reservations VALUES (?,?,?)', (job_id, owner, size))

    def reserve_upload(self, owner: str, size: int) -> str:
        with self.database.transaction() as connection:
            require_active_owner(connection, owner)
            require_disk_capacity(connection, self.directory, self.settings.media_disk_reserve_bytes, size)
            return self.deletions.enqueue(connection, owner, 'media', uuid.uuid4().hex + '.upload', clock.iso(clock.now_dt() + timedelta(hours=1)), size)

    def release_upload(self, reservation: str) -> None:
        with self.database.transaction() as connection:
            connection.execute('DELETE FROM object_deletions WHERE id=?', (reservation,))

    def save_image(self, data: bytes, kind: str, owner: str, job_id: str | None = None, lease_owner: str | None = None, complete: Callable | None = None) -> dict:
        if len(data) > self.settings.max_image_bytes:
            problem(413, 'image_too_large', '图片不能超过15MB。')
        if data.startswith(b'\x89PNG\r\n\x1a\n') and len(data) >= 24 and data[12:16] == b'IHDR':
            width, height = struct.unpack('>II', data[16:24])
            if width * height > self.settings.max_pixels or min(width, height) < 32:
                problem(413, 'image_dimensions', '图片尺寸必须至少32像素且不超过3600万像素。')
        try:
            with warnings.catch_warnings():
                warnings.simplefilter('error', Image.DecompressionBombWarning)
                with Image.open(BytesIO(data), formats=['JPEG', 'PNG', 'WEBP']) as image:
                    if image.format not in ('JPEG', 'PNG', 'WEBP'):
                        problem(415, 'image_format', '只支持JPEG、PNG或WebP图片。')
                    if getattr(image, 'n_frames', 1) != 1:
                        problem(415, 'animated_image', '不支持多帧图片，请使用单张照片。')
                    if image.width * image.height > self.settings.max_pixels or min(image.size) < 32:
                        problem(413, 'image_dimensions', '图片尺寸必须至少32像素且不超过3600万像素。')
                    image.load()
                    upright = ImageOps.exif_transpose(image)
                    trimmed = False
                    if upright.mode in ('RGBA', 'LA', 'PA') or 'transparency' in upright.info:
                        # A cut-out picture lies on white, like a product photo, and not on whatever colour hides under its transparent parts.
                        layer = upright.convert('RGBA')
                        clean = Image.new('RGB', layer.size, 'white')
                        clean.paste(layer, mask=layer.getchannel('A'))
                        trimmed = kind == 'garment_image' and layer.getchannel('A').getextrema()[0] == 0
                    else:
                        clean = upright.convert('RGB')
                    clean.info.clear()
                    clean.thumbnail((3600, 3600) if trimmed else (4096, 4096))
                    if trimmed:
                        # Cut-outs end right at the garment, and a model may take whatever comes next for a part of it, so they get some white all round.
                        clean = ImageOps.expand(clean, round(max(clean.size) * .06), 'white')
                    result = BytesIO()
                    clean.save(result, format='PNG')
                    width, height = clean.size
        except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
            problem(415, 'image_invalid', '图片损坏或不是可解码的图片。')
        output = result.getvalue()
        if len(output) > self.settings.max_image_bytes * 3:
            problem(413, 'decoded_image_too_large', '图片处理后体积过大，请降低分辨率。')
        return self._save(output, kind, owner, 'image/png', '.png', width, height, None, job_id, lease_owner, complete)

    def save_video(self, data: bytes, owner: str) -> dict:
        import shutil
        import subprocess

        probe = shutil.which('ffprobe')
        if not probe:
            problem(503, 'video_decoder_unavailable', '服务器尚未配置ffprobe，不能安全校验视频；视频上传暂不可用。')
        if len(data) > self.settings.max_video_bytes:
            problem(413, 'video_too_large', '视频不能超过50MB。')
        if len(data) < 12 or data[4:8] != b'ftyp':
            problem(415, 'video_format', '请选择MP4视频。')
        filename = uuid.uuid4().hex + '.probe.mp4'
        path = self.directory / filename
        with self.database.transaction() as connection:
            require_active_owner(connection, owner)
            require_disk_capacity(connection, self.directory, self.settings.media_disk_reserve_bytes, len(data))
            deletion = self.deletions.enqueue(connection, owner, 'media', filename, clock.iso(clock.now_dt() + timedelta(hours=1)), len(data))
        try:
            path.write_bytes(data)
            try:
                result = subprocess.run([probe, '-v', 'error', '-show_format', '-show_streams', '-of', 'json', str(path)], capture_output=True, check=True, timeout=15, shell=False)
                meta = json.loads(result.stdout)
                streams = [s for s in meta.get('streams', []) if s.get('codec_type') == 'video']
                if len(streams) != 1:
                    problem(415, 'video_streams', '视频必须包含一个画面流。')
                stream = streams[0]
                duration = float(meta['format']['duration'])
                width, height = int(stream['width']), int(stream['height'])
                if not 0 < duration <= 10 or width * height > 3840 * 2160 or stream.get('codec_name') not in ('h264', 'hevc'):
                    problem(422, 'video_limits', '使用10秒以内、最高4K的H.264或HEVC MP4视频。')
            except (subprocess.SubprocessError, KeyError, ValueError, TypeError, json.JSONDecodeError):
                problem(415, 'video_invalid', '无法安全解码视频，请使用普通MP4文件。')
        finally:
            with self.database.transaction() as connection:
                connection.execute('UPDATE object_deletions SET retry_at=? WHERE id=?', (clock.now_iso(), deletion))
            self.deletions.process(identifier=deletion)
        return self._save(data, 'person_video', owner, 'video/mp4', '.mp4', width, height, duration)

    def _save(self, data: bytes, kind: str, owner: str, mime: str, extension: str, width: int | None, height: int | None, duration: float | None, job_id: str | None = None, lease_owner: str | None = None, complete: Callable | None = None) -> dict:
        media_id = uuid.uuid4().hex
        filename = media_id + extension
        path = self.directory / filename
        try:
            with self.database.transaction() as connection:
                if job_id is None:
                    require_active_owner(connection, owner)
                    self.require_capacity(connection, owner, len(data))
                else:
                    user = connection.execute('SELECT status,deleted_at FROM users WHERE id=?', (owner,)).fetchone()
                    deleting = connection.execute('SELECT 1 FROM account_deletions WHERE user_id=?', (owner,)).fetchone()
                    if (user is None and owner != self.settings.owner) or (user is not None and user['deleted_at'] is not None) or deleting:
                        require_active_owner(connection, owner)
                        problem(403, 'account_inactive', '账号已停用或正在删除，不能继续写入。')
                    reservation = connection.execute('SELECT * FROM media_reservations WHERE job_id=? AND owner=?', (job_id, owner)).fetchone()
                    job = connection.execute("SELECT 1 FROM jobs WHERE id=? AND owner=? AND lease_owner=? AND lease_until>=? AND attempt_started=1 AND status IN ('running','cancel_requested')", (job_id, owner, lease_owner, time.time())).fetchone()
                    if reservation is None or not job or reservation['size_bytes'] < len(data):
                        problem(409, 'result_reservation_missing', '结果存储预留或任务租约已变化，请核对原任务。')
                    connection.execute('DELETE FROM media_reservations WHERE job_id=?', (job_id,))
                with path.open('wb') as handle:
                    handle.write(data)
                    handle.flush()
                    os.fsync(handle.fileno())
                if os.name != 'nt':
                    descriptor = os.open(self.directory, os.O_RDONLY)
                    try:
                        os.fsync(descriptor)
                    finally:
                        os.close(descriptor)
                connection.execute('INSERT INTO media VALUES (?,?,?,?,?,?,?,?,?,?)', (media_id, owner, kind, filename, mime, len(data), width, height, duration, now()))
                if complete is not None:
                    complete(connection, media_id)
        except BaseException:
            with self.database.transaction() as connection:
                deletion = self.deletions.enqueue(connection, owner, 'media', filename)
            self.deletions.process(identifier=deletion)
            raise
        return self.public(self.get(media_id, owner))

    def usage(self, owner: str) -> dict:
        row = self.database.one('SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes),0) AS total FROM media WHERE owner=?', (owner,))
        reserved = self.database.one('SELECT COALESCE(SUM(size_bytes),0) AS total FROM media_reservations WHERE owner=?', (owner,))['total']
        return {'media_count': row['count'], 'used_bytes': row['total'], 'reserved_bytes': reserved, 'quota_bytes': self.settings.media_quota_bytes}

    def delete(self, media_id: str, owner: str) -> None:
        with self.database.transaction() as connection:
            row = connection.execute('SELECT * FROM media WHERE id=? AND owner=?', (media_id, owner)).fetchone()
            if row is None:
                problem(404, 'media_not_found', '素材不存在。')
            if connection.execute('SELECT 1 FROM job_media WHERE media_id=? LIMIT 1', (media_id,)).fetchone():
                problem(409, 'media_in_use', '素材仍被试穿任务引用，请先删除对应任务记录。')
            deletion = self.deletions.enqueue(connection, owner, 'media', row['path'])
            connection.execute('DELETE FROM media WHERE id=? AND owner=?', (media_id, owner))
        self.deletions.process(identifier=deletion)
