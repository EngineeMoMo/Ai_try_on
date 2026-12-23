from __future__ import annotations

import sqlite3

from fastapi import HTTPException

from . import clock
from .accounts import Accounts
from .database import Database
from .media import problem


class AccountRemoval:
    def __init__(self, database: Database, accounts: Accounts, jobs, media, vault):
        self.database, self.accounts, self.jobs, self.media, self.vault = database, accounts, jobs, media, vault

    def begin(self, user_id: str, verified_hash: str) -> None:
        with self.database.transaction() as connection:
            user = connection.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
            if user is None or user['status'] != 'active' or user['password_hash'] != verified_hash:
                problem(409, 'account_changed', '账号状态已变化，请重新登录后操作。')
            if user['role'] == 'admin' and not connection.execute("SELECT 1 FROM users WHERE role='admin' AND status='active' AND id<>? LIMIT 1", (user_id,)).fetchone():
                problem(409, 'last_admin', '你是最后一个管理员，不能删除账号。')
            if connection.execute("SELECT 1 FROM jobs WHERE owner=? AND status IN ('queued','running','cancel_requested','submission_unknown') LIMIT 1", (user_id,)).fetchone():
                problem(409, 'jobs_active', '还有进行中的试穿任务，请等它们结束或取消后再删除账号。')
            connection.execute('INSERT OR IGNORE INTO account_deletions(user_id,created_at) VALUES (?,?)', (user_id, clock.now_iso()))
            connection.execute("UPDATE users SET status='disabled' WHERE id=?", (user_id,))
            connection.execute('DELETE FROM sessions WHERE user_id=?', (user_id,))

    def process(self, user_id: str) -> bool:
        if not self.database.one('SELECT 1 FROM account_deletions WHERE user_id=?', (user_id,)):
            return True
        try:
            while rows := self.database.all('SELECT id FROM jobs WHERE owner=? ORDER BY created_at DESC,id', (user_id,)):
                removed = 0
                for row in rows:
                    try:
                        self.jobs.delete(row['id'], user_id)
                    except HTTPException as error:
                        if error.status_code == 404:
                            removed += 1
                        elif error.status_code != 409 or error.detail.get('code') != 'job_referenced':
                            raise
                    else:
                        removed += 1
                if not removed:
                    return False
            for row in self.database.all('SELECT id FROM media WHERE owner=?', (user_id,)):
                self.media.delete(row['id'], user_id)
            self.vault.purge(user_id)
            self.accounts.anonymize(user_id)
        except (HTTPException, OSError, sqlite3.Error):
            return False
        with self.database.transaction() as connection:
            connection.execute('DELETE FROM account_deletions WHERE user_id=?', (user_id,))
        return True

    def process_pending(self, limit: int = 100) -> int:
        rows = self.database.all('SELECT user_id FROM account_deletions ORDER BY created_at LIMIT ?', (limit,))
        return sum(self.process(row['user_id']) for row in rows)
