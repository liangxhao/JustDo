import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { app } from 'electron';

import { dataPaths } from '../../src/main/storage/data-paths.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  restart(): Promise<void>;
}

export async function verifyPreferences({ run, click, check, capture, restart }: Harness) {
  async function select(selector: string, value: string) {
    const field = JSON.stringify(selector);
    await run("(input(" + field + ", " + JSON.stringify(value) + "), q(" + field +
      ").dispatchEvent(new Event('change', { bubbles: true })))");
  }
  const { settings } = dataPaths(resolve(app.getPath('userData'), '..'));
  const saved = () => JSON.parse(readFileSync(resolve(settings, 'preferences.json'), 'utf8'));
  const draft = await run<string>("q('#prompt').value");
  await run("input('#prompt', '语言切换保留这段草稿')");
  await click('#nav-settings');
  await check('general settings', "q('#language') && q('#auto-launch:disabled') && q('#prevent-sleep:enabled')");
  await select('#language', 'en');
  await check('English interface', "document.documentElement.lang === 'en' && q('#settings-general').textContent.includes('General')");
  await click('#prevent-sleep');
  await check('prevent sleep enabled', "q('#prevent-sleep:checked')");
  assert.equal(saved().preventSleep, true);
  assert.equal(await run("window.harness.preferences({theme:'dark',fontSize:500}).then(() => false, () => true)"), true);
  assert.equal(saved().theme, 'system');
  assert.equal(await run("window.harness.preferences({autoLaunch:true}).then(() => false, () => true)"), true);
  assert.equal(await run("window.harness.autoLaunch(true).then(() => false, () => true)"), true);
  await click('#prevent-sleep');
  await check('prevent sleep disabled', "!q('#prevent-sleep:checked')");
  await select('#language', 'zh');
  await check('Chinese interface', "document.documentElement.lang === 'zh-CN' && q('#settings-general').textContent.includes('通用')");
  await check('general settings have no archive visibility switch', "!q('#show-archived-sessions')");
  await capture('desktop-settings-general.png');
  await run("input('#settings-search', '显示已归档会话')");
  await check('find conversation settings by archive visibility', "q('#settings-conversations:enabled') && !q('#settings-general')");
  await click('#settings-conversations');
  await run("input('#settings-search', '')");
  await check('archived conversations are hidden by default', "q('#show-archived-sessions:enabled:not(:checked)')");
  await click('#show-archived-sessions');
  await check('archive visibility is saved', "q('#show-archived-sessions:checked')");
  assert.equal(saved().showArchivedSessions, true);
  await capture('desktop-settings-conversations.png');
  const baseline = saved();
  await click('#settings-appearance');
  await check('appearance previews and reading controls', `
    q('#cancel-appearance:enabled') &&
    q('#layout-bubble [data-message-layout-preview=bubble]') &&
    q('#layout-document[aria-pressed=true] [data-message-layout-preview=document]') &&
    q('.appearance-reading #content-width[min="60"][max="100"][step="2"]') &&
    q('.appearance-reading #font-size[min="13"][max="20"]') &&
    q('#theme-light svg') && q('#theme-dark svg') && q('#theme-system svg') &&
    document.querySelectorAll('button[data-theme-id]:has(svg)').length === 14`);
  await click('button[data-theme-id=sakura]');
  await check('light gallery selection changes the actual palette', `
    q('html[data-theme=light][data-theme-id=sakura]:not(.dark)') &&
    getComputedStyle(q('html')).getPropertyValue('--background').trim().toLowerCase() === '#fdf2f8'`);
  await click('#theme-dark');
  await check('changing modes selects the matching classic theme', "q('html.dark[data-theme=dark][data-theme-id=classic-dark]')");
  await click('button[data-theme-id=midnight]');
  const midnight = "q('html.dark[data-theme=dark][data-theme-id=midnight]')";
  await check('dark gallery selection', `${midnight} &&
    getComputedStyle(q('html')).getPropertyValue('--background').trim().toLowerCase() === '#0f172a'`);
  await run("q('button[data-theme-id=midnight]').scrollIntoView({block:'center'})");
  await capture('desktop-settings-themes.png');
  await run("q('.settings-scroll').scrollTo(0, 0)");
  await click('#layout-bubble');
  await click('[data-density-option=compact]');
  await click('#font-family');
  await check('font choices', "document.querySelectorAll('[data-font-option]').length === 4");
  await click('[data-font-option=serif]');
  await run("input('#font-size', '19')");
  await run("input('#content-width', '90')");
  await click('#wrap-code');
  const reading = `q('html[data-layout=bubble][data-density=compact][data-font=serif]') &&
    getComputedStyle(q('html')).fontSize === '19px' && getComputedStyle(q('#prompt')).fontSize === '17px' &&
    getComputedStyle(q('#prompt')).fontFamily.includes('Georgia') &&
    getComputedStyle(q('#prompt')).getPropertyValue('--chat-width').trim() === '90cqi'`;
  await check('live reading preview', `${reading} && q('#wrap-code[role=switch][aria-checked=true]') && q('#save-appearance:enabled')`);
  await capture('desktop-settings-appearance.png');
  await click('#settings-general');
  await check('switching settings pages keeps the preview', `q('#language:enabled') && ${midnight} && ${reading}`);
  await click('#settings-appearance');
  await check('returning to appearance retains the draft', "q('#save-appearance:enabled') && q('#wrap-code[aria-checked=true]')");
  assert.deepEqual(saved(), baseline, 'Previewing changes must not persist them');
  await click('#save-appearance');
  await check('save keeps appearance settings open', "q('#close-settings:enabled') && q('#save-appearance[data-saved=true]:enabled')");
  const committed = saved();
  assert.deepEqual(committed, { ...baseline, theme: 'dark', themeId: 'midnight', layout: 'bubble', density: 'compact',
    fontFamily: 'serif', fontSize: 19, contentWidth: 90, wrapCode: true });
  await click('#close-settings');
  await check('draft after language change', "!q('#model-settings') && q('#prompt:enabled')?.value === '语言切换保留这段草稿'");
  await restart();
  await check('host restart keeps desktop preferences', `q('#prompt:enabled') && ${midnight} && ${reading} &&
    (await window.harness.state()).status === 'ready'`);
  await click('#nav-settings');
  await click('#settings-conversations');
  await check('reopen conversation settings with saved archive visibility', "q('#show-archived-sessions:checked')");
  await click('#settings-appearance');
  await check('reopen appearance', "q('#cancel-appearance:enabled') && q('#wrap-code[aria-checked=true]')");
  await click('#reset-appearance');
  await check('reset affects reading only', `${midnight} && q('html[data-layout=bubble][data-font=system][data-density=comfortable]') &&
    q('#font-size').value === '16' && q('#content-width').value === '60' && q('#wrap-code[aria-checked=false]')`);
  await click('#theme-light');
  await check('light mode preview', "q('html[data-theme=light][data-theme-id=classic-light]:not(.dark)')");
  await click('#cancel-appearance');
  await check('cancel closes settings and restores the saved palette and reading preferences',
    `!q('#model-settings') && ${midnight} && ${reading}`);
  assert.deepEqual(saved(), committed);
  await click('#nav-settings');
  await check('settings after cancellation', "q('#settings-appearance:enabled')");
  await click('#settings-appearance');
  await check('restored code preference', "q('#cancel-appearance:enabled') && q('#wrap-code[aria-checked=true]')");
  await click('#reset-appearance');
  await click('#layout-document');
  await click('button[data-theme-id=classic-light]');
  await click('#theme-system');
  await check('system mode uses the effective classic palette', `
    q('html[data-theme=system][data-layout=document]') &&
    q('html').classList.contains('dark') === matchMedia('(prefers-color-scheme: dark)').matches &&
    q('html').dataset.themeId === (q('html').classList.contains('dark') ? 'classic-dark' : 'classic-light')`);
  await click('#save-appearance');
  await check('reading defaults saved', "q('#settings-general:enabled') && q('#save-appearance[data-saved=true]:enabled')");
  assert.equal(saved().language, 'zh');
  assert.equal(saved().theme, 'system');
  assert.equal(saved().wrapCode, false);
  await click('#settings-conversations');
  await check('reopen archive visibility', "q('#show-archived-sessions:checked')");
  await click('#show-archived-sessions');
  await check('restore default archive visibility', "q('#show-archived-sessions:enabled:not(:checked)')");
  await click('#settings-general');
  await check('restore general settings', "q('#language')?.value === 'zh'");
  await select('#language', 'system');
  await check('system language', "q('#language').value === 'system' && !(await window.harness.preferences()).preventSleep");
  await click('#close-settings');
  await check('preferences dismissed', "!q('#model-settings') && q('#prompt:enabled')");
  await run("input('#prompt', " + JSON.stringify(draft) + ")");
}

export async function verifyCodeWrap({ run, click, check }: Pick<Harness, 'run' | 'click' | 'check'>) {
  const code = "getComputedStyle(chat('.chat-code pre')).whiteSpace";
  assert.equal(await run<string>(code), 'pre');
  await click('#nav-settings');
  await check('open reading settings over a code reply', "q('#settings-appearance:enabled')");
  await click('#settings-appearance');
  await check('code wrapping is initially off', "q('#cancel-appearance:enabled') && q('#wrap-code[aria-checked=false]')");
  await click('#wrap-code');
  await check('code preview updates the existing reply', code + " === 'pre-wrap'");
  await click('#cancel-appearance');
  await check('cancelling restores the reply', "!q('#model-settings') && " + code + " === 'pre'");

  await run("chat('.chat-code button[aria-pressed=false]').click()");
  await check('manual wrap is enabled', code + " === 'pre-wrap'");
  await click('#nav-settings');
  await click('#settings-appearance');
  await click('#wrap-code');
  await click('#cancel-appearance');
  await check('cancelling preserves the code block override', "!q('#model-settings') && " + code + " === 'pre-wrap'");
  await run("chat('.chat-code button[aria-pressed=true]').click()");
  await check('manual wrap restored', code + " === 'pre'");
}
