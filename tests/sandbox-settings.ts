import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { dialog } from 'electron';

import { CommandMode, type CommandSandboxSettings, SandboxStatus } from '../src/command-sandbox.js';
import { PermissionMode } from '../src/protocol.js';
import { dataPaths } from '../src/main/data-paths.js';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  capture(name: string): Promise<void>;
  folder: string;
  directory: string;
}

export async function verifySandboxSettings({ run, click, check, send, reply, capture, folder, directory }: Controls) {
  const settings = () => run<CommandSandboxSettings>('window.harness.commandSandbox()');
  const open = async () => {
    await click('#nav-settings');
    await check('sandbox settings entry', "q('#settings-security:enabled')");
    await click('#settings-security');
    await check('standalone sandbox settings', "q('#sandbox-settings') && !q('#workspace-access') && !q('#save-model')");
  };
  const close = async () => {
    await click('#close-settings');
    await check('composer after switching sandbox mode', "q('#prompt:enabled') && !q('#model-settings')");
  };
  await open();
  assert.deepEqual(await settings(), {
    mode: CommandMode.Local, status: process.platform === 'win32' ? SandboxStatus.Ready : SandboxStatus.Unsupported,
  });
  await check('local execution selected by default', "q('#sandbox-local:checked:enabled')");
  if (process.platform !== 'win32') {
    await check('unsupported sandbox cannot be selected', "q('#sandbox-isolated:disabled')");
    await close();
    return;
  }

  await check('native probe enables sandbox selection', "q('#sandbox-isolated:enabled') && q('[data-sandbox-status=ready]')");
  await click('#sandbox-isolated');
  await check('sandbox mode was saved', "q('#sandbox-isolated:checked:enabled') && q('#close-settings:enabled')");
  assert.equal((await settings()).mode, CommandMode.Sandbox);
  assert.deepEqual(JSON.parse(readFileSync(resolve(dataPaths(directory).settings, 'sandbox.json'), 'utf8')), { mode: CommandMode.Sandbox });
  await capture('desktop-sandbox-settings.png');
  await close();

  // The application checkout may grant file modification without the rights
  // Windows requires to label a sandbox folder. Use a user-owned test folder.
  const fixture = mkdtempSync(resolve(realpathSync(tmpdir()), '沙盒验证 '));
  const sandboxFolder = resolve(fixture, '工作目录');
  const outside = resolve(fixture, 'outside.txt');
  const originalPicker = dialog.showOpenDialog;
  async function selectFolder(path: string) {
    await click('#chat-workspace');
    await check('change project directory', "q('#workspace-picker #choose-workspace:enabled')");
    await click('#choose-workspace');
    await check('new project loaded', "q('#prompt:enabled') && (await window.harness.modelInfo()).workspace === " +
      JSON.stringify(realpathSync.native(path)));
  }
  try {
    mkdirSync(sandboxFolder);
    writeFileSync(outside, 'outer original', { flag: 'wx' });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [sandboxFolder] });
    await selectFolder(sandboxFolder);
    await click('#composer-permission-picker');
    await check('sandbox chat permission menu', `q('[data-permission-option="${PermissionMode.Full}"]')`);
    await click(`[data-permission-option="${PermissionMode.Full}"]`);
    await click('#confirm-full-permission');
    await check('full access keeps the selected execution environment',
      `q('#prompt:enabled') && (await window.harness.state()).permissionMode === "${PermissionMode.Full}"`);
    const args = {
      command: [
        "$ErrorActionPreference = 'Stop'",
        "Set-Content -LiteralPath 'inside.txt' -Value 'inner created' -Encoding ASCII",
        "try { Set-Content -LiteralPath '../outside.txt' -Value 'outer changed' -Encoding ASCII }",
        "catch { Write-Output 'outside write blocked' }",
      ].join('\n'),
    };
    await send('browser-test ' + JSON.stringify({ name: 'run_command', args }));
    await reply(1);
    const output = await run<string>(
      "(await window.harness.state()).messages.findLast(row => row.toolName === 'run_command')?.text");
    assert.ok(output?.includes('outside write blocked'), output);
    assert.equal(readFileSync(resolve(sandboxFolder, 'inside.txt'), 'utf8').trim(), 'inner created');
    assert.equal(readFileSync(outside, 'utf8'), 'outer original');
    await open();
    await check('local execution remains available', "q('#sandbox-local:enabled')");
    await click('#sandbox-local');
    await check('local mode restored', "q('#sandbox-local:checked:enabled') && q('#close-settings:enabled')");
    await close();
    dialog.showOpenDialog = originalPicker;
    await selectFolder(folder);
  } finally {
    dialog.showOpenDialog = originalPicker;
    rmSync(fixture, { recursive: true, force: true });
  }
}
