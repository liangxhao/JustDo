import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  reply(turn: number): Promise<string>;
  restart(): Promise<void>;
  profiles: string;
  releaseManualRun(): void;
}

export async function verifySchedules({ run, click, check, capture, reply, restart, profiles, releaseManualRun }: Controls) {
  await click('#new-session:enabled');
  await check('empty chat for schedule', "q('#prompt:enabled') && !root");
  const sessionId = await run<string>('(await window.harness.state()).sessionId');
  const listed = `q('[data-session-id="${sessionId}"]')`;
  assert.equal(await run(`!!${listed}`), false);
  const timedTask = '定时任务验收';
  const manualTask = '手动运行验收';
  const rename = (title: string) => run(`window.harness.manage('${sessionId}', '${sessionId}', ${JSON.stringify({ type: 'rename', title })})`);
  const card = (name: string) => "Array.from(document.querySelectorAll('[data-schedule-id]')).find(el => el.textContent.includes(" +
    JSON.stringify(name) + '))';
  const result = (name: string) =>
    "Array.from(document.querySelectorAll('#schedule-inbox [data-schedule-result][data-delivery=sent]')).find(el => el.textContent.includes(" +
    JSON.stringify(name) + '))';
  const open = async () => {
    await click('#nav-schedules');
    await check('full page for schedules', "q('#nav-schedules[aria-current=page]') && q('#schedule-task-list')?.checkVisibility() && !q('#prompt')?.checkVisibility()");
  };
  const add = async (name: string, message: string, delay: number) => {
    await click('#schedule-new');
    await check('task editor', "q('#schedule-editor[open] #schedule-text')");
    await run(`(() => {
      const at = new Date(Date.now() + ${delay});
      input('#schedule-name', ${JSON.stringify(name)});
      input('#schedule-text', ${JSON.stringify(message)});
      input('#schedule-time', new Date(+at - at.getTimezoneOffset() * 60000).toISOString().slice(0,19));
    })()`);
    await check('valid schedule', "q('#schedule-save:enabled')");
    await click('#schedule-save');
    await check('task appears in list', "!q('#schedule-editor[open]') && " + card(name));
  };
  await run("input('#prompt','尚未发送的草稿')");
  await open();
  await add(timedTask, '定时发送测试', 5000);
  await click('#nav-home');
  await reply(1);
  await check('scheduled reply preserves the draft and lists its conversation', `${listed} && q('#prompt').value === '尚未发送的草稿'`);
  const messages = await run<Snapshot['messages']>('(await window.harness.state()).messages');
  assert.deepEqual(messages.filter(row => row.role === 'user').map(row => row.text.includes('定时发送测试')), [true]);

  await open();
  await add(manualTask, '手动运行测试', 24 * 60 * 60 * 1000);
  await click('#schedule-settings');
  await check('automatic scheduling setting', "q('#schedule-auto-enabled[aria-checked=true]:enabled')");
  await click('#schedule-auto-enabled');
  await check('automatic scheduling paused', "q('#schedule-auto-enabled[aria-checked=false]')");
  await click('#schedule-settings-close');
  await run(card(manualTask) + ".querySelector('[data-schedule-action=toggle]').click()");
  await check('paused schedule', card(manualTask) + ".querySelector('[data-schedule-action=toggle][aria-checked=false]')");
  await click('#nav-home');
  await click('#new-session');
  await check('select a different foreground conversation', `q('#prompt:enabled') && (await window.harness.state()).sessionId !== ${JSON.stringify(sessionId)}`);
  await open();
  await run(card(manualTask) + ".querySelector('[data-schedule-action=run]').click()");
  await check('manual run confirmation', "q('#schedule-run-confirm:enabled')");
  await click('#schedule-run-confirm');
  await click('#schedule-results');
  const receiptLink = result(manualTask) + "?.querySelector('[data-open-session]:enabled')";
  await check('receipt links to its target conversation', receiptLink);
  await run(result(manualTask) + ".querySelector('button[aria-label=运行详情]').click()");
  await check('receipt opened while its delivery is still running', `
    q('#schedule-run-details[open]') && !q('.schedule-result-reply') &&
    (await window.harness.state()).sessions?.some(row => row.id === ${JSON.stringify(sessionId)} && row.running)
  `);
  releaseManualRun();
  await check('open receipt updates when the native reply is committed',
    "q('#schedule-run-details[open] .schedule-result-reply strong')?.textContent === '手动调度'");
  await click('#schedule-run-details .schedule-modal-close');
  await check('the background run is settled before opening its conversation', `
    (await window.harness.state()).sessions?.some(row => row.id === ${JSON.stringify(sessionId)} && !row.running) && ${receiptLink}
  `);
  await run(receiptLink + '.click()');
  await check('opening a background conversation restores the submitted message and its reply', `
    q('#prompt:enabled') && root?.querySelectorAll('.chat-group--user').length === 2 &&
    (await window.harness.state()).messages.filter(row => row.role === 'assistant').length === 2 &&
    (await window.harness.state()).messages.some(row => row.role === 'user' && row.text === '手动运行测试')
  `);
  assert.equal(await run('(await window.harness.state()).sessionId'), sessionId);
  await check('the untitled scheduled conversation uses the same default label in both views',
    `q('.room header strong')?.textContent === '新对话' && ${listed}?.querySelector('span')?.textContent === '新对话'`);
  assert.equal(await run(`window.harness.exportSession('${sessionId}', '${sessionId}', 'markdown')`), true);
  await rename('原定时会话');
  await restart();
  await check('restored scheduled conversation', `q('#prompt:enabled') && (await window.harness.state()).sessionId === ${JSON.stringify(sessionId)}`);
  await open();
  await click('#schedule-settings');
  await check('global pause persisted across restart', "q('#schedule-auto-enabled[aria-checked=false]:enabled')");
  await click('#schedule-auto-enabled');
  await check('automatic scheduling restored', "q('#schedule-auto-enabled[aria-checked=true]')");
  await click('#schedule-settings-close');
  await capture('desktop-schedules.png');
  await run(card(timedTask) + ".querySelector('[data-schedule-action=delete]').click()");
  await check('confirm task deletion', "q('#schedule-delete-confirm:enabled')");
  await click('#schedule-delete-confirm');
  await check('task removed', '!' + card(timedTask));
  await click('#schedule-results');
  await check('task receipts persist independently', [result(timedTask), result(manualTask)].join(' && '));
  await check('the saved receipt shows its current conversation title', `${result(timedTask)}?.textContent.includes('原定时会话')`);
  const stored = readdirSync(profiles).map(name => resolve(profiles, name, 'schedule-receipts.json')).filter(existsSync)
    .flatMap(path => (JSON.parse(readFileSync(path, 'utf8')) as { removed: Array<Record<string, unknown>> }).removed)
    .find(row => row.name === timedTask && row.sessionId === sessionId);
  assert.ok(stored);
  assert.ok(!('sessionTitle' in stored));
  await rename('重命名后的定时会话');
  await check('both historical and live receipts follow the Harness title',
    [timedTask, manualTask].map(name => `${result(name)}?.textContent.includes('重命名后的定时会话')`).join(' && '));
  await click('#schedule-close');
  await restart();
  await check('the renamed conversation is ready after restart', "q('#prompt:enabled')");
  await open();
  await click('#schedule-results');
  await check('the deleted task still links to the renamed conversation after restart',
    `${result(timedTask)}?.textContent.includes('重命名后的定时会话') && ${result(timedTask)}?.querySelector('[data-open-session]:enabled')`);
  await capture('desktop-schedule-inbox.png');
  await click('#schedule-close');
}
