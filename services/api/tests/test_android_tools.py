"""The two helpers around the Android build: fetching Google's tools (tools/android/get-sdk.py) and the test phone
(tools/android/emulator.py). Nothing here goes to the network or starts an emulator: the server and the archives are made up."""
from __future__ import annotations

import argparse
import hashlib
import io
import re
import zipfile
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]


def load(name: str):
    specification = spec_from_file_location(name.replace('-', '_'), ROOT / 'tools' / 'android' / f'{name}.py')
    module = module_from_spec(specification)
    # A dataclass looks its module up by name while it is being made.
    import sys
    sys.modules[specification.name] = module
    specification.loader.exec_module(module)
    return module


get_sdk, emulator = load('get-sdk'), load('emulator')


def archive(files: dict[str, bytes], links: tuple[str, ...] = ()) -> bytes:
    """A zip as Google's are: one folder with files in it."""
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, 'w', zipfile.ZIP_DEFLATED) as package:
        for name, content in files.items():
            member = zipfile.ZipInfo(name)
            if name in links:
                member.external_attr = 0o120777 << 16
            package.writestr(member, content)
    return packed.getvalue()


def part(content: bytes, place: str = 'build-tools/36.0.0', file: str = 'tools.zip'):
    return get_sdk.Part(file, len(content), hashlib.sha1(content).hexdigest(), hashlib.sha256(content).hexdigest(), place, '测试用的工具')  # noqa: S324


class Server:
    """Hands out pieces of files as Google's server does, and can be told to fail."""

    def __init__(self, files: dict[str, bytes], fail_every: int = 0, down: bool = False):
        self.files, self.fail_every, self.down, self.asked = files, fail_every, down, []

    def __call__(self, address: str, first: int, last: int) -> bytes:
        self.asked.append((address, first, last))
        if self.down or self.fail_every and len(self.asked) % self.fail_every == 0:
            raise OSError('the connection broke')
        assert address.startswith(get_sdk.BASE)
        return self.files[address[len(get_sdk.BASE):]][first:last + 1]


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    monkeypatch.setattr(get_sdk.time, 'sleep', lambda seconds: None)
    monkeypatch.setattr(get_sdk, 'PIECE', 1000)


def test_a_file_is_fetched_in_pieces_and_checked(tmp_path):
    content = bytes(range(256)) * 40 + b'end'
    wanted = part(content)
    server = Server({'tools.zip': content}, fail_every=3)
    whole = get_sdk.fetch(wanted, tmp_path, server)
    assert whole == tmp_path / 'tools.zip' and whole.read_bytes() == content
    assert not (tmp_path / 'tools.zip.part').exists()
    # Every third request broke, and the same piece was asked for again.
    assert len(server.asked) > len(content) // 1000 + 1
    assert [(first, last) for _, first, last in server.asked][:4] == [(0, 999), (1000, 1999), (2000, 2999), (2000, 2999)]
    # A file that is here and right is not fetched again.
    again = Server({})
    assert get_sdk.fetch(wanted, tmp_path, again) == whole and again.asked == []


def test_a_broken_download_goes_on_where_it_stopped(tmp_path):
    content = bytes(range(256)) * 20
    wanted = part(content)
    down = Server({'tools.zip': content}, down=True)
    with pytest.raises(get_sdk.Failed, match='再运行一次，会接着下载'):
        get_sdk.fetch(wanted, tmp_path, down)
    assert len(down.asked) == get_sdk.TRIES
    (tmp_path / 'tools.zip.part').write_bytes(content[:2500])
    server = Server({'tools.zip': content})
    assert get_sdk.fetch(wanted, tmp_path, server).read_bytes() == content
    assert server.asked[0][1:] == (2500, 3499)


def test_a_file_that_is_not_googles_is_deleted_and_never_unpacked(tmp_path):
    content = archive({'android-16/aapt2.exe': b'the real tool'})
    other = archive({'android-16/aapt2.exe': b'something else'}) + b'!' * 10
    other = other[:len(content)].ljust(len(content), b'!')
    wanted = part(content)
    with pytest.raises(get_sdk.Failed, match='校验值不一样，已经删掉'):
        get_sdk.fetch(wanted, tmp_path / 'downloads', Server({'tools.zip': other}))
    assert list((tmp_path / 'downloads').iterdir()) == []
    # One that lies there already from somewhere else is not taken either.
    (tmp_path / 'downloads' / 'tools.zip').write_bytes(other)
    assert get_sdk.fetch(wanted, tmp_path / 'downloads', Server({'tools.zip': content})).read_bytes() == content
    # A part file that is longer than the whole is thrown away.
    (tmp_path / 'downloads' / 'tools.zip').unlink()
    (tmp_path / 'downloads' / 'tools.zip.part').write_bytes(content + b'more')
    assert get_sdk.fetch(wanted, tmp_path / 'downloads', Server({'tools.zip': content})).read_bytes() == content


def test_unpacking_puts_the_one_folder_in_its_place(tmp_path):
    sdk = tmp_path / 'sdk'
    content = archive({'android-16/': b'', 'android-16/aapt2.exe': b'tool', 'android-16/lib/d8.jar': b'jar'})
    wanted = part(content)
    (tmp_path / 'tools.zip').write_bytes(content)
    assert get_sdk.there(wanted, sdk) == ''
    get_sdk.unpack(tmp_path / 'tools.zip', wanted, sdk)
    place = sdk / 'build-tools' / '36.0.0'
    assert sorted(path.relative_to(place).as_posix() for path in place.rglob('*') if path.is_file()) == [get_sdk.MARK, 'aapt2.exe', 'lib/d8.jar']
    assert (place / 'lib' / 'd8.jar').read_bytes() == b'jar' and get_sdk.there(wanted, sdk) == 'ours'
    assert not (sdk / 'build-tools' / '36.0.0.incoming').exists()
    # Another version in the same place is replaced whole: nothing of the old one stays.
    newer = archive({'android-17/aapt2.exe': b'newer tool'})
    (tmp_path / 'newer.zip').write_bytes(newer)
    assert get_sdk.there(part(newer), sdk) == 'other'
    get_sdk.unpack(tmp_path / 'newer.zip', part(newer), sdk)
    assert sorted(path.name for path in place.rglob('*') if path.is_file()) == [get_sdk.MARK, 'aapt2.exe'] and (place / 'aapt2.exe').read_bytes() == b'newer tool'
    # A folder that somebody else put there has no mark.
    (sdk / 'platforms' / 'android-34').mkdir(parents=True)
    assert get_sdk.there(part(content, 'platforms/android-34'), sdk) == 'other'


@pytest.mark.parametrize('files,links', [
    ({'android-16/a.txt': b'a', '../outside.txt': b'x'}, ()),
    ({'android-16/a.txt': b'a', 'android-16/../../outside.txt': b'x'}, ()),
    ({'android-16/a.txt': b'a', 'android-16/C:/outside.txt': b'x'}, ()),
    ({'android-16/a.txt': b'a', 'android-16\\..\\outside.txt': b'x'}, ()),
    ({'android-16/a.txt': b'a', 'android-16/link': b'/etc/passwd'}, ('android-16/link',)),
    ({'android-16/a.txt': b'a', 'second/b.txt': b'b'}, ()),
    ({'/android-16/a.txt': b'a'}, ()),
])
def test_an_archive_that_reaches_outside_its_folder_is_not_unpacked(tmp_path, files, links):
    sdk = tmp_path / 'sdk'
    kept = sdk / 'build-tools' / '36.0.0'
    kept.mkdir(parents=True)
    (kept / 'aapt2.exe').write_bytes(b'the one that works')
    content = archive(files, links)
    (tmp_path / 'tools.zip').write_bytes(content)
    with pytest.raises(get_sdk.Failed):
        get_sdk.unpack(tmp_path / 'tools.zip', part(content), sdk)
    # What was there is still there, and nothing was written beside it.
    assert (kept / 'aapt2.exe').read_bytes() == b'the one that works'
    assert not list(tmp_path.rglob('outside.txt')) and not (tmp_path.parent / 'outside.txt').exists()
    with pytest.raises(get_sdk.Failed, match='不动这个文件夹'):
        get_sdk.remove(tmp_path, sdk)


class Keyboard:
    def __init__(self, there: bool):
        self.there = there

    def isatty(self) -> bool:
        return self.there


def options(home: Path, **given) -> argparse.Namespace:
    return argparse.Namespace(**{'for_testing': False, 'android': [34], 'accept_licence': False, 'again': False, 'to': home, **given})


def test_nothing_is_fetched_before_the_terms_are_agreed_to(tmp_path, monkeypatch, capsys):
    tools, platform = archive({'android-16/aapt2.exe': b'tool'}), archive({'android-34/android.jar': b'jar'})
    monkeypatch.setattr(get_sdk, 'WINDOWS', True)
    monkeypatch.setattr(get_sdk, 'BUILD', (part(tools, 'build-tools/36.0.0', 'tools.zip'), part(platform, 'platforms/android-34', 'platform.zip')))
    server = Server({'tools.zip': tools, 'platform.zip': platform})
    # No keyboard to ask on, and no word given beforehand: nothing happens.
    monkeypatch.setattr(get_sdk.sys, 'stdin', Keyboard(False))
    with pytest.raises(get_sdk.Failed, match='--accept-licence'):
        get_sdk.get(options(tmp_path), server)
    # Asked, and the answer is not a plain yes.
    monkeypatch.setattr(get_sdk.sys, 'stdin', Keyboard(True))
    for answer in ('', 'y', 'no', '是'):
        with pytest.raises(get_sdk.Failed, match='没有同意条款，什么也没有下载'):
            get_sdk.get(options(tmp_path), server, lambda question: answer)
    assert server.asked == [] and not (tmp_path / 'sdk').exists() and not (tmp_path / 'downloads').exists()
    shown = capsys.readouterr().out
    assert 'Android Software Development Kit License Agreement' in shown and get_sdk.TERMS in shown and get_sdk.TERMS == 'https://developer.android.com/studio/terms'

    get_sdk.get(options(tmp_path), server, lambda question: ' YES ')
    assert (tmp_path / 'sdk' / 'build-tools' / '36.0.0' / 'aapt2.exe').read_bytes() == b'tool'
    assert (tmp_path / 'sdk' / 'platforms' / 'android-34' / 'android.jar').read_bytes() == b'jar'
    # A second run finds everything and asks for nothing, neither the server nor the person.
    quiet = Server({})
    get_sdk.get(options(tmp_path), quiet, lambda question: pytest.fail('asked again'))
    assert quiet.asked == [] and '不用下载' in capsys.readouterr().out
    # A folder that this tool did not put there is left alone, and said so; --again replaces it.
    (tmp_path / 'sdk' / 'platforms' / 'android-34' / get_sdk.MARK).unlink()
    get_sdk.get(options(tmp_path), quiet, lambda question: pytest.fail('asked again'))
    assert '不是这个工具放的，没有动' in capsys.readouterr().out and quiet.asked == []
    get_sdk.get(options(tmp_path, again=True, accept_licence=True), server)
    assert get_sdk.there(get_sdk.BUILD[1], tmp_path / 'sdk') == 'ours'


def test_which_files_are_wanted(monkeypatch):
    assert get_sdk.wanted(options(Path('.'))) == list(get_sdk.BUILD)
    testing = get_sdk.wanted(options(Path('.'), for_testing=True, android=[29, 34, 29]))
    assert testing == [*get_sdk.BUILD, *get_sdk.TESTING, get_sdk.IMAGES[29], get_sdk.IMAGES[34]]
    with pytest.raises(get_sdk.Failed, match='没有准备 Android 接口版本 30'):
        get_sdk.wanted(options(Path('.'), for_testing=True, android=[30]))
    with pytest.raises(get_sdk.Failed, match='要和 --for-testing 一起用'):
        get_sdk.wanted(options(Path('.'), android=[29]))
    monkeypatch.setattr(get_sdk, 'WINDOWS', False)
    with pytest.raises(get_sdk.Failed, match='Windows 用的工具'):
        get_sdk.get(options(Path('.')), Server({}))


def test_the_list_names_googles_files_exactly():
    parts = [*get_sdk.BUILD, *get_sdk.TESTING, *get_sdk.IMAGES.values()]
    assert get_sdk.BASE == 'https://dl.google.com/android/repository/'
    for one in parts:
        assert re.fullmatch(r'(sys-img/android/)?[A-Za-z0-9_.\-]+\.zip', one.file), one.file
        assert re.fullmatch(r'[0-9a-f]{40}', one.sha1) and re.fullmatch(r'[0-9a-f]{64}', one.sha256) and one.size > 1024 * 1024
        assert not Path(one.place).is_absolute() and '..' not in Path(one.place).parts
    assert len({one.place for one in parts}) == len(parts) == len({one.file for one in parts}) == len({one.sha256 for one in parts})
    for api, one in get_sdk.IMAGES.items():
        assert one.place == f'system-images/android-{api}/default/x86_64' and f'x86_64-{api}_' in one.file
    # What the build tool looks for is what this tool fetches, and the test phone knows the same Android versions.
    build = (ROOT / 'tools' / 'android' / 'build-apk.py').read_text(encoding='utf-8')
    assert get_sdk.BUILD[1].place == 'platforms/android-34' and 'TARGET_SDK = 34' in build
    assert get_sdk.BUILD[0].place.startswith('build-tools/')
    assert set(emulator.ANDROID) == set(get_sdk.IMAGES)


def test_a_package_signed_with_another_key_is_told_from_other_refusals():
    # What adb says on Android 14 and later, and before it. Only this refusal leads to the app on the test phone being removed.
    newer = 'adb: failed to install yixu.apk: Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package io.github.engineemomo.yixu signatures do not match newer version; ignoring!]'
    older = 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Package com.example.yixu signatures do not match previously installed version; ignoring!]'
    assert emulator.other_key(newer) == 'io.github.engineemomo.yixu' and emulator.other_key(older) == 'com.example.yixu'
    for said in ('Success', '', 'Failure [INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected: Update version code 99 is older than current 100]',
                 'Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]', 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Package x;rm -rf / signatures do not match]'):
        assert emulator.other_key(said) == ''


def test_the_test_phone_lives_inside_the_project(tmp_path):
    with pytest.raises(emulator.Failed, match='get-sdk.py --for-testing --android 34'):
        emulator.phone(34, tmp_path)
    with pytest.raises(emulator.Failed, match='没有准备'):
        emulator.phone(30, tmp_path)
    image = tmp_path / 'sdk' / 'system-images' / 'android-34' / 'default' / 'x86_64'
    image.mkdir(parents=True)
    (image / 'system.img').write_bytes(b'image')
    folder = emulator.phone(34, tmp_path)
    assert folder == tmp_path / 'home' / '.android' / 'avd' / 'yixu34.avd'
    pointer = (folder.parent / 'yixu34.ini').read_text(encoding='utf-8')
    assert f'path={folder}\n' in pointer and 'target=android-34\n' in pointer
    config = dict(line.split('=', 1) for line in (folder / 'config.ini').read_text(encoding='utf-8').splitlines())
    assert Path(config['image.sysdir.1']) == Path('system-images/android-34/default/x86_64') and config['PlayStore.enabled'] == 'false'
    assert (config['hw.lcd.width'], config['hw.lcd.height'], config['hw.camera.back'], config['hw.camera.front']) == ('1080', '2400', 'emulated', 'emulated')
    # A phone that is there is kept as it is: what was set by hand stays.
    (folder / 'config.ini').write_text('hw.ramSize=4096\n', encoding='utf-8')
    assert emulator.phone(34, tmp_path) == folder and (folder / 'config.ini').read_text(encoding='utf-8') == 'hw.ramSize=4096\n'

    surroundings = emulator.environment(tmp_path)
    for key in ('ANDROID_SDK_ROOT', 'ANDROID_HOME', 'ANDROID_SDK_HOME', 'ANDROID_USER_HOME', 'ANDROID_EMULATOR_HOME', 'ANDROID_AVD_HOME'):
        assert Path(surroundings[key]).is_relative_to(tmp_path), key
    # An adb server of its own, so that the one of Android Studio (5037) is left alone; and no looking for phones on the network.
    assert surroundings['ANDROID_ADB_SERVER_PORT'] == '5038' and surroundings['ADB_MDNS'] == '0'
    ports = [emulator.port(api) for api in emulator.ANDROID]
    assert len(set(ports)) == len(ports) and all(5554 <= one <= 5682 and one % 2 == 0 for one in ports)
    assert emulator.serial(34) == 'emulator-5584'
    assert emulator.HOME == ROOT / '.cache' / 'android'
