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
  await click('#composer-add:enabled');
  await check('plus groups the available shortcuts with its attachment actions', `
    q('.composer-add-menu #attach-files:enabled') &&
    q('.composer-add-menu [role=group] #composer-command-goal kbd')?.textContent === '/goal' &&
    q('.composer-add-menu [role=group] #composer-command-plan kbd')?.textContent === '/plan' &&
    q('.composer-add-menu [role=group] #composer-command-compact kbd')?.textContent === '/compact' &&
    q('#composer-command-compact').getBoundingClientRect().bottom < q('.composer-add-menu').getBoundingClientRect().bottom &&
    !q('.preset-controls button')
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
  await check('goal menu entry opens its objective editor', `
    !q('.composer-add-menu') && q('.preset-goal textarea:enabled') === document.activeElement && ` + draftKept);
  await click('#close-goal-editor');
  await check('closing the goal editor preserves the draft', `!q('.preset-goal') && ` + draftKept);
  await pick('plan');
  await check('plan from plus changes native plan mode without sending the draft', `
    q('#preset-plan-status') && (await window.harness.state()).preset?.plan?.active && ` + draftKept);
  await click('#composer-add:enabled');
  await check('plan row reflects the current mode', "q('#composer-command-plan kbd')?.textContent === '/plan off'");
  await click('#composer-command-plan');
  await check('leaving plan mode preserves the draft', `
    !q('#preset-plan-status') && (await window.harness.state()).preset?.plan?.active === false && ` + draftKept);
  await pick('compact');
  await check('compact from plus dispatches the native command without sending the draft', `
    /compactable history/i.test(q('.notice')?.textContent ?? '') && ` + draftKept);
  await run("(() => { q('#prompt').focus(); input('#prompt', '/'); })()");
  await check('typed slash still offers the same commands', `
    ['/compact', '/goal', '/plan'].every(command => q('#composer-suggestions')?.textContent.includes(command))
  `);
  await run("input('#prompt', '')");
}
