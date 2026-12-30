"""Fetch the parts of the Android SDK that tools/android/build-apk.py needs, straight from Google.

    python tools/android/get-sdk.py                    what a build needs: about 120 MB to fetch
    python tools/android/get-sdk.py --for-testing      also adb, the emulator and the Android 14 system image: about 1.2 GB more
    python tools/android/get-sdk.py --for-testing --android 29 33     other Android versions to test on

Every file is named here with its size and SHA-1 as Google's own lists give them (repository2-3.xml and sys-img/android/sys-img2-3.xml
under https://dl.google.com/android/repository/), and with the SHA-256 of that same file. A file that differs is deleted and not unpacked.
Everything goes below .cache/android/ of this project, which git never sees. Nothing is installed into Windows, and nothing outside
that folder is changed.

The tools are Google's and come under Google's terms, the Android Software Development Kit License Agreement
(https://developer.android.com/studio/terms). Nothing is fetched before you have agreed to them.

The archives listed here are the ones for Windows. On another system install build-tools and platforms;android-34 with Android Studio
or sdkmanager, and give that folder to build-apk.py with --sdk.
"""
from __future__ import annotations

import argparse
import hashlib
import http.client
import os
import shutil
import stat
import sys
import time
import urllib.error
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BASE = 'https://dl.google.com/android/repository/'
TERMS = 'https://developer.android.com/studio/terms'
# A file is asked for in pieces: a connection that stops answering costs one piece, and a second run goes on where the first one stopped.
PIECE = 8 * 1024 * 1024
TRIES = 6
WAIT = 30
WINDOWS = os.name == 'nt'


@dataclass(frozen=True)
class Part:
    file: str    # below BASE
    size: int
    sha1: str    # as in Google's list
    sha256: str  # of the same file
    place: str   # the folder below the SDK that the one folder inside the archive becomes
    what: str

    @property
    def name(self) -> str:
        return self.file.rsplit('/', 1)[-1]


def image(file: str, size: int, sha1: str, sha256: str, api: int, android: str) -> Part:
    return Part(f'sys-img/android/{file}', size, sha1, sha256, f'system-images/android-{api}/default/x86_64', f'Android {android} 的系统镜像')


BUILD = (
    Part('build-tools_r36_windows.zip', 58_699_878, 'f16ccffd34de8790dede813a6c7d8e2c11a27b50', 'aa1095cb14d83e483818a748a2c06faaeb8e601561b06a356a119a1b2ca280d3', 'build-tools/36.0.0', '打包工具（build-tools 36.0.0）'),
    Part('platform-34-ext7_r03.zip', 63_180_081, '1f2e9478d6a7601425ceaa553311dc43191f103d', '16fdb74c55e59ae3ef52def135aec713508467bd56d7dabcd8c9be31fa8b20f3', 'platforms/android-34', 'Android 14 的接口（platforms;android-34）'),
)
TESTING = (
    Part('platform-tools_r37.0.3-win.zip', 8_188_601, '7fea85bc18d0480bc81d3603952d666f49496e5a', '89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d', 'platform-tools', 'adb（platform-tools 37.0.3）'),
    Part('emulator-windows_x64-16970787.zip', 456_613_348, '7599293267e61ce67423f87848ff8219da09258b', 'd069eab462ea1da4a18e21b0887c4f95ea240ffba26a1760db056a6f1b0c0338', 'emulator', '模拟器（emulator 37.3.10）'),
)
# The plain images without Google's apps. Their system web view is as old as the image: Chrome 74 on Android 10, 113 on Android 14.
IMAGES = {
    29: image('x86_64-29_r08-windows.zip', 689_676_765, 'e4b798d6fcddff90d528d74ef22ce3dd4a2ca798', 'b5c3fda1f4b4931c30518d342e4ad5f7464945e0cdced3538d4ff2e12f7bf201', 29, '10'),
    32: image('x86_64-32_r02.zip', 667_541_890, '238452e27d6854d153b6ed119fa783189598eac4', '909e42c2b1f0966bbe135db2bd2e5c54e9ca40c70cf414739cea653a9fe28f42', 32, '12L'),
    33: image('x86_64-33_r02.zip', 694_005_732, 'd4698590184a21fe1e8754284130ad3006b5fc79', '297a7384ceb7a3d050d78c98c11e166dd3985ccb72bfa6d13b56b71a4aa5bc22', 33, '13'),
    34: image('x86_64-34_r04.zip', 720_747_116, '5f6a249f9bc3b1b4c459b13ce2eb646c9680bed1', 'b57f6386af25b0fe5488e77196b43c03778c6760e6f4311611d090391b9cb2b3', 34, '14'),
    36: image('x86_64-36_r02.zip', 844_217_077, '829c076e8ff448a336097ae25a355b495ba36e2c', 'e1b9d9fb665001ef27b16e57d8762a2d54aec6bff617e17506edb8676667b9da', 36, '16'),
}
# Written into a folder that this tool unpacked: the archive it came from. A folder without it is left alone.
MARK = '.fetched-by-get-sdk'


class Failed(Exception):
    """Something the person has to know about. The text is all that is shown."""


def say(text: str) -> None:
    print(text, flush=True)


def megabytes(size: int) -> str:
    return f'{size / 1024 / 1024:.0f} MB'


def matches(path: Path, part: Part) -> bool:
    """Whether a file is, byte for byte, the one Google published."""
    if not path.is_file() or path.stat().st_size != part.size:
        return False
    one, two = hashlib.sha1(), hashlib.sha256()  # noqa: S324 - SHA-1 is what Google's list gives; SHA-256 is checked beside it
    with path.open('rb') as file:
        while block := file.read(4 * 1024 * 1024):
            one.update(block)
            two.update(block)
    return one.hexdigest() == part.sha1 and two.hexdigest() == part.sha256


def piece(address: str, first: int, last: int) -> bytes:
    """The bytes first..last of a file on the server."""
    request = urllib.request.Request(address, headers={'Range': f'bytes={first}-{last}'})
    with urllib.request.urlopen(request, timeout=WAIT) as answer:  # noqa: S310 - the address is BASE, an https address, plus a name from this file
        if answer.status != 206:
            raise Failed(f'服务器没有按段给文件（回答 {answer.status}）。')
        data = answer.read()
    if len(data) != last - first + 1:
        raise OSError('the piece came short')
    return data


def fetch(part: Part, folder: Path, read=piece) -> Path:
    """The archive, checked. A download that was broken off goes on where it stopped."""
    folder.mkdir(parents=True, exist_ok=True)
    whole, partial = folder / part.name, folder / f'{part.name}.part'
    if matches(whole, part):
        say(f'  {part.name}：已经下载过，核对无误')
        return whole
    whole.unlink(missing_ok=True)
    done = partial.stat().st_size if partial.is_file() else 0
    if done > part.size:
        partial.unlink()
        done = 0
    say(f'  下载 {part.name}（{megabytes(part.size)}）' + (f'，接着上次的 {megabytes(done)}' if done else ''))
    shown = done * 10 // part.size
    with partial.open('ab') as out:
        while done < part.size:
            last = min(done + PIECE, part.size) - 1
            for attempt in range(TRIES):
                try:
                    data = read(BASE + part.file, done, last)
                    break
                except (OSError, http.client.HTTPException, urllib.error.URLError) as error:
                    problem = error
                    time.sleep(min(2 ** attempt, 10))
            else:
                raise Failed(f'下载 {part.name} 没有成功（{problem}）。检查网络以后再运行一次，会接着下载。')
            out.write(data)
            out.flush()
            done += len(data)
            if done * 10 // part.size > shown:
                shown = done * 10 // part.size
                say(f'    {shown * 10}%')
    if not matches(partial, part):
        partial.unlink()
        raise Failed(f'下载到的 {part.name} 和 Google 公布的大小或校验值不一样，已经删掉。请再运行一次。')
    partial.replace(whole)
    return whole


def remove(folder: Path, sdk: Path) -> None:
    """Deletes a folder of this tool's own SDK folder, and nothing else."""
    if sdk.resolve() not in folder.resolve().parents:
        raise Failed(f'不动这个文件夹：{folder}')
    if folder.exists():
        shutil.rmtree(folder)


def unpack(archive: Path, part: Part, sdk: Path) -> None:
    """Unpacks an archive into its place in the SDK. The archive holds one folder; what is in it becomes the place."""
    place = sdk / part.place
    incoming = place.with_name(place.name + '.incoming')
    remove(incoming, sdk)
    with zipfile.ZipFile(archive) as package:
        members = package.infolist()
        if len({member.filename.split('/', 1)[0] for member in members}) != 1:
            raise Failed(f'{archive.name} 里不是一个文件夹，没有解开。')
        for member in members:
            parts = member.filename.split('/')
            # A name that would lead out of the folder, and a link, have no business in these archives.
            if member.filename.startswith('/') or '\\' in member.filename or ':' in member.filename or '..' in parts or stat.S_ISLNK(member.external_attr >> 16):
                raise Failed(f'{archive.name} 里有不该有的名字，没有解开：{member.filename!r}')
            inside = [name for name in parts[1:] if name]
            if not inside:
                continue
            target = incoming.joinpath(*inside)
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with package.open(member) as source, target.open('xb') as out:
                shutil.copyfileobj(source, out, 1024 * 1024)
            if os.name != 'nt' and member.external_attr >> 16 & 0o111:
                target.chmod(0o755)
    (incoming / MARK).write_text(f'{part.name} {part.sha256}\n', encoding='ascii')
    remove(place, sdk)
    incoming.replace(place)


def there(part: Part, sdk: Path) -> str:
    """'' when the part is not in the SDK; 'ours' when this tool put exactly this version there; 'other' for anything else."""
    place = sdk / part.place
    if not place.is_dir():
        return ''
    mark = place / MARK
    return 'ours' if mark.is_file() and mark.read_text(encoding='ascii', errors='replace').split() == [part.name, part.sha256] else 'other'


def agreed(accepted: bool, ask=input) -> bool:
    say('这些工具是 Google 的，按 Google 的条款提供：')
    say('  Android Software Development Kit License Agreement')
    say(f'  {TERMS}')
    say('下载和使用它们，就是同意这份条款。请先打开上面的地址看一遍。')
    if accepted:
        say('你用 --accept-licence 表示已经看过并且同意。')
        return True
    if not sys.stdin or not sys.stdin.isatty():
        raise Failed('这里没法问你是否同意。看过条款以后，加上 --accept-licence 再运行。')
    return ask('同意就输入 yes 再按回车（输入别的就不下载）：').strip().lower() == 'yes'


def wanted(args: argparse.Namespace) -> list[Part]:
    parts = list(BUILD)
    if args.for_testing:
        unknown = sorted(set(args.android) - set(IMAGES))
        if unknown:
            raise Failed(f'没有准备 Android 接口版本 {unknown[0]} 的系统镜像。可以选：{"、".join(map(str, IMAGES))}（29 是 Android 10，32 是 12L，33 是 13，34 是 14，36 是 16）。')
        parts += list(TESTING) + [IMAGES[api] for api in sorted(set(args.android))]
    elif args.android != [34]:
        raise Failed('--android 要和 --for-testing 一起用。')
    return parts


def get(args: argparse.Namespace, read=piece, ask=input) -> None:
    if not WINDOWS:
        raise Failed('这里列的是 Windows 用的工具。别的系统请用 Android Studio 或 sdkmanager 安装 build-tools 和 platforms;android-34，再用 build-apk.py --sdk 指过去。')
    home = args.to.resolve()
    sdk, downloads = home / 'sdk', home / 'downloads'
    todo = []
    for part in wanted(args):
        state = there(part, sdk)
        if state == 'ours' and not args.again:
            say(f'已经有了：{part.what}')
        elif state == 'other' and not args.again:
            say(f'已经有了，但不是这个工具放的，没有动：{part.what}（{sdk / part.place}）。要换成这里列的版本，加上 --again。')
        else:
            todo.append(part)
    if not todo:
        say(f'不用下载。Android 工具在 {sdk}')
        return
    say(f'要下载 {len(todo)} 个文件，一共 {megabytes(sum(part.size for part in todo))}，放到 {home}')
    if not agreed(args.accept_licence, ask):
        raise Failed('没有同意条款，什么也没有下载。')
    for part in todo:
        say(part.what)
        archive = fetch(part, downloads, read)
        say('  解开')
        try:
            unpack(archive, part, sdk)
        except (OSError, zipfile.BadZipFile) as error:
            raise Failed(f'{part.what} 没有解开（{error}）。如果模拟器或者打包正在用这些工具，先把它们关掉，再运行一次。') from error
    say('')
    say(f'好了。Android 工具在 {sdk}')
    say('下载下来的压缩包留在 downloads 文件夹里，可以删掉。' if not args.for_testing else '下载下来的压缩包留在 downloads 文件夹里；不再重装的话可以删掉。')
    say('下一步：在项目根目录运行 npm run build，再运行 python tools/android/build-apk.py')


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')  # type: ignore[union-attr]  # a file or a pipe takes UTF-8 whatever the code page
    except (AttributeError, ValueError):
        pass
    parser = argparse.ArgumentParser(description='从 Google 下载打 Android 安装包要用的工具，核对以后放进 .cache/android/。')
    parser.add_argument('--for-testing', action='store_true', help='再下载 adb、模拟器和系统镜像，用来在电脑上试装（多 1.2 GB 以上）')
    parser.add_argument('--android', type=int, nargs='+', default=[34], metavar='接口版本', help='和 --for-testing 一起用：要哪些 Android 版本的系统镜像（29、32、33、34、36；默认 34，即 Android 14）')
    parser.add_argument('--accept-licence', action='store_true', help='表示你已经看过并同意 Google 的条款，不再提问')
    parser.add_argument('--again', action='store_true', help='已经有的也重新下载、重新解开')
    parser.add_argument('--to', type=Path, default=ROOT / '.cache' / 'android', help='放在哪里（默认 .cache/android，build-apk.py 也在这里找）')
    try:
        get(parser.parse_args())
    except Failed as error:
        raise SystemExit(str(error))
    except KeyboardInterrupt:
        raise SystemExit('停下了。再运行一次会接着下载。')


if __name__ == '__main__':
    main()
