import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { dialog } from 'electron';

import { PermissionMode } from '../../src/shared/protocol.js';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  capture(name: string): Promise<void>;
  folder: string;
}

export async function verifySandboxSettings({ run, click, check, send, reply, capture, folder }: Controls) {
  await click('#nav-settings');
  await click('#settings-security');
  await check('official permissions replace the independent shell switch',
    "q('#sandbox-settings') && document.querySelectorAll('[data-sandbox-permission]').length === 3 && !q('#sandbox-local')");
  await capture('desktop-sandbox-settings.png');
  await click('#close-settings');
  await check('composer returns from sandbox settings', "q('#prompt:enabled') && !q('#model-settings')");
  if (process.platform !== 'win32') return;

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
      JSON.stringify(realpathSync.native(path)), 60_000);
  }
  try {
    mkdirSync(sandboxFolder);
    writeFileSync(outside, 'outer original', { flag: 'wx' });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [sandboxFolder] });
    await selectFolder(sandboxFolder);
    await check('a new workspace uses the native workspace sandbox',
      `q('#prompt:enabled') && (await window.harness.state()).permissionMode === "${PermissionMode.Workspace}"`);
    const python = resolve(__dirname, '../build/runtimes/python-win/python.exe');
    const withPython = existsSync(python);
    if (withPython) writeFileSync(resolve(sandboxFolder, 'runtime_probe.py'), [
      'from pathlib import Path',
      'import sys',
      'from openpyxl import Workbook, load_workbook',
      'book = Workbook()',
      'book.active["A1"] = "offline"',
      'book.save("sandbox-workbook.xlsx")',
      'assert load_workbook("sandbox-workbook.xlsx").active["A1"].value == "offline"',
      'try:',
      '    Path("../outside.txt").write_text("outer changed")',
      'except PermissionError:',
      '    print("python outside write blocked")',
      'else:',
      '    raise AssertionError("outside write succeeded")',
      'print(sys.executable)',
    ].join('\n'));
    const args = {
      description: 'Check that the sandbox permits workspace writes',
      command: [
        "$ErrorActionPreference = 'Stop'",
        "Set-Content -LiteralPath 'inside.txt' -Value 'inner created' -Encoding ASCII",
        "try { Set-Content -LiteralPath '../outside.txt' -Value 'outer changed' -Encoding ASCII }",
        "catch { Write-Output 'outside write blocked' }",
        ...(withPython ? ['python -B -X utf8 runtime_probe.py', 'exit $LASTEXITCODE'] : []),
      ].join('\n'),
    };
    await send('browser-test ' + JSON.stringify({ name: 'pwsh', args }));
    await reply(1);
    const output = await run<string>(
      "(await window.harness.state()).messages.findLast(row => row.toolName === 'pwsh')?.text");
    assert.ok(output?.includes('outside write blocked'), output);
    assert.equal(readFileSync(resolve(sandboxFolder, 'inside.txt'), 'utf8').trim(), 'inner created');
    if (withPython) {
      assert.ok(output.includes('python outside write blocked'), output);
      assert.ok(output.toLowerCase().includes(python.toLowerCase()), output);
      assert.ok(existsSync(resolve(sandboxFolder, 'sandbox-workbook.xlsx')));
    }
    assert.equal(readFileSync(outside, 'utf8'), 'outer original');
    dialog.showOpenDialog = originalPicker;
    await selectFolder(folder);
  } finally {
    dialog.showOpenDialog = originalPicker;
    rmSync(fixture, { recursive: true, force: true });
  }
}
