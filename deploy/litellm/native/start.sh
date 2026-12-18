#!/usr/bin/env bash
set -euo pipefail
umask 077
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PYTHON_BIN="${LITELLM_PYTHON:-$SCRIPT_DIR/.venv/bin/python}"
mode="${1:-serve}"

if [[ "$mode" == serve || "$mode" == up ]]; then
    log_file="${LITELLM_LOG_FILE:-$SCRIPT_DIR/logs/rotating/litellm.log}"
    coproc LOG_WRITER {
        exec "$PYTHON_BIN" "$SCRIPT_DIR/rotate_logs.py" --notify-ready -- "$log_file"
    }
    ready_fd="${LOG_WRITER[0]:-}"
    input_fd="${LOG_WRITER[1]:-}"
    if [[ -z "$ready_fd" || -z "$input_fd" ]] ||
        ! IFS= read -r -u "$ready_fd" ready || [[ "$ready" != READY ]]; then
        printf '%s\n' 'LiteLLM log writer did not start.' >&2
        exit 1
    fi
    # Keep this process as the service PID and give the writer only its log stream.
    exec >&"$input_fd" 2>&1
    exec {ready_fd}<&- {input_fd}>&-
fi

exec "$PYTHON_BIN" "$SCRIPT_DIR/start.py" "$mode"
