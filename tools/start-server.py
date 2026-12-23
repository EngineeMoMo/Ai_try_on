"""Start the private API and its task worker together, in one terminal.

    python tools/start-server.py
    python tools/start-server.py --trust-proxy        # when a reverse proxy (Caddy/Tailscale) fronts the API

Both processes share the same data directory and configuration. The API binds to 127.0.0.1 only; put a
trusted HTTPS front end in front of it for phones (see docs/deployment.md). Secrets are never printed.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
API = ROOT / 'services' / 'api'
DEFAULT_TOKEN = API / '.data' / 'access-token.txt'
DEFAULT_WEB = ROOT / 'apps' / 'mobile' / 'dist' / 'build' / 'h5'


def venv_python() -> str:
    for candidate in (API / '.venv' / 'Scripts' / 'python.exe', API / '.venv' / 'bin' / 'python'):
        if candidate.is_file():
            return str(candidate)
    raise SystemExit('Backend environment not found. Create services/api/.venv first (docs/quickstart.md, step 2).')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--token-file', type=Path, default=None, help=f'Defaults to YIXU_ACCESS_TOKEN_FILE, else {DEFAULT_TOKEN}.')
    parser.add_argument('--web-root', type=Path, default=None, help=f'Built H5 folder to serve. Defaults to {DEFAULT_WEB} when it exists.')
    parser.add_argument('--no-web', action='store_true', help='Serve the API only.')
    parser.add_argument('--trust-proxy', action='store_true', help='Use the rightmost X-Forwarded-For hop as the client address. Only behind a proxy you control.')
    args = parser.parse_args()

    env = dict(os.environ)
    if not env.get('YIXU_ACCESS_TOKEN'):
        token_file = args.token_file or Path(env.get('YIXU_ACCESS_TOKEN_FILE') or DEFAULT_TOKEN)
        if not token_file.is_file():
            raise SystemExit(f'No access token found at {token_file}. Run: python tools/create-access-token.py')
        if len(token_file.read_text(encoding='utf-8').strip()) < 24:
            raise SystemExit('The access token is shorter than 24 characters; create a new one with tools/create-access-token.py.')
        env['YIXU_ACCESS_TOKEN_FILE'] = str(token_file.resolve())
    web_root = None if args.no_web else (args.web_root or (DEFAULT_WEB if (DEFAULT_WEB / 'index.html').is_file() else None))
    if web_root is not None:
        if not (web_root / 'index.html').is_file():
            raise SystemExit(f'{web_root} has no index.html. Run npm run build first.')
        env['YIXU_WEB_ROOT'] = str(web_root.resolve())
    if args.trust_proxy:
        env['YIXU_TRUST_PROXY'] = '1'
    env['PYTHONPATH'] = str(API)
    python = venv_python()

    processes = {
        'api': subprocess.Popen([python, str(ROOT / 'tools' / 'run-api.py'), '--port', str(args.port)], env=env, cwd=ROOT),
        'worker': subprocess.Popen([python, '-m', 'app.worker'], env=env, cwd=API),
    }
    print(f'Yixu private server: API http://127.0.0.1:{args.port}' + (f', serving app from {web_root}' if web_root else ', API only (no app build found)') + '. Ctrl+C to stop.', flush=True)
    code = 0
    try:
        while True:
            for name, process in processes.items():
                if process.poll() is not None:
                    print(f'The {name} process exited with code {process.returncode}; stopping everything.', file=sys.stderr, flush=True)
                    code = process.returncode or 1
                    raise SystemExit(code)
            time.sleep(1)
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        for process in processes.values():
            if process.poll() is None:
                process.terminate()
        for process in processes.values():
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
    raise SystemExit(code)


if __name__ == '__main__':
    main()
