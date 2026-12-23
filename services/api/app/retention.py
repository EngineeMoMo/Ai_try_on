"""Automatic expiry of server-side private media and finished jobs.

Only finished work is ever removed. Queued, running, cancelling and submission-unknown jobs, and any media
they reference, are untouched. The budget ledger and request receipts are deliberately kept so that expiry
can neither reset paid quota nor allow an old generation request to be replayed.
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

from .config import Settings
from .accounts import Accounts
from .account_removal import AccountRemoval
from .database import Database
from .jobs import Jobs, TERMINAL
from .media import MediaStore

ORPHAN_FILE_GRACE_SECONDS = 3600


class Retention:
    def __init__(self, settings: Settings, database: Database, media: MediaStore, jobs: Jobs, vault=None):
        self.settings, self.database, self.media, self.jobs, self.vault = settings, database, media, jobs, vault
        self.removal = AccountRemoval(database, Accounts(database), jobs, media, vault) if vault is not None else None
        self._last_sweep = 0.0

    @staticmethod
    def _cutoff(delta: timedelta) -> str:
        return (datetime.now(timezone.utc) - delta).isoformat()

    def sweep(self, dry_run: bool = False) -> dict:
        report = {'dry_run': dry_run, 'jobs_removed': 0, 'media_removed': 0, 'bytes_freed': 0, 'orphan_files_removed': 0, 'missing_files': 0, 'skipped': 0}
        report['accounts_removed'] = self.removal.process_pending() if not dry_run and self.removal else 0
        if self.settings.retention_days:
            self._expire_jobs(report, dry_run)
        self._expire_unattached_media(report, dry_run)
        self._remove_orphan_files(report, dry_run)
        # Only unfinished uploads are released here. Finished vault data is never expired by this sweep: it is the user's own copy.
        report['vault_pending_released'] = 0 if dry_run or self.vault is None else self.vault.sweep_pending()
        report['vault_orphans_removed'] = 0 if dry_run or self.vault is None else self.vault.collect_garbage()
        queue = self.vault.deletions if self.vault is not None else self.media.deletions
        report['object_deletions'] = {'deleted': 0, 'failed': 0} if dry_run else queue.process()
        if not dry_run:
            from .payments import reconcile
            report['payment_events_processed'] = reconcile(self.database)
        report['missing_files'] = sum(1 for row in self.database.all('SELECT path FROM media') if not (self.media.directory / row['path']).is_file())
        return report

    def sweep_if_due(self, interval_seconds: int = 3600) -> dict | None:
        now = time.monotonic()
        if self._last_sweep and now - self._last_sweep < interval_seconds:
            return None
        self._last_sweep = now
        return self.sweep()

    def _drop_media(self, media_id: str, owner: str, report: dict, dry_run: bool) -> None:
        row = self.database.one('SELECT size_bytes FROM media WHERE id=? AND owner=?', (media_id, owner))
        if row is None:
            return
        if not dry_run:
            try:
                self.media.delete(media_id, owner)
            except HTTPException:
                report['skipped'] += 1  # Still referenced, or removed concurrently: leave it for the next sweep.
                return
        report['media_removed'] += 1
        report['bytes_freed'] += row['size_bytes']

    def _expire_jobs(self, report: dict, dry_run: bool) -> None:
        cutoff = self._cutoff(timedelta(days=self.settings.retention_days))
        placeholders = ','.join('?' for _ in TERMINAL)
        # Newest first: an animation job references its source photo job, and the source can only go once it is unreferenced.
        rows = self.database.all(f'SELECT id, owner FROM jobs WHERE status IN ({placeholders}) AND updated_at < ? ORDER BY created_at DESC', (*sorted(TERMINAL), cutoff))
        for row in rows:
            if dry_run:
                report['jobs_removed'] += 1
                own = self.database.all('SELECT media_id FROM job_media WHERE job_id=? AND media_id NOT IN (SELECT media_id FROM job_media WHERE job_id<>?)', (row['id'], row['id']))
                for media in own:
                    self._drop_media(media['media_id'], row['owner'], report, True)
                continue
            try:
                released = self.jobs.delete(row['id'], row['owner'])
            except HTTPException:
                report['skipped'] += 1
                continue
            report['jobs_removed'] += 1
            for media_id in released:
                self._drop_media(media_id, row['owner'], report, dry_run)

    def _expire_unattached_media(self, report: dict, dry_run: bool) -> None:
        cutoff = self._cutoff(timedelta(hours=self.settings.unattached_media_hours))
        rows = self.database.all('SELECT id, owner FROM media WHERE created_at < ? AND id NOT IN (SELECT media_id FROM job_media)', (cutoff,))
        for row in rows:
            self._drop_media(row['id'], row['owner'], report, dry_run)

    def _remove_orphan_files(self, report: dict, dry_run: bool) -> None:
        known = {row['path'] for row in self.database.all('SELECT path FROM media')}
        now = time.time()
        for path in self.media.directory.iterdir():
            if not path.is_file() or path.name in known:
                continue
            try:
                stat = path.stat()
                if now - stat.st_mtime < ORPHAN_FILE_GRACE_SECONDS:
                    continue  # Might be an upload between writing the file and committing its record.
                if not dry_run:
                    path.unlink()
            except OSError:
                continue
            report['orphan_files_removed'] += 1
            report['bytes_freed'] += stat.st_size
