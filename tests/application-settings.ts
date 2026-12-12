import assert from 'node:assert/strict';

import { version } from '../package.json';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
}

export async function verifyApplicationSettings({ run, click, check, capture }: Harness) {
  const state = await run<Snapshot>('window.harness.state()');
  await click('#nav-settings');
  await check('application settings entry', "q('#settings-general[aria-current=page]')");
  await click('#settings-usage');
  await check('usage for this chat', "q('#usage-prompts')?.checkVisibility()");
  assert.equal(await run("Number(q('#usage-prompts').textContent)"), state.messages.filter(row => row.role === 'user').length);
  assert.equal(await run("Number(q('#usage-tools').textContent)"), state.messages.filter(row => row.role === 'tool').length);
  // The controlled provider reports 11 input and 5 output tokens on each
  // side of the question tool. Reasoning and text rows share a model step.
  assert.equal(state.usage?.reported, 2);
  assert.equal(await run("Number(q('#usage-total').dataset.tokens)"), 32);
  await capture('desktop-settings-usage.png');
  await click('#settings-storage');
  await check('real app data directory and sizes', "q('#storage-open:enabled') && q('#application-directory')?.textContent && Number(q('#storage-size')?.dataset.bytes) > 0");
  await click('#storage-refresh');
  await check('refresh storage summary', "q('#storage-refresh:enabled') && q('#storage-size')");
  await click('.app-deleted summary');
  await check('inspect recently deleted chats', "q('.app-deleted[open]')");
  if (state.messages.length && state.status === 'ready') {
    assert.equal(await run("q('#storage-conversations')?.value"), state.sessionId);
    await click('#storage-export');
    await check('export selected session', "q('#storage-export:enabled') && q('#storage-exported')");
  }
  await capture('desktop-settings-storage.png');
  await click('#settings-help');
  await check('release info', "q('#copy-build:enabled') && q('#app-version')?.checkVisibility()");
  assert.equal(await run("q('#app-version').textContent"), version);
  await click('.app-help summary');
  await check('local help', "q('.app-help details[open] p')?.checkVisibility()");
  await capture('desktop-settings-help.png');
  await click('#close-settings');
  await check('close application settings', "!q('#model-settings')");
  assert.equal(await run('(await window.harness.state()).sessionId'), state.sessionId);
}
