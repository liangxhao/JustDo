import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test, vi } from 'vitest';

import { LogKind, LogMaintenance, managedLogs } from '../../core/logging/logMaintenance';
import { GatewayConfigReloadMonitor } from './gatewayConfigReloadMonitor';
import { OpenClawEngineManager } from './openclawEngineManager';

test('serializes interleaved Gateway streams across rotation and masks persisted credentials', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-log-rotation-'));
  const file = path.join(directory, 'gateway.log');
  const maintenance = new LogMaintenance({ maxFileBytes: { [LogKind.Gateway]: 320 } });
  vi.spyOn(managedLogs, 'append').mockImplementation((...args) => maintenance.append(...args));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const child = { stdout: new EventEmitter(), stderr: new EventEmitter() };
  const manager = Object.assign(Object.create(OpenClawEngineManager.prototype), {
    gatewayLogPath: file,
    observeGatewayProcessLine: vi.fn(),
  }) as { attachGatewayProcessLogs: (value: typeof child) => void };
  try {
    manager.attachGatewayProcessLogs(child);
    child.stdout.emit('data', `gateway-record-1 ${'a'.repeat(80)}\n`);
    child.stderr.emit('data', `gateway-record-2 ${'b'.repeat(80)}\n`);
    child.stdout.emit('data', `gateway-record-3 ${'c'.repeat(80)}\n`);
    child.stderr.emit('data', 'gateway-record-4 Authorization: Bearer secret-credential\n');

    const backup = fs.readFileSync(`${file}.old`, 'utf8');
    const current = fs.readFileSync(file, 'utf8');
    expect(backup).toContain('gateway-record-1');
    expect(backup).toContain('gateway-record-2');
    expect(current).toContain('gateway-record-3');
    expect(current).toContain('gateway-record-4');
    expect(current).toContain('[REDACTED]');
    expect(backup + current).not.toContain('secret-credential');
    for (const name of fs.readdirSync(directory)) {
      expect(fs.statSync(path.join(directory, name)).size).toBeLessThanOrEqual(320);
    }
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('preserves current Gateway reload notices when their path lists exceed the log frame limit', async () => {
  const append = vi.spyOn(managedLogs, 'append').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const child = { stdout: new EventEmitter(), stderr: new EventEmitter() };
  const oldChild = { stdout: new EventEmitter(), stderr: new EventEmitter() };
  const monitor = new GatewayConfigReloadMonitor();
  const manager = Object.assign(Object.create(OpenClawEngineManager.prototype), {
    gatewayLogPath: path.join(os.tmpdir(), 'gateway.log'),
    gatewayProcess: child,
    gatewayConfigReloadMonitor: monitor,
    status: { phase: 'running' },
  }) as { attachGatewayProcessLogs: (value: typeof child) => void };
  const largePathList = 'plugins.entries.fixture.config.example, '.repeat(2_000);
  const detection = `13:01:02 \u001b[35m[reload]\u001b[0m config change detected; evaluating reload (${largePathList})`;
  const completion = `[reload] config hot reload applied (${largePathList})\n`;
  try {
    manager.attachGatewayProcessLogs(oldChild);
    manager.attachGatewayProcessLogs(child);
    oldChild.stdout.emit('data', `${detection}\n`);
    child.stdout.emit('data', `[plugin] ${detection}\n`);
    child.stdout.emit('data', Buffer.from(detection.slice(0, 100)));
    child.stdout.emit('data', Buffer.from(detection.slice(100)));
    expect(monitor.getGeneration()).toBe(0);

    const verify = vi.fn(async () => true);
    const applied = monitor.waitForReloadAfter(0, 1_000, verify, true);
    child.stdout.emit('data', Buffer.from('\n'));
    expect(monitor.getGeneration()).toBe(1);
    expect(monitor.getSettledGeneration()).toBeUndefined();
    child.stdout.emit('data', Buffer.from(completion));
    expect(monitor.getSettledGeneration()).toBeUndefined();
    expect(verify).not.toHaveBeenCalled();
    child.stdout.emit('data', '[reload] config source revision 2 accepted (file)\n');

    await expect(applied).resolves.toBe(true);
    expect(verify).toHaveBeenCalledOnce();
    expect(monitor.getSettledGeneration()).toBe(1);
    expect(append.mock.calls.some(([, , record]) => record.includes('plugins.entries.fixture'))).toBe(false);
  } finally {
    vi.restoreAllMocks();
  }
});
