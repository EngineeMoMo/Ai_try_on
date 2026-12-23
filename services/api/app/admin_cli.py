"""Account administration from the command line. The first administrator can only be created here.

    python -m app.admin_cli create-admin <username>      # asks for the password (never as an argument)
    python -m app.admin_cli create-user <username>
    python -m app.admin_cli promote <username>           # make an existing account an administrator
    python -m app.admin_cli reset-password <username>    # also signs that account out everywhere
    python -m app.admin_cli list

In Docker:  docker compose -f deploy/docker/compose.yml exec api python -m app.admin_cli create-admin <username>
For scripts, `--password-stdin` reads the password from standard input instead of asking.
"""
from __future__ import annotations

import argparse
import getpass
import sys

from fastapi import HTTPException

from .accounts import Accounts
from .config import Settings
from .database import Database
from .security import AuditLog


def read_password(from_stdin: bool, confirm: bool = True) -> str:
    if from_stdin:
        return sys.stdin.readline().rstrip('\r\n')
    password = getpass.getpass('密码（至少10个字符）: ')
    if confirm and getpass.getpass('再输入一次: ') != password:
        raise SystemExit('两次输入不一致。')
    return password


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='Yixu account administration.')
    sub = parser.add_subparsers(dest='command', required=True)
    for name in ('create-admin', 'create-user', 'promote', 'reset-password'):
        command = sub.add_parser(name)
        command.add_argument('username')
        if name != 'promote':
            command.add_argument('--password-stdin', action='store_true', help='Read the password from standard input.')
    sub.add_parser('list')
    resolve = sub.add_parser('resolve-job')
    resolve.add_argument('job_id')
    resolve.add_argument('--confirmed', action='store_true', required=True)
    resolve.add_argument('--note', required=True)
    resolve.add_argument('--actual-cost', type=int)
    args = parser.parse_args(argv)

    settings = Settings.from_env()
    database = Database(settings.data_dir / 'wardrobe.db')
    accounts = Accounts(database)
    audit = AuditLog(settings.data_dir / 'audit', name='audit-tools')
    try:
        if args.command == 'resolve-job':
            from .jobs import Jobs
            from .media import MediaStore
            from .providers import Providers
            if not 5 <= len(args.note.strip()) <= 300:
                raise SystemExit('请提供 5 到 300 字符的核对说明。')
            jobs = Jobs(settings, database, MediaStore(settings, database), Providers(settings))
            row = database.one('SELECT owner FROM jobs WHERE id=?', (args.job_id,))
            if row is None:
                raise SystemExit('没有这个任务。')
            audit.record('job_resolution_requested', job=args.job_id, note=args.note, actual_cost=args.actual_cost)
            jobs.resolve_unknown(args.job_id, row['owner'], args.actual_cost)
            audit.record('job_resolved', job=args.job_id, actual_cost=args.actual_cost)
            print('已终结任务，原请求编号仍保留，不会重新生成。')
            return 0
        if args.command == 'list':
            for row in database.all('SELECT username, role, status, created_at FROM users ORDER BY created_at'):
                print(f"{row['username']}\t{row['role']}\t{row['status']}\t{row['created_at']}")
            return 0
        if args.command in ('create-admin', 'create-user'):
            role = 'admin' if args.command == 'create-admin' else 'user'
            user = accounts.create_user(args.username, read_password(args.password_stdin), role)
            audit.record('cli', action=args.command, target=user['username'])
            print(f"已创建{'管理员' if role == 'admin' else '用户'}：{user['username']}")
        elif args.command == 'promote':
            row = accounts.by_username(args.username)
            if row is None:
                raise SystemExit('没有这个用户。')
            with database.transaction() as conn:
                conn.execute("UPDATE users SET role='admin',auth_version=auth_version+1 WHERE id=?", (row['id'],))
                conn.execute('DELETE FROM password_resets WHERE user_id=?', (row['id'],))
                conn.execute('DELETE FROM sessions WHERE user_id=?', (row['id'],))  # Old sessions were issued with the old role.
            audit.record('cli', action='promote', target=row['username'])
            print(f"{row['username']} 现在是管理员（已让它重新登录）。")
        elif args.command == 'reset-password':
            row = accounts.by_username(args.username)
            if row is None:
                raise SystemExit('没有这个用户。')
            accounts.set_password(row['id'], read_password(args.password_stdin))
            audit.record('cli', action='reset-password', target=row['username'])
            print('密码已重置，该账号所有登录已退出。')
    except HTTPException as error:
        detail = error.detail
        print(detail.get('message') if isinstance(detail, dict) else detail, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
