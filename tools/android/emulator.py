"""A test phone on this computer: Google's Android emulator with a system image that get-sdk.py --for-testing fetched.

    python tools/android/emulator.py run   [--android 34]     starts the phone and stays until it is closed (Ctrl+C); it shows no window
    python tools/android/emulator.py ready [--android 34] [--apk artifacts/android/yixu-0.2.1-debug.apk]
                                                              waits until Android is up, installs the package, prints what the tests need
    python tools/android/emulator.py stop  [--android 34]

Run "run" in one window and "ready" in another. The phone is made at the first run. It and everything it writes are below
.cache/android/ of this project: nothing goes into the Windows profile. Its adb talks on a port of its own (5038), so Android Studio
or another emulator on this computer is not disturbed.

The emulator needs the computer's help to be fast (on Windows: the feature "Windows 虚拟机监控程序平台"); without it the emulator
says so and stops. This tool switches nothing on.
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HOME = ROOT / '.cache' / 'android'
ADB_PORT = 5038
ANDROID = {29: '10', 32: '12L', 33: '13', 34: '14', 36: '16'}
BOOT_PATIENCE = 600


class Failed(Exception):
    """Something the person has to know about. The text is all that is shown."""


def say(text: str) -> None:
    print(text, flush=True)


def tool(*parts: str) -> Path:
    path = HOME.joinpath('sdk', *parts)
    path = path.with_name(path.name + '.exe') if os.name == 'nt' else path
    if not path.is_file():
        raise Failed(f'找不到 {path}。先运行 python tools/android/get-sdk.py --for-testing')
    return path


def environment(home: Path = HOME) -> dict[str, str]:
    """The emulator and adb of this project only: their own folders and their own adb server."""
    user = home / 'home' / '.android'
    return {**os.environ, 'ANDROID_SDK_ROOT': str(home / 'sdk'), 'ANDROID_HOME': str(home / 'sdk'), 'ANDROID_SDK_HOME': str(home / 'home'), 'ANDROID_USER_HOME': str(user),
            'ANDROID_EMULATOR_HOME': str(user), 'ANDROID_AVD_HOME': str(user / 'avd'), 'ANDROID_ADB_SERVER_PORT': str(ADB_PORT), 'ADB_MDNS': '0', 'ADB_MDNS_OPENSCREEN': '0'}


def name(api: int) -> str:
    return f'yixu{api}'


def port(api: int) -> int:
    """The emulator's own port, one per Android version, so that two versions can run side by side. adb calls the phone emulator-PORT."""
    return 5554 + 2 * (api - 19)


def serial(api: int) -> str:
    return f'emulator-{port(api)}'


def phone(api: int, home: Path = HOME) -> Path:
    """Writes the two files that make an emulator's phone, if they are not there: a 1080 x 2400 screen, 3 GB of memory, cameras that show a made-up scene.

    Both cameras: the camera app of Android 10 does not start on a phone that has no front camera."""
    if api not in ANDROID:
        raise Failed(f'没有准备 Android 接口版本 {api}。可以选：{"、".join(map(str, ANDROID))}。')
    image = Path('system-images') / f'android-{api}' / 'default' / 'x86_64'
    if not (home / 'sdk' / image / 'system.img').is_file():
        raise Failed(f'还没有 Android {ANDROID[api]} 的系统镜像。先运行 python tools/android/get-sdk.py --for-testing --android {api}')
    avds = home / 'home' / '.android' / 'avd'
    folder = avds / f'{name(api)}.avd'
    if (folder / 'config.ini').is_file() and (avds / f'{name(api)}.ini').is_file():
        return folder
    folder.mkdir(parents=True, exist_ok=True)
    (avds / f'{name(api)}.ini').write_text(f'avd.ini.encoding=UTF-8\npath={folder}\ntarget=android-{api}\n', encoding='utf-8')
    config = {
        'AvdId': name(api), 'PlayStore.enabled': 'false', 'abi.type': 'x86_64', 'avd.ini.displayname': name(api), 'avd.ini.encoding': 'UTF-8',
        'disk.dataPartition.size': '4G', 'fastboot.forceColdBoot': 'yes', 'hw.accelerometer': 'yes', 'hw.audioInput': 'no', 'hw.audioOutput': 'no',
        'hw.battery': 'yes', 'hw.camera.back': 'emulated', 'hw.camera.front': 'emulated', 'hw.cpu.arch': 'x86_64', 'hw.cpu.ncore': '4', 'hw.dPad': 'no',
        'hw.gps': 'no', 'hw.gpu.enabled': 'yes', 'hw.gpu.mode': 'swiftshader_indirect', 'hw.keyboard': 'yes', 'hw.lcd.density': '420',
        'hw.lcd.height': '2400', 'hw.lcd.width': '1080', 'hw.mainKeys': 'no', 'hw.ramSize': '3072', 'hw.sdCard': 'no', 'hw.sensors.orientation': 'yes',
        'hw.trackBall': 'no', 'image.sysdir.1': f'{image}{os.sep}', 'tag.display': 'Default', 'tag.id': 'default', 'vm.heapSize': '256',
    }
    (folder / 'config.ini').write_text(''.join(f'{key}={value}\n' for key, value in config.items()), encoding='utf-8')
    return folder


def adb(api: int, *args: str | Path, patience: float = 60) -> subprocess.CompletedProcess:
    return subprocess.run([str(tool('platform-tools', 'adb')), '-s', serial(api), *map(str, args)], capture_output=True, text=True, encoding='utf-8', errors='replace', env=environment(), timeout=patience)


def other_key(said: str) -> str:
    """The name of the app, when adb refused a package because the app on the phone is signed with another key. Otherwise nothing."""
    found = re.search(r'INSTALL_FAILED_UPDATE_INCOMPATIBLE: (?:Existing package|Package) ([\w.]+) signatures do not match', said)
    return found.group(1) if found else ''


def run(api: int) -> int:
    phone(api)
    say(f'启动 Android {ANDROID[api]} 的模拟器（{serial(api)}），不显示窗口。按 Ctrl+C 关掉它。')
    # Drawn by the processor, so that it also runs where there is no screen or no usable graphics card. Nothing is sent to Google about its use.
    command = [str(tool('emulator', 'emulator')), '-avd', name(api), '-port', str(port(api)), '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot', '-no-metrics',
               '-gpu', 'swiftshader_indirect', '-netdelay', 'none', '-netspeed', 'full']
    try:
        return subprocess.call(command, env=environment())
    except KeyboardInterrupt:
        return 0


def ready(api: int, package: Path | None) -> None:
    if package is not None and not package.is_file():
        raise Failed(f'找不到安装包 {package}。')
    end = time.monotonic() + BOOT_PATIENCE
    say(f'等 {serial(api)} 起来……')
    while True:
        # Up means: Android says it has started, and its list of apps answers.
        try:
            up = adb(api, 'shell', 'getprop', 'sys.boot_completed').stdout.strip() == '1' and adb(api, 'shell', 'pm', 'path', 'android').stdout.startswith('package:')
        except subprocess.TimeoutExpired:
            up = False
        if up:
            break
        if time.monotonic() > end:
            raise Failed(f'{serial(api)} 等了 {BOOT_PATIENCE // 60} 分钟还没有起来。它是在另一个窗口里用 run 启动的吗？')
        time.sleep(2)
    version = adb(api, 'shell', 'getprop', 'ro.build.version.release').stdout.strip()
    say(f'手机已经就绪：{serial(api)}（Android {version}）')
    if package is not None:
        done = adb(api, 'install', '-r', package, patience=300)
        app = other_key(done.stdout + done.stderr)
        if app:
            # The package for testing and the real one have a key each, so one does not install over the other. This is a test phone:
            # what the app on it holds is not kept.
            say(f'手机上的 {app} 是用另一把钥匙签名的（测试用的包和正式的包各有一把），先把它卸载。')
            adb(api, 'uninstall', app)
            done = adb(api, 'install', '-r', package, patience=300)
        if 'Success' not in done.stdout:
            raise Failed(f'安装没有成功：\n{(done.stdout + done.stderr).strip()}')
        say(f'装上了 {package.name}')
    say('')
    say('跑安卓应用的测试（PowerShell，在 apps/mobile 文件夹里；要装的是 --debuggable 打出来的包）：')
    say(f'  $env:YIXU_ANDROID = "{serial(api)}"; $env:YIXU_ADB = "{tool("platform-tools", "adb")}"; $env:ANDROID_ADB_SERVER_PORT = "{ADB_PORT}"')
    say('  npx vitest run --config vitest.e2e.config.mts e2e/android-shell.e2e.ts')


def stop(api: int) -> None:
    try:
        done = adb(api, 'emu', 'kill')
    except subprocess.TimeoutExpired:
        raise Failed(f'{serial(api)} 没有回答。') from None
    say(f'{serial(api)} 关掉了。' if done.returncode == 0 else f'{serial(api)} 没有在运行。')
    # The adb server of this project goes with its last phone. Another adb on this computer has another port and is not touched.
    listed = subprocess.run([str(tool('platform-tools', 'adb')), 'devices'], capture_output=True, text=True, env=environment(), timeout=60).stdout
    if not any(line.split()[0] != serial(api) for line in listed.splitlines()[1:] if line.strip()):
        subprocess.run([str(tool('platform-tools', 'adb')), 'kill-server'], capture_output=True, env=environment(), timeout=60)


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')  # type: ignore[union-attr]  # a file or a pipe takes UTF-8 whatever the code page
    except (AttributeError, ValueError):
        pass
    parser = argparse.ArgumentParser(description='在这台电脑上开一部测试用的 Android 手机（Google 的模拟器）。')
    parser.add_argument('what', choices=['run', 'ready', 'stop'], help='run：启动并一直开着；ready：等它起来、装上安装包；stop：关掉')
    parser.add_argument('--android', type=int, default=34, metavar='接口版本', help='Android 的接口版本：29、32、33、34、36（默认 34，即 Android 14）')
    parser.add_argument('--apk', type=Path, help='和 ready 一起用：装上这个安装包')
    args = parser.parse_args()
    try:
        if args.android not in ANDROID:
            raise Failed(f'没有准备 Android 接口版本 {args.android}。可以选：{"、".join(map(str, ANDROID))}。')
        if args.what == 'run':
            raise SystemExit(run(args.android))
        if args.what == 'ready':
            ready(args.android, args.apk)
        else:
            stop(args.android)
    except Failed as error:
        raise SystemExit(str(error))


if __name__ == '__main__':
    main()
