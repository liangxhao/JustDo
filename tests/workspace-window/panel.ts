import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
}

export async function showLauncher({ run, click, check }: Pick<Harness, 'run' | 'click' | 'check'>) {
  if (!await run<boolean>("!!q('[data-testid=right-workspace]')")) await click('[data-testid=toggle-workspace]');
  if (!await run<boolean>("q('#launch-url')?.checkVisibility() === true")) await click('#panel-home');
  await check('workspace launcher available', "q('#launch-url')?.checkVisibility()");
}

export async function dragPanel(win: BrowserWindow, { run, check }: Pick<Harness, 'run' | 'check'>, delta: number,
  duringDrag?: () => Promise<void>) {
  const { x, y, min, max, width } = await run<{ x: number; y: number; min: number; max: number; width: number }>(`(() => {
    const grip = q('.panel-grip');
    const rect = grip.getBoundingClientRect();
    const { left } = q('[data-testid=right-workspace]').getBoundingClientRect();
    if (rect.right > left + 1) throw new Error('Resize grip overlaps the native side of the divider');
    return {
      x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2,
      min: Number(grip.getAttribute('aria-valuemin')), max: Number(grip.getAttribute('aria-valuemax')),
      width: Number(grip.getAttribute('aria-valuenow'))
    };
  })()`);
  const expected = Math.min(max, Math.max(min, width - delta));
  assert.notEqual(expected, width);
  const input = win.webContents.debugger;
  input.attach('1.3');
  try {
    await input.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y });
    await check('mouse captures the workspace divider', "q('.panel-grip[data-dragging=true]')");
    await input.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: x + delta, y });
    await check('mouse changes the workspace width', `q('.panel-grip').getAttribute('aria-valuenow') === '${expected}'`);
    await duringDrag?.();
    await input.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, x: x + delta, y });
    await input.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'none', buttons: 0, x: x + delta + 30, y });
    await check('workspace drag ends on release', `!q('.panel-grip[data-dragging=true]') &&
      q('.panel-grip').getAttribute('aria-valuenow') === '${expected}'`);
  } finally {
    input.detach();
  }
}

export async function verifyPanel(win: BrowserWindow, { run, click, check, capture }: Harness) {
  const tabs = (step: string, tools: string[], selected: number) => check(step, `(() => {
    const buttons = [...document.querySelectorAll('.panel-tabs [role=tab]')];
    return buttons.map(button => button.dataset.panelTab).join(' ') === ${JSON.stringify(tools.join(' '))} &&
      buttons.every((button, index) => button.getAttribute('aria-selected') === String(index === ${selected}));
  })()`);
  await tabs('workspace opens with a single selected launcher', ['home'], 0);
  await check('chat header has no workspace opener while the panel is open',
    "q('#panel-hide:enabled')?.checkVisibility() && !q('[data-testid=toggle-workspace]')");
  const keys = await run<string[]>("Array.from(document.querySelectorAll('.panel-tools button'), button => button.id)");
  assert.deepEqual(keys, ['tool-review', 'tool-terminal', 'tool-files', 'tool-chat']);
  const apps = await run<string[]>("Array.from(document.querySelectorAll('.panel-apps > button'), button => button.id)");
  assert.deepEqual(apps, ['open-drawio']);
  await check('Draw.io shows only its icon and name', "q('#open-drawio [data-app-icon=drawio]')?.checkVisibility() && " +
    "q('#open-drawio').textContent.trim() === 'Draw.io' && q('#open-drawio').title === 'Draw.io'");
  const appAlignment = `(() => {
    const button = q('#open-drawio');
    if (!button?.checkVisibility()) return false;
    const card = button.getBoundingClientRect();
    const slot = button.querySelector('.panel-app-mark').getBoundingClientRect();
    const icon = button.querySelector('[data-app-icon=drawio]').getBoundingClientRect();
    const name = button.querySelector('.panel-app-mark + span').getBoundingClientRect();
    return Math.abs(slot.width - 40) < 1 && Math.abs(icon.width - 32) < 1 &&
      Math.abs((icon.left + icon.right) - (card.left + card.right)) < 1 &&
      Math.abs((icon.left + icon.right) - (name.left + name.right)) < 1;
  })()`;
  await check('app icon and name are centered on the same card', appAlignment);
  await check('launcher sections and shortcuts', `
    q('.panel-tools') && q('.panel-apps') && q('.web-sites') && !q('.panel-launcher .workspace-folder') &&
    q('.panel-tools').compareDocumentPosition(q('.panel-apps')) & Node.DOCUMENT_POSITION_FOLLOWING &&
    q('.panel-apps').compareDocumentPosition(q('.web-sites')) & Node.DOCUMENT_POSITION_FOLLOWING &&
    [...document.querySelectorAll('.panel-tools button')].every(button =>
      button.getAttribute('aria-label') && button.querySelector('kbd')?.textContent.startsWith('Ctrl+'))`);
  const width = await run<number>("Number(q('.panel-grip').getAttribute('aria-valuenow'))");
  await capture('desktop-launcher.png');
  await click('#panel-expand');
  await check('expanded launcher', `
    q('.panel[data-full=true]') && !q('.room').checkVisibility() &&
    q('.panel-launcher-content').offsetWidth <= 768 &&
    q('#tool-review').offsetTop === q('#tool-terminal').offsetTop &&
    getComputedStyle(q('.panel-apps')).gridTemplateColumns.split(' ').length === 4 && ${appAlignment}`);
  await click('#panel-expand');
  await check('restore panel', "q('.panel-grip') && q('.room').checkVisibility()");
  await dragPanel(win, { run, check }, 64);
  await dragPanel(win, { run, check }, -64);
  const resize = (key: string) => run(`q('.panel-grip').dispatchEvent(new KeyboardEvent('keydown', {
    key: ${JSON.stringify(key)}, bubbles: true, cancelable: true
  }))`);
  let changes = 0;
  while (changes < 5 && await run<boolean>("q('.panel-launcher').offsetWidth >= 440")) {
    await resize('ArrowRight');
    changes++;
    await check('shrink panel', `Number(q('.panel-grip').getAttribute('aria-valuenow')) === ${width - changes * 24}`);
  }
  await check('narrow launcher', `
    q('#tool-review').offsetTop < q('#tool-terminal').offsetTop &&
    getComputedStyle(q('.panel-apps')).gridTemplateColumns.split(' ').length === 2 &&
    q('.panel-launcher').scrollWidth === q('.panel-launcher').clientWidth && ${appAlignment}`);
  while (changes > 0) {
    await resize('ArrowLeft');
    changes--;
    await check('restore initial width', `Number(q('.panel-grip').getAttribute('aria-valuenow')) === ${width - changes * 24}`);
  }

  await run("input('#launch-url', '未提交的查询')");
  await click('#panel-home');
  await tabs('plus adds a separate launcher', ['home', 'home'], 1);
  await check('new tab has a fresh address field', "q('#launch-url')?.value === ''");
  await click('#tool-review');
  await tabs('review replaces only its launcher', ['home', 'review'], 1);
  await click('[data-panel-tab=home]');
  await check('original launcher is still available', "q('#tool-review')?.checkVisibility()");
  await click('#tool-review');
  await tabs('selecting review again reuses its tab', ['home', 'review'], 1);
  await click('#panel-home');
  await click('#tool-files');
  await click('#panel-home');
  await click('#tool-chat');
  await tabs('tools share the tab strip in creation order', ['home', 'review', 'files', 'chat'], 3);
  await check('side chat is ready', "q('#side-prompt:enabled')?.checkVisibility()");
  await click('[data-panel-tab=review]');
  await click('#panel-close');
  await tabs('closing the active tab selects its right neighbor', ['home', 'files', 'chat'], 1);

  await click('#panel-home');
  await tabs('a fresh launcher follows the open tools', ['home', 'files', 'chat', 'home'], 3);
  await run(`q('[data-panel-tab=files]').dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2
  }))`);
  await check('file tab context menu', "q('.panel-tab-context [data-tab-action=close-right]:enabled')?.checkVisibility()");
  await capture('desktop-tab-menu.png');
  await click('.panel-tab-context [data-tab-action=close-right]');
  await tabs('close right removes both later tabs and activates the survivor', ['home', 'files'], 1);
  await check('closed side chat was released', "!q('#side-prompt, .panel-tab-context')");
  await click('#panel-close');
  await tabs('closing the rightmost tab selects its left neighbor', ['home'], 0);
  await click('#panel-close');
  await check('closing the last tab restores the workspace opener',
    "q('#right-workspace[hidden]') && q('[data-testid=toggle-workspace][aria-controls=right-workspace]')?.checkVisibility()");
  await run("q('[data-testid=toggle-workspace]').focus()");
  await click('[data-testid=toggle-workspace]');
  await tabs('reopening starts with one fresh tab', ['home'], 0);
  await check('opening moves focus from the removed button to the selected tab',
    "!q('[data-testid=toggle-workspace]') && document.activeElement === q('#right-workspace [role=tab][aria-selected=true]')");
  await check('launcher restored for browsing', "q('#launch-url')?.checkVisibility() && q('#launch-url').value === ''");
}
