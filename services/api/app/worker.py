from __future__ import annotations

import argparse
import json
import threading
import time
import uuid
from contextlib import contextmanager

import httpx
from fastapi import HTTPException

from .config import Settings
from .database import Database
from .jobs import Jobs
from .media import MediaStore, now
from .providers import ProviderError, Providers, ProviderResult
from .retention import Retention
from .security import AuditLog


class Worker:
    """Claim one job at a time; an expired lease never permits a second POST."""

    def __init__(self, settings: Settings, database: Database, media: MediaStore, providers: Providers):
        self.settings, self.database, self.media, self.providers = settings, database, media, providers
        self.identity = uuid.uuid4().hex
        self.lease_seconds = 60

    def claim(self):
        current = time.time()
        with self.database.transaction() as connection:
            inactive_pending = connection.execute(
                """SELECT j.id FROM jobs j JOIN users u ON u.id=j.owner
                WHERE (u.status!='active' OR u.deleted_at IS NOT NULL)
                AND j.status IN ('queued','running','cancel_requested') AND j.attempt_started=0 AND j.remote_id IS NULL"""
            ).fetchall()
            for pending in inactive_pending:
                connection.execute(
                    "UPDATE jobs SET status='canceled',cancel_requested=1,actual_cost=0,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?",
                    (now(), pending['id']),
                )
                connection.execute("UPDATE budget_reservations SET state='released',actual_cost=0 WHERE job_id=?", (pending['id'],))
                connection.execute('DELETE FROM media_reservations WHERE job_id=?', (pending['id'],))
            self.settle_interrupted(connection, current)
            # A second worker must not claim another GPU job while a lease is live.
            if connection.execute(
                "SELECT 1 FROM jobs WHERE status IN ('running','cancel_requested') AND lease_until>=? LIMIT 1", (current,)
            ).fetchone():
                return None
            row = connection.execute(
                """SELECT j.* FROM jobs j WHERE (j.status='queued' OR
                (j.status IN ('running','cancel_requested') AND COALESCE(j.lease_until,0)<?
                 AND (j.remote_id IS NOT NULL OR j.attempt_started=0)))
                AND (j.remote_id IS NOT NULL OR (j.attempt_started=0 AND
                    (j.owner=? OR EXISTS (SELECT 1 FROM users u WHERE u.id=j.owner AND u.status='active' AND u.deleted_at IS NULL))))
                ORDER BY CASE WHEN j.remote_id IS NOT NULL THEN 0 ELSE 1 END,j.created_at LIMIT 1""", (current, self.settings.owner)
            ).fetchone()
            if row is None:
                return None
            try:
                self.media.reserve_result(connection, row['id'], row['owner'])
            except HTTPException as error:
                if error.status_code != 507:
                    raise
                status = 'submission_unknown' if row['attempt_started'] or row['remote_id'] else 'failed'
                connection.execute('UPDATE jobs SET status=?,error_code=?,error_message=?,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?', (status, 'storage_quota_exceeded', error.detail['message'], now(), row['id']))
                if status == 'failed':
                    connection.execute("UPDATE budget_reservations SET state='released',actual_cost=0 WHERE job_id=?", (row['id'],))
                return None
            status = 'cancel_requested' if row['cancel_requested'] else 'running'
            connection.execute(
                'UPDATE jobs SET status=?,lease_owner=?,lease_until=?,updated_at=? WHERE id=?',
                (status, self.identity, current + self.lease_seconds, now(), row['id']),
            )
            return connection.execute('SELECT * FROM jobs WHERE id=?', (row['id'],)).fetchone()

    def settle_interrupted(self, connection, current: float) -> None:
        """Jobs whose worker disappeared after the attempt began, and that have no remote id to ask about. They are never submitted again on their own.
        Rows a previous version left in 'submission_unknown' are included: for a free local model there is nothing to check, and nobody could ever clear them."""
        rows = connection.execute(
            """SELECT * FROM jobs WHERE remote_id IS NULL AND (status='submission_unknown'
            OR (status IN ('running','cancel_requested') AND attempt_started=1 AND COALESCE(lease_until,0)<?))""", (current,)
        ).fetchall()
        for row in rows:
            spec = self.providers.spec(row['provider_id'])
            if spec is not None and spec.interruption_is_failure:
                connection.execute(
                    "UPDATE jobs SET status='failed',error_code='worker_interrupted',error_message=?,actual_cost=0,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?",
                    ('生成过程被中断，这次没有得到结果。本地模型不收费，可以重新生成。', now(), row['id']),
                )
                connection.execute('DELETE FROM media_reservations WHERE job_id=?', (row['id'],))
            elif row['status'] != 'submission_unknown':
                connection.execute(
                    "UPDATE jobs SET status='submission_unknown',error_code='worker_interrupted',error_message=?,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?",
                    ('执行进程中断，模型可能已接收任务；为避免重复生成，不会自动重新提交。', now(), row['id']),
                )

    @contextmanager
    def heartbeat(self, job_id: str):
        stopped = threading.Event()
        def pulse():
            while not stopped.wait(self.lease_seconds / 3):
                try:
                    with self.database.transaction() as connection:
                        connection.execute(
                            "UPDATE jobs SET lease_until=? WHERE id=? AND lease_owner=? AND status IN ('running','cancel_requested')",
                            (time.time() + self.lease_seconds, job_id, self.identity),
                        )
                except Exception:
                    # The lease is the authority. A lost lease is checked before committing outputs.
                    return
        thread = threading.Thread(target=pulse, daemon=True)
        thread.start()
        try:
            yield
        finally:
            stopped.set()
            thread.join(timeout=12)

    def begin_attempt(self, job_id: str) -> bool:
        with self.database.transaction() as connection:
            row = connection.execute(
                """SELECT j.*,u.status AS owner_status,u.deleted_at AS owner_deleted
                FROM jobs j LEFT JOIN users u ON u.id=j.owner WHERE j.id=? AND j.lease_owner=?""",
                (job_id, self.identity),
            ).fetchone()
            if row is None or row['status'] == 'canceled':
                return False
            if row['owner'] != self.settings.owner and (row['owner_status'] != 'active' or row['owner_deleted'] is not None):
                if not row['attempt_started']:
                    connection.execute("UPDATE jobs SET status='canceled',cancel_requested=1,actual_cost=0,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?", (now(), job_id))
                    connection.execute("UPDATE budget_reservations SET state='released',actual_cost=0 WHERE job_id=?", (job_id,))
                    connection.execute('DELETE FROM media_reservations WHERE job_id=?', (job_id,))
                return False
            if row['cancel_requested'] and not row['attempt_started']:
                connection.execute("UPDATE jobs SET status='canceled',actual_cost=0,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?", (now(), job_id))
                connection.execute("UPDATE budget_reservations SET state='released',actual_cost=0 WHERE job_id=?", (job_id,))
                connection.execute('DELETE FROM media_reservations WHERE job_id=?', (job_id,))
                return False
            if row['attempt_started']:
                return False
            connection.execute('UPDATE jobs SET attempt_started=1,updated_at=? WHERE id=?', (now(), job_id))
            return True

    def finish(self, row, result: ProviderResult) -> None:
        def complete(connection, media_id):
            connection.execute('INSERT INTO job_media VALUES (?,?,?)', (row['id'], media_id, 'output'))
            connection.execute(
                "UPDATE jobs SET status='succeeded',output_json=?,actual_cost=?,error_code=NULL,error_message=NULL,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?",
                (json.dumps([media_id]), result.cost, now(), row['id']),
            )
            connection.execute("UPDATE budget_reservations SET state='settled',actual_cost=? WHERE job_id=?", (result.cost, row['id']))
        self.media.save_image(result.data, 'tryon_result', row['owner'], job_id=row['id'], lease_owner=self.identity, complete=complete)

    def fail(self, row, error: ProviderError) -> None:
        with self.database.transaction() as connection:
            current = connection.execute('SELECT * FROM jobs WHERE id=? AND lease_owner=?', (row['id'], self.identity)).fetchone()
            if current is None:
                return
            spec = self.providers.spec(row['provider_id'])
            unknown = error.uncertain and not (spec is not None and spec.interruption_is_failure)
            # Known provider rejection/failure is safe to release; all other remote errors keep the reservation.
            release = not unknown and (spec is None or not spec.paid or error.code in spec.release_codes)
            connection.execute(
                'UPDATE jobs SET status=?,error_code=?,error_message=?,actual_cost=?,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?',
                ('submission_unknown' if unknown else 'failed', error.code, str(error)[:500], 0 if release else None, now(), row['id']),
            )
            if release:
                connection.execute("UPDATE budget_reservations SET state='released',actual_cost=0 WHERE job_id=?", (row['id'],))
            if not unknown:
                connection.execute('DELETE FROM media_reservations WHERE job_id=?', (row['id'],))

    def poll_cloud(self, row) -> None:
        # A known remote ID is always polled, never submitted again after a restart.
        for _ in range(40):
            status, result = self.providers.status(row['provider_id'], row['remote_id'])
            if status == 'succeeded' and result is not None:
                self.finish(row, result)
                return
            time.sleep(3)
        with self.database.transaction() as connection:
            connection.execute('UPDATE jobs SET lease_owner=NULL,lease_until=0,updated_at=? WHERE id=? AND lease_owner=?', (now(), row['id'], self.identity))

    def run_once(self) -> bool:
        row = self.claim()
        if row is None:
            return False
        with self.heartbeat(row['id']):
            try:
                if row['mode'] != 'photo_tryon':
                    raise ProviderError('unsupported_mode', '该模式尚未接入可执行模型。')
                if row['remote_id']:
                    self.poll_cloud(row)
                    return True
                inputs = json.loads(row['input_json'])
                person = self.media.file(self.media.get(inputs['person_media_id'], row['owner'])).read_bytes()
                garment = self.media.file(self.media.get(inputs['garment_media_id'], row['owner'])).read_bytes()
                bottoms = self.media.file(self.media.get(inputs['bottoms_media_id'], row['owner'])).read_bytes() if inputs.get('bottoms_media_id') else None
                if not self.begin_attempt(row['id']):
                    return True
                spec = self.providers.spec(row['provider_id'])
                if spec is None:
                    raise ProviderError('unsupported_provider', '未配置该模型服务。')
                if spec.kind == 'sync':
                    if bottoms is not None:
                        # The bottom goes first, so the top falls over its waistband. The other way round, a strip of the old trousers stays visible.
                        person = self.providers.run(spec.id, person, bottoms, 'bottoms').data
                    self.finish(row, self.providers.run(spec.id, person, garment, inputs['category']))
                else:
                    remote_id = self.providers.submit(spec.id, person, garment, inputs['category'])
                    with self.database.transaction() as connection:
                        saved = connection.execute('UPDATE jobs SET remote_id=?,updated_at=? WHERE id=? AND lease_owner=?', (remote_id, now(), row['id'], self.identity))
                        if saved.rowcount != 1:
                            return True
                    row = self.database.one('SELECT * FROM jobs WHERE id=?', (row['id'],))
                    self.poll_cloud(row)
            except ProviderError as error:
                self.fail(row, error)
            except (httpx.HTTPError, ValueError, OSError, KeyError, HTTPException):
                self.fail(row, ProviderError('processing_interrupted', '处理或保存结果时中断，这次没有得到结果；不会自动重新提交。', uncertain=True))
            except Exception:
                # No request payloads, credentials or filesystem paths enter the public error.
                self.fail(row, ProviderError('worker_error', '执行进程出现异常，这次没有得到结果；不会自动重新提交。', uncertain=True))
        return True


def main() -> None:
    parser = argparse.ArgumentParser(description='Run the private Yixu task worker.')
    parser.add_argument('--once', action='store_true', help='Process at most one task and exit.')
    args = parser.parse_args()
    settings = Settings.from_env()
    if len(settings.access_token) < 24:
        raise SystemExit('Set a YIXU_ACCESS_TOKEN of at least 24 characters before starting the worker.')
    database = Database(settings.data_dir / 'wardrobe.db')
    media = MediaStore(settings, database)
    providers = Providers(settings)
    worker = Worker(settings, database, media, providers)
    if args.once:
        worker.run_once()
        return
    from .vault import build_vault
    retention = Retention(settings, database, media, Jobs(settings, database, media, providers), build_vault(settings, database))
    audit = AuditLog(settings.data_dir / 'audit', name='audit-worker')
    try:
        while True:
            if worker.run_once():
                continue
            try:
                report = retention.sweep_if_due()
                if report and (report['jobs_removed'] or report['media_removed'] or report['orphan_files_removed']):
                    audit.record('retention_sweep', **{key: value for key, value in report.items() if key != 'dry_run'})
            except Exception:
                audit.record('retention_sweep_failed')  # Expiry problems must never stop job processing.
            time.sleep(2)
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
