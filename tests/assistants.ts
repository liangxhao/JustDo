import assert from 'node:assert/strict';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  restart(): Promise<void>;
}

export async function verifyAssistants({ run, click, check, capture, send, reply, restart }: Controls) {
  const id = () => run<string>('window.harness.state().then(state => state.sessionId)');
  const original = await id();
  const open = async () => {
    await click('#nav-settings');
    await check('assistant category', "q('#settings-agents')");
    await click('#settings-agents');
    await check('assistant list', "q('#new-assistant:enabled')?.checkVisibility()");
  };
  const pick = async (name: string) => {
    const before = await id();
    await run(`(() => {
      const picker = q('#assistant-picker');
      picker.value = Array.from(picker.options).find(row => row.value ? row.text === ${JSON.stringify(name)} : !${JSON.stringify(name)}).value;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await check('assistant changed', "q('#prompt:enabled') && (await window.harness.state()).sessionId !== " + JSON.stringify(before));
    return id();
  };
  for (const name of ['Editor', 'Reviewer']) {
    await open();
    await click('#new-assistant');
    await check('assistant form', "q('#assistant-name')");
    await run("input('#assistant-name','" + name + "')");
    await run("input('#assistant-role','test-role-" + name + "')");
    await click('#save-assistant');
    await check('assistant available', "!q('#model-settings') && q('#assistant-picker:enabled')");
  }
  const editor = await pick('Editor');
  await send('check-role');
  assert.equal(await reply(1), 'Editor');
  const reviewer = await pick('Reviewer');
  assert.notEqual(reviewer, editor);
  assert.equal(await run('window.harness.state().then(s => s.messages.length)'), 0);
  await send('check-role');
  assert.equal(await reply(1), 'Reviewer');
  assert.equal(await pick('Editor'), editor);
  await restart();
  await check('assistant restored on restart', "q('#assistant-picker:enabled')?.selectedOptions[0].text === 'Editor'");
  assert.equal(await id(), editor);
  await open();
  await capture('desktop-settings-agents.png');
  await run("(() => { const old=window.confirm; try {window.confirm=()=>true; q('[data-archive]').click()} finally {window.confirm=old} })()");
  await check('archived assistant returns to default', "!q('#model-settings') && q('#prompt:enabled') && q('#assistant-picker')?.value === ''");
  assert.equal(await id(), original);
  await open();
  await click('[data-restore]');
  await check('restore archived assistant', "!q('#model-settings') && q('#assistant-picker:enabled')");
  assert.equal(await pick('Editor'), editor);
  assert.equal(await pick(''), original);
}
