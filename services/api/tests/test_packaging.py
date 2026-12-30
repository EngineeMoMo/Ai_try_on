from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import zipfile

MODULE_PATH = Path(__file__).resolve().parents[3] / 'tools/package-delivery.py'
specification = spec_from_file_location('delivery_packaging', MODULE_PATH)
packaging = module_from_spec(specification)
specification.loader.exec_module(packaging)


def test_source_manifest_includes_pwa_tests_and_deployment_but_not_secrets(tmp_path):
    required = ['README.md', '.dockerignore', '.github/workflows/ci.yml', 'apps/mobile/vitest.config.mts', 'apps/mobile/vitest.e2e.config.mts',
                'apps/mobile/vite.config.ts', 'apps/mobile/offlineFiles.ts',
                'apps/mobile/public/sw.js', 'apps/mobile/public/manifest.webmanifest', 'apps/mobile/public/icons/icon-192.png',
                'apps/mobile/e2e/server.ts', 'apps/mobile/src/App.vue', 'apps/mobile/tests/account.test.ts',
                'deploy/docker/Dockerfile', 'deploy/docker/compose.yml', 'deploy/docker/Caddyfile.compose',
                'services/api/app/main.py', 'services/api/tests/test_packaging.py', 'services/api/requirements.docker.txt',
                'apps/android-shell/AndroidManifest.xml', 'apps/android-shell/java/io/github/engineemomo/yixu/MainActivity.java',
                'apps/android-shell/res/values/strings.xml', 'tools/android/build-apk.py']
    private = ['deploy/docker/secrets/access-token.txt', 'deploy/docker/.env', 'services/local-models/models/weight.safetensors',
               'services/local-models/fashn-vton/evaluation/private.png', 'services/api/app/data.sqlite3',
               'apps/mobile/tests/node_modules/dependency.js', 'apps/mobile/src/private.key', 'services/api/tests/cached.pyc',
               # An exported image and a data-volume backup are made next to the compose files (docs/deploy-server.md, docs/docker-deployment.md).
               'deploy/docker/yixu-image.tar', 'deploy/docker/backups/yixu-data.tgz', 'deploy/docker/yixu-data.tgz',
               # The key an Android package is signed with, its password, the downloaded Android tools and a finished package.
               '.data/android/signing.keystore', '.data/android/signing-password.txt', 'apps/android-shell/release.jks',
               '.cache/android/sdk/platforms/android-34/android.jar', 'artifacts/android/yixu-0.1.0.apk']
    for name in required + private:
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'isolated fixture')
    entries = packaging.source_entries(tmp_path)
    names = {name for _, name in entries}
    assert names == set(required)
    result = packaging.archive(tmp_path / 'source.zip', entries)
    assert result['files'] == len(required)
    with zipfile.ZipFile(tmp_path / 'source.zip') as package:
        assert set(package.namelist()) == set(required)


def test_build_files_remain_packagable_under_a_dist_directory(tmp_path):
    build = tmp_path / 'apps/mobile/dist/build/h5'
    build.mkdir(parents=True)
    (build / 'index.html').write_text('fixture', encoding='utf-8')
    assert [path.name for path in packaging.files(build, build)] == ['index.html']


def test_current_source_manifest_has_all_required_delivery_files():
    names = {name for _, name in packaging.source_entries()}
    assert {'apps/mobile/public/sw.js', 'apps/mobile/offlineFiles.ts', 'apps/mobile/e2e/vault.e2e.ts', 'apps/mobile/vitest.config.mts',
            'apps/mobile/vitest.e2e.config.mts', 'deploy/docker/Dockerfile', 'deploy/docker/compose.yml', 'services/api/requirements.docker.txt', '.dockerignore',
            'apps/android-shell/AndroidManifest.xml', 'apps/android-shell/java/io/github/engineemomo/yixu/Bridge.java', 'apps/android-shell/res/xml/network_security_config.xml',
            'tools/android/build-apk.py', 'apps/mobile/e2e/android-shell.e2e.ts'} <= names
    assert not any('/secrets/' in name or name.endswith('.db') or Path(name).name.startswith('.env') for name in names)
    assert not any(name.startswith(('.data/', '.cache/', 'artifacts/')) or name.endswith(('.keystore', '.jks', '.apk')) or 'signing-password' in name for name in names)


def test_image_decoder_pin_is_consistent_in_runtime_and_docker_locks():
    from PIL import __version__
    root = MODULE_PATH.parent.parent
    plain = (root / 'services/api/requirements.lock').read_text(encoding='utf-8')
    docker = (root / 'services/api/requirements.docker.txt').read_text(encoding='utf-8')
    assert 'pillow==13.0.0\n' in plain
    assert 'pillow==13.0.0 \\' in docker
    assert 'pillow==12.' not in docker
    assert __version__ == '13.0.0'
