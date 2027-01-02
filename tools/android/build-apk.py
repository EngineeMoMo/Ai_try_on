"""Pack the web app into an Android package (APK), with Google's own build tools and without Gradle.

The Android app is the web app of apps/mobile, as it is built for the browser (npm run build), inside a thin shell: apps/android-shell.
The steps are the ones every Android build makes, called one by one:

    resources (aapt2) -> Java (javac) -> Android's code format (d8) -> package -> aligned (zipalign) -> signed (apksigner)

The tools are those of the Android SDK. tools/android/get-sdk.py fetches the few that are needed from Google; --sdk names another
SDK that is installed already. A JDK (11 or later) has to be installed.

An Android package must be signed, and a later version installs over an earlier one only when both are signed with the same key.
Without --keystore the key is made here once, in .data/android/, which git never sees. Keep that folder: with another key the app
has to be removed before the new package installs, and removing the app removes the wardrobe that is in it.

A package for testing (--debuggable) lets a computer look into the app. It is signed with a key of its own, so that it can never be
installed over the real app, nor the real package over it.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SHELL = ROOT / 'apps' / 'android-shell'
# The package the Java code is in. The name under which Android knows the app (--app-id) may differ from it.
JAVA_PACKAGE = 'io.github.engineemomo.yixu'
DEFAULT_APP_ID = JAVA_PACKAGE
# Android 10: the first version where an app saves a picture to the photos without asking for a permission.
MIN_SDK, MIN_ANDROID = 29, '10'
# Android 14. The app is built against it and tells Android that it knows its rules.
TARGET_SDK = 34
APP_ID = re.compile(r'[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+')
KEY_ALIAS = 'yixu'


class Failed(Exception):
    """Something the person has to know about. The text is all that is shown."""


def say(text: str) -> None:
    print(text, flush=True)


def run(command: list[str | Path], what: str) -> str:
    """Runs one tool. Its words are shown only when it fails."""
    try:
        done = subprocess.run([str(part) for part in command], capture_output=True, text=True, encoding='utf-8', errors='replace')
    except OSError as error:
        raise Failed(f'{what}：启动不了 {command[0]}（{error}）。') from error
    if done.returncode != 0:
        raise Failed(f'{what}没有成功：\n{(done.stdout + done.stderr).strip()}')
    return done.stdout + done.stderr


def app_id(text: str) -> str:
    """The name under which Android knows the app: small letters, digits and _, in at least two parts with dots between."""
    if not APP_ID.fullmatch(text) or len(text) > 150:
        raise Failed(f'包名“{text}”不能用。要像 com.example.yixu 这样：小写字母、数字和下划线，用点分成至少两段，每段以字母开头。')
    return text


def manifest_for(identifier: str) -> str:
    """The manifest of the shell with the app's name filled in."""
    text = (SHELL / 'AndroidManifest.xml').read_text(encoding='utf-8')
    if '${applicationId}' not in text:
        raise Failed('apps/android-shell/AndroidManifest.xml 里找不到 ${applicationId}。')
    return text.replace('${applicationId}', identifier)


def web_version() -> tuple[str, int]:
    """The version of the web app: the one the app shows and the number by which Android tells newer from older."""
    manifest = json.loads((ROOT / 'apps' / 'mobile' / 'src' / 'manifest.json').read_text(encoding='utf-8'))
    return str(manifest['versionName']), int(manifest['versionCode'])


def tool(folder: Path, name: str) -> Path:
    path = folder / (f'{name}.exe' if os.name == 'nt' else name)
    if not path.is_file():
        raise Failed(f'找不到 {path}。')
    return path


class Sdk:
    """The parts of the Android SDK that a build needs."""

    def __init__(self, root: Path, version: str = '') -> None:
        hint = '先运行 tools/android/get-sdk.py，或者用 --sdk 指到已经装好的 Android SDK。'
        versions = sorted((path for path in (root / 'build-tools').glob(version or '*') if (path / 'lib' / 'd8.jar').is_file()), key=lambda path: [int(part) if part.isdigit() else 0 for part in re.split(r'[.\-]', path.name)])
        if not versions:
            raise Failed(f'{root} 里没有 build-tools{" " + version if version else ""}。{hint}')
        self.tools = versions[-1]
        self.platform = root / 'platforms' / f'android-{TARGET_SDK}' / 'android.jar'
        if not self.platform.is_file():
            raise Failed(f'{root} 里没有 platforms/android-{TARGET_SDK}。{hint}')
        self.aapt2, self.zipalign = tool(self.tools, 'aapt2'), tool(self.tools, 'zipalign')
        self.d8, self.apksigner = self.tools / 'lib' / 'd8.jar', self.tools / 'lib' / 'apksigner.jar'
        # What javac needs to know to take a lambda; Android itself has no such class, and d8 turns lambdas into ordinary classes.
        self.lambdas = self.tools / 'core-lambda-stubs.jar'
        for part in (self.apksigner, self.lambdas):
            if not part.is_file():
                raise Failed(f'找不到 {part}。')


class Jdk:
    """java, javac and keytool of one JDK: the one JAVA_HOME names, otherwise the one whose java is found first."""

    def __init__(self) -> None:
        home = os.environ.get('JAVA_HOME', '').strip()
        if not home:
            found = shutil.which('java')
            if not found:
                raise Failed('找不到 Java。请安装 JDK 17（11 以上都可以），或者把 JAVA_HOME 设成它的位置。')
            listed = subprocess.run([found, '-XshowSettings:properties', '-version'], capture_output=True, text=True, encoding='utf-8', errors='replace')
            match = re.search(r'^\s*java\.home = (.+)$', listed.stdout + listed.stderr, re.MULTILINE)
            if not match:
                raise Failed('问不出 Java 装在哪里。请把 JAVA_HOME 设成 JDK 的位置。')
            home = match.group(1).strip()
        folder = Path(home) / 'bin'
        try:
            self.java, self.javac, self.keytool = tool(folder, 'java'), tool(folder, 'javac'), tool(folder, 'keytool')
        except Failed as error:
            raise Failed(f'{home} 不是完整的 JDK（{error}）请安装 JDK 17，只有运行环境（JRE）不够。') from error
        version = re.search(r'"(\d+)', run([self.java, '-version'], '查看 Java 版本'))
        self.version = int(version.group(1)) if version else 0
        if self.version < 11:
            raise Failed(f'{home} 的 Java 太旧，需要 11 以上，推荐 17。')


def clean(folder: Path) -> Path:
    """An empty work folder. Only ever one below .cache/android/build of this project."""
    folder = folder.resolve()
    if (ROOT / '.cache' / 'android' / 'build').resolve() not in folder.parents:
        raise Failed(f'不动这个文件夹：{folder}')
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    return folder


def key_files(folder: Path, testing: bool = False) -> tuple[Path, Path]:
    """Where the key and its password are. A package for testing has its own pair."""
    name = 'testing' if testing else 'signing'
    return folder / f'{name}.keystore', folder / f'{name}-password.txt'


def signing_key(jdk: Jdk, folder: Path, testing: bool = False) -> tuple[Path, Path]:
    """The key of this computer for signing, made at the first build. Its password is a file beside it and is never shown.

    The key for testing is another one: Android installs a package over an app only when both carry the same signature, so a
    package for testing never replaces the real app, whose data it would lay open to a computer."""
    store, password = key_files(folder, testing)
    if store.is_file() and password.is_file():
        return store, password
    if store.exists() or password.exists():
        raise Failed(f'{folder} 里的签名钥匙不完整（{store.name} 和 {password.name} 要两个文件都在）。没有动它，请先看一下这个文件夹。')
    folder.mkdir(parents=True, exist_ok=True)
    with password.open('x', encoding='ascii') as file:
        file.write(secrets.token_urlsafe(32) + '\n')
    try:
        # A certificate says who signed. Nothing about the person goes into it; thirty years is longer than the app will be used.
        run([jdk.keytool, '-J-Duser.language=en', '-genkeypair', '-keystore', store, '-storetype', 'PKCS12', '-storepass:file', password, '-alias', KEY_ALIAS,
             '-keyalg', 'RSA', '-keysize', '3072', '-sigalg', 'SHA256withRSA', '-validity', '10950', '-dname', 'CN=Yixu'], '生成签名钥匙')
    except Failed:
        password.unlink(missing_ok=True)
        store.unlink(missing_ok=True)
        raise
    if testing:
        say(f'  生成了测试用的签名钥匙：{store}')
    else:
        say(f'  生成了这台电脑的签名钥匙：{folder}')
        say('  请保管好这个文件夹。以后的新版本要用同一把钥匙签名，才能直接盖在旧版本上安装。')
    return store, password


def stored_whole(package: Path, name: str) -> bool:
    with zipfile.ZipFile(package) as archive:
        return archive.getinfo(name).compress_type == zipfile.ZIP_STORED


def examine(sdk: Sdk, jdk: Jdk, package: Path) -> dict[str, str | int | bool]:
    """What a finished package says about itself, and who signed it. A package whose signature does not fit what is in it ends here."""
    signed = run([jdk.java, '-Duser.language=en', '-jar', sdk.apksigner, 'verify', '--verbose', '--print-certs', '--min-sdk-version', str(MIN_SDK), package], '核对签名')
    badge = run([sdk.aapt2, 'dump', 'badging', package], '读出包的信息')
    named = re.search(r"^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", badge, re.MULTILINE)
    certificates = re.findall(r'certificate SHA-256 digest: ([0-9a-f]{64})', signed)
    lowest = re.search(r"^(?:minS|s)dkVersion:'(\d+)'", badge, re.MULTILINE)
    if not named or not lowest or len(certificates) != 1:
        raise Failed(f'读不出这个包是谁的、哪个版本：{package}')
    return {'package': named.group(1), 'code': int(named.group(2)), 'version': named.group(3), 'android': int(lowest.group(1)), 'certificate': certificates[0], 'debuggable': 'application-debuggable' in badge}


def build(args: argparse.Namespace) -> Path:
    identifier = app_id(args.app_id)
    name, code = web_version()
    name, code = args.version_name or name, args.version_code if args.version_code is not None else code
    if not 1 <= code <= 2_100_000_000:
        raise Failed('版本号（--version-code）要是 1 到 2100000000 之间的整数。')
    web = args.web.resolve()
    if not (web / 'index.html').is_file():
        raise Failed(f'{web} 里没有构建好的网页应用。先在项目根目录运行 npm run build。')
    if bool(args.keystore) != bool(args.keystore_pass_file):
        raise Failed('--keystore 和 --keystore-pass-file 要一起给。')
    keys = ROOT / '.data' / 'android'
    if args.debuggable and args.keystore and args.keystore.resolve() == key_files(keys)[0].resolve():
        raise Failed('测试用的包不用正式的钥匙签名。去掉 --keystore，它会用自己的测试钥匙。')
    sdk, jdk = Sdk(args.sdk.resolve(), args.build_tools or ''), Jdk()
    kind = 'debug' if args.debuggable else 'release'
    work = clean(ROOT / '.cache' / 'android' / 'build' / kind)
    out = (args.out or ROOT / 'artifacts' / 'android' / f'yixu-{name}{"-debug" if args.debuggable else ""}.apk').resolve()
    say(f'衣序 {name}（版本号 {code}），包名 {identifier}{"，测试用的可调试包" if args.debuggable else ""}')
    say(f'工具：build-tools {sdk.tools.name}，Java {jdk.version}')

    say('1/6 资源')
    (work / 'AndroidManifest.xml').write_text(manifest_for(identifier), encoding='utf-8', newline='\n')
    run([sdk.aapt2, 'compile', '--dir', SHELL / 'res', '-o', work / 'res.zip'], '编译资源')
    shutil.copytree(web, work / 'assets' / 'www')
    link = [sdk.aapt2, 'link', '-o', work / 'base.apk', '-I', sdk.platform, '--manifest', work / 'AndroidManifest.xml', '-A', work / 'assets', '--java', work / 'gen',
            '--custom-package', JAVA_PACKAGE, '--min-sdk-version', str(MIN_SDK), '--target-sdk-version', str(TARGET_SDK), '--version-code', str(code), '--version-name', name]
    run(link + (['--debug-mode'] if args.debuggable else []) + [work / 'res.zip'], '打包资源')

    say('2/6 代码')
    # In the same order on every system: Windows by itself sorts names without regard to capitals.
    sources = sorted((SHELL / 'java').rglob('*.java'), key=Path.as_posix) + sorted((work / 'gen').rglob('*.java'), key=Path.as_posix)
    (work / 'classes').mkdir()
    # Java 8 is the language that both every JDK from 11 on and Android's tools take without further preparation.
    run([jdk.javac, '-J-Duser.language=en', '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath', f'{sdk.platform}{os.pathsep}{sdk.lambdas}', '-Xlint:-options', '-nowarn', '-d', work / 'classes', *sources], '编译 Java')
    (work / 'dex').mkdir()
    run([jdk.java, '-Duser.language=en', '-cp', sdk.d8, 'com.android.tools.r8.D8', '--debug' if args.debuggable else '--release', '--min-api', str(MIN_SDK), '--lib', sdk.platform,
         '--output', work / 'dex', *sorted((work / 'classes').rglob('*.class'), key=Path.as_posix)], '转成 Android 的代码格式')

    say('3/6 装进一个包')
    shutil.copyfile(work / 'base.apk', work / 'unsigned.apk')
    with zipfile.ZipFile(work / 'unsigned.apk', 'a') as package:
        code_file = zipfile.ZipInfo('classes.dex', date_time=(1980, 1, 1, 0, 0, 0))
        # Python would otherwise write down which system this is, and a package built on another one would differ by that.
        code_file.compress_type, code_file.external_attr, code_file.create_system = zipfile.ZIP_DEFLATED, 0o644 << 16, 3
        package.writestr(code_file, (work / 'dex' / 'classes.dex').read_bytes())
    # Android (from version 11) installs no package whose table of resources is squeezed.
    if not stored_whole(work / 'unsigned.apk', 'resources.arsc'):
        raise Failed('包里的 resources.arsc 被压缩了，Android 不会安装这样的包。')

    say('4/6 对齐')
    run([sdk.zipalign, '-f', '-p', '4', work / 'unsigned.apk', work / 'aligned.apk'], '对齐')

    say('5/6 签名')
    if args.keystore:
        store, password, alias = args.keystore.resolve(), args.keystore_pass_file.resolve(), args.key_alias
        if not store.is_file() or not password.is_file():
            raise Failed('--keystore 或 --keystore-pass-file 指的文件不存在。')
    else:
        (store, password), alias = signing_key(jdk, keys, args.debuggable), KEY_ALIAS
    out.parent.mkdir(parents=True, exist_ok=True)
    run([jdk.java, '-Duser.language=en', '-jar', sdk.apksigner, 'sign', '--ks', store, '--ks-key-alias', alias, '--ks-pass', f'file:{password}', '--min-sdk-version', str(MIN_SDK), '--out', out, work / 'aligned.apk'], '签名')
    Path(f'{out}.idsig').unlink(missing_ok=True)

    say('6/6 核对')
    run([sdk.zipalign, '-c', '-p', '4', out], '核对对齐')
    found = examine(sdk, jdk, out)
    wanted = {'package': identifier, 'code': code, 'version': name, 'android': MIN_SDK, 'debuggable': bool(args.debuggable)}
    if {key: found[key] for key in wanted} != wanted:
        raise Failed(f'包里写的和要的不一样：{found}')
    say('')
    say(f'好了：{out}')
    say(f'  大小 {out.stat().st_size / 1024 / 1024:.1f} MB，SHA-256 {hashlib.sha256(out.read_bytes()).hexdigest()}')
    say(f'  能装在 Android {MIN_ANDROID} 及以上的手机上。签名证书的 SHA-256：{found["certificate"]}')
    if args.debuggable:
        say('  这是测试用的包：能从电脑上看到页面里的内容。不要拿它日常使用。它用另一把钥匙签名，装不到正式的包上面。')
    return out


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')  # type: ignore[union-attr]  # a file or a pipe takes UTF-8 whatever the code page
    except (AttributeError, ValueError):
        pass
    parser = argparse.ArgumentParser(description='把网页应用装进 Android 安装包（APK）。先运行 npm run build。')
    parser.add_argument('--sdk', type=Path, default=ROOT / '.cache' / 'android' / 'sdk', help='Android SDK 的位置（默认是 get-sdk.py 放的地方）')
    parser.add_argument('--build-tools', help='用 SDK 里哪个版本的 build-tools（默认用最新的）')
    parser.add_argument('--web', type=Path, default=ROOT / 'apps' / 'mobile' / 'dist' / 'build' / 'h5', help='构建好的网页应用')
    parser.add_argument('--out', type=Path, help='安装包写到哪里（默认在 artifacts/android/）')
    parser.add_argument('--app-id', default=DEFAULT_APP_ID, help=f'包名，Android 靠它认应用（默认 {DEFAULT_APP_ID}）。换了包名就是另一个应用')
    parser.add_argument('--version-name', help='显示的版本（默认取 apps/mobile/src/manifest.json 里的）')
    parser.add_argument('--version-code', type=int, help='版本号，新版本不能比手机上装着的小（默认取 manifest.json 里的）')
    parser.add_argument('--debuggable', action='store_true', help='测试用的包：能从电脑上调试页面')
    parser.add_argument('--keystore', type=Path, help='用你自己的签名钥匙（PKCS12 或 JKS 文件）')
    parser.add_argument('--keystore-pass-file', type=Path, help='只有一行、写着钥匙密码的文件')
    parser.add_argument('--key-alias', default=KEY_ALIAS, help='钥匙在文件里的名字')
    try:
        build(parser.parse_args())
    except Failed as error:
        raise SystemExit(str(error))


if __name__ == '__main__':
    main()
