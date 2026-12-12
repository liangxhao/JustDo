import assert from 'node:assert/strict';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  reply(turn: number): Promise<string>;
}

// Exercise the real timer, including a draft entered after a task was saved.
export async function verifySchedules({ run, click, check, capture, reply }: Controls) {
  await click('#new-session');
  await check('empty chat for schedule', "q('#prompt:enabled') && !root");
  const schedule = async (draft: boolean) => {
    await click('#nav-schedules');
    await check('can add scheduled message', "q('#schedules[open] #schedule-text')");
    await run(`(() => {
      const at = new Date(Date.now() + 4000);
      input('#schedule-text', '${draft ? 'do not send' : '定时发送测试'}');
      input('#schedule-time', new Date(+at - at.getTimezoneOffset() * 60000).toISOString().slice(0,19));
    })()`);
    await check('valid schedule', "q('#schedule-save:enabled')");
    await run("(() => { q('#schedule-save').click();" + (draft ? "input('#prompt','尚未发送的草稿');" : '') + "})()");
    await check('task saved', "!q('#schedules[open]')");
  };
  await schedule(true);
  await check('skipped due to draft', "q('[data-delivery=skipped]') && q('#prompt').value === '尚未发送的草稿'");
  assert.equal(await run('(await window.harness.state()).messages.length'), 0);
  await run("input('#prompt','')");
  await schedule(false);
  await reply(1);
  const messages = await run<Snapshot['messages']>('(await window.harness.state()).messages');
  assert.deepEqual(messages.filter(row => row.role === 'user').map(row => row.text), ['定时发送测试']);
  await click('#nav-schedules');
  await check('both receipts', "q('#schedules[open] [data-delivery=sent]') && q('[data-delivery=skipped]')");
  await capture('desktop-schedules.png');
  await click('#schedules article button:last-child');
  await check('remove skipped task', "!q('[data-delivery=skipped]') && q('[data-delivery=sent]')");
  await click('#schedule-close');
}
