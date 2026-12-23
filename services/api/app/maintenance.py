"""Operator commands: report storage, run or preview the expiry sweep, show recent audit events.

    python -m app.maintenance status
    python -m app.maintenance sweep --dry-run
    python -m app.maintenance sweep
    python -m app.maintenance audit --tail 50
    python -m app.maintenance check-storage [--deep] [--delete-orphans]
"""
from __future__ import annotations

import argparse
import json

from .config import Settings
from .database import Database
from .jobs import Jobs
from .media import MediaStore
from .providers import Providers
from .retention import Retention
from .security import AuditLog, read_audit


def main() -> None:
    parser = argparse.ArgumentParser(description='Yixu private service maintenance.')
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('status', help='Show storage use, quota and retention settings.')
    sweep = sub.add_parser('sweep', help='Delete expired finished jobs and unused media.')
    sweep.add_argument('--dry-run', action='store_true', help='Report what would be removed without deleting.')
    migrate = sub.add_parser('migrate-storage', help='Move vault objects to another storage backend (resumable).')
    migrate.add_argument('--to', choices=('local', 's3'), required=True)
    migrate.add_argument('--limit', type=int, default=0, help='Stop after this many objects (0 = all).')
    migrate.add_argument('--dry-run', action='store_true')
    check = sub.add_parser('check-storage', help='Compare the database with what the storage backends really hold (read-only unless told otherwise).')
    check.add_argument('--deep', action='store_true', help='Read every object back and verify its checksum (slow; downloads everything from cloud storage).')
    check.add_argument('--limit', type=int, default=0, help='Check at most this many objects (0 = all).')
    check.add_argument('--delete-orphans', action='store_true', help='Remove objects no database row refers to, if older than one hour.')
    audit_cmd = sub.add_parser('audit', help='Print the most recent audit events.')
    audit_cmd.add_argument('--tail', type=int, default=50)
    args = parser.parse_args()

    settings = Settings.from_env()
    if args.command == 'audit':
        print('\n'.join(read_audit(settings.data_dir / 'audit', args.tail)))
        return
    database = Database(settings.data_dir / 'wardrobe.db')
    media = MediaStore(settings, database)
    if args.command == 'status':
        print(json.dumps({**media.usage(settings.owner), 'retention_days': settings.retention_days, 'unattached_media_hours': settings.unattached_media_hours}, indent=2))
        return
    from .vault import build_vault
    if args.command == 'check-storage':
        report = build_vault(settings, database).check(args.deep, args.delete_orphans, 3600, args.limit)
        if args.delete_orphans:
            AuditLog(settings.data_dir / 'audit', name='audit-tools').record('storage_orphans_deleted', count=report['deleted_orphans'])
        print(json.dumps(report, indent=2))
        return
    if args.command == 'migrate-storage':
        report = build_vault(settings, database).migrate(args.to, args.limit, args.dry_run)
        if not args.dry_run:
            AuditLog(settings.data_dir / 'audit', name='audit-tools').record('storage_migration', target=args.to, **report)
        print(json.dumps(report, indent=2))
        return
    retention = Retention(settings, database, media, Jobs(settings, database, media, Providers(settings)), build_vault(settings, database))
    report = retention.sweep(dry_run=args.dry_run)
    if not args.dry_run:
        AuditLog(settings.data_dir / 'audit', name='audit-tools').record('retention_sweep', manual=True, **{k: v for k, v in report.items() if k != 'dry_run'})
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
