"""Start the local API; smoke mode uses isolated temporary data and no AI keys."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'services' / 'api'))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--smoke-test', action='store_true')
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--web-root', help='Serve this built H5 folder (contains index.html) from the same origin as the API.')
    args = parser.parse_args()
    import uvicorn
    from app.config import Settings
    from app.main import create_app
    from app.server import server_options

    if args.web_root:
        os.environ['YIXU_WEB_ROOT'] = args.web_root
    if args.smoke_test:
        # This public test token is confined to loopback and disposable smoke data.
        with tempfile.TemporaryDirectory(prefix='yixu-api-smoke-') as temp:
            web_root = Path(args.web_root).resolve() if args.web_root else None
            settings = Settings(data_dir=Path(temp), access_token='yixu-smoke-test-only-not-for-deployment', owner='smoke-test', web_root=web_root)
            print('Smoke API: disposable data, no model providers, no paid calls.', flush=True)
            uvicorn.run(create_app(settings), **server_options('127.0.0.1', args.port))
        return
    settings = Settings.from_env()
    if len(settings.access_token) < 24:
        raise SystemExit('Set YIXU_ACCESS_TOKEN (24+ characters) before starting. See docs/quickstart.md.')
    uvicorn.run(create_app(settings), **server_options('127.0.0.1', args.port))


if __name__ == '__main__':
    main()
