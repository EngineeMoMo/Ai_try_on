"""How the Android package gets onto GitHub (tools/android/publish-apk.py, .github/workflows/android.yml) and that the app on the phones
finds there what it looks for. Nothing here asks GitHub: the project on GitHub is played by a git repository in a folder."""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
import zipfile
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
SHELL = ROOT / 'apps' / 'android-shell'
UPDATE = (SHELL / 'java' / 'io' / 'github' / 'engineemomo' / 'yixu' / 'Update.java').read_text(encoding='utf-8')
WORKFLOW = (ROOT / '.github' / 'workflows' / 'android.yml').read_text(encoding='utf-8')
specification = spec_from_file_location('publish_apk', ROOT / 'tools' / 'android' / 'publish-apk.py')
publish_apk = module_from_spec(specification)
specification.loader.exec_module(publish_apk)
build_apk, Failed = publish_apk.build_apk, publish_apk.Failed

SOURCE = '5' * 40
SAID = {'package': 'io.github.engineemomo.yixu', 'code': 200, 'version': '0.2.0', 'android': 29, 'certificate': publish_apk.CERTIFICATE, 'debuggable': False}


def packed(path: Path, files: dict[str, str]) -> Path:
    with zipfile.ZipFile(path, 'w') as archive:
        for name, text in files.items():
            archive.writestr(name, text)
    return path


@pytest.fixture
def package(tmp_path) -> Path:
    return packed(tmp_path / 'yixu-0.2.0.apk', {'AndroidManifest.xml': 'manifest', 'classes.dex': 'code', 'assets/www/index.html': '<!doctype html>'})


def test_version_and_number_belong_together(monkeypatch):
    # Android tells newer from older by the number alone, so the number has to follow the version.
    assert publish_apk.version() == build_apk.web_version()
    for name, code in (('0.1.0', 100), ('0.2.0', 200), ('0.2.13', 213), ('1.0.0', 10_000), ('12.34.56', 123_456)):
        monkeypatch.setattr(build_apk, 'web_version', lambda said=(name, code): said)
        assert publish_apk.version() == (name, code)
    for name, code in (('0.2.0', 100), ('0.2.0', 201), ('0.2', 200), ('0.2.100', 300), ('0.100.0', 10_000), ('0.2.0-beta', 200), ('v0.2.0', 200)):
        monkeypatch.setattr(build_apk, 'web_version', lambda said=(name, code): said)
        with pytest.raises(Failed, match='对不上'):
            publish_apk.version()


def test_every_version_says_what_is_new():
    text = (SHELL / 'CHANGES.md').read_text(encoding='utf-8')
    for name in re.findall(r'^## (.+)$', text, re.MULTILINE):
        for line in publish_apk.changes(name, text):
            assert not re.search(r'[·<>`]|https?:', line), line  # Plain words: the phone shows the line as it is.
    assert build_apk.web_version()[0] in re.findall(r'^## (.+)$', text, re.MULTILINE)
    assert publish_apk.changes('0.3.0', '# 标题\n\n说明\n\n## 0.3.0\n\n- 一\n- 二\n\n## 0.2.0\n\n- 三\n') == ['一', '二']
    for missing in ('## 0.3.0\n\n## 0.2.0\n\n- 三\n', '## 0.3.01\n\n- 一\n', '## 0x3.0\n\n- 一\n', ''):
        with pytest.raises(Failed, match='没有写 0.3.0'):
            publish_apk.changes('0.3.0', missing)
    for long in ('- 一\n' * 9, '- ' + '一' * 61 + '\n'):
        with pytest.raises(Failed, match='太长'):
            publish_apk.changes('0.3.0', '## 0.3.0\n\n' + long)


def test_the_phone_understands_what_is_written(package):
    about = publish_apk.description(package, SAID, ['一', '二'], SOURCE)
    # The forms that Update.java asks for, as they stand there.
    asked = {key: form.replace('\\\\', '\\') for key, form in re.findall(r'text\(from, "(\w+)", "([^"]+)"\)', UPDATE)}
    assert sorted(asked) == ['blob', 'certificate', 'package', 'sha256', 'version']
    for key, form in asked.items():
        assert re.fullmatch(form, about[key]), key
    for key in re.findall(r'from\.get(?:Int|Long)\("(\w+)"\)', UPDATE):
        assert isinstance(about[key], int) and about[key] > 0, key
    assert re.findall(r'optJSONArray\("(\w+)"\)', UPDATE) == ['notes'] and about['notes'] == ['一', '二']
    # The phone asks for the package by the name that git gives it.
    content = package.read_bytes()
    assert about['size'] == len(content) and about['sha256'] == hashlib.sha256(content).hexdigest()
    assert about['blob'] == subprocess.run(['git', 'hash-object', '--no-filters', '--stdin'], input=content, capture_output=True, check=True).stdout.decode().strip()
    assert about['commit'] == SOURCE
    text = publish_apk.page(about)
    for part in ('# 衣序 0.2.0（安卓安装包）', '- 一', about['sha256'], publish_apk.CERTIFICATE, SOURCE, '`yixu-0.2.0.apk`', 'Android 10'):
        assert part in text
    assert build_apk.MIN_ANDROID == '10'


def test_app_tool_and_workflow_mean_the_same_places():
    branch, tag = publish_apk.BRANCH.removeprefix('refs/heads/'), publish_apk.TAG.removeprefix('refs/tags/')
    assert publish_apk.address() == f'https://api.github.com/repos/{publish_apk.PROJECT}/contents/{publish_apk.ABOUT}?ref={branch}'
    # The second way is the archive of the same branch, where the phone looks for the same two files by their names.
    assert f'ARCHIVE = "https://codeload.github.com/{publish_apk.PROJECT}/zip/{publish_apk.BRANCH}"' in UPDATE and f'ABOUT = "{publish_apk.ABOUT}"' in UPDATE
    assert 'archive("yixu-" + now.offer.version + ".apk")' in UPDATE and publish_apk.package_name('1.2.3') == 'yixu-1.2.3.apk'
    page = (ROOT / 'apps' / 'mobile' / 'src' / 'platform' / 'appUpdate.ts').read_text(encoding='utf-8')
    assert f"RELEASES = 'https://github.com/{publish_apk.PROJECT}/releases/latest'" in page
    assert f'origin/{branch}' in WORKFLOW and f"tags: ['{tag}*']" in WORKFLOW and WORKFLOW.count(f'GITHUB_REF_NAME#{tag}') == 2
    # GitHub builds with the same tools, or the two packages could not be compared; they are the ones that get-sdk.py fetches here.
    assert f"BUILD_TOOLS: '{publish_apk.BUILD_TOOLS}'" in WORKFLOW
    fetched = (ROOT / 'tools' / 'android' / 'get-sdk.py').read_text(encoding='utf-8')
    assert f"'build-tools/{publish_apk.BUILD_TOOLS}'" in fetched and f"'platforms/android-{build_apk.TARGET_SDK}'" in fetched and f"'platforms;android-{build_apk.TARGET_SDK}'" in WORKFLOW


def test_github_gets_no_key_and_only_the_last_step_may_write():
    orders = re.sub(r'^ *#.*\n', '', WORKFLOW, flags=re.MULTILINE)
    head, jobs = orders.split('\njobs:\n', 1)
    build, release = re.split(r'^  (?=\w+:\n)', jobs, flags=re.MULTILINE)[1:]
    assert build.startswith('build:') and release.startswith('release:')
    assert 'secrets.' not in orders and 'keystore' not in orders
    assert '\npermissions:\n  contents: read\n' in head and 'write' not in head + build and release.count('contents: write') == 1
    # Beside the right to write, nothing runs that was fetched from elsewhere; and it only runs for a tag, after the comparison.
    assert not re.search(r'\b(npm|npx|pip|python|sdkmanager)\b', release)
    assert "if: github.ref_type == 'tag'" in release and 'needs: build' in release and '--compare' in build and '--compare' not in release
    assert 'ref: ${{ needs.build.outputs.package }}' in release
    # The same fixed versions of GitHub's own actions as in the other workflows, and none from anybody else.
    others = ''.join((ROOT / '.github' / 'workflows' / name).read_text(encoding='utf-8') for name in ('ci.yml', 'image.yml'))
    used = re.findall(r'uses: (\S+)', WORKFLOW)
    assert used and all(re.fullmatch(r'actions/[a-z-]+@[0-9a-f]{40}', one) and one in others for one in used)
    assert used.count(used[0]) == WORKFLOW.count('persist-credentials: false') == 2


def test_what_is_in_a_package_is_told_apart_from_who_signed_it(tmp_path):
    files = {'AndroidManifest.xml': 'manifest', 'classes.dex': 'code'}
    one, same = packed(tmp_path / 'one.apk', files), packed(tmp_path / 'same.apk', dict(reversed(files.items())))
    assert publish_apk.contents(one) == publish_apk.contents(same) and one.read_bytes() != same.read_bytes()
    line = publish_apk.in_one_line(publish_apk.contents(one))
    assert re.fullmatch(r'[0-9a-f]{64}', line) and line == publish_apk.in_one_line(publish_apk.contents(same))
    # The older kind of signature is a file. Only that one is left out: what it signs, and anything else that lies beside it, counts.
    assert line == publish_apk.in_one_line(publish_apk.contents(packed(tmp_path / 'signed.apk', {**files, 'META-INF/YIXU.RSA': 'signature'})))
    for other in ({**files, 'classes.dex': 'other'}, {**files, 'classes2.dex': 'more'}, {'classes.dex': 'code'}, {**files, 'META-INF/YIXU.SF': 'more'}, {**files, 'assets/META-INF/YIXU.RSA': 'more'}, {**files, 'META-INF/a/YIXU.RSA': 'more'}):
        assert publish_apk.in_one_line(publish_apk.contents(packed(tmp_path / 'other.apk', other))) != line
    with zipfile.ZipFile(tmp_path / 'twice.apk', 'w') as archive, pytest.warns(UserWarning):
        archive.writestr('classes.dex', 'code')
        archive.writestr('classes.dex', 'other')
    with pytest.raises(Failed, match='重名'):
        publish_apk.contents(tmp_path / 'twice.apk')


def test_github_only_lets_through_what_the_source_gives(package, tmp_path, monkeypatch):
    notes = publish_apk.changes(build_apk.web_version()[0], (SHELL / 'CHANGES.md').read_text(encoding='utf-8'))
    name, code = build_apk.web_version()
    said = {**SAID, 'version': name, 'code': code}
    monkeypatch.setenv('ANDROID_HOME', str(tmp_path))
    monkeypatch.setattr(build_apk, 'Sdk', lambda *given: given)
    monkeypatch.setattr(build_apk, 'Jdk', lambda: None)
    monkeypatch.setattr(build_apk, 'examine', lambda sdk, jdk, path: dict(said))
    folder = tmp_path / 'uploaded'
    folder.mkdir()
    (folder / publish_apk.package_name(name)).write_bytes(package.read_bytes())
    about = publish_apk.description(package, said, notes, SOURCE)

    def written(more: dict | None = None, text: str = '') -> None:
        (folder / publish_apk.ABOUT).write_text(json.dumps({**about, **(more or {})}, ensure_ascii=False), encoding='utf-8')
        (folder / 'README.md').write_text(text or publish_apk.page(about), encoding='utf-8', newline='\n')
    written()
    assert publish_apk.compare(folder, package, SOURCE) == about
    with pytest.raises(Failed, match='对不上'):
        publish_apk.compare(folder, package, '6' * 40)
    for more in ({'sha256': '0' * 64}, {'notes': ['别的']}, {'certificate': '0' * 64}, {'size': 1}, {'more': 1}):
        written(more)
        with pytest.raises(Failed, match='对不上'):
            publish_apk.compare(folder, package, SOURCE)
    written(text='# 别的\n')
    with pytest.raises(Failed, match='README'):
        publish_apk.compare(folder, package, SOURCE)
    written()
    own = packed(tmp_path / 'own.apk', {'AndroidManifest.xml': 'manifest', 'classes.dex': 'changed', 'assets/www/index.html': '<!doctype html>', 'assets/www/new.js': ''})
    with pytest.raises(Failed, match=r'2 个文件不同：assets/www/new\.js、classes\.dex'):
        publish_apk.compare(folder, own, SOURCE)
    said['certificate'] = '1' * 64
    with pytest.raises(Failed, match='对不上'):
        publish_apk.compare(folder, package, SOURCE)


def test_a_phone_is_only_offered_what_it_can_take():
    about = {'version': '0.2.0', 'code': 200, 'certificate': publish_apk.CERTIFICATE}
    publish_apk.newer(100, None)
    publish_apk.newer(201, about)
    for code in (200, 199):
        with pytest.raises(Failed, match='不比它大'):
            publish_apk.newer(code, about)
    with pytest.raises(Failed, match='另一把钥匙'):
        publish_apk.newer(300, {**about, 'certificate': '0' * 64})


def test_a_commit_is_published_when_github_has_checked_it(monkeypatch):
    def github(*runs: tuple[str, str, str | None]) -> None:
        monkeypatch.setattr(publish_apk, 'ask', lambda url: {'workflow_runs': [{'name': name, 'status': status, 'conclusion': end} for name, status, end in runs]})
    github(('Verify', 'completed', 'success'), ('Image', 'completed', 'success'), ('Android', 'completed', 'success'))
    publish_apk.checked(SOURCE)
    for runs in ([], [('Verify', 'in_progress', None)], [('Verify', 'completed', 'success'), ('Android', 'queued', None)]):
        github(*runs)
        with pytest.raises(Failed, match='还没有跑完'):
            publish_apk.checked(SOURCE)
    github(('Verify', 'completed', 'failure'), ('Android', 'in_progress', None))
    with pytest.raises(Failed, match='没有通过检查（Verify）'):
        publish_apk.checked(SOURCE)
    monkeypatch.setattr(publish_apk, 'ask', lambda url: None)
    with pytest.raises(Failed, match='还没有跑完'):
        publish_apk.checked(SOURCE)


def test_only_what_the_network_did_is_tried_again(monkeypatch):
    monkeypatch.setattr(publish_apk.time, 'sleep', lambda seconds: None)
    tried = []

    def step(said: str, good_at: int = 99):
        tried.clear()

        def take():
            tried.append(1)
            if len(tried) < good_at:
                raise Failed(said)
            return 'done'
        return take
    assert publish_apk.again(step('fatal: unable to access …: Recv failure: Connection was reset', 3)) == 'done' and len(tried) == 3
    with pytest.raises(Failed):
        publish_apk.again(step('git push 等了 600 秒没有结果。'))
    assert len(tried) == 6
    with pytest.raises(Failed):
        publish_apk.again(step('! [rejected] (stale info)'))
    assert len(tried) == 1


def test_it_is_only_done_when_the_phones_are_told(monkeypatch):
    about, waited = {'version': '0.3.0', 'code': 300, 'notes': ['一']}, []
    monkeypatch.setattr(publish_apk.time, 'sleep', waited.append)

    def github(*answers) -> None:
        waited.clear()
        left = list(answers)

        def ask(url: str, times: int = 4):
            assert url == publish_apk.address() and times == 1
            answer = left.pop(0) if len(left) > 1 else left[0]
            if isinstance(answer, Failed):
                raise answer
            return answer
        monkeypatch.setattr(publish_apk, 'ask', ask)
    github(about)
    assert publish_apk.given_out(dict(about)) and waited == [20]
    # Nothing yet, the version from before, or no answer at all: it asks again.
    github(None, {**about, 'version': '0.2.0', 'code': 200}, Failed('连不上 GitHub'), about)
    assert publish_apk.given_out(about) and len(waited) == 4
    # Three minutes, and few enough questions for somebody who may ask sixty times an hour.
    for never in (None, {**about, 'code': 200}, Failed('GitHub 说查得太多了')):
        github(never)
        assert not publish_apk.given_out(about) and sum(waited) == 180 and len(waited) < 10


@pytest.fixture
def project(tmp_path, monkeypatch):
    """A working folder with one commit, and GitHub: a repository in a folder whose path ends like the real address."""
    github, work = tmp_path / 'github.com' / publish_apk.PROJECT, tmp_path / 'work'
    subprocess.run(['git', 'init', '-q', '--bare', '-b', 'master', str(github)], check=True)
    subprocess.run(['git', 'init', '-q', '-b', 'master', str(work)], check=True)
    monkeypatch.setattr(publish_apk, 'ROOT', work)
    for name, value in (('user.name', 'Somebody'), ('user.email', 'somebody@example.com'), ('commit.gpgsign', 'false'), ('core.autocrlf', 'true')):
        publish_apk.git('config', name, value)
    publish_apk.git('remote', 'add', 'origin', github.as_posix())

    def commit(text: str) -> str:
        (work / 'file.txt').write_text(text, encoding='utf-8')
        publish_apk.git('add', 'file.txt')
        publish_apk.git('commit', '-q', '-m', text)
        return publish_apk.git('rev-parse', 'HEAD')

    def there(*args: str) -> str:
        return subprocess.run(['git', '-C', str(github), *args], capture_output=True, check=True).stdout.decode('utf-8').strip()
    return commit, there, work


def test_only_a_finished_commit_of_this_project_is_published(project):
    commit, there, work = project
    first = commit('first')
    with pytest.raises(Failed, match='还不在 GitHub 的 master 上'):
        publish_apk.ready('0.2.0')
    publish_apk.git('push', '-q', 'origin', 'master')
    assert publish_apk.ready('0.2.0') == (first, '')
    (work / 'new.txt').write_text('not committed', encoding='utf-8')
    with pytest.raises(Failed, match='没提交的改动'):
        publish_apk.ready('0.2.0')
    (work / 'new.txt').unlink()
    second = commit('second')
    with pytest.raises(Failed, match='还不在 GitHub 的 master 上'):
        publish_apk.ready('0.2.0')
    publish_apk.git('push', '-q', 'origin', 'master', f'{first}:{publish_apk.TAG}0.1.9')
    # An older commit of master is fine as well: what counts is that it is there.
    publish_apk.git('checkout', '-q', first)
    assert publish_apk.ready('0.2.0') == (first, '')
    with pytest.raises(Failed, match='0.1.9 已经发布过了'):
        publish_apk.ready('0.1.9')
    publish_apk.git('checkout', '-q', 'master')
    assert publish_apk.ready('0.2.0') == (second, '')
    publish_apk.git('remote', 'set-url', 'origin', (work / 'github.com' / 'Somebody' / 'else').as_posix())
    with pytest.raises(Failed, match='应用只从那里找新版本'):
        publish_apk.ready('0.2.0')


def test_the_branch_holds_the_newest_package_and_nothing_else(project):
    commit, there, work = project
    source = commit('source')
    publish_apk.git('push', '-q', 'origin', 'master')
    content = bytes(range(256)) * 40 + b'line\r\nline\n'  # As it is: git must not change the ends of lines, whatever its settings say.
    files = {'yixu-0.2.0.apk': content, 'latest.json': b'{"version": "0.2.0"}\n', 'README.md': '# 衣序\n'.encode()}
    made = publish_apk.single_commit(files, '衣序 0.2.0 的安卓安装包\n\n用它构建。\n')
    publish_apk.upload(made, source, '', '0.2.0')
    assert there('rev-parse', publish_apk.BRANCH) == made and there('rev-parse', publish_apk.TAG + '0.2.0') == source
    assert there('ls-tree', '--name-only', made).splitlines() == ['README.md', 'latest.json', 'yixu-0.2.0.apk']
    assert there('rev-list', '--count', made) == '1' and there('log', '-1', '--format=%s', made) == '衣序 0.2.0 的安卓安装包'
    assert there('cat-file', '-s', f'{made}:yixu-0.2.0.apk') == str(len(content))
    assert there('rev-parse', f'{made}:yixu-0.2.0.apk') == hashlib.sha1(b'blob %d\0' % len(content) + content).hexdigest()
    # Nothing that is checked out changed by this.
    assert publish_apk.git('status', '--porcelain') == '' and publish_apk.git('rev-parse', 'HEAD') == source and sorted(path.name for path in work.iterdir()) == ['.git', 'file.txt']
    # The next one takes its place.
    later, newer_source = publish_apk.single_commit({**files, 'latest.json': b'{"version": "0.3.0"}\n'}, 'later'), commit('later')
    publish_apk.git('push', '-q', 'origin', 'master')
    assert publish_apk.ready('0.3.0') == (newer_source, made)
    publish_apk.upload(later, newer_source, made, '0.3.0')
    assert there('rev-parse', publish_apk.BRANCH) == later and there('rev-list', '--count', publish_apk.BRANCH) == '1'
    # When somebody else was quicker, neither the branch nor a tag changes.
    with pytest.raises(Failed):
        publish_apk.upload(made, newer_source, made, '0.4.0')
    assert there('rev-parse', publish_apk.BRANCH) == later and there('tag').splitlines() == ['android-v0.2.0', 'android-v0.3.0']
