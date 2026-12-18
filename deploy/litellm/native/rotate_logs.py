"""Write a merged service log stream to bounded, numbered files."""

import argparse
from contextlib import contextmanager
import errno
import os
from pathlib import Path
import re
import signal
import stat
import sys


MIB = 1024 * 1024
READ_SIZE = 64 * 1024


def _open_private(name, flags):
    flags |= getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_NOFOLLOW', 0)
    descriptor = os.open(name, flags, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise OSError(errno.EINVAL, 'Expected a regular log file', name)
    except OSError:
        os.close(descriptor)
        raise
    return descriptor


@contextmanager
def _exclusive_writer(path):
    lock_path = path.with_name(f'{path.name}.lock')
    with open(lock_path, 'ab', opener=_open_private) as lock:
        if os.name == 'nt':
            import msvcrt

            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def _archive_path(path, index):
    if index == 0:
        return path
    return path.with_name(f'{path.stem}.{index}{path.suffix}')


def _remove_excess_archives(path, max_files):
    archive_name = re.compile(rf'{re.escape(path.stem)}\.([1-9][0-9]*){re.escape(path.suffix)}')
    for entry in path.parent.iterdir():
        match = archive_name.fullmatch(entry.name)
        if match and int(match[1]) >= max_files:
            entry.unlink(missing_ok=True)


def _rotate(path, max_files):
    for index in range(max_files - 1, 0, -1):
        try:
            _archive_path(path, index - 1).replace(_archive_path(path, index))
        except FileNotFoundError:
            continue


def _write_stream(source, path, max_bytes, max_files, *, on_ready=None):
    _remove_excess_archives(path, max_files)
    read_size = min(max_bytes, READ_SIZE)
    active = open(path, 'ab', opener=_open_private)
    try:
        size = active.tell()
        if on_ready is not None:
            on_ready()
        while record := source.readline(read_size):
            if size + len(record) > max_bytes:
                active.close()
                _rotate(path, max_files)
                active = open(path, 'wb', opener=_open_private)
                size = 0
            active.write(record)
            active.flush()
            size += len(record)
    finally:
        active.close()


def _positive_int(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError('expected a positive integer')
    return number


def _report_error(message):
    try:
        os.write(2, f'[LiteLLMLogRotation] {message}\n'.encode('utf-8', errors='backslashreplace'))
    except OSError:
        # The diagnostic destination may also be full or closed.
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('log_file', type=Path, help='path to the active log file')
    parser.add_argument('--max-size-mib', type=_positive_int,
                        default=os.getenv('LITELLM_LOG_MAX_SIZE_MIB') or '100')
    parser.add_argument('--max-files', type=_positive_int,
                        default=os.getenv('LITELLM_LOG_MAX_FILES') or '5',
                        help='maximum number of files including the active log')
    parser.add_argument('--notify-ready', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    source = sys.stdin.buffer
    # The server handles Ctrl+C. Keep receiving its shutdown output until EOF.
    signal.signal(signal.SIGINT, signal.SIG_IGN)

    ready = not args.notify_ready

    def report_ready():
        nonlocal ready
        print('READY', flush=True)
        ready = True

    try:
        args.log_file.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with _exclusive_writer(args.log_file):
            try:
                _write_stream(source, args.log_file, args.max_size_mib * MIB, args.max_files,
                              on_ready=report_ready if args.notify_ready else None)
            except OSError as error:
                if not ready:
                    raise
                _report_error(f'{error}. Discarding further output until restart.')
                # Keep draining the pipe so a full disk does not block the service.
                while source.read(READ_SIZE):
                    pass
                return 1
    except OSError as error:
        _report_error(error)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
