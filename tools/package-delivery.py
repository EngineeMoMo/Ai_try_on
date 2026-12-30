"""Package only project deliverables; never include environments, secrets, or user media."""
from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
BLOCKED_PARTS = {'.git', '.codex', '.agents', '.aws', '.ssh', '.venv', '.data', '.cache', 'node_modules', '__pycache__', '.pytest_cache', '.pytest-repro', 'third-party', 'models', 'unpackage', 'dist', 'artifacts', 'output', 'secrets', 'evaluation', 'backups'}
BLOCKED_SUFFIXES = {'.pyc', '.db', '.sqlite', '.sqlite3', '.db-wal', '.db-shm', '.jks', '.keystore', '.p12', '.pem', '.key', '.safetensors', '.ckpt', '.pt', '.pth', '.onnx', '.gguf', '.log', '.tar', '.tgz'}
SOURCE_FILES = ('README.md', 'package.json', 'package-lock.json', '.gitignore', '.dockerignore', '.claude/launch.json',
                'apps/mobile/package.json', 'apps/mobile/index.html', 'apps/mobile/tsconfig.json', 'apps/mobile/vite.config.ts', 'apps/mobile/offlineFiles.ts',
                'apps/mobile/vitest.config.mts', 'apps/mobile/vitest.e2e.config.mts',
                'services/api/pyproject.toml', 'services/api/requirements.lock', 'services/api/requirements.docker.txt', 'services/api/README.md')
SOURCE_DIRECTORIES = ('.github', 'docs', 'apps/mobile/src', 'apps/mobile/tests', 'apps/mobile/e2e', 'apps/mobile/public', 'apps/android-shell',
                      'services/api/app', 'services/api/tests', 'services/worker', 'services/local-models', 'deploy', 'tools')


def allowed(path: Path, root: Path) -> bool:
    return (not path.is_symlink() and path.resolve().is_relative_to(root.resolve())
            and not ({part.lower() for part in path.relative_to(root).parts} & BLOCKED_PARTS)
            and path.suffix.lower() not in BLOCKED_SUFFIXES and not path.name.lower().startswith('.env'))


def files(directory: Path, root: Path = ROOT):
    for parent, directories, names in os.walk(directory, followlinks=False):
        directories[:] = sorted(name for name in directories if allowed(Path(parent) / name, root))
        for name in sorted(names):
            path = Path(parent) / name
            if path.is_file() and allowed(path, root):
                yield path


def source_entries(root: Path = ROOT) -> list[tuple[Path, str]]:
    entries = [(root / name, name) for name in SOURCE_FILES if (root / name).is_file() and allowed(root / name, root)]
    for name in SOURCE_DIRECTORIES:
        entries.extend((path, path.relative_to(root).as_posix()) for path in files(root / name, root))
    return sorted(entries, key=lambda entry: entry[1])


def archive(destination: Path, entries: list[tuple[Path, str]]) -> dict:
    with zipfile.ZipFile(destination, 'x', zipfile.ZIP_DEFLATED) as package:
        seen = set()
        for source, name in entries:
            if name in seen:
                continue
            package.write(source, name)
            seen.add(name)
    with zipfile.ZipFile(destination) as package:
        corrupt = package.testzip()
        if corrupt:
            raise RuntimeError(f'Archive verification failed: {corrupt}')
    return {'file': destination.name, 'files': len(seen), 'bytes': destination.stat().st_size, 'sha256': hashlib.sha256(destination.read_bytes()).hexdigest()}


def main() -> None:
    destination = ROOT / 'artifacts' / ('yixu-dev-' + datetime.now().strftime('%Y%m%d-%H%M%S'))
    destination.mkdir(parents=True, exist_ok=False)
    results = [archive(destination / 'yixu-development-source.zip', source_entries())]
    for target, label in [('h5', 'yixu-web-build.zip'), ('app', 'yixu-app-resources-NOT-APK.zip')]:
        source = ROOT / 'apps' / 'mobile' / 'dist' / 'build' / target
        if not source.is_dir():
            raise RuntimeError(f'Run the {target} build before packaging.')
        results.append(archive(destination / label, [(path, path.relative_to(source).as_posix()) for path in files(source, source)]))
    notes = (
        '# 衣序开发版交付\n\n'
        '- yixu-development-source.zip：源码、测试与运行/验收文档。\n'
        '- yixu-web-build.zip：需通过HTTP静态服务器提供的网页构建产物。\n'
        '- yixu-app-resources-NOT-APK.zip：uni-app App资源，**不是可安装APK**。\n\n'
        '不含个人照片、数据库、访问口令、依赖环境或模型权重。\n'
        '照片AI试穿已通过真实API、worker、GPU与浏览器链路验证；原视频换装、动态展示和Android APK仍待完成或验收。\n'
        '验证范围与外部验收边界见 docs/verification.md 和 docs/reviews/2026-11-23/full-chain/FIXES.md。\n'
    )
    (destination / 'DELIVERY.md').write_text(notes, encoding='utf-8')
    (destination / 'manifest.json').write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    (destination / 'SHA256SUMS.txt').write_text(''.join(f"{r['sha256']}  {r['file']}\n" for r in results), encoding='utf-8')
    print(json.dumps({'directory': str(destination), 'artifacts': results}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
