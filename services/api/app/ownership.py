from __future__ import annotations

import sqlite3

from fastapi import HTTPException


def require_active_owner(connection: sqlite3.Connection, owner: str) -> None:
    user = connection.execute('SELECT status, deleted_at FROM users WHERE id=?', (owner,)).fetchone()
    deleting = connection.execute('SELECT 1 FROM account_deletions WHERE user_id=?', (owner,)).fetchone()
    if deleting or (user is not None and (user['status'] != 'active' or user['deleted_at'])):
        raise HTTPException(403, detail={'code': 'account_inactive', 'message': '账号已停用或正在删除，不能继续写入。'})
