from __future__ import annotations

import hashlib
import json
import sqlite3
import time
import uuid
from fastapi import HTTPException

from .config import Settings
from .database import Database
from .media import MediaStore, now, problem
from .ownership import require_active_owner
from .providers import Providers
from .schemas import JobInput, JobRequest

TERMINAL = {'succeeded', 'failed', 'canceled'}
ACTIVE = {'queued', 'running', 'cancel_requested', 'submission_unknown'}


def input_dict(request: JobInput) -> dict:
    return {key: value for key, value in request.model_dump().items() if key not in ('consent', 'idempotency_key') and value is not None}


class Jobs:
    def __init__(self, settings: Settings, database: Database, media: MediaStore, providers: Providers):
        self.settings, self.database, self.media, self.providers = settings, database, media, providers

    def get(self, job_id: str, owner: str):
        row = self.database.one('SELECT * FROM jobs WHERE id=? AND owner=?', (job_id, owner))
        if row is None:
            problem(404, 'job_not_found', '任务不存在或不属于当前衣橱。')
        return row

    def public(self, row) -> dict:
        spec = self.providers.spec(row['provider_id'])
        paid = bool(spec and spec.paid)
        return {
            'id': row['id'], 'provider_id': row['provider_id'], 'mode': row['mode'], 'status': row['status'],
            'created_at': row['created_at'], 'updated_at': row['updated_at'], 'input': json.loads(row['input_json']),
            'output_media_ids': json.loads(row['output_json']), 'cancel_requested': bool(row['cancel_requested']),
            'error': {'code': row['error_code'], 'message': row['error_message']} if row['error_code'] else None,
            'estimated_cost': {'amount': row['reserved_cost'], 'unit': spec.unit} if paid else None,
            'actual_cost': {'amount': row['actual_cost'], 'unit': spec.unit} if paid and row['actual_cost'] is not None else None,
        }

    def list(self, owner: str) -> list[dict]:
        return [self.public(row) for row in self.database.all('SELECT * FROM jobs WHERE owner=? ORDER BY created_at DESC LIMIT 200', (owner,))]

    def lookup(self, idempotency_key: str, owner: str, inputs: JobInput | None = None) -> dict:
        digest = hashlib.sha256(idempotency_key.encode()).hexdigest()
        receipt = self.database.one('SELECT job_id FROM job_requests WHERE owner=? AND request_key=?', (owner, digest))
        if receipt is None:
            if inputs is not None:
                self.validate_inputs(inputs, owner)
                return {'pending': True}
            problem(404, 'request_not_found', '当前账号没有这份请求，请在原账号下核对。')
        row = self.database.one('SELECT * FROM jobs WHERE id=? AND owner=?', (receipt['job_id'], owner))
        if row is None:
            problem(410, 'request_deleted', '原任务已删除，不会重新生成。')
        return self.public(row)

    def validate_inputs(self, request: JobInput, owner: str, connection: sqlite3.Connection | None = None) -> list[tuple[str, str]]:
        references: list[tuple[str, str]] = []
        def lookup(media_id: str | None, expected: str, role: str):
            if not media_id:
                problem(422, 'missing_media', '请选择本人素材和衣物照片。')
            row = connection.execute('SELECT * FROM media WHERE id=? AND owner=?', (media_id, owner)).fetchone() if connection else self.media.get(media_id, owner)
            if row is None:
                problem(404, 'media_not_found', '素材不存在或不属于当前衣橱。')
            if row['kind'] != expected:
                problem(422, 'media_kind_mismatch', '素材用途不匹配，请重新选择。')
            self.media.file(row)
            references.append((row['id'], role))
        if request.mode == 'image_to_video':
            if not request.source_job_id or request.person_media_id or request.garment_media_id or request.bottoms_media_id:
                problem(422, 'invalid_source_job', '动态展示只能引用已成功的照片试穿结果。')
            row = connection.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (request.source_job_id, owner)).fetchone() if connection else self.database.one('SELECT * FROM jobs WHERE id=? AND owner=?', (request.source_job_id, owner))
            if row is None:
                problem(404, 'source_not_found', '来源任务不存在。')
            if row['mode'] != 'photo_tryon' or row['status'] != 'succeeded':
                problem(422, 'source_not_ready', '需要成功完成的照片试穿结果。')
            outputs = json.loads(row['output_json'])
            if not outputs:
                problem(422, 'source_output_missing', '来源任务没有可用图片。')
            lookup(outputs[0], 'tryon_result', 'source')
        else:
            if request.source_job_id or not request.category:
                problem(422, 'invalid_inputs', '照片或原视频试穿需要衣物类别，不接受来源任务代替本人素材。')
            if request.bottoms_media_id and (request.mode != 'photo_tryon' or request.category != 'tops'):
                problem(422, 'invalid_pair', '两件一起试只支持照片试穿里的一件上装加一件下装。')
            lookup(request.person_media_id, 'person_video' if request.mode == 'video_tryon' else 'person_image', 'person')
            lookup(request.garment_media_id, 'garment_image', 'garment')
            if request.bottoms_media_id:
                lookup(request.bottoms_media_id, 'garment_image', 'bottoms')
        return references

    def estimate(self, request: JobInput, owner: str) -> dict:
        self.validate_inputs(request, owner)
        spec = self.providers.spec(request.provider_id)
        if spec is None:
            problem(422, 'provider_unknown', '没有这个试穿服务，请重新选择。')
        provider = next((p for p in self.providers.capabilities() if p['id'] == request.provider_id), None)
        capability = next((m for m in provider['modes'] if m['mode'] == request.mode), None) if provider else None
        available = bool(capability and capability['available'])
        reason = None if available else (capability['reason'] if capability else '服务不支持所选模式。')
        if available and request.mode != 'image_to_video' and request.category not in capability['categories']:
            available, reason = False, '当前模型不支持该服装类别。'
        if available and request.bottoms_media_id and not spec.supports_pair:
            available, reason = False, '这个服务一次只能试一件，请把上装和下装分开试。'
        if available and spec.paid:
            used = self.budget_used(owner, provider_id=spec.id)
            if used + spec.cost_per_job > self.settings.budget_limit(spec.id):
                available, reason = False, '本地设置的云端测试额度已用完，不会自动充值。'
        return {'can_submit': available, 'reason': reason, 'estimate': {'amount': spec.cost_per_job, 'unit': spec.unit} if spec.paid else None, 'requires_cloud_consent': spec.needs_cloud_consent, 'provider_id': request.provider_id}

    def budget_used(self, owner: str, connection: sqlite3.Connection | None = None, provider_id: str = 'fashn') -> int:
        """Units spent or reserved with one provider. The limit is the operator's real money, so it is counted across ALL owners (accounts must not each get a fresh allowance).
        Each provider has its own ledger because their units differ (credits, yuan, ...)."""
        sql = "SELECT COALESCE(SUM(CASE WHEN state='released' THEN 0 ELSE COALESCE(actual_cost,reserved_cost) END),0) AS amount FROM budget_reservations WHERE provider_id=?"
        row = connection.execute(sql, (provider_id,)).fetchone() if connection else self.database.one(sql, (provider_id,))
        return int(row['amount'])

    def submit(self, request: JobRequest, owner: str) -> dict:
        payload = input_dict(request)
        consent = request.consent.model_dump()
        fingerprint = hashlib.sha256(json.dumps({'input': payload, 'consent': consent}, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        request_key = hashlib.sha256(request.idempotency_key.encode()).hexdigest()
        receipt = self.database.one('SELECT * FROM job_requests WHERE owner=? AND request_key=?', (owner, request_key))
        if receipt:
            if receipt['fingerprint'] != fingerprint:
                problem(409, 'idempotency_conflict', '相同请求编号的内容不同，请勿重复使用。')
            existing = self.database.one('SELECT * FROM jobs WHERE id=? AND owner=?', (receipt['job_id'], owner))
            if existing is None:
                problem(410, 'request_deleted', '此请求对应的任务已经删除，不能重放已删除的生成请求。')
            return self.public(existing)
        if not request.consent.subject_authorized:
            problem(422, 'subject_consent_required', '请确认已获得本人同意。')
        spec = self.providers.spec(request.provider_id)
        if spec is None:
            problem(422, 'provider_unknown', '没有这个试穿服务，请重新选择。')
        if spec.needs_cloud_consent and not request.consent.cloud_processing:
            problem(422, 'cloud_consent_required', '云处理需要单独同意将素材交给第三方服务。')
        estimate = self.estimate(request, owner)
        if not estimate['can_submit']:
            problem(503, 'provider_unavailable', estimate['reason'])
        job_id, created = uuid.uuid4().hex, now()
        cost = spec.cost_per_job
        with self.database.transaction() as connection:
            require_active_owner(connection, owner)
            receipt = connection.execute('SELECT * FROM job_requests WHERE owner=? AND request_key=?', (owner, request_key)).fetchone()
            if receipt:
                if receipt['fingerprint'] != fingerprint:
                    problem(409, 'idempotency_conflict', '相同请求编号的内容不同。')
                existing = connection.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (receipt['job_id'], owner)).fetchone()
                if existing is None:
                    problem(410, 'request_deleted', '此请求对应的任务已经删除，不能重放已删除的生成请求。')
                return self.public(existing)
            references = self.validate_inputs(request, owner, connection)
            if cost and self.budget_used(owner, connection, spec.id) + cost > self.settings.budget_limit(spec.id):
                problem(409, 'budget_exhausted', '测试额度已被其他任务预留，当前任务未提交。')
            if connection.execute("SELECT COUNT(*) AS count FROM jobs WHERE owner=? AND status IN ('queued','running','cancel_requested','submission_unknown')", (owner,)).fetchone()['count'] >= 20:
                problem(429, 'queue_full', '待处理任务过多，请先等待或取消现有任务。')
            self.media.reserve_result(connection, job_id, owner)
            connection.execute('''INSERT INTO jobs(id,owner,provider_id,mode,status,input_json,fingerprint,idempotency_key,consent_json,created_at,updated_at,reserved_cost) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)''', (job_id, owner, request.provider_id, request.mode, 'queued', json.dumps(payload), fingerprint, request.idempotency_key, json.dumps(consent), created, created, cost))
            connection.execute('INSERT INTO job_requests VALUES (?,?,?,?,?)', (owner, request_key, fingerprint, job_id, created))
            for media_id, role in references:
                connection.execute('INSERT INTO job_media VALUES (?,?,?)', (job_id, media_id, role))
            if cost:
                connection.execute('INSERT INTO budget_reservations VALUES (?,?,?,?,?,?,?)', (job_id, owner, request.provider_id, cost, None, 'reserved', created))
        return self.public(self.get(job_id, owner))

    def cancel(self, job_id: str, owner: str) -> dict:
        with self.database.transaction() as connection:
            row = connection.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (job_id, owner)).fetchone()
            if row is None:
                problem(404, 'job_not_found', '任务不存在。')
            if row['status'] in TERMINAL:
                return self.public(row)
            if row['status'] == 'queued' or row['status'] == 'running' and not row['attempt_started'] and not row['remote_id']:
                connection.execute("UPDATE jobs SET status='canceled',cancel_requested=1,actual_cost=0,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?", (now(), job_id))
                connection.execute("UPDATE budget_reservations SET state='released',actual_cost=0 WHERE job_id=?", (job_id,))
                connection.execute('DELETE FROM media_reservations WHERE job_id=?', (job_id,))
            else:
                status = 'submission_unknown' if row['status'] == 'submission_unknown' else 'cancel_requested'
                connection.execute('UPDATE jobs SET status=?,cancel_requested=1,updated_at=? WHERE id=?', (status, now(), job_id))
        return self.public(self.get(job_id, owner))

    def delete(self, job_id: str, owner: str) -> list[str]:
        with self.database.transaction() as connection:
            row = connection.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (job_id, owner)).fetchone()
            if row is None:
                problem(404, 'job_not_found', '任务不存在。')
            if row['status'] not in TERMINAL:
                problem(409, 'job_active', '任务尚未结束或提交结果未知，不能删除记录来隐藏状态。')
            if connection.execute("SELECT 1 FROM jobs WHERE owner=? AND json_extract(input_json,'$.source_job_id')=? LIMIT 1", (owner, job_id)).fetchone():
                problem(409, 'job_referenced', '任务被动态展示引用，请先处理关联任务。')
            referenced = [r['media_id'] for r in connection.execute('SELECT media_id FROM job_media WHERE job_id=?', (job_id,))]
            connection.execute('DELETE FROM job_media WHERE job_id=?', (job_id,))
            connection.execute('DELETE FROM media_reservations WHERE job_id=?', (job_id,))
            connection.execute('DELETE FROM jobs WHERE id=?', (job_id,))
        # Budget reservations intentionally outlive deleted task content.
        return [mid for mid in referenced if not self.database.one('SELECT 1 FROM job_media WHERE media_id=?', (mid,))]

    def resume_status(self, job_id: str, owner: str) -> dict:
        with self.database.transaction() as connection:
            row = connection.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (job_id, owner)).fetchone()
            if row is None:
                problem(404, 'job_not_found', '任务不存在。')
            if row['status'] != 'submission_unknown' or not row['remote_id']:
                problem(409, 'cannot_resume', '没有可查询的远端任务编号，需在服务商后台核对，不能重新提交代替查询。')
            status = 'cancel_requested' if row['cancel_requested'] else 'running'
            connection.execute('UPDATE jobs SET status=?,lease_owner=NULL,lease_until=0,error_code=NULL,error_message=NULL,updated_at=? WHERE id=?', (status, now(), job_id))
        return self.public(self.get(job_id, owner))

    def resolve_unknown(self, job_id: str, owner: str, actual_cost: int | None) -> dict:
        with self.database.transaction() as connection:
            row = connection.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (job_id, owner)).fetchone()
            if row is None:
                problem(404, 'job_not_found', '任务不存在。')
            if row['status'] != 'submission_unknown' or row['remote_id'] or row['lease_owner'] or (row['lease_until'] or 0) > time.time():
                problem(409, 'cannot_resolve', '只能终结没有远端编号、且没有执行租约的未知任务。')
            spec = self.providers.spec(row['provider_id'])
            if spec is None:
                problem(409, 'provider_unknown', '请恢复服务商配置后再核对任务。')
            if spec.paid and actual_cost is None:
                problem(422, 'cost_required', '请先核对服务商账单，填写实际费用。')
            cost = actual_cost or 0
            if cost < 0 or cost > 1_000_000_000 or not spec.paid and cost:
                problem(422, 'invalid_cost', '核对费用无效。')
            connection.execute("UPDATE jobs SET status='failed',actual_cost=?,error_code='manually_resolved',error_message=?,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?", (cost, '已由管理员核对并终结；原请求编号保留，不会重新生成。', now(), job_id))
            connection.execute("UPDATE budget_reservations SET state='settled',actual_cost=? WHERE job_id=?", (cost, job_id))
            connection.execute('DELETE FROM media_reservations WHERE job_id=?', (job_id,))
        return self.public(self.get(job_id, owner))
