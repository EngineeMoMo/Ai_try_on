"""tools/keep-running.py keeps the try-on model and the server running on the computer at home (start-local.bat)."""
from __future__ import annotations

import importlib.util
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / 'tools' / 'keep-running.py'
spec = importlib.util.spec_from_file_location('keep_running', SCRIPT)
keeper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(keeper)


class Program:
    """A program that has stopped already, or is stopped by Ctrl+C while it is waited for."""

    def __init__(self, code: int | None, hangs: bool = False):
        self.code, self.hangs, self.killed, self.waits = code, hangs, False, []

    def wait(self, timeout=None):
        self.waits.append(timeout)
        if self.code is None:
            if len(self.waits) == 1:
                raise KeyboardInterrupt  # the person pressed Ctrl+C while it ran
            if self.hangs:
                raise subprocess.TimeoutExpired('program', timeout)
            return 0  # it ended when it got the Ctrl+C as well
        return self.code

    def kill(self):
        self.killed = True


def run(programs, ran, **more):
    """`programs`: what each start gives; `ran`: how long each of them runs, on a clock that only moves when a program runs."""
    programs, ran = list(programs), list(ran)
    lines, pauses, started, now = [], [], [], [0.0]

    def start(command, cwd=None):
        started.append((command, cwd))
        program = programs.pop(0)
        if isinstance(program, Exception):
            raise program
        now[0] += ran.pop(0) if ran else 0.0
        return program

    result = keeper.keep_running(['model.exe', '--fast'], 'C:/models', '试穿模型', start=start, clock=lambda: now[0], sleep=pauses.append, say=lines.append, **more)
    return result, lines, pauses, started


def test_the_pause_grows_while_the_program_keeps_stopping_and_is_short_again_after_a_steady_run():
    pause, seen = None, []
    for _ in range(8):
        pause = keeper.next_pause(pause, ran=0.5)
        seen.append(pause)
    assert seen == [2, 4, 8, 16, 32, 60, 60, 60]
    assert keeper.next_pause(60, ran=59.9) == 60
    assert keeper.next_pause(60, ran=60) == 2  # it had run for a minute: something new stopped it
    assert keeper.next_pause(None, ran=3600) == 2


def test_a_program_that_stops_is_started_again_with_the_same_command_and_one_line_says_so():
    result, lines, pauses, started = run([Program(1), Program(3), Program(0)], ran=[0.2, 0.2, 0.2], starts=3)
    assert result == 0  # how it ended the last time
    assert started == [(['model.exe', '--fast'], 'C:/models')] * 3
    assert pauses == [2, 4]
    assert len(lines) == 2
    assert '试穿模型停了（退出码 1），2 秒后重新启动。关掉这个窗口就是停止。' in lines[0]
    assert '试穿模型停了（退出码 3），4 秒后重新启动。' in lines[1]


def test_it_is_started_again_after_it_ended_without_an_error_too():
    _, lines, pauses, started = run([Program(0), Program(0)], ran=[5, 5], starts=2)
    assert len(started) == 2 and pauses == [2] and '退出码 0' in lines[0]


def test_after_a_steady_run_the_pause_starts_small_again():
    _, _, pauses, _ = run([Program(1)] * 5, ran=[1, 1, 1, 300, 1], starts=5)
    assert pauses == [2, 4, 8, 2]


def test_a_program_that_cannot_be_started_is_not_tried_again():
    result, lines, pauses, started = run([FileNotFoundError('model.exe')], ran=[])
    assert result == 1 and pauses == [] and len(started) == 1
    assert lines == ['试穿模型启动不了：model.exe']


def test_ctrl_c_stops_for_good_and_lets_the_program_finish():
    program = Program(None)
    result, lines, pauses, started = run([program], ran=[10])
    assert result == 0 and lines == [] and pauses == [] and len(started) == 1
    assert program.waits == [0.5, 15] and not program.killed


def test_a_program_that_does_not_end_after_ctrl_c_is_ended():
    program = Program(None, hangs=True)
    result, *_ = run([program], ran=[10])
    assert result == 0 and program.killed


def test_ctrl_c_during_the_pause_stops_too():
    started = []

    def start(command, cwd=None):
        started.append(command)
        return Program(1)

    def interrupted(_seconds):
        raise KeyboardInterrupt

    assert keeper.keep_running(['x'], None, '衣序', start=start, sleep=interrupted, say=lambda _line: None) == 0
    assert len(started) == 1


def test_run_for_real_a_program_that_exits_is_started_again_in_the_folder_given(tmp_path):
    marks = tmp_path / 'starts.txt'
    child = f"import os, sys; open({str(marks)!r}, 'a').write(os.getcwd() + '\\n'); sys.exit(3)"
    folder = tmp_path / 'run here'
    folder.mkdir()
    keeper_process = subprocess.Popen(
        [sys.executable, str(SCRIPT), '--name', 'model', '--cwd', str(folder), '--', sys.executable, '-c', child],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env={**os.environ, 'PYTHONUTF8': '1'})
    try:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline and (not marks.exists() or len(marks.read_text().splitlines()) < 2):
            time.sleep(0.1)
        starts = marks.read_text().splitlines()
    finally:
        keeper_process.kill()
        output = keeper_process.communicate(timeout=15)[0].decode('utf-8', errors='replace')
    assert len(starts) >= 2, output
    assert all(Path(line).resolve() == folder.resolve() for line in starts)
    assert '试穿模型停了（退出码 3），2 秒后重新启动。关掉这个窗口就是停止。' in output


def test_a_program_named_with_a_folder_is_found_from_where_the_keeper_was_started(tmp_path):
    assert keeper.program_path('python') == 'python'  # a bare name is left to the system
    assert keeper.program_path('tools/x.exe') == os.path.abspath('tools/x.exe')
    assert keeper.program_path(sys.executable) == os.path.abspath(sys.executable)
    # For real: the program is named from the keeper's own folder, it runs in another one, and Windows is told not to look in the
    # current folder by itself (some computers are set up like that).
    marks = tmp_path / 'starts.txt'
    child = f"import os, sys; open({str(marks)!r}, 'a').write(os.getcwd() + '\\n'); sys.exit(0)"
    folder = tmp_path / 'run here'
    folder.mkdir()
    here = Path(sys.executable).parent
    keeper_process = subprocess.Popen(
        [sys.executable, str(SCRIPT), '--cwd', str(folder), '--', './' + Path(sys.executable).name, '-c', child], cwd=here,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env={**os.environ, 'PYTHONUTF8': '1', 'NoDefaultCurrentDirectoryInExePath': '1'})
    try:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline and keeper_process.poll() is None and not marks.exists():
            time.sleep(0.1)
    finally:
        keeper_process.kill()
        output = keeper_process.communicate(timeout=15)[0].decode('utf-8', errors='replace')
    assert marks.exists(), output
    assert Path(marks.read_text().splitlines()[0]).resolve() == folder.resolve()


def test_only_one_keeper_holds_a_key_and_it_is_free_again_when_that_one_is_gone(tmp_path):
    first = keeper.hold('server-8000', tmp_path)
    assert first is not None
    assert keeper.hold('server-8000', tmp_path) is None  # taken
    other = keeper.hold('model-9000', tmp_path)  # another key is another lock
    assert other is not None
    other.close()
    first.close()
    again = keeper.hold('server-8000', tmp_path)
    assert again is not None
    again.close()


def test_when_no_lock_file_can_be_made_the_program_is_kept_running_all_the_same(tmp_path, monkeypatch):
    with pytest.raises(OSError):
        keeper.hold('server-8000', tmp_path / 'not here')
    ran = []

    def no_folder(key, folder=None):
        raise PermissionError('the folder for temporary files cannot be written to')

    monkeypatch.setattr(keeper, 'hold', no_folder)
    monkeypatch.setattr(keeper, 'keep_running', lambda command, cwd, name, **more: ran.append((command, name)) or 0)
    monkeypatch.setattr(sys, 'argv', ['keep-running.py', '--name', 'server', '--one', 'server-8000', '--', 'python', 'x.py'])
    with pytest.raises(SystemExit) as stopped:
        keeper.main()
    assert stopped.value.code == 0 and ran == [(['python', 'x.py'], '衣序')]
    monkeypatch.setattr(sys, 'argv', ['keep-running.py', '--held', 'server-8000'])
    with pytest.raises(SystemExit) as stopped:
        keeper.main()
    assert stopped.value.code == 1  # nobody can hold a lock that cannot be made


def test_for_real_a_second_keeper_with_the_same_key_ends_and_the_program_does_not_hold_the_key(tmp_path):
    # The keepers and the questions are separate processes, as they are when start-local.bat is run twice.
    environment = {**os.environ, 'PYTHONUTF8': '1', 'TMP': str(tmp_path), 'TEMP': str(tmp_path), 'TMPDIR': str(tmp_path)}
    marks = tmp_path / 'starts.txt'
    child = f"import os, time; open({str(marks)!r}, 'a').write(str(os.getpid()) + '\\n'); time.sleep(60)"

    def held():
        return subprocess.run([sys.executable, str(SCRIPT), '--held', 'server-8011'], env=environment, capture_output=True, timeout=30).returncode

    assert held() == 1  # nobody yet
    # Nothing is read from the first keeper: the program it starts outlives it here and would keep a pipe open.
    first = subprocess.Popen([sys.executable, str(SCRIPT), '--name', 'server', '--one', 'server-8011', '--', sys.executable, '-c', child],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=environment)
    try:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline and not marks.exists():
            time.sleep(0.1)
        assert marks.exists() and held() == 0
        second = subprocess.run([sys.executable, str(SCRIPT), '--name', 'server', '--one', 'server-8011', '--', sys.executable, '-c', child],
                                env=environment, capture_output=True, timeout=30)
        assert second.returncode == 0 and '衣序已经有一个窗口在看着，这个窗口可以关掉。' in second.stdout.decode('utf-8')
        assert len(marks.read_text().splitlines()) == 1  # the second one started nothing
        other = subprocess.run([sys.executable, str(SCRIPT), '--held', 'server-8012'], env=environment, capture_output=True, timeout=30)
        assert other.returncode == 1  # another port is another key
    finally:
        first.kill()  # the keeper goes; the program it started is still there
        first.wait(timeout=15)
    try:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline and held() == 0:
            time.sleep(0.2)
        assert held() == 1  # free again, although the program is still running: it never had the key
    finally:
        for line in marks.read_text().splitlines():
            try:
                os.kill(int(line), signal.SIGTERM)
            except OSError:
                pass  # it had ended already


@pytest.mark.parametrize('arguments, message', [
    (['--name', 'model'], 'nothing to run'),
    (['--cwd', 'no such folder here', '--', sys.executable, '-c', 'pass'], 'No such folder'),
    (['--one', '../elsewhere', '--', sys.executable, '-c', 'pass'], 'letters, digits'),
    (['--held', 'a b'], 'letters, digits'),
])
def test_wrong_use_is_said_and_nothing_is_started(arguments, message):
    done = subprocess.run([sys.executable, str(SCRIPT), *arguments], capture_output=True, text=True, timeout=30)
    assert done.returncode != 0 and message in done.stderr
