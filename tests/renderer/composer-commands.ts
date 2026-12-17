interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string): Promise<void>;
  capture(name: string): Promise<void>;
}

export async function verifyComposerCommands({ run, click, check, capture }: Harness) {
  const draftKept = "q('#prompt')?.value === '保留的对话草稿' && !root";
  const pick = async (name: string) => {
    await click('#composer-add:enabled');
    await click('#composer-command-' + name + ':enabled');
  };
  await run("input('#prompt', '保留的对话草稿')");
  await click('#composer-preset-picker:enabled');
  await check('preset menu explains all choices and focuses the active preset', `
    q('#composer-preset-picker[aria-expanded=true]') &&
    q('.composer-preset-menu [data-preset-option=standard][aria-checked=true]') === document.activeElement &&
    q('[data-preset-option=standard] small')?.textContent.includes('计划和目标') &&
    q('[data-preset-option=chat] small')?.textContent.includes('不调用工具') &&
    q('[data-preset-option=cordis] small')?.textContent.includes('插件') &&
    !q('[data-preset-option=ptc], [data-preset-option=minimal]')
  `);
  await capture('desktop-composer-presets.png');
  await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))");
  await check('arrow key navigates the preset choices', "document.activeElement?.dataset.presetOption === 'chat'");
  await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  await check('Escape returns focus to the preset button', "!q('.composer-preset-menu') && document.activeElement?.id === 'composer-preset-picker'");
  const selectPreset = async (preset: string) => {
    await click('#composer-preset-picker:enabled');
    await click('[data-preset-option=' + preset + ']');
    await check('selecting ' + preset + ' updates the native preset and keeps the draft', `
      q('#composer-preset-picker[data-preset=${preset}]:enabled[aria-expanded=false]') &&
      (await window.harness.state()).preset?.id === ${JSON.stringify(preset)} && (${draftKept})
    `);
  };
  const setDeveloperTools = async (enabled: boolean) => {
    await click('#nav-settings');
    await click('#settings-runtime');
    await click('#runtime-developer-tools:enabled');
    await click('#save-runtime-settings:enabled');
    await check('runtime save shows its notification',
      "q('#model-settings .app-toast:popover-open [role=status]')?.textContent === '运行设置已保存。'");
    await run("q('#model-settings .app-toast-close')?.click()");
    await check('runtime applied the developer tools setting', `
      q('#save-runtime-settings:disabled') &&
      (await window.harness.state()).preset?.developerTools === ${enabled}
    `);
    await click('#close-settings');
  };
  await selectPreset('chat');
  await run("input('#prompt', '/goal')");
  await click('#send button:enabled');
  await check('unsupported goal command preserves its draft and shows a local error',
    "q('#prompt')?.value === '/goal' && q('.composer-command-feedback')?.textContent === '操作未完成，请重试。' && !q('.app-toast [role=alert]')");
  await run("input('#prompt', '保留的对话草稿')");
  await selectPreset('cordis');
  await check('Creator uses the official inspection tool', "(await window.harness.state()).registeredTools?.includes('cordis_inspect')");
  await setDeveloperTools(true);
  await click('#composer-preset-picker:enabled');
  await check('developer tools exposes all five native presets in order', `
    Array.from(document.querySelectorAll('[data-preset-option]'), node => node.dataset.presetOption).join() ===
      'standard,chat,ptc,minimal,cordis' &&
    q('.composer-preset-menu').scrollHeight <= q('.composer-preset-menu').clientHeight
  `);
  await capture('desktop-composer-developer-presets.png');
  await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  await selectPreset('ptc');
  await check('PTC registers the official program tool', "(await window.harness.state()).registeredTools?.includes('run_code')");
  await selectPreset('minimal');
  await selectPreset('standard');
  await setDeveloperTools(false);
  await click('#composer-preset-picker:enabled');
  await check('developer-only presets disappear when the setting is off',
    "!q('[data-preset-option=ptc], [data-preset-option=minimal]') && q('[data-preset-option=cordis]')");
  await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  await click('#composer-add:enabled');
  await check('plus groups the available shortcuts with its attachment actions', `
    q('.composer-add-menu #attach-files:enabled') &&
    q('.composer-add-menu [role=group] #composer-command-goal kbd')?.textContent === '/goal' &&
    q('.composer-add-menu [role=group] #composer-command-plan kbd')?.textContent === '/plan' &&
    q('.composer-add-menu [role=group] #composer-command-compact kbd')?.textContent === '/compact' &&
    q('#composer-command-compact').getBoundingClientRect().bottom < q('.composer-add-menu').getBoundingClientRect().bottom &&
    !q('.composer-goal-bar')
  `);
  await check('plus labels, slash aliases, and descriptions share one row', `(() => {
    const rows = Array.from(document.querySelectorAll('.composer-add-menu button[role=menuitem]'));
    const center = node => {
      const { top, height } = node.getBoundingClientRect();
      return top + height / 2;
    };
    const expected = ['attach-files', 'composer-command-goal', 'composer-command-plan', 'composer-command-compact'];
    return rows.length === expected.length && rows.every((row, index) => {
      if (row.id !== expected[index]) return false;
      const { top, bottom, height } = row.getBoundingClientRect();
      return height >= 34 && height <= 36 && (!index || top >= rows[index - 1].getBoundingClientRect().bottom) &&
        bottom <= q('.composer-add-menu').getBoundingClientRect().bottom &&
        Array.from(row.children).every(item => Math.abs(center(item) - center(row)) < 1);
    });
  })()`);
  await capture('desktop-composer-commands.png');
  await click('#composer-command-goal');
  await check('goal menu entry inserts an inline command and keeps the draft focused', `
    !q('.composer-add-menu, .composer-goal-bar') && q('#composer-goal-token')?.textContent === '/goal' &&
    q('#prompt:enabled') === document.activeElement && ` + draftKept);
  await run(`(() => {
    const prompt = q('#prompt');
    prompt.setSelectionRange(0, 0);
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
  })()`);
  await check('Backspace at the beginning removes the entire command and keeps the draft',
    `!q('#composer-goal-token') && ` + draftKept);
  await pick('plan');
  await check('plan from plus changes native plan mode without sending the draft', `
    q('#composer-permission-picker').parentElement.nextElementSibling === q('#preset-plan-status:enabled') &&
    q('#preset-plan-status:enabled')?.textContent.includes('计划模式') &&
    q('#prompt').placeholder === '描述你想规划的任务' && !q('.app-toast [role=alert]') &&
    (await window.harness.state()).preset?.plan?.active && ` + draftKept);
  await capture('desktop-plan-mode.png');
  await click('#composer-add:enabled');
  await check('plan row reflects the current mode', "q('#composer-command-plan kbd')?.textContent === '/plan off'");
  await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await click('#preset-plan-status');
  await check('the plan chip exits without sending the draft or surfacing a slash command', `
    !q('#preset-plan-status') && !q('.app-toast [role=alert]') && q('#prompt').placeholder !== '描述你想规划的任务' &&
    (await window.harness.state()).preset?.plan?.active === false && ` + draftKept);
  await pick('compact');
  await check('compact from plus dispatches the native command without sending the draft', `
    q('.input-box .composer-command-feedback')?.textContent === '暂无可压缩的历史消息。' &&
    !q('.app-toast [role=alert]') && ` + draftKept);
  await run("(() => { q('#prompt').focus(); input('#prompt', '/'); })()");
  await check('typed slash still offers the same commands', `
    ['/compact', '/goal', '/plan'].every(command => q('#composer-suggestions')?.textContent.includes(command))
  `);
  const selectSuggestion = (line: string) => run(`[...q('#composer-suggestions').querySelectorAll('[role=option]')]
    .find(row => row.querySelector('span').textContent === ${JSON.stringify(line)}).click()`);
  const complete = async (prefix: string, line: string) => {
    await check('the composer is ready for ' + line, "q('#prompt:enabled')");
    await run(`(() => {
      const prompt = q('#prompt');
      prompt.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(
        prompt, ${JSON.stringify(prefix + ' 保留的对话草稿')});
      prompt.setSelectionRange(${prefix.length}, ${prefix.length});
      prompt.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    })()`);
    await check('slash menu offers ' + line, `[...q('#composer-suggestions')?.querySelectorAll('[role=option]') ?? []]
      .some(row => row.querySelector('span').textContent === ${JSON.stringify(line)})`);
    await run("q('#prompt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
  };
  await complete('/pl', '/plan');
  await check('plan from slash completion activates planning and retains the draft',
    `q('#preset-plan-status:enabled') && !q('.composer-goal-bar') && (await window.harness.state()).preset?.plan?.active && ` + draftKept);
  await complete('/pl', '/plan off');
  await check('plan off from slash completion leaves planning and retains the draft',
    `!q('#preset-plan-status') && (await window.harness.state()).preset?.plan?.active === false && ` + draftKept);
  await complete('/co', '/compact');
  await check('compact from slash completion runs separately from the draft',
    `q('.input-box .composer-command-feedback')?.textContent === '暂无可压缩的历史消息。' && ` + draftKept);

  await run("(() => { q('#prompt').focus(); input('#prompt', '/'); })()");
  await check('goal shortcut is available', "q('#composer-suggestions')?.textContent.includes('/goal')");
  await selectSuggestion('/goal');
  await check('slash completion inserts the same empty command token',
    "q('#composer-goal-token')?.textContent === '/goal' && q('#prompt').value === '' && q('#send button:disabled')");
  await run("input('#prompt', '整理本周交付清单')");
  await check('a goal with text can be sent', "q('#send button:enabled') && q('#composer-goal-token')");
  await capture('desktop-composer-goal.png');
  await click('#composer-goal-token');
  await check('removing the goal tag keeps the text', "!q('#composer-goal-token') && q('#prompt').value === '整理本周交付清单'");
  await run("input('#prompt', '')");
}

export async function verifyComposerGoalSubmission({ run, click, check }: Pick<Harness, 'run' | 'click' | 'check'>) {
  await click('#composer-add:enabled');
  await click('#composer-command-goal');
  await run("input('#prompt', '整理本周交付清单')");
  await click('#send button:enabled');
  await check('sending the command creates a goal strip above the empty composer', `
    !q('#composer-goal-token') && q('#prompt').value === '' &&
    q('.composer-goal-bar')?.nextElementSibling === q('.input-box') &&
    q('.composer-goal-objective')?.textContent === '整理本周交付清单'
  `);
  await check('the first Goal bubble shows only the objective and continuation uses a marker', `
    q('.chat-group--user .chat-message-text')?.textContent.trim() === '整理本周交付清单' &&
    q('.chat-goal-round')?.textContent.includes('第 2 轮') &&
    !q('.thread').textContent.includes('<goal_round>')
  `);
}
