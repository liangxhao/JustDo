import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { PermissionMode, Phase } from '../../src/shared/protocol.js';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  capture(name: string): Promise<void>;
  folder: string;
  shellTool: 'pwsh' | 'bash';
}

export async function verifyPermissions({ run, click, check, send, reply, capture, folder, shellTool }: Controls) {
  const state = () => run<Snapshot>('window.harness.state()');
  const picker = '#composer-permission-picker';
  const active = (mode: PermissionMode) => 'q(' + JSON.stringify(picker + '[data-permission-mode="' + mode + '"]:enabled') + ')';
  async function openPicker() {
    await click(picker);
    await check('three available permission modes',
      "document.querySelectorAll('.composer-permission-menu [role=menuitemradio]').length === 3");
  }
  const option = (mode: PermissionMode) => '[data-permission-option="' + mode + '"]';
  const original = await state();
  await check('workspace is the default for existing chat', active(PermissionMode.Workspace));
  await openPicker();
  await check('selected permission receives menu focus', "document.activeElement?.matches('[aria-checked=true]')");
  await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))");
  await check('keyboard moves to read-only permission', "document.activeElement?.dataset.permissionOption === 'read-only'");
  await capture('desktop-composer-permissions.png');
  await click(option(PermissionMode.ReadOnly));
  await check('read-only mode is active', active(PermissionMode.ReadOnly));
  const tools = (await state()).registeredTools ?? [];
  assert.ok(['read', 'read_image', 'glob', 'grep'].every(tool => tools.includes(tool)));
  assert.ok(['write', 'edit', 'apply_patch', shellTool].every(tool => !tools.includes(tool)));
  await assert.rejects(run("window.harness.permissionMode('stale-session', 'danger-full-access')"));

  const turn = await run<number>("root.querySelectorAll('.chat-group--user').length");
  const file = 'permission-test.txt';
  const path = resolve(folder, file);
  const write = 'browser-test ' + JSON.stringify({ name: 'write', args: { file_path: file, content: 'mode checked' } });
  await send(write);
  await reply(turn + 1);
  const denied = (await state()).messages.findLast(row => row.toolName === 'write');
  assert.ok(denied?.isError && denied.phase === Phase.Failed);
  assert.equal(existsSync(path), false);

  await openPicker();
  await click(option(PermissionMode.Full));
  await check('full access requires confirmation with Cancel focused',
    "q('#confirm-full-permission:enabled') && document.activeElement?.id === 'cancel-full-permission'");
  await click('#cancel-full-permission');
  await check('declining full access preserves read-only', active(PermissionMode.ReadOnly));
  await openPicker();
  await click(option(PermissionMode.Full));
  await click('#confirm-full-permission');
  await check('confirmed full access', active(PermissionMode.Full));
  assert.ok((await state()).registeredTools?.includes('write'));

  await send(write);
  await reply(turn + 2);
  assert.equal(readFileSync(path, 'utf8'), 'mode checked');
  assert.ok(!(await state()).approval);
  await send('输出测试标识');
  await reply(turn + 3);
  assert.ok((await state()).messages.findLast(row => row.toolName === shellTool)?.text.includes('sample-command-819'));

  await click('#new-session');
  await check('fresh draft uses default permissions', active(PermissionMode.Workspace) + " && q('#prompt:enabled') && !root");
  const fresh = await state();
  assert.notEqual(fresh.sessionId, original.sessionId);
  await click('[data-session-id="' + original.sessionId + '"]');
  await check('reselected conversation retains its mode', active(PermissionMode.Full) + " && q('#prompt:enabled')");
}
