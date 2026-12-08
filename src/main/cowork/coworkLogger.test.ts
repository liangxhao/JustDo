import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test, vi } from 'vitest';

import { coworkLog, getCoworkLogPath } from './coworkLogger';

const appState = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({ app: { getPath: () => appState.userData } }));

test('writes one physical line per Cowork log call', () => {
  appState.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-logs-'));
  try {
    const stack = 'Error: timed out\n    at connect (gateway.ts:42:3)';
    coworkLog('WARN', 'Gateway', 'Retry scheduled');
    coworkLog('ERROR', 'Gateway\r\nConnection', 'Request failed\r\nRetry pending', {
      runId: 'run-1',
      details: { stack },
    });

    const content = fs.readFileSync(getCoworkLogPath(), 'utf8');
    expect(content.split('\n').map(line => line.replace(/^\[[^\]]+\] /, ''))).toEqual([
      '[WARN] [Gateway] Retry scheduled',
      '[ERROR] [Gateway\\r\\nConnection] Request failed\\r\\nRetry pending' +
        `\\n  runId: run-1\\n  details: ${JSON.stringify({ stack })}`,
      '',
    ]);
  } finally {
    fs.rmSync(appState.userData, { recursive: true, force: true });
  }
});
