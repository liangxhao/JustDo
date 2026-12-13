import assert from 'node:assert/strict';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
}

export async function verifyPanel({ run, click, check, capture }: Harness) {
  const keys = await run<string[]>("Array.from(document.querySelectorAll('.panel-tools button'), button => button.id)");
  assert.deepEqual(keys, ['tool-review', 'tool-terminal', 'tool-files', 'tool-chat']);
  const apps = await run<string[]>("Array.from(document.querySelectorAll('.panel-apps > button'), button => button.id)");
  assert.deepEqual(apps, ['open-drawio']);
  await check('Draw.io shows only its icon and name', "q('#open-drawio svg') && " +
    "q('#open-drawio').textContent.trim() === 'Draw.io' && q('#open-drawio').title === 'Draw.io'");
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
    getComputedStyle(q('.panel-apps')).gridTemplateColumns.split(' ').length === 4`);
  await click('#panel-expand');
  await check('restore panel', "q('.panel-grip') && q('.room').checkVisibility()");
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
    q('.panel-launcher').scrollWidth === q('.panel-launcher').clientWidth`);
  while (changes > 0) {
    await resize('ArrowLeft');
    changes--;
    await check('restore initial width', `Number(q('.panel-grip').getAttribute('aria-valuenow')) === ${width - changes * 24}`);
  }
}
