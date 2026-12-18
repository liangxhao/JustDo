"""Exercise the Linux launcher without contacting a database or starting LiteLLM."""

import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest


NATIVE = Path(__file__).resolve().parents[1] / 'native'


@unittest.skipUnless(sys.platform == 'linux' and shutil.which('bash') and shutil.which('nohup'),
                     'requires Linux, Bash and nohup')
class NativeShellTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.deployment = self.root / 'native deployment'
        self.deployment.mkdir()
        for name in ('start.sh', 'rotate_logs.py'):
            shutil.copyfile(NATIVE / name, self.deployment / name)
        self.log_file = self.deployment / 'logs' / 'rotating' / 'litellm.log'
        runner = self.root / 'test interpreter'
        runner.write_text('''#!/usr/bin/env bash
if [[ "${1##*/}" == start.py ]]; then
    shift
    exec "$TEST_PYTHON" "$TEST_SERVER" "$@"
fi
exec "$TEST_PYTHON" "$@"
''', encoding='utf-8')
        runner.chmod(0o700)
        server = self.root / 'test_service.py'
        server.write_text('''import os
from pathlib import Path
import signal
import sys

def stop(*_):
    print('service stopped', file=sys.stderr, flush=True)
    raise SystemExit(0)

signal.signal(signal.SIGTERM, stop)
Path('service-started').touch()
mode = sys.argv[1]
print(f'pid={os.getpid()} mode={mode}', flush=True)
print('service stderr', file=sys.stderr, flush=True)
if mode != 'init':
    while True:
        signal.pause()
''', encoding='utf-8')
        self.command = ['bash', str(self.deployment / 'start.sh')]
        self.environment = dict(os.environ, LITELLM_PYTHON=str(runner), TEST_PYTHON=sys.executable,
                                TEST_SERVER=str(server))
        for name in ('LITELLM_LOG_FILE', 'LITELLM_LOG_MAX_SIZE_MIB', 'LITELLM_LOG_MAX_FILES'):
            self.environment.pop(name, None)

    def test_nohup_keeps_service_pid_and_collects_shutdown_output(self):
        import pty

        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        with subprocess.Popen(['nohup', *self.command], cwd=self.root, env=self.environment,
                              stdin=slave, stdout=slave, stderr=slave,
                              start_new_session=True) as process:
            try:
                self.wait_for_log_line('service stderr')
                process.terminate()
                self.assertEqual(process.wait(timeout=5), 0)
                self.wait_for_log_line('service stopped')
                self.assertEqual(self.log_file.read_text().splitlines(),
                                 [f'pid={process.pid} mode=serve', 'service stderr', 'service stopped'])
                diagnostics = (self.root / 'nohup.out').read_text()
                self.assertNotIn('service stderr', diagnostics)
                self.assertNotIn('service stopped', diagnostics)
            finally:
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGKILL)

    def wait_for_log_line(self, line):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if self.log_file.exists() and line in self.log_file.read_text().splitlines():
                return
            time.sleep(0.025)
        self.fail(f'Timed out waiting for log line {line!r}.')

    def test_launcher_does_not_start_service_if_log_cannot_open(self):
        directory = self.root / 'directory.log'
        directory.mkdir()
        fifo = self.root / 'fifo.log'
        os.mkfifo(fifo)
        for blocked in (directory, fifo):
            with self.subTest(path=blocked):
                environment = dict(self.environment, LITELLM_LOG_FILE=str(blocked))
                result = subprocess.run(self.command, cwd=self.root, env=environment,
                                        capture_output=True, text=True, timeout=5)

                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn('LiteLLM log writer did not start.', result.stderr)
                self.assertFalse((self.root / 'service-started').exists())

    def test_init_keeps_console_without_opening_service_log(self):
        result = subprocess.run([*self.command, 'init'], cwd=self.root, env=self.environment,
                                capture_output=True, text=True, timeout=5)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('mode=init', result.stdout)
        self.assertIn('service stderr', result.stderr)
        self.assertFalse(self.log_file.exists())

    @unittest.skipUnless(Path('/dev/full').is_char_device(), 'requires /dev/full')
    def test_failed_diagnostic_does_not_break_service_log_pipe(self):
        self.log_file.parent.mkdir(parents=True)
        self.log_file.with_name('litellm.1.log').mkdir()
        command = [sys.executable, str(self.deployment / 'rotate_logs.py'), '--notify-ready',
                   '--max-size-mib', '1', '--max-files', '2', str(self.log_file)]

        with open('/dev/full', 'wb') as diagnostics, subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=diagnostics,
        ) as writer:
            try:
                self.assertEqual(writer.stdout.readline(), b'READY\n')
                with writer.stdin:
                    writer.stdin.write(b'x' * (3 * 1024 * 1024))
                self.assertEqual(writer.wait(timeout=5), 1)
            finally:
                if writer.poll() is None:
                    writer.kill()
