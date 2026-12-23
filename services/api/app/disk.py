from pathlib import Path
import shutil

from fastapi import HTTPException


def require_disk_capacity(connection, directory: Path, reserve_bytes: int, size: int) -> None:
    results = connection.execute('SELECT COALESCE(SUM(size_bytes),0) FROM media_reservations').fetchone()[0]
    uploads = connection.execute("SELECT COALESCE(SUM(size_bytes),0) FROM vault_blobs WHERE backend='local' AND status='pending'").fetchone()[0]
    pending = connection.execute('''SELECT COALESCE(SUM(reserved_bytes),0) FROM object_deletions d
        WHERE backend='media' OR (backend='local' AND NOT EXISTS
        (SELECT 1 FROM vault_blobs b WHERE b.backend=d.backend AND b.object_key=d.object_key AND b.status='pending'))''').fetchone()[0]
    if shutil.disk_usage(directory).free < results + uploads + pending + size + reserve_bytes:
        raise HTTPException(507, detail={'code': 'storage_quota_exceeded', 'message': '服务器磁盘剩余空间不足，暂不接收新的素材或生成任务。'})
