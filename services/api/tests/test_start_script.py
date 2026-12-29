"""start-local.bat is started by double-clicking it, so the bytes it is stored with matter.

Windows reads a batch file whose lines end in LF only at the wrong places once it holds text that is not ASCII:
on 2026-12-29 a copy saved that way printed "'Content' is not recognized as an internal or external command".
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / 'start-local.bat'


def test_the_start_script_keeps_windows_line_endings_and_has_no_byte_order_mark():
    data = SCRIPT.read_bytes()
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
    assert (ROOT / 'tools' / 'start-server.py').is_file() and (ROOT / 'services/local-models/fashn-vton/server.py').is_file()
    # The token goes from its file to the clipboard inside one command; it is never written to the window.
    assert not re.search(r'(?im)^\s*type\s', text) and 'set /p' not in text.lower()
    assert 'funnel' not in text and '--trust-proxy' not in text
