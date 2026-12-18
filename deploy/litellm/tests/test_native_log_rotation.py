from io import BytesIO
from pathlib import Path
import subprocess
import sys

from native import rotate_logs


SINK = Path(rotate_logs.__file__)


def test_command_rotates_merged_output_and_retains_the_newest_files(tmp_path):
    output = tmp_path / 'service' / 'litellm.log'
    existing_redirect = tmp_path / 'service.log'
    existing_redirect.write_bytes(b'previous redirected log\n')
    character = '测'.encode('utf-8')
    records = [f'{index:02}:'.encode() + character * 20_000 + b'\n' for index in range(54)]
    producer_code = """
import os
if os.name == 'nt':
    import msvcrt
    msvcrt.setmode(1, os.O_BINARY)
    msvcrt.setmode(2, os.O_BINARY)
for index in range(54):
    os.write(1 + index % 2, f'{index:02}:'.encode() + '\\u6d4b'.encode() * 20_000 + b'\\n')
"""
    command = [sys.executable, str(SINK), '--max-size-mib', '1', '--max-files', '3', str(output)]
    with subprocess.Popen([sys.executable, '-c', producer_code], stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT) as producer:
        with producer.stdout:
            result = subprocess.run(command, stdin=producer.stdout, capture_output=True, timeout=15)
        assert producer.wait(timeout=15) == 0

    assert result.returncode == 0, result.stderr.decode()
    paths = [output.with_name('litellm.2.log'), output.with_name('litellm.1.log'), output]
    assert sorted(output.parent.glob('*.log')) == sorted(paths)
    assert all(path.stat().st_size <= rotate_logs.MIB for path in paths)
    assert b''.join(path.read_bytes() for path in paths) == b''.join(records[17:])
    assert existing_redirect.read_bytes() == b'previous redirected log\n'


def test_restart_appends_to_active_file_and_applies_new_retention(tmp_path):
    output = tmp_path / 'litellm.log'
    rotate_logs._write_stream(BytesIO(b'a1\nb1\nc1\nd1\ne1\n'), output, 6, 3)
    unrelated = tmp_path / 'other.3.log'
    unrelated.write_bytes(b'unrelated')

    rotate_logs._write_stream(BytesIO(b'f1\n'), output, 6, 2)

    assert output.read_bytes() == b'e1\nf1\n'
    assert output.with_name('litellm.1.log').read_bytes() == b'c1\nd1\n'
    assert not output.with_name('litellm.2.log').exists()
    assert unrelated.read_bytes() == b'unrelated'


def test_oversized_record_is_preserved_without_exceeding_limit(tmp_path):
    output = tmp_path / 'litellm.log'
    record = 'a长行'.encode('utf-8')

    rotate_logs._write_stream(BytesIO(record), output, 4, 2)

    archive = output.with_name('litellm.1.log')
    assert archive.stat().st_size == 4
    assert output.stat().st_size == 3
    assert archive.read_bytes() + output.read_bytes() == record


def test_second_writer_cannot_use_the_same_log_path(tmp_path):
    output = tmp_path / 'litellm.log'
    output.write_bytes(b'active writer\n')

    with rotate_logs._exclusive_writer(output):
        result = subprocess.run([sys.executable, str(SINK), str(output)], input=b'second writer\n',
                                capture_output=True, timeout=10)

    assert result.returncode == 1
    assert output.read_bytes() == b'active writer\n'


def test_write_failure_drains_the_pipe_and_reports_failure(tmp_path):
    output = tmp_path / 'litellm.log'
    output.mkdir()

    result = subprocess.run([sys.executable, str(SINK), str(output)], input=b'x' * rotate_logs.MIB,
                            capture_output=True, timeout=10)

    assert result.returncode == 1
    assert b'Discarding further output until restart.' in result.stderr
    assert list(output.iterdir()) == []
