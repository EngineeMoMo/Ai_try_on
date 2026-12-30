"""Keep one program running: start it, and start it again when it stops by itself.

    python tools/keep-running.py --name server -- services/api/.venv/Scripts/python.exe tools/start-server.py

start-local.bat runs the try-on model and the Yixu server through this, each in a window of its own. Closing that window, or Ctrl+C in it,
stops the program for good. A program that stops by itself (it crashed, the graphics driver was updated under it, its port was still
held) is started again after a pause. The pause grows from 2 seconds to a minute while the program keeps stopping, and is short again
once it has run for a minute. What the program writes goes to the same window; nothing is added to it but one line per stop.

With --one KEY only one keeper with that key runs at a time: a second one says so and ends, so starting twice never leaves two
of them fighting over one port. --held KEY only asks whether one is running (0: yes, 1: no).
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import BinaryIO

# What the window calls the program. Plain keys on the command line: a batch file passes other letters only when its code page fits.
NAMES = {'model': '试穿模型', 'server': '衣序'}
FIRST_PAUSE = 2.0
LONGEST_PAUSE = 60.0
# A program that ran this long had started properly: whatever stopped it then is taken as something new.
STEADY = 60.0


def next_pause(previous: float | None, ran: float, first: float = FIRST_PAUSE, longest: float = LONGEST_PAUSE, steady: float = STEADY) -> float:
    """How long to wait before the next start: `previous` is the pause before the run that just ended, None before the first."""
    if previous is None or ran >= steady:
        return first
    return min(previous * 2, longest)


def program_path(first: str) -> str:
    """A program named with a folder is looked for from the folder this was started in, whatever folder it then runs in. Left alone,
    Windows looks there and Linux in the folder given with --cwd, and Windows does not look at all when the name has forward slashes
    and NoDefaultCurrentDirectoryInExePath is set. A bare name (python) is found the usual way. Links are kept as they are: the
    python of a virtual environment on Linux is one."""
    return os.path.abspath(first) if os.path.dirname(first) else first


def hold(key: str, folder: Path | None = None) -> BinaryIO | None:
    """Takes the lock called `key`: gives back the open file that holds it, or None when another keeper has it. The system lets go
    of the lock when the process ends, however it ends, so nothing is left to tidy up after a crash. The program that is kept
    running does not get the lock: Python does not hand open files on to the programs it starts. So the lock says that a keeper is
    watching, not that the program is alive. That is meant: a program that hangs on after its keeper was ended must not stop a
    new start with words about a window that is not there. Such a program is found by its port instead, which start-local.bat
    asks about before it starts anything. Raises OSError when the lock file cannot be made at all."""
    handle = open((folder or Path(tempfile.gettempdir())) / f'yixu-keep-running-{key}.lock', 'a+b')
    try:
        if os.name == 'nt':
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        return None
    return handle


def _key(text: str) -> str:
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,60}', text):
        raise argparse.ArgumentTypeError('letters, digits, dot, dash and underscore only')  # it becomes part of a file name
    return text


def _ended(process: subprocess.Popen) -> int:
    # Asked again and again instead of once without an end: on Windows a wait without an end does not notice Ctrl+C.
    while True:
        try:
            return process.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            continue


def _let_finish(process: subprocess.Popen) -> None:
    """Ctrl+C reaches the program too. It gets a moment to finish what it is doing."""
    try:
        process.wait(timeout=15)
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        process.kill()


def keep_running(
    command: Sequence[str], cwd: str | None, name: str, *,
    start: Callable[..., subprocess.Popen] = subprocess.Popen, clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep, say: Callable[[str], None] = print,
    first: float = FIRST_PAUSE, longest: float = LONGEST_PAUSE, steady: float = STEADY, starts: int | None = None,
) -> int:
    """Runs until it is interrupted (0) or the program cannot be started at all (1). With `starts`: until the program has been
    started that often, and gives back how it ended the last time."""
    pause: float | None = None
    started = 0
    process: subprocess.Popen | None = None
    try:
        while True:
            began = clock()
            try:
                process = start(list(command), cwd=cwd)
            except OSError as error:
                # Not there, or not a program: trying again would not change that.
                say(f'{name}启动不了：{error}')
                return 1
            started += 1
            code = _ended(process)
            process = None
            if starts is not None and started >= starts:
                return code
            pause = next_pause(pause, clock() - began, first, longest, steady)
            say(f'[{time.strftime("%H:%M:%S")}] {name}停了（退出码 {code}），{pause:g} 秒后重新启动。关掉这个窗口就是停止。')
            sleep(pause)
    except KeyboardInterrupt:
        if process is not None:
            _let_finish(process)
        return 0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--name', default='', help='What the lines in the window call the program: model, server, or any words.')
    parser.add_argument('--cwd', type=Path, default=None, help='The folder the program is started in.')
    parser.add_argument('--one', metavar='KEY', type=_key, default=None, help='Only one keeper with this key runs at a time; a second one says so and ends.')
    parser.add_argument('--held', metavar='KEY', type=_key, default=None, help='Only asks: ends with 0 when a keeper with this key is running, with 1 when none is.')
    parser.add_argument('command', nargs=argparse.REMAINDER, help='After --: the program and what it is given.')
    args = parser.parse_args()
    if args.held is not None:
        try:
            lock = hold(args.held)
        except OSError:
            raise SystemExit(1) from None  # no lock can be made here, so nobody holds one
        if lock is None:
            raise SystemExit(0)
        lock.close()
        raise SystemExit(1)
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command:
        parser.error('nothing to run: put the program after --')
    command[0] = program_path(command[0])
    if args.cwd is not None and not args.cwd.is_dir():
        raise SystemExit(f'No such folder: {args.cwd}')
    if not sys.stdout.isatty():
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')  # type: ignore[union-attr]  # a file or a pipe takes UTF-8 whatever the code page
    name = NAMES.get(args.name, args.name) or Path(command[0]).name
    lock, taken = None, False
    if args.one is not None:
        try:
            lock = hold(args.one)  # kept until this process ends
            taken = lock is None
        except OSError:
            pass  # the folder for temporary files cannot be written to: better to run without the lock than not at all
    if taken:
        print(f'{name}已经有一个窗口在看着，这个窗口可以关掉。', flush=True)
        raise SystemExit(0)
    raise SystemExit(keep_running(command, str(args.cwd) if args.cwd else None, name, say=lambda line: print(line, flush=True)))


if __name__ == '__main__':
    main()
