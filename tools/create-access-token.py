"""Create a private API token locally without printing it or altering global settings."""
from __future__ import annotations

import argparse
from pathlib import Path
import secrets

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--path', type=Path, default=ROOT / 'services' / 'api' / '.data' / 'access-token.txt')
    args = parser.parse_args()
    path = args.path.resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with path.open('x', encoding='utf-8') as file:
            file.write(secrets.token_urlsafe(32) + '\n')
    except FileExistsError:
        raise SystemExit('An access-token file already exists; it was not overwritten.')
    print('Created access-token file locally. Its contents were not printed.')
    print(f'Path: {path}')
    print('Keep this file private. Set YIXU_ACCESS_TOKEN_FILE to its path before starting API and worker.')


if __name__ == '__main__':
    main()
