import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { app } from 'electron';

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
  const saved = () => JSON.parse(readFileSync(resolve(app.getPath('userData'), '../preferences.json'), 'utf8'));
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
  await capture('desktop-settings-general.png');
  await click('#settings-appearance');
  await check('appearance controls', "q('#theme-dark')");
  await click('#theme-dark');
  await check('dark theme', "q('html.dark[data-theme=dark]')");
  await click('#layout-bubble');
  await click('#accent-teal');
  await select('#message-density', 'compact');
  await select('#font-family', 'serif');
  await run("input('#font-size', '19')");
  await run("input('#content-width', '90')");
  await click('#wrap-code');
  await check('chat appearance applied', "q('html[data-layout=bubble][data-accent=teal][data-density=compact][data-font=serif]')" +
    " && getComputedStyle(q('#prompt')).fontSize === '19px' && getComputedStyle(q('#prompt')).fontFamily.includes('Georgia')" +
    " && getComputedStyle(q('#prompt')).getPropertyValue('--chat-width') === '90%' && q('#wrap-code:checked')");
  assert.equal(saved().wrapCode, true);
  assert.equal(saved().fontSize, 19);
  await capture('desktop-settings-appearance.png');
  await click('#close-settings');
  await check('draft after language change', "!q('#model-settings') && q('#prompt:enabled')?.value === '语言切换保留这段草稿'");
  await restart();
  await check('host restart keeps desktop preferences', "q('#prompt:enabled') && q('html.dark[data-layout=bubble]') && " +
    "(await window.harness.state()).status === 'ready'");
  await click('#nav-settings');
  await check('reopen general settings', "q('#language')?.value === 'zh'");
  await click('#settings-appearance');
  await check('reopen appearance', "q('#wrap-code:checked')");
  await click('#theme-light');
  await check('light theme', "q('html[data-theme=light]:not(.dark)')");
  await click('#reset-appearance');
  await check('appearance reset', "q('html[data-theme=system][data-layout=document][data-font=system][data-density=comfortable][data-accent=blue]')" +
    " && q('html').classList.contains('dark') === matchMedia('(prefers-color-scheme: dark)').matches" +
    " && q('#font-size').value === '16' && q('#content-width').value === '60' && !q('#wrap-code').checked");
  assert.equal(saved().language, 'zh');
  await click('#settings-general');
  await check('restore general settings', "q('#language')?.value === 'zh'");
  await select('#language', 'system');
  await check('system language', "q('#language').value === 'system' && !(await window.harness.preferences()).preventSleep");
  await click('#close-settings');
  await check('preferences dismissed', "!q('#model-settings') && q('#prompt:enabled')");
  await run("input('#prompt', " + JSON.stringify(draft) + ")");
}
