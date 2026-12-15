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
    await check('assistant list and profile', `q('#new-assistant:enabled')?.checkVisibility() &&
      q('.assistant-manager-layout #assistant-search') && q('.assistant-filters button[data-filter=all]') &&
      q('.assistant-profile-card .assistant-profile-header') && q('.assistant-role-card #assistant-role')`);
  };
  const names = () => run<string[]>("Array.from(document.querySelectorAll('.assistant-entry-title'), row => row.textContent.trim())");
  const search = (name: string) => run(`input('#assistant-search', ${JSON.stringify(name)})`);
  const inspect = (name: string) => run(`Array.from(document.querySelectorAll('.assistant-entry')).find(row =>
    row.querySelector('.assistant-entry-title')?.textContent === ${JSON.stringify(name)}).click()`);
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
  await open();
  await check('default assistant has a read-only role', `q('.assistant-entry[aria-pressed=true]') &&
    q('.assistant-role-card #assistant-role:is(:read-only,:disabled)')`);
  await click('#new-assistant');
  await check('new assistant can be edited', "q('#assistant-name:enabled') && q('#assistant-role:read-write:enabled')");
  await run("input('#assistant-name', 'Discarded profile')");
  await click('#cancel-assistant');
  await check('cancel returns to the selected assistant', "q('#new-assistant:enabled') && q('.assistant-entry[aria-pressed=true]')");
  assert.ok(!(await names()).includes('Discarded profile'));
  await click('#new-assistant');
  await check('the next draft starts empty', "q('#assistant-name:enabled')?.value === '' && q('#assistant-role:enabled')?.value === ''");
  await click('#cancel-assistant');
  for (const name of ['Editor', 'Reviewer']) {
    if (name !== 'Editor') await open();
    await click('#new-assistant');
    await check('assistant form', "q('#assistant-name')");
    await run("input('#assistant-name','" + name + "')");
    await run("input('#assistant-role','test-role-" + name + "')");
    if (name === 'Editor') await capture('desktop-settings-assistant-editor.png');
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
  await check('manager initially selects the current assistant', `q('.assistant-entry[aria-pressed=true] .assistant-entry-title')?.textContent === 'Editor' &&
    q('.assistant-role-card #assistant-role')?.value === 'test-role-Editor'`);
  await check('assistant manager stacks cards in a narrow settings panel', `(() => {
    const container = q('[data-page=agents] .settings-body');
    const layout = q('.assistant-manager-layout');
    const selected = q('.assistant-entry[aria-pressed=true]');
    const profile = q('.assistant-profile-card');
    try {
      container.style.maxWidth = '420px';
      return layout.scrollWidth <= layout.clientWidth + 1 &&
        profile.getBoundingClientRect().top >= selected.getBoundingClientRect().bottom;
    } finally { container.style.maxWidth = ''; }
  })()`);
  await capture('desktop-settings-agents.png');
  await run("input('#assistant-role', 'unsaved role instructions')");
  await inspect('Reviewer');
  await check('navigating from an unsaved role requests confirmation', "q('#assistant-discard-dialog[open]')");
  await run("q('#assistant-discard-dialog').requestClose()");
  await check('cancel preserves the draft and the selected profile', `!q('#assistant-discard-dialog[open]') &&
    q('.assistant-entry[aria-pressed=true] .assistant-entry-title')?.textContent === 'Editor' &&
    q('#assistant-role')?.value === 'unsaved role instructions'`);
  const leaveAssistantSettings = (accept: boolean) => run<boolean>(`(() => {
    const old = window.confirm;
    let asked = false;
    try { window.confirm = () => { asked = true; return ${accept}; }; q('#settings-general').click(); }
    finally { window.confirm = old; }
    return asked;
  })()`);
  assert.ok(await leaveAssistantSettings(false));
  await check('cancel switching settings pages retains the role draft',
    "q('#settings-agents[aria-current=page]') && q('#assistant-role')?.value === 'unsaved role instructions'");
  assert.ok(await leaveAssistantSettings(true));
  await check('confirmed settings navigation leaves the assistant editor', "q('#settings-general[aria-current=page]') && !q('#assistant-role')");
  await click('#settings-agents');
  await check('reopening shows the saved role', "q('#assistant-role')?.value === 'test-role-Editor'");
  await search('review');
  await check('search filters assistant names', "q('.assistant-entry-title')?.textContent === 'Reviewer' && document.querySelectorAll('.assistant-entry').length === 1");
  await click('.assistant-entry');
  await check('inspecting a different profile shows its role', `q('.assistant-entry[aria-pressed=true] .assistant-entry-title')?.textContent === 'Reviewer' &&
    q('.assistant-role-card #assistant-role')?.value === 'test-role-Reviewer' && q('#assistant-search')?.value === 'review'`);
  assert.equal(await id(), editor, 'inspecting a profile must not switch the active chat');
  await click('#use-assistant');
  await check('using a profile resumes its chat', `!q('#model-settings') && q('#prompt:enabled') &&
    q('#assistant-picker')?.selectedOptions[0].text === 'Reviewer'`);
  assert.equal(await id(), reviewer);
  assert.equal(await pick('Editor'), editor);
  await open();
  await click('[data-duplicate]');
  await check('duplicate opens a new draft with the saved role', `q('#assistant-name')?.value.startsWith('Editor') &&
    q('#assistant-role')?.value === 'test-role-Editor' && !q('.assistant-entry[aria-pressed=true]')`);
  await click('#cancel-assistant');
  await run("input('#assistant-role', 'test-role-Editor revised')");
  await click('#save-assistant');
  await check('saving edited instructions keeps the conversation identity', `!q('#model-settings') && q('#prompt:enabled') &&
    (await window.harness.state()).sessionId === ${JSON.stringify(editor)}`);
  await open();
  await search('edit');
  await check('search locates the original assistant', "q('.assistant-entry-title')?.textContent === 'Editor' && document.querySelectorAll('.assistant-entry').length === 1");
  await click('.assistant-entry');
  await run("input('#assistant-role', 'unsaved archive draft')");
  await click('[data-archive]');
  await check('archive warns that it discards an unsaved draft', `q('#assistant-archive-dialog[open] .assistant-archive-confirm:enabled') &&
    q('#assistant-confirm-message')?.textContent.includes('当前未保存的修改将被放弃')`);
  await run("q('#assistant-archive-dialog').requestClose()");
  await check('cancel archive leaves the active profile available', `!q('#assistant-archive-dialog') &&
    q('.assistant-entry[aria-pressed=true] .assistant-entry-title')?.textContent === 'Editor' && q('[data-archive]:enabled') &&
    q('#assistant-role')?.value === 'unsaved archive draft'`);
  assert.equal(await id(), editor);
  await click('[data-archive]');
  await check('archive confirmation reopened', "q('#assistant-archive-dialog[open] button.assistant-archive-confirm:enabled')");
  await click('#assistant-archive-dialog button.assistant-archive-confirm');
  await check('archived assistant returns to default', "!q('#model-settings') && q('#prompt:enabled') && q('#assistant-picker')?.value === ''");
  assert.equal(await id(), original);
  await open();
  await click('.assistant-filters button[data-filter="available"]');
  await check('available filter excludes archived profiles', `q('.assistant-filters button[data-filter=available][aria-pressed=true]') &&
    [...document.querySelectorAll('.assistant-entry-title')].some(row => row.textContent === 'Reviewer') &&
    ![...document.querySelectorAll('.assistant-entry-title')].some(row => row.textContent === 'Editor')`);
  await click('.assistant-filters button[data-filter="archived"]');
  await check('archived filter finds the archived assistant', "q('.assistant-entry-title')?.textContent === 'Editor' && document.querySelectorAll('.assistant-entry').length === 1");
  await search('edit');
  await click('.assistant-entry');
  await check('archived role can be inspected and restored', `q('.assistant-role-card #assistant-role')?.value === 'test-role-Editor revised' &&
    q('#assistant-role:is(:read-only,:disabled)') && q('[data-restore]:enabled') && q('#assistant-search')?.value === 'edit'`);
  await click('[data-restore]');
  await check('restore archived assistant', "!q('#model-settings') && q('#assistant-picker:enabled')");
  assert.equal(await pick('Editor'), editor);
  assert.equal(await pick(''), original);
}
