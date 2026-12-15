import assert from 'node:assert/strict';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  reply(turn: number): Promise<string>;
  restart(): Promise<void>;
}

export async function verifySchedules({ run, click, check, capture, reply, restart }: Controls) {
  await click('#new-session');
  await check('empty chat for schedule', "q('#prompt:enabled') && !root");
  const sessionId = await run<string>('(await window.harness.state()).sessionId');
  const listed = `q('[data-session-id="${sessionId}"]')`;
  assert.equal(await run(`!!${listed}`), false);
  const draftTask = '有草稿时跳过';
  const timedTask = '空闲时定时发送';
  const manualTask = '手动安排';
  const card = (name: string) => "Array.from(document.querySelectorAll('[data-schedule-id]')).find(el => el.textContent.includes(" +
    JSON.stringify(name) + '))';
  const result = (name: string, status: string) =>
    "Array.from(document.querySelectorAll('#schedule-inbox [data-schedule-result][data-delivery=" + status + "]')).some(el => el.textContent.includes(" +
    JSON.stringify(name) + '))';
  const open = async () => {
    await click('#nav-schedules');
    await check('full page for schedules', "q('#nav-schedules[aria-current=page]') && q('#schedule-task-list')?.checkVisibility() && !q('#prompt')?.checkVisibility()");
  };
  const add = async (name: string, message: string, delay: number) => {
    await check('can create a task for the current session', "q('#schedule-new:enabled')");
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
  await open();
  await add(draftTask, 'do not send', 5000);
  await click('#nav-home');
  await check('composer is back', "q('#prompt')?.checkVisibility()");
  await run("input('#prompt','尚未发送的草稿')");
  await open();
  await click('#schedule-results');
  await check('skipped due to draft', result(draftTask, 'skipped'));
  await click('#nav-home');
  await check('draft survived the scheduled attempt', "q('#prompt').value === '尚未发送的草稿'");
  assert.equal(await run('(await window.harness.state()).messages.length'), 0);
  await run("input('#prompt','')");
  await click('#new-session');
  await check('ready in another draft',
    "q('#prompt:enabled') && !root && (await window.harness.state()).sessionId !== " + JSON.stringify(sessionId));
  await open();
  await check('linked unsent chat is still accessible through its task', card(draftTask) + ".querySelector('[data-schedule-action=open-chat]:enabled')");
  await run(card(draftTask) + ".querySelector('[data-schedule-action=open-chat]').click()");
  await check('linked chat opens without adding a sidebar row', "q('#prompt:enabled') && !root && !" + listed +
    " && (await window.harness.state()).sessionId === " + JSON.stringify(sessionId));
  await open();
  await add(timedTask, '定时发送测试', 5000);
  await click('#nav-home');
  await reply(1);
  await check('scheduled first input lists the same session', listed + "?.textContent.includes('定时发送测试')");
  const messages = await run<Snapshot['messages']>('(await window.harness.state()).messages');
  assert.deepEqual(messages.filter(row => row.role === 'user').map(row => row.text), ['定时发送测试']);

  await open();
  await add(manualTask, '手动运行测试', 24 * 60 * 60 * 1000);
  await click('#schedule-settings');
  await check('automatic scheduling setting', "q('#schedule-auto-enabled[aria-checked=true]:enabled')");
  await click('#schedule-auto-enabled');
  await check('automatic scheduling paused', "q('#schedule-auto-enabled[aria-checked=false]')");
  await click('#schedule-settings-close');
  await run(card(manualTask) + ".querySelector('[data-schedule-action=toggle]').click()");
  await check('paused schedule', card(manualTask) + ".querySelector('[data-schedule-action=toggle][aria-checked=false]')");
  await run(card(manualTask) + ".querySelector('[data-schedule-action=run]').click()");
  await check('manual run confirmation', "q('#schedule-run-confirm:enabled')");
  await click('#schedule-run-confirm');
  await click('#nav-home');
  await reply(2);
  assert.equal(await run('(await window.harness.state()).sessionId'), sessionId);
  await restart();
  await check('restored scheduled conversation', `q('#prompt:enabled') && (await window.harness.state()).sessionId === ${JSON.stringify(sessionId)}`);
  await open();
  await click('#schedule-settings');
  await check('global pause persisted across restart', "q('#schedule-auto-enabled[aria-checked=false]:enabled')");
  await click('#schedule-auto-enabled');
  await check('automatic scheduling restored', "q('#schedule-auto-enabled[aria-checked=true]')");
  await click('#schedule-settings-close');
  await check('paused task persisted', card(manualTask) + ".querySelector('[data-schedule-action=toggle][aria-checked=false]')");
  await capture('desktop-schedules.png');
  await run(card(draftTask) + ".querySelector('[data-schedule-action=delete]').click()");
  await check('confirm task deletion', "q('#schedule-delete-confirm:enabled')");
  await click('#schedule-delete-confirm');
  await check('task removed', '!' + card(draftTask));
  await click('#schedule-results');
  await check('task receipts persist independently', [result(draftTask, 'skipped'), result(timedTask, 'sent'), result(manualTask, 'sent')].join(' && '));
  await capture('desktop-schedule-inbox.png');
  await click('#schedule-close');
  await click('#new-session');
  await check('different current conversation', `q('#prompt:enabled') && (await window.harness.state()).sessionId !== ${JSON.stringify(sessionId)}`);
  await open();
  await check('inactive task remains visible for management',
    card(manualTask) + ".querySelector('[data-schedule-action=run]:disabled')");
  await click('#schedule-results');
  const receiptLink = `Array.from(document.querySelectorAll('#schedule-inbox [data-schedule-result][data-delivery=sent]'))
    .find(el => el.textContent.includes(${JSON.stringify(manualTask)}))?.querySelector('[data-open-session]:enabled')`;
  await check('receipt opens a conversation in this profile', receiptLink);
  await run(receiptLink + '.click()');
  await check('receipt returns to its original conversation',
    `q('#prompt:enabled')?.checkVisibility() && (await window.harness.state()).sessionId === ${JSON.stringify(sessionId)}`);
}
