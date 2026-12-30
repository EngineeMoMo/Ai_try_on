"""start-local.bat and autostart-local.bat are started by double-clicking them, so the bytes they are stored with matter.

Windows reads a batch file whose lines end in LF only at the wrong places once it holds text that is not ASCII:
on 2026-12-29 a copy saved that way printed "'Content' is not recognized as an internal or external command".
"""
from pathlib import Path
import os
import re
import subprocess
import sys

import pytest

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / 'start-local.bat'
AUTOSTART = ROOT / 'autostart-local.bat'


@pytest.mark.parametrize('script', [SCRIPT, AUTOSTART], ids=lambda path: path.name)
def test_the_bat_files_keep_windows_line_endings_and_have_no_byte_order_mark(script):
    data = script.read_bytes()
    assert data.startswith(b'@echo off\r\n')  # a byte-order mark would come before this and break the first line
    assert data.count(b'\r') == data.count(b'\n') == data.count(b'\r\n') > 0
    assert data.split(b'\r\n')[1] == b'chcp 65001 >nul'  # the messages are UTF-8, so the console is switched to it first
    data.decode('utf-8')


def test_the_start_script_points_at_files_that_exist_and_never_prints_the_token():
    text = SCRIPT.read_text(encoding='utf-8')
    for relative in re.findall(r'%ROOT%\\((?:tools|services|apps)\\[\w.\\-]+)', text):
        if '.venv' in relative or 'dist\\build' in relative or relative.endswith('.txt'):
            continue  # made on the computer: environments, the build and the token are not in the repository
        assert (ROOT / relative.replace('\\', '/')).exists(), relative
    tools = set(re.findall(r'tools\\([\w-]+\.py)', text))
    assert tools == {'create-access-token.py', 'keep-running.py', 'start-server.py'}
    assert all((ROOT / 'tools' / name).is_file() for name in tools) and (ROOT / 'services/local-models/fashn-vton/server.py').is_file()
    # The token goes from its file to the clipboard inside one command; it is never written to the window.
    assert not re.search(r'(?im)^\s*type\s', text) and 'set /p' not in text.lower()
    assert 'funnel' not in text and '--trust-proxy' not in text


def test_both_programs_are_started_through_the_keeper_under_names_it_knows():
    text = SCRIPT.read_text(encoding='utf-8')
    started = [line for line in text.splitlines() if line.startswith('start "衣序 - ')]
    assert len(started) == 2 and all('tools\\keep-running.py --name ' in line and ' -- "' in line for line in started)
    names = [re.search(r'--name (\w+)', line).group(1) for line in started]
    keeper = (ROOT / 'tools' / 'keep-running.py').read_text(encoding='utf-8')
    assert names == ['model', 'server'] and all(f"'{name}': " in keeper for name in names)


def test_a_port_that_something_already_has_is_left_alone_for_the_model_as_for_the_server():
    lines = SCRIPT.read_text(encoding='utf-8').splitlines()
    asked = {}
    for key, port, busy in (('model', 'YIXU_MODEL_PORT', 'model_port_busy'), ('server', 'YIXU_PORT', 'port_busy')):
        held = lines.index(f'"%API_PY%" tools\\keep-running.py --held {key}-%{port}%')
        started = next(index for index, line in enumerate(lines) if line.startswith('start "衣序 - ') and f'--name {key} ' in line)
        asked[key] = lines.index(f'call :listening %{port}%', held)
        # Asked after the keeper's lock and before anything is started: a program that lost its keeper has the port, not the lock.
        assert held < asked[key] < started and lines[asked[key] + 1] == f'if not errorlevel 1 goto {busy}'
    # The server cannot do without its port. Without the model the rest still works: the server is started, and nothing is waited for.
    busy = lines.index(':model_port_busy')
    assert lines[busy + 3:busy + 5] == ['set "MODEL_PORT_BUSY=1"', 'goto server'] and '%YIXU_MODEL_PORT% 端口已经有程序占着' in lines[busy + 1]
    waiting = lines.index(':wait_model')
    assert 'if defined MODEL_PORT_BUSY goto ready' in lines[waiting:waiting + 4]
    assert lines.index('set "MODEL_PORT_BUSY="') < asked['model']  # not taken over from whoever ran the script


def test_started_by_windows_it_opens_no_browser_and_asks_nothing():
    lines = SCRIPT.read_text(encoding='utf-8').splitlines()
    assert 'if /i "%~1"=="/logon" set "LOGON=1"' in lines
    leaves = lines.index('if defined LOGON goto end')
    browser = lines.index('start "" "%APP%/"')
    question = next(index for index, line in enumerate(lines) if line.startswith('choice '))
    assert lines.index(':ready') < leaves < browser < question
    # When it did not start, the window that stays says so in its title, where it shows on the taskbar.
    failed = lines.index(':failed')
    assert 'if defined LOGON title 衣序 - 没有启动' in lines[failed:]


def test_the_autostart_script_only_makes_and_removes_one_shortcut():
    text = AUTOSTART.read_text(encoding='utf-8')
    assert "$s.TargetPath = $env:YIXU_START; $s.Arguments = '/logon'" in text and '$s.WindowStyle = 7' in text  # 7: minimised
    assert 'set "YIXU_START=%YIXU_ROOT%\\start-local.bat"' in text and 'set "YIXU_LINK=%YIXU_STARTUP_DIR%\\衣序.lnk"' in text
    removed = [line for line in text.splitlines() if re.match(r'(?i)\s*(del|erase|rd|rmdir)\b', line)]
    assert removed == ['del /f /q "%YIXU_LINK%"']
    # Nothing else of Windows is touched: no registry, no scheduled task, no service, no asking for administrator rights.
    assert not re.search(r'(?i)\b(reg(\.exe)?\s+(add|delete)|schtasks|sc(\.exe)?\s+(create|config)|runas|Set-ItemProperty|New-ItemProperty)\b', text)


@pytest.mark.skipif(sys.platform != 'win32', reason='a batch file')
def test_the_autostart_script_for_real_in_a_folder_that_stands_in_for_the_startup_folder(tmp_path):
    folder = tmp_path / '启动 文件夹'
    folder.mkdir()
    environment = {**os.environ, 'YIXU_STARTUP_DIR': str(folder)}

    def run(*words, keys=None):
        # A console of its own: the file switches its console to UTF-8, and that must not reach the console the tests run in.
        done = subprocess.run(['cmd.exe', '/c', str(AUTOSTART), *words], env=environment, input=keys, capture_output=True, timeout=120,
                              creationflags=subprocess.CREATE_NO_WINDOW)
        return done.returncode, done.stdout.decode('utf-8', errors='replace')

    def shortcut():
        read = ("$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $env:YIXU_STARTUP_DIR '衣序.lnk')); "
                "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $s.TargetPath; $s.Arguments; $s.WorkingDirectory; $s.WindowStyle")
        done = subprocess.run(['powershell', '-NoProfile', '-Command', read], env=environment, capture_output=True, timeout=120,
                              creationflags=subprocess.CREATE_NO_WINDOW)
        return done.stdout.decode('utf-8').splitlines()

    link = folder / '衣序.lnk'
    assert run('status') == (0, '关\r\n') and not link.exists()
    code, said = run('on')
    assert code == 0 and '已经打开' in said and link.is_file()
    assert shortcut() == [str(SCRIPT), '/logon', str(ROOT), '7']
    assert run('status') == (0, '开\r\n')
    assert run('on')[0] == 0 and [path.name for path in folder.iterdir()] == ['衣序.lnk']  # switching it on twice leaves one
    code, said = run('off')
    assert code == 0 and '已经关掉' in said and not link.exists()
    assert run('off')[0] == 0 and run('status') == (0, '关\r\n')
    # Double-clicked it asks first: N changes nothing, Y does.
    code, said = run(keys=b'N')
    assert code == 0 and '现在是关着的' in said and '没有改' in said and not link.exists()
    code, said = run(keys=b'Y')
    assert code == 0 and '已经打开' in said and link.is_file()
    code, said = run(keys=b'Y')
    assert code == 0 and '现在是开着的' in said and '已经关掉' in said and not link.exists()
    # A shortcut left over from another place (the project folder was moved): it says so, and Y points it here.
    other = 'C:\\somewhere else\\start-local.bat'

    def left_over():
        write = ("$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $env:YIXU_STARTUP_DIR '衣序.lnk')); "
                 f"$s.TargetPath = '{other}'; $s.Save()")
        subprocess.run(['powershell', '-NoProfile', '-Command', write], env=environment, check=True, timeout=120, creationflags=subprocess.CREATE_NO_WINDOW)

    left_over()
    assert run('status') == (0, f'开，启动的是另一个位置：{other}\r\n')
    code, said = run(keys=b'N')
    assert code == 0 and '另一个位置的衣序' in said and '没有改' in said and shortcut()[0] == other
    code, said = run(keys=b'Y')
    assert code == 0 and '已经打开' in said and shortcut()[:2] == [str(SCRIPT), '/logon']
    left_over()
    code, said = run(keys=b'D')
    assert code == 0 and '已经关掉' in said and not link.exists()
    # The same folder written with short names (AI_TRY~1) is this place, not another one.
    import ctypes
    buffer = ctypes.create_unicode_buffer(1024)
    ctypes.windll.kernel32.GetShortPathNameW(str(AUTOSTART), buffer, len(buffer))
    if buffer.value and buffer.value.lower() != str(AUTOSTART).lower():  # short names can be switched off for a drive
        assert run('on')[0] == 0
        done = subprocess.run(['cmd.exe', '/c', buffer.value, 'status'], env=environment, capture_output=True, timeout=120, creationflags=subprocess.CREATE_NO_WINDOW)
        assert done.stdout.decode('utf-8') == '开\r\n'
        assert run('off')[0] == 0 and not link.exists()
    # Wrong use and a folder that is not there change nothing.
    assert run('maybe')[0] == 2 and not link.exists()
    environment['YIXU_STARTUP_DIR'] = str(folder / 'not here')
    code, said = run('on')
    assert code == 1 and '没有改' in said and list(folder.iterdir()) == []
