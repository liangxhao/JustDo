import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { app } from 'electron';

import { version } from '../../package.json';
import type { UsageSummary } from '../../src/shared/app/application-settings.js';
import { dataPaths } from '../../src/main/storage/data-paths.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
}

export async function verifyAboutSettings({ run, click, check, capture }: Harness) {
  await click('#settings-help');
  await check('about shows the running build and development updater status', `
    q('#settings-title').textContent === '关于与帮助' && q('#copy-build:enabled') &&
    q('#app-update-title').textContent === '软件更新' &&
    q('#app-update-status[data-phase=unsupported]')?.textContent === '开发版不支持自动更新。' &&
    q('.app-update-versions')?.textContent.includes(${JSON.stringify(version)}) &&
    q('#app-update-check:disabled') && !q('#app-update-frequency') && !q('#app-update-release-history') &&
    !q('[data-page=help]').textContent.includes('使用帮助')`);
  assert.equal(await run("q('#app-version').textContent"), version);
  const copied = await run<string>(`(() => {
    const clipboard = navigator.clipboard;
    let value = '';
    const write = clipboard.writeText;
    clipboard.writeText = async text => { value = text; };
    try { q('#copy-build').click(); return value; }
    finally { clipboard.writeText = write; }
  })()`);
  assert.equal(copied, [app.getName() + ' ' + version, process.platform + ' · ' + process.arch,
    'Electron ' + process.versions.electron].join('\n'));
  await check('version info copy feedback', "q('#model-settings .app-toast [role=status]')?.textContent === '已复制版本信息。'");
  await click('.app-toast-close');
  await capture('desktop-settings-help.png');
}

export async function verifyApplicationSettings({ run, click, check, capture }: Harness) {
  const state = await run<Snapshot>('window.harness.state()');
  await click('#nav-settings');
  await check('application settings entry', "q('#settings-general[aria-current=page]')");
  await click('#settings-usage');
  await check('usage for this chat', "q('#usage-prompts')?.checkVisibility()");
  assert.equal(await run("Number(q('#usage-prompts').textContent)"), state.messages.filter(row => row.role === 'user').length);
  assert.equal(await run("Number(q('#usage-tools').textContent)"), state.messages.filter(row => row.role === 'tool').length);
  // The controlled provider reports 11 and 17 input tokens on either
  // side of the question tool, plus 5 output tokens for each model step.
  assert.equal(state.usage?.reported, 2);
  assert.equal(await run("Number(q('#usage-total').dataset.tokens)"), 38);
  const usage = await run<UsageSummary>(`window.harness.application.usage(${JSON.stringify(state.sessionId)}, 7)`);
  assert.ok(!usage.partial);
  assert.equal(usage.activeSessions, 1);
  assert.equal(usage.days.reduce((n, row) => n + row.cacheRead, 0), 8);
  assert.equal(usage.models[0]?.value, 38);
  assert.equal(usage.tools[0]?.name, 'ask_user_question');
  await run("(() => { const field = q('#usage-days'); field.value = '14'; field.dispatchEvent(new Event('change', { bubbles: true })); })()");
  await check('selected range renders fourteen local days', "document.querySelectorAll('.usage-bar[data-date]').length === 14 && q('#usage-total').dataset.tokens === '38'");
  await click('.usage-segment button:first-child');
  await check('can change the chart to totals', "q('.usage-segment button:first-child[aria-pressed=true]') && !q('.usage-bar-fill > span')");
  const day = usage.days.find(row => row.input + row.output > 0);
  assert.ok(day);
  await click(`.usage-bar[data-date="${day.date}"]`);
  await check('daily chart details use the reported total',
    `q('.usage-selected')?.textContent.includes(${JSON.stringify(`${day.date} · ${day.input + day.output} token`)})`);
  await click('.usage-segment button:last-child');
  await capture('desktop-settings-usage.png');
  await click('#settings-storage');
  await check('real app data directory and sizes', "q('#storage-open:enabled') && q('#application-directory')?.value && Number(q('#storage-size')?.dataset.bytes) > 0");
  const directory = await run<string>("q('#application-directory').value");
  const layout = dataPaths(directory);
  assert.equal(layout.desktop, app.getPath('userData'));
  assert.equal(layout.desktop, app.getPath('sessionData'));
  for (const path of [layout.settings, resolve(layout.harness, 'profiles'), layout.browser, layout.plugins])
    assert.ok(statSync(path).isDirectory());
  assert.deepEqual(await run("Array.from(document.querySelectorAll('.storage-breakdown dt'), row => row.textContent)"),
    ['Harness 运行数据', '桌面界面数据', '浏览器数据', '其他文件']);
  const copied = await run<string>(`(() => {
    const clipboard = navigator.clipboard;
    let path = '';
    const write = clipboard.writeText;
    clipboard.writeText = async text => { path = text; };
    try { q('#storage-copy').click(); return path; }
    finally { clipboard.writeText = write; }
  })()`);
  await check('data directory copies to clipboard', "q('#model-settings .app-toast [role=status]')?.textContent.includes('已复制')");
  assert.equal(copied, directory);
  assert.ok(await run<boolean>('window.harness.application.openDirectory()'));
  assert.equal(await run(`Array.from(document.querySelectorAll('.storage-breakdown [data-bytes]'))
    .reduce((sum, row) => sum + Number(row.dataset.bytes), 0)`),
  await run("Number(q('#storage-size').dataset.bytes)"));
  await click('.storage-history-details summary');
  const before = await run<number>("Number(q('[data-scanned-at]').dataset.scannedAt)");
  await click('#storage-refresh');
  await check('refresh storage summary and keep details expanded', `q('#storage-refresh:enabled') &&
    Number(q('[data-scanned-at]').dataset.scannedAt) > ${before} && q('.storage-history-details[open]')`);
  await check('storage omits deleted conversations', "q('#storage-conversations') && !q('.app-deleted')");
  if (state.messages.length && state.status === 'ready') {
    assert.equal(await run("q('#storage-conversations')?.value"), state.sessionId);
    await click('#storage-export');
    await check('existing export format chooser', "q('#session-export-dialog[open] input[value=json]') && q('#session-export-dialog[open] input[value=html]')");
    await click('#session-export-dialog footer button[type=button]');
    await check('dismissing export returns to storage', "!q('#session-export-dialog') && q('#model-settings[open]') && document.activeElement === q('#storage-export')");
    await click('#storage-export');
    await click('#session-export-dialog input[value=markdown]');
    await click('#session-export-dialog button[type=submit]');
    await check('export selected session', "q('#storage-export:enabled') && q('#model-settings .app-toast [role=status]')?.textContent === '已导出对话。'");
  }
  await capture('desktop-settings-storage.png');
  await verifyAboutSettings({ run, click, check, capture });
  await click('#close-settings');
  await check('close application settings', "!q('#model-settings')");
  assert.equal(await run('(await window.harness.state()).sessionId'), state.sessionId);
  const original = JSON.stringify(state.sessionId);
  await run(`window.harness.manage(${original}, ${original}, {type:'duplicate'})`);
  await check('copy is active for usage accounting', `(await window.harness.state()).sessionId !== ${original} && q('#prompt:enabled')`);
  const duplicate = await run<Snapshot>('window.harness.state()');
  const afterCopy = await run<UsageSummary>(`window.harness.application.usage(${JSON.stringify(duplicate.sessionId)}, 7)`);
  assert.deepEqual(afterCopy, usage, 'Inherited history must not duplicate profile activity or token totals');
  await run(`window.harness.manage(${JSON.stringify(duplicate.sessionId)}, ${JSON.stringify(duplicate.sessionId)}, {type:'delete'})`);
  await check('original chat restored after removing copy', `(await window.harness.state()).sessionId === ${original} && q('#prompt:enabled')`);
  await click('#new-session');
  await check('blank chat has saved history available', "q('#prompt:enabled') && !root");
  const draft = await run<Snapshot>('window.harness.state()');
  await click('#nav-settings');
  await click('#settings-storage');
  await check('export remains available from a blank chat', `q('#storage-conversations')?.value === ${original} && q('#storage-export:enabled')`);
  await click('#close-settings');
  await run(`window.harness.select(${JSON.stringify(draft.sessionId)}, ${original})`);
  await check('return to original chat', `(await window.harness.state()).sessionId === ${original} && q('#prompt:enabled')`);
}
