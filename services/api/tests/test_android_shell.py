"""The Android app is the web app in a shell (apps/android-shell). These checks need no Android tools: they keep the shell in step
with the server and the web app, and keep what the app may do as small as it is."""
from __future__ import annotations

import argparse
import re
import xml.etree.ElementTree as ET
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import pytest

from app import config
from app.config import Settings
from app.main import APP_CSP
from helpers import HEAD

ROOT = Path(__file__).resolve().parents[3]
SHELL = ROOT / 'apps' / 'android-shell'
JAVA = SHELL / 'java' / 'io' / 'github' / 'engineemomo' / 'yixu'
WEB = ROOT / 'apps' / 'mobile'
ANDROID = '{http://schemas.android.com/apk/res/android}'

specification = spec_from_file_location('build_apk', ROOT / 'tools' / 'android' / 'build-apk.py')
build_apk = module_from_spec(specification)
specification.loader.exec_module(build_apk)


def java(name: str) -> str:
    return (JAVA / name).read_text(encoding='utf-8')


def constant(source: str, name: str) -> str:
    """The text of a string constant in a Java file."""
    found = re.search(rf'\b{name} = "((?:[^"\\]|\\.)*)";', source)
    assert found, name
    return found.group(1)


def test_the_page_in_the_app_has_the_servers_rules_with_one_difference():
    # The one difference: the server the person fills in is another origin for the app's page, so it may talk to https addresses.
    assert "connect-src 'self';" in APP_CSP
    assert constant(java('Assets.java'), 'CSP') == APP_CSP.replace("connect-src 'self';", "connect-src 'self' https:;")
    # ...and to nothing else: no plain http, no script, picture or frame from anywhere but the package.
    rules = dict(rule.strip().split(' ', 1) for rule in constant(java('Assets.java'), 'CSP').split(';'))
    assert rules['connect-src'] == "'self' https:"
    assert rules['script-src'] == rules['default-src'] == "'self'"
    assert rules['object-src'] == rules['frame-ancestors'] == rules['base-uri'] == "'none'"
    answers = java('Assets.java')
    for header in ('Content-Security-Policy', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy'):
        assert f'headers.put("{header}"' in answers


def test_the_server_answers_the_apps_page_by_default(world, monkeypatch, tmp_path):
    origin = 'https://' + constant(java('Assets.java'), 'HOST')
    assert 'ORIGIN = "https://" + HOST' in java('Assets.java')
    assert config.APP_ORIGIN == origin
    assert origin in Settings(data_dir=tmp_path).origins
    monkeypatch.delenv('YIXU_ALLOWED_ORIGINS', raising=False)
    monkeypatch.setenv('YIXU_DATA_DIR', str(tmp_path))
    assert origin in Settings.from_env().origins
    # What the app's page does first: it asks whether it may send its token, then reads the answer.
    asked = world.client.options('/api/health', headers={'Origin': origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization'})
    assert asked.status_code == 200 and asked.headers['access-control-allow-origin'] == origin
    answer = world.client.get('/api/health', headers={**HEAD, 'Origin': origin})
    assert answer.status_code == 200 and answer.headers['access-control-allow-origin'] == origin
    # The list is still a list: a page from anywhere else is not answered, and an administrator's own list replaces the default.
    assert world.client.options('/api/health', headers={'Origin': 'https://appassets.androidplatform.net.example', 'Access-Control-Request-Method': 'GET'}).status_code == 400
    monkeypatch.setenv('YIXU_ALLOWED_ORIGINS', 'https://wardrobe.example')
    assert Settings.from_env().origins == ('https://wardrobe.example',)


def test_the_app_may_reach_the_network_and_ask_for_its_own_update_and_nothing_else():
    manifest = ET.parse(SHELL / 'AndroidManifest.xml').getroot()
    # The last one lets the app hand a package to the phone's installer, which asks the person each time.
    assert sorted(node.get(ANDROID + 'name') for node in manifest.iter('uses-permission')) == ['android.permission.ACCESS_NETWORK_STATE', 'android.permission.INTERNET', 'android.permission.REQUEST_INSTALL_PACKAGES']
    assert not [node.tag for node in manifest.iter() if node.tag in ('uses-permission-sdk-23', 'permission', 'service', 'receiver', 'queries')]
    application = manifest.find('application')
    # Nothing of the wardrobe goes into the phone's backups, plain http is refused, and whether a package can be debugged is decided by the build alone.
    assert application.get(ANDROID + 'allowBackup') == 'false' and application.get(ANDROID + 'usesCleartextTraffic') == 'false'
    assert application.get(ANDROID + 'debuggable') is None
    activities = application.findall('activity')
    assert len(activities) == 1 and activities[0].get(ANDROID + 'exported') == 'true'
    assert [node.get(ANDROID + 'name') for node in activities[0].iter('action')] == ['android.intent.action.MAIN']
    assert not list(activities[0].iter('data'))  # No link from outside opens the app with an address of the sender's choice.
    # Android would otherwise build the window anew at a turn or a switch to dark, and the page with it.
    assert {'orientation', 'screenSize', 'uiMode', 'keyboardHidden', 'density', 'fontScale', 'locale', 'layoutDirection'} <= set(activities[0].get(ANDROID + 'configChanges').split('|'))
    providers = application.findall('provider')
    assert len(providers) == 1 and providers[0].get(ANDROID + 'exported') == 'false' and providers[0].get(ANDROID + 'grantUriPermissions') == 'true'
    assert providers[0].get(ANDROID + 'authorities') == '${applicationId}.files' and "context.getPackageName() + \".files\"" in java('Files.java')

    network = ET.parse(SHELL / 'res' / 'xml' / 'network_security_config.xml').getroot()
    assert network.find('base-config').get('cleartextTrafficPermitted') == 'false'
    # A certificate that somebody put on the phone by hand counts only in a package built for testing.
    assert [node.get('src') for node in network.find('debug-overrides').iter('certificates')] == ['user']
    assert not [node for node in network.iter('certificates') if node not in list(network.find('debug-overrides').iter('certificates'))]
    assert not list(network.iter('domain-config'))
    rules = ET.parse(SHELL / 'res' / 'xml' / 'data_extraction_rules.xml').getroot()
    for part in ('cloud-backup', 'device-transfer'):
        assert {node.get('domain') for node in rules.find(part).findall('exclude')} == {'root', 'file', 'database', 'sharedpref', 'external'}
        assert not rules.find(part).findall('include')

    window = java('MainActivity.java')
    for line in ('setAllowFileAccess(false)', 'setAllowContentAccess(false)', 'setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW)', 'setGeolocationEnabled(false)',
                 'setAcceptCookie(false)', 'setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0)'):
        assert line in window, line
    # The page loaded is the one in the package, and no other address is ever handed to the web view.
    assert re.findall(r'\bloadUrl\(([^)]*)\)', window) == ['Assets.ORIGIN + "/"']
    assert 'loadData' not in window and 'evaluateJavascript' not in window


def test_the_letters_follow_the_phone_while_the_app_is_open():
    # The window stays when the font size is changed, and a web view asks for that size only when it is made: the shell has to tell it.
    window = ET.parse(SHELL / 'AndroidManifest.xml').getroot().find('application/activity')
    assert 'fontScale' in window.get('{http://schemas.android.com/apk/res/android}configChanges').split('|')
    changed = java('MainActivity.java').split('void onConfigurationChanged(Configuration now) {', 1)[1].split('\n    }\n', 1)[0]
    assert 'setTextZoom(Math.round(now.fontScale * 100))' in changed.split('return;', 1)[0]


def test_page_and_shell_speak_of_the_same_things():
    bridge, page = java('Bridge.java'), (WEB / 'src' / 'platform' / 'shell.ts').read_text(encoding='utf-8')
    offered = re.findall(r'@JavascriptInterface public (?:synchronized )?\w+ (\w+)\(', bridge)
    asked = re.findall(r'^  (\w+)\(.*\): \w+$', page.split('interface Shell {', 1)[1].split('\n}', 1)[0], re.MULTILINE)
    assert sorted(offered) == sorted(asked) == ['appVersion', 'begin', 'copy', 'drop', 'installUpdate', 'loadUpdate', 'lookForUpdate', 'save', 'share', 'updateState', 'write']
    # The page can put a text on the clipboard and can never read it.
    assert 'setPrimaryClip' in bridge and 'getPrimaryClip' not in bridge
    assert 'addJavascriptInterface(bridge, "YixuShell")' in java('MainActivity.java') and 'YixuShell' in page
    for place in ('photos', 'downloads'):
        assert f'"{place}"' in bridge and f"'{place}'" in page
    # A piece is whole groups of three bytes, so that every piece is base64 that stands on its own.
    piece = re.search(r'const PIECE = ([0-9 *]+)\n', page)
    assert piece and eval(piece.group(1)) % 3 == 0  # noqa: S307 - digits, spaces and * only, by the pattern


def test_an_update_comes_from_github_alone_and_is_checked_before_it_is_installed():
    update, page = java('Update.java'), (WEB / 'src' / 'platform' / 'appUpdate.ts').read_text(encoding='utf-8')
    # Two hosts of GitHub, over https alone. The stand-in for tests is asked only by a package built for testing.
    places = [constant(update, 'PROJECT'), constant(update, 'ARCHIVE')]
    assert [place.split('/')[2] for place in places] == ['api.github.com', 'codeload.github.com'] and re.findall(r'https?://[\w./-]+', re.sub(r'^\s*(/?\*|//).*$', '', update, flags=re.MULTILINE)) == places
    assert '!"https".equals(address.getProtocol()) || !host.equals(address.getHost())' in update and 'setInstanceFollowRedirects(false)' in update
    stand_in = update.split('private static String[] places(Context app) {', 1)[1].split('\n    }\n', 1)[0].split('\n')
    assert [line.strip() for line in stand_in[1:3]] == ['String[] real = { PROJECT, ARCHIVE };', 'if ((app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) return real;']
    # What is asked says nothing about the phone: two headers of our own, and the range.
    assert sorted(re.findall(r'setRequestProperty\("([\w-]+)"', update)) == ['Accept', 'Accept-Encoding', 'Range', 'User-Agent'] and 'setRequestProperty("User-Agent", "Yixu")' in update
    # Nothing reaches the installer unchecked: "ready" is only said after check(), and check() wants every byte, this app's name, a higher number and the same signature.
    bring = update.split('private String bring() throws Exception {', 1)[1].split('\n    }\n', 1)[0]
    assert bring.index('pieces(now);') < bring.index('whole(now);') < bring.index('check(now);') < bring.index('return "ready";') and update.count('"ready"') == 2
    check = update.split('private void check(Coming now) throws Exception {', 1)[1].split('\n    }\n', 1)[0]
    for part in ('whole.length() == now.offer.size', 'sha256(whole).equals(now.offer.sha256)', 'own.packageName.equals(inside.packageName)', 'inside.getLongVersionCode() == now.offer.code',
                 'now.offer.code > own.getLongVersionCode()', 'signers(own).equals(signers(inside))', 'whole.delete();'):
        assert part in check, part
    # What is kept from an earlier day is weighed like an answer that has just come, and nothing but that file, once it was checked, is handed over.
    assert 'known = weigh(about.readFully());' in update and 'found = weigh(said);' in update
    assert 'synchronized (this) { ticket = name; } return; }' in check and re.findall(r'Files\.outAddress\(app, (\w+),', update) == ['ticket'] and update.count('ticket = ') == 2
    assert 'if (!at.equals("ready")) return false;' in update.split('synchronized boolean install(MainActivity window) {', 1)[1]
    # The phone's own installer puts it in place. The app never does that by itself.
    window = java('MainActivity.java')
    assert 'new Intent(Intent.ACTION_VIEW).setDataAndType(file, Files.type(".apk"))' in window and 'PackageInstaller' not in window + update
    # Every reason the shell can give has its sentence in the page, and the page has no sentence for a reason that is never given.
    given = set(re.findall(r'new Trouble\("(\w+)"\)', update)) | set(re.findall(r'reason = "(\w+)"', update)) | set(re.findall(r'\? "(none|busy)"', update)) | set(re.findall(r': "(network)"', update))
    told = set(re.findall(r"^  (\w+): '", page.split('const TROUBLE', 1)[1].split('\n}', 1)[0], re.MULTILINE))
    assert given == told == {'network', 'busy', 'none', 'old', 'foreign', 'full', 'wrong'}


def test_a_download_goes_on_when_the_app_was_left_in_the_middle():
    # From Android 15 on a phone cuts the connections of an app that nobody sees. The window says when it is left and when it is back,
    # and the screen stays on for as long as a package is on its way, and not a moment longer.
    update, window = java('Update.java'), java('MainActivity.java')
    for event, said in (('onStart', 'entered'), ('onStop', 'left')):
        assert f'Update.of(this).{said}(this);' in re.search(rf'protected void {event}\(\) \{{(.*)\}}\n', window).group(1)
    assert 'front.stayLit(at.equals("loading"))' in update and update.count('stayLit') == 1
    # With a flag of the window. What a view asks for stays on for good once the app was left and came back meanwhile (tried on Android 13 and 16).
    assert window.count('FLAG_KEEP_SCREEN_ON') == 1 and not re.search(r'\w\.setKeepScreenOn', window)
    assert update.count('light();') == 3  # When a step begins, when it ends, and when the window is back.
    # No service and no alarm: nothing of the app runs on behind the person's back.
    assert not re.search(r'\b(?:Service|JobScheduler|AlarmManager|WakeLock|DownloadManager)\b', update + window)


def test_icon_and_colours_are_the_web_apps():
    logo = (WEB / 'src' / 'static' / 'brand' / 'icon.svg').read_text(encoding='utf-8')
    drawing = ET.parse(SHELL / 'res' / 'drawable' / 'ic_launcher_foreground.xml').getroot()
    paths = list(drawing.iter('path'))
    assert len(paths) == 1 and paths[0].get(ANDROID + 'pathData') == re.search(r'<path fill="#FFFFFF" d="([^"]+)"', logo).group(1)
    assert paths[0].get(ANDROID + 'fillColor').upper() == '#FFFFFF'
    icon = ET.parse(SHELL / 'res' / 'mipmap-anydpi-v26' / 'ic_launcher.xml').getroot()
    assert [(node.tag, node.get(ANDROID + 'drawable')) for node in icon] == [('background', '@color/brand'), ('foreground', '@drawable/ic_launcher_foreground'), ('monochrome', '@drawable/ic_launcher_foreground')]

    def colours(folder: str) -> dict:
        return {node.get('name'): node.text.upper() for node in ET.parse(SHELL / 'res' / folder / 'colors.xml').getroot().iter('color')}
    page = (WEB / 'index.html').read_text(encoding='utf-8')
    light, dark = (re.search(rf'<meta name="theme-color" content="(#[0-9A-Fa-f]{{6}})" media="\(prefers-color-scheme: {scheme}\)"', page).group(1).upper() for scheme in ('light', 'dark'))
    assert colours('values') == {'page': light, 'brand': re.search(r'<rect [^>]*fill="(#[0-9A-Fa-f]{6})"', logo).group(1).upper()}
    assert colours('values-night') == {'page': dark}
    names = ET.parse(SHELL / 'res' / 'values' / 'strings.xml').getroot()
    assert {node.get('name'): node.text for node in names.iter('string')}['app_name'] == '衣序'


def test_the_build_tool_checks_what_it_is_given(tmp_path):
    for good in ('io.github.engineemomo.yixu', 'com.example.yixu', 'a.b_2'):
        assert build_apk.app_id(good) == good
    for bad in ('', 'yixu', 'Com.Example.Yixu', 'com..yixu', 'com.1yixu', 'com.example.yi-xu', 'com.example.', '.com.example', 'com.example.衣序', 'a.' + 'b' * 150, 'com.example.yixu;rm'):
        with pytest.raises(build_apk.Failed):
            build_apk.app_id(bad)
    manifest = build_apk.manifest_for('com.example.yixu')
    assert 'package="com.example.yixu"' in manifest and 'android:authorities="com.example.yixu.files"' in manifest and '${' not in manifest
    # The code stays in its own package whatever name the app is given; every file is where its package says.
    assert build_apk.DEFAULT_APP_ID == build_apk.JAVA_PACKAGE == 'io.github.engineemomo.yixu'
    assert f'android:name="{build_apk.JAVA_PACKAGE}.MainActivity"' in manifest and f'android:name="{build_apk.JAVA_PACKAGE}.Files"' in manifest
    sources = sorted((SHELL / 'java').rglob('*.java'))
    assert [path.name for path in sources] == ['Assets.java', 'Bridge.java', 'Files.java', 'MainActivity.java', 'Update.java']
    for path in sources:
        assert path.parent == JAVA and path.read_text(encoding='utf-8').startswith(f'package {build_apk.JAVA_PACKAGE};\n')
    # The version is the web app's, so the two cannot drift apart.
    name, code = build_apk.web_version()
    assert re.fullmatch(r'\d+\.\d+\.\d+', name) and code >= 1
    # Android 10 is where saving a picture needs no permission; the code relies on that and asks for none.
    assert build_apk.MIN_SDK == 29 and build_apk.TARGET_SDK >= 34
    # The one folder the tool empties is its own work folder.
    with pytest.raises(build_apk.Failed):
        build_apk.clean(tmp_path / 'anything')
    with pytest.raises(build_apk.Failed):
        build_apk.clean(ROOT / '.cache' / 'android' / 'build' / '..' / '..' / 'elsewhere')
    assert not (tmp_path / 'anything').exists()


def test_a_package_for_testing_has_a_key_of_its_own(tmp_path):
    # A package for testing lets a computer read what is in the app. With a key of its own it can never be installed over the real app.
    assert [path.name for path in build_apk.key_files(tmp_path)] == ['signing.keystore', 'signing-password.txt']
    assert [path.name for path in build_apk.key_files(tmp_path, True)] == ['testing.keystore', 'testing-password.txt']
    assert 'signing_key(jdk, keys, args.debuggable)' in (ROOT / 'tools' / 'android' / 'build-apk.py').read_text(encoding='utf-8')
    # Asked for by name, the real key is refused for such a package before anything is built.
    web = tmp_path / 'web'
    web.mkdir()
    (web / 'index.html').write_text('<!doctype html>', encoding='utf-8')
    real = build_apk.key_files(ROOT / '.data' / 'android')
    asked = argparse.Namespace(app_id=build_apk.DEFAULT_APP_ID, version_name=None, version_code=None, web=web, keystore=real[0], keystore_pass_file=real[1], debuggable=True)
    with pytest.raises(build_apk.Failed, match='测试用的包不用正式的钥匙'):
        build_apk.build(asked)
    try:
        jdk = build_apk.Jdk()
    except build_apk.Failed as missing:
        pytest.skip(f'no JDK here: {missing}')
    folder = tmp_path / 'keys'
    signing, testing = build_apk.signing_key(jdk, folder), build_apk.signing_key(jdk, folder, True)
    assert sorted(path.name for path in folder.iterdir()) == ['signing-password.txt', 'signing.keystore', 'testing-password.txt', 'testing.keystore']
    assert signing[0].read_bytes() != testing[0].read_bytes() and signing[1].read_text(encoding='ascii') != testing[1].read_text(encoding='ascii')
    # Asked again, they are the ones that are there: nothing is made anew.
    before = signing[0].read_bytes()
    assert build_apk.signing_key(jdk, folder) == signing and signing[0].read_bytes() == before
    # Half a pair is left alone, and said.
    testing[1].unlink()
    with pytest.raises(build_apk.Failed, match='testing.keystore'):
        build_apk.signing_key(jdk, folder, True)
    assert testing[0].is_file() and not testing[1].exists()


def test_signing_keys_and_tools_stay_out_of_git_and_out_of_images():
    ignored = (ROOT / '.gitignore').read_text(encoding='utf-8').splitlines()
    assert {'.data/', '.cache/', 'artifacts/', '*.keystore', '*.jks'} <= set(ignored)
    docker = (ROOT / '.dockerignore').read_text(encoding='utf-8').splitlines()
    assert {'.data', '.cache', 'artifacts', 'apps/android-shell', '**/*.keystore', '**/*.jks'} <= set(docker)
    # The key that the build tool makes lies where git and Docker do not look, and its password is never an argument on a command line.
    tool = (ROOT / 'tools' / 'android' / 'build-apk.py').read_text(encoding='utf-8')
    assert "ROOT / '.data' / 'android'" in tool and "'-storepass:file', password" in tool and "f'file:{password}'" in tool
    assert '-storepass\'' not in tool and 'pass:' not in tool.replace('-storepass:file', '')
