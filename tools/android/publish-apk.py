"""Put the Android package on GitHub, where the app on the phones finds it (apps/android-shell/java/.../Update.java).

    python tools/android/publish-apk.py            builds the package of this commit, checks it and says what would be uploaded
    python tools/android/publish-apk.py --push     the same, and uploads it

The package is built and signed on this computer, because the signing key is here and never leaves it. Two things go to GitHub:

    the branch android-package    the newest package, latest.json, which says what it is, and a README. The app on the phones reads
                                  these. The branch is a single commit without a history, so that old packages do not pile up in
                                  every copy of the project.
    the tag android-v0.2.0        on the commit the package was built from. GitHub then builds the package once more from that commit
                                  (.github/workflows/android.yml). When both hold the same files, it puts the package on the page
                                  for releases, where a browser can fetch it.

Only a commit that is on GitHub's master, and that passed the checks there, can be published: whoever has the package can find what
it was made from. A new version needs a higher number in apps/mobile/src/manifest.json and its lines in apps/android-shell/CHANGES.md.

GitHub's own part, used by the workflow:

    python tools/android/publish-apk.py --files yixu.apk                              one line that stands for everything in a package
    python tools/android/publish-apk.py --compare android-package yixu.apk <commit>   whether what was uploaded is what was built there
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
specification = spec_from_file_location('build_apk', ROOT / 'tools' / 'android' / 'build-apk.py')
build_apk = module_from_spec(specification)
specification.loader.exec_module(build_apk)
Failed, say = build_apk.Failed, build_apk.say

PROJECT = 'EngineeMoMo/Ai_try_on'
REMOTE, MASTER, BRANCH, TAG = 'origin', 'refs/heads/master', 'refs/heads/android-package', 'refs/tags/android-v'
ABOUT = 'latest.json'
# Every package that was ever given out is signed with this one. A package with another certificate installs over none of them.
CERTIFICATE = '0b02265de7cc1786e3dfaf57ba27b5f0a7d35be9a1123ae09b9e252d4ccb3567'
# The build tools a package is made with. GitHub takes the same ones, so that the two packages can be compared.
BUILD_TOOLS = '36.0.0'
NODE = (22, 12)
WAIT = 20


def git(*args: str, given: bytes | None = None, patience: float = 60) -> str:
    """One git command in this project. What it says when it fails is shown. A connection that has gone quiet for half a minute is given up."""
    # Into files and not through pipes: git's helper for the network holds the pipes open, even when git itself was stopped.
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as trouble:
        try:
            done = subprocess.run(['git', '-c', 'http.lowSpeedLimit=200', '-c', 'http.lowSpeedTime=30', *args], input=given, stdout=out, stderr=trouble, cwd=ROOT, timeout=patience, env={**os.environ, 'GIT_TERMINAL_PROMPT': '0'})
        except subprocess.TimeoutExpired as slow:
            raise Failed(f'git {args[0]} 等了 {patience:.0f} 秒没有结果。') from slow
        for file in (out, trouble):
            file.seek(0)
        if done.returncode != 0:
            raise Failed(f'git {args[0]} 没有成功：\n{trouble.read().decode("utf-8", "replace").strip()}')
        return out.read().decode('utf-8', 'replace').strip()


def version() -> tuple[str, int]:
    """The version of the app and its number. The number follows from the version, so that a later one always has a higher number."""
    name, code = build_apk.web_version()
    found = re.fullmatch(r'(\d+)\.(\d{1,2})\.(\d{1,2})', name)
    if not found or code != int(found.group(1)) * 10_000 + int(found.group(2)) * 100 + int(found.group(3)):
        raise Failed(f'apps/mobile/src/manifest.json 里的版本 {name} 和版本号 {code} 对不上。版本号 = 第一段 × 10000 + 第二段 × 100 + 第三段，比如 0.2.0 是 200。')
    return name, code


def changes(name: str, text: str) -> list[str]:
    """What is new in a version: the lines of its part of CHANGES.md. The phone shows them under the new version."""
    part = re.search(rf'^## {re.escape(name)}\n(.*?)(?=^## |\Z)', text, re.MULTILINE | re.DOTALL)
    lines = [line[2:].strip() for line in part.group(1).splitlines() if line.startswith('- ')] if part else []
    if not lines:
        raise Failed(f'apps/android-shell/CHANGES.md 里没有写 {name} 改了什么。')
    if len(lines) > 8 or max(map(len, lines)) > 60:
        raise Failed(f'CHANGES.md 里 {name} 的改动太长，手机上放不下。最多 8 行，每行最多 60 个字。')
    return lines


def contents(package: Path) -> dict[str, str]:
    """Every file in a package with its SHA-256, but for the signature: that is one small file, and a block between the files and their list, which is no file at all."""
    with zipfile.ZipFile(package) as archive:
        listed = [one for one in archive.infolist() if not re.fullmatch(r'META-INF/[A-Z0-9_-]+\.RSA', one.filename)]
        files = {one.filename: hashlib.sha256(archive.read(one)).hexdigest() for one in listed}
    if len(files) != len(listed):
        raise Failed(f'{package.name} 里有重名的文件。')
    return files


def in_one_line(files: dict[str, str]) -> str:
    return hashlib.sha256(''.join(f'{name}\n{files[name]}\n' for name in sorted(files)).encode('utf-8')).hexdigest()


def description(package: Path, found: dict, notes: list[str], commit: str) -> dict:
    """latest.json. The names are the ones that Update.java reads; the last two are for GitHub's check and for people."""
    content = package.read_bytes()
    return {'package': found['package'], 'version': found['version'], 'code': found['code'], 'android': found['android'], 'size': len(content),
            'blob': hashlib.sha1(b'blob %d\0' % len(content) + content).hexdigest(),  # noqa: S324 - the name that git gives the file, and that GitHub knows it by
            'sha256': hashlib.sha256(content).hexdigest(), 'certificate': found['certificate'], 'notes': notes, 'commit': commit, 'tools': BUILD_TOOLS}


def page(about: dict) -> str:
    """What stands beside the package on its branch and on the page for releases."""
    name = about['version']
    changed = '\n'.join(f'- {line}' for line in about['notes'])
    return f"""# 衣序 {name}（安卓安装包）

给 Android 10 或更新的手机用。

{changed}

怎么装：

- 手机上已经有衣序 0.2.0 或更新的：在应用里打开“我的”，点“关于衣序”，点“更新”。
- 手机上没有衣序，或者装的是 0.1.0：在手机上下载 `{package_name(name)}`，点开它，照手机的提示允许安装。盖在旧版本上安装，衣服和照片都会保留，不要先卸载。
- 点了下载不动：换 <https://codeload.github.com/{PROJECT}/zip/{BRANCH}>，下载到的压缩包里有最新的安装包。

核对用的：

| | |
|---|---|
| 大小 | {about['size'] / 1024 / 1024:.1f} MB（{about['size']} 字节） |
| SHA-256 | `{about['sha256']}` |
| 签名证书的 SHA-256 | `{about['certificate']}` |
| 源代码 | <https://github.com/{PROJECT}/tree/{about['commit']}> |

安装包在作者的电脑上构建和签名。发布页上的每一个包，GitHub 都从上面那份源代码重新构建过一遍，除了签名，里面的文件一个不差，才会放上去。
"""


def package_name(name: str) -> str:
    return f'yixu-{name}.apk'


def address() -> str:
    """Where the app looks: one place, written down in Update.java."""
    source = (build_apk.SHELL / 'java' / 'io' / 'github' / 'engineemomo' / 'yixu' / 'Update.java').read_text(encoding='utf-8')
    return ''.join(re.search(rf'\b{name} = "([^"]+)"', source).group(1) for name in ('PROJECT', 'NEWEST'))


def ask(url: str, times: int = 4) -> dict | None:
    """What GitHub answers to somebody who is not signed in, as the phones are not. None when it has no such thing."""
    request = urllib.request.Request(url, headers={'Accept': 'application/vnd.github.raw+json', 'User-Agent': 'Yixu'})
    for attempt in range(times):
        try:
            with urllib.request.urlopen(request, timeout=WAIT) as answer:  # noqa: S310 - https addresses at GitHub, all from this file and Update.java
                return json.load(answer)
        except urllib.error.HTTPError as refused:
            if refused.code == 404:
                return None
            raise Failed('GitHub 说查得太多了，过一小时再试。' if refused.code in (403, 429) else f'GitHub 的回答是 {refused.code}。') from refused
        except (OSError, ValueError):
            time.sleep(2 * attempt)
    raise Failed('连不上 GitHub（api.github.com），过一会儿再试。')


def checked(commit: str) -> None:
    """Whether GitHub's own checks of this commit are through."""
    runs = (ask(f'https://api.github.com/repos/{PROJECT}/actions/runs?head_sha={commit}&per_page=50') or {}).get('workflow_runs', [])
    bad = sorted({run['name'] for run in runs if run['status'] == 'completed' and run['conclusion'] not in ('success', 'skipped')})
    if bad:
        raise Failed(f'这个提交在 GitHub 上没有通过检查（{"、".join(bad)}），不发布。')
    if not runs or any(run['status'] != 'completed' for run in runs):
        raise Failed('这个提交在 GitHub 上的检查还没有跑完，过几分钟再来。')


def ready(name: str) -> tuple[str, str]:
    """This commit and the one that is on the branch for packages now. Ends here when this commit is not one to publish."""
    if not re.search(rf'github\.com[:/]{re.escape(PROJECT)}(\.git)?$', git('remote', 'get-url', REMOTE)):
        raise Failed(f'这个文件夹的 {REMOTE} 不是 github.com/{PROJECT}。应用只从那里找新版本。')
    if git('status', '--porcelain'):
        raise Failed('有没提交的改动。先提交，并推到 GitHub 的 master，再发布。')
    commit = git('rev-parse', 'HEAD')
    there = dict(line.split('\t')[::-1] for line in again(lambda: git('ls-remote', REMOTE, MASTER, BRANCH, TAG + name, patience=WAIT)).splitlines())
    if TAG + name in there:
        raise Failed(f'{name} 已经发布过了。先在 manifest.json 里改成更高的版本。')
    try:
        git('merge-base', '--is-ancestor', commit, there[MASTER])
    except (Failed, KeyError) as missing:
        raise Failed('这个提交还不在 GitHub 的 master 上。先推上去，再发布。') from missing
    return commit, there.get(BRANCH, '')


def again(step, times: int = 6):
    """github.com does not always answer at once. Only what is a matter of the network is tried again."""
    for attempt in range(1, times + 1):
        try:
            return step()
        except Failed as error:
            if attempt == times or not re.search(r'等了|unable to access|Could not resolve|Connection|timed out|too slow|early EOF|hung up', str(error)):
                raise
            say(f'  连接断了，再试一次（{attempt}/{times - 1}）')


def newer(code: int, published: dict | None) -> None:
    """A phone only takes a package with a higher number and the same certificate."""
    if published and published['code'] >= code:
        raise Failed(f'GitHub 上已经是 {published["version"]}（版本号 {published["code"]}），这一版的版本号 {code} 不比它大，手机不会更新。')
    if published and published['certificate'] != CERTIFICATE:
        raise Failed('GitHub 上那个包是用另一把钥匙签的，这一版盖不上去。先弄清楚是怎么回事。')


def web() -> None:
    """The web app, built anew: what lies in dist may be from another commit."""
    node, npm = shutil.which('node'), shutil.which('npm')
    found = re.match(r'v(\d+)\.(\d+)', build_apk.run([node, '--version'], '查看 Node.js 的版本')) if node else None
    if not npm or not found or tuple(map(int, found.groups())) < NODE:
        raise Failed(f'构建网页应用要 Node.js {NODE[0]}.{NODE[1]} 以上，这个窗口里{"是 " + found.group(0) if found else "没有"}。换好以后再来。')
    build_apk.run([npm, 'run', 'build'], '构建网页应用')


def build(out: Path) -> dict:
    """The signed package of this commit, and what it says about itself."""
    out.parent.mkdir(parents=True, exist_ok=True)
    build_apk.run([sys.executable, '-X', 'utf8', ROOT / 'tools' / 'android' / 'build-apk.py', '--build-tools', BUILD_TOOLS, '--out', out], '打安装包')
    return build_apk.examine(build_apk.Sdk(ROOT / '.cache' / 'android' / 'sdk', BUILD_TOOLS), build_apk.Jdk(), out)


def single_commit(files: dict[str, bytes], message: str) -> str:
    """A commit that has just these files and no history. It is made beside the folder one works in: nothing that is checked out changes."""
    listed = ''.join(f'100644 blob {git("hash-object", "-w", "--no-filters", "--stdin", given=content)}\t{name}\n' for name, content in sorted(files.items()))
    return git('commit-tree', git('mktree', given=listed.encode('utf-8')), given=message.encode('utf-8'))


def upload(package: str, source: str, before: str, name: str) -> None:
    """Both at once or neither. The branch is only replaced when it still is what was looked at."""
    again(lambda: git('push', '--atomic', f'--force-with-lease={BRANCH}:{before}', REMOTE, f'{package}:{BRANCH}', f'{source}:{TAG}{name}', patience=600))


def given_out(about: dict) -> bool:
    """Whether the phones are told of the new version. Not at once: on 2027-01-02, 18 seconds after the upload, GitHub still knew of no package."""
    for _ in range(9):
        time.sleep(20)
        try:
            if ask(address(), times=1) == about:
                return True
        except Failed:
            pass  # What the network does now changes nothing about the upload.
    return False


def publish(push: bool, trailer: str) -> None:
    name, code = version()
    notes = changes(name, (build_apk.SHELL / 'CHANGES.md').read_text(encoding='utf-8'))
    say(f'衣序 {name}（版本号 {code}）')
    commit, before = ready(name)
    published = ask(address())
    newer(code, published)
    checked(commit)
    say(f'  源代码 {commit[:12]}，已经在 GitHub 的 master 上，检查都通过了。GitHub 上现在{"是 " + published["version"] if published else "还没有安装包"}。')
    say('构建网页应用和安装包')
    web()
    package = ROOT / 'artifacts' / 'android' / package_name(name)
    found = build(package)
    wanted = {'package': build_apk.DEFAULT_APP_ID, 'code': code, 'version': name, 'certificate': CERTIFICATE, 'debuggable': False}
    if {key: found[key] for key in wanted} != wanted:
        raise Failed(f'这个包和手机上装着的不是同一把钥匙签的，或者不是要发布的那一版：{found}')
    if git('status', '--porcelain'):
        raise Failed('构建的时候源代码变了，不发布。')
    about = description(package, found, notes, commit)
    files = {package.name: package.read_bytes(), ABOUT: (json.dumps(about, ensure_ascii=False, indent=2) + '\n').encode('utf-8'), 'README.md': page(about).encode('utf-8')}
    say(f'  {package}')
    say(f'  {about["size"] / 1024 / 1024:.1f} MB，SHA-256 {about["sha256"]}')
    say(f'  里面的文件合起来 {in_one_line(contents(package))}')
    say('手机上会显示：')
    for line in notes:
        say(f'  {line}')
    if not push:
        say('没有上传。看过没问题，加上 --push 再运行一次。')
        return
    say('上传')
    made = single_commit(files, f'衣序 {name} 的安卓安装包\n\n用 {commit} 构建。\n' + (f'\n{trailer}\n' if trailer else ''))
    upload(made, commit, before, name)
    say('传上去了，等 GitHub 给出新版本')
    if given_out(about):
        say(f'好了。手机上的衣序现在查得到 {name}。')
    else:
        say(f'三分钟里还没有查到 {name}。安装包已经在 GitHub 上，过一会儿在手机上点“检查更新”再看。')
    say(f'GitHub 正在用同一份源代码核对，通过以后放到 https://github.com/{PROJECT}/releases/latest，一般几分钟。')


def compare(folder: Path, own: Path, commit: str) -> dict:
    """On GitHub: whether the package that was uploaded holds the same files as the one that was built there from the same commit."""
    about = json.loads((folder / ABOUT).read_text(encoding='utf-8'))
    package, (name, code) = folder / package_name(about['version']), version()
    sdk, jdk = build_apk.Sdk(Path(os.environ['ANDROID_HOME']), BUILD_TOOLS), build_apk.Jdk()
    found = build_apk.examine(sdk, jdk, package)
    notes = changes(name, (build_apk.SHELL / 'CHANGES.md').read_text(encoding='utf-8'))
    if (name, code, CERTIFICATE) != (found['version'], found['code'], found['certificate']) or about != description(package, found, notes, commit):
        raise Failed(f'latest.json 和安装包或源代码对不上：{about}')
    if (folder / 'README.md').read_text(encoding='utf-8') != page(about):
        raise Failed('README.md 不是这个工具写的那一份。')
    one, two = contents(package), contents(own)
    different = sorted(name for name in one.keys() | two.keys() if one.get(name) != two.get(name))
    if different:
        raise Failed(f'上传的安装包和从源代码构建的不一样，{len(different)} 个文件不同：{"、".join(different[:12])}')
    return about


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')  # type: ignore[union-attr]  # a file or a pipe takes UTF-8 whatever the code page
    except (AttributeError, ValueError):
        pass
    parser = argparse.ArgumentParser(description='把安卓安装包放到 GitHub 上，手机上的衣序从那里更新。')
    parser.add_argument('--push', action='store_true', help='真的上传。不加的话只构建、检查，并说明会上传什么')
    parser.add_argument('--trailer', default='', help='加在那次提交说明最后的一行')
    parser.add_argument('--files', type=Path, metavar='安装包', help='只算出代表包里所有文件的一行')
    parser.add_argument('--compare', nargs=3, metavar=('上传的文件夹', '自己构建的包', '提交'), help='GitHub 上用：核对上传的包和源代码是不是一致')
    args = parser.parse_args()
    try:
        if args.files:
            say(in_one_line(contents(args.files)))
        elif args.compare:
            about = compare(Path(args.compare[0]), Path(args.compare[1]), args.compare[2])
            say(f'{about["version"]}：{about["sha256"]}')
        else:
            publish(args.push, args.trailer)
    except Failed as error:
        raise SystemExit(str(error))


if __name__ == '__main__':
    main()
