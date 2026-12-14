interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
}

// Run after verifyBrowser, with local test pages in the recent list.
export async function verifyToolSettings({ run, click, check, capture }: Harness) {
  const open = async (page: string) => {
    await click('#nav-settings');
    await check('settings navigation', "q('#settings-" + page + "')?.checkVisibility()");
    await click('#settings-' + page);
  };
  const close = async () => {
    await click('#close-settings');
    await check('return to main window', "!q('#close-settings')?.checkVisibility()");
  };
  const key = (target: string, key: string, code: string, ctrlKey = true) =>
    run(target + '.dispatchEvent(new KeyboardEvent("keydown", ' +
      JSON.stringify({ key, code, ctrlKey, bubbles: true, cancelable: true }) + '))');
  const record = "q('#shortcut-search')";
  await open('shortcuts');
  await check('shortcut keys', "q('#shortcut-search:enabled kbd')?.textContent === 'Ctrl+K'");
  await click('#shortcut-search');
  await key(record, 'n', 'KeyN');
  await check('report binding conflict', "q('#shortcut-settings [role=alert]') && q('#shortcuts-reset:disabled')");
  await key(record, 'Escape', 'Escape', false);
  await check('cancel shortcut recording', "q('#shortcut-search[aria-pressed=false] kbd')?.textContent === 'Ctrl+K'");
  await click('#shortcut-search');
  await key(record, 'j', 'KeyJ');
  await check('save changed shortcut', "q('#shortcut-search:enabled kbd')?.textContent === 'Ctrl+J'");
  await capture('desktop-settings-shortcuts.png');
  await close();
  await key('window', 'j', 'KeyJ');
  await check('new shortcut opens search', "q('#session-search')?.checkVisibility()");
  await click('.find-chats button[type=button]');
  await check('return from search', "!q('.find-chats[open]')");
  await open('shortcuts');
  await click('#shortcuts-reset');
  await check('reset search shortcut', "q('#shortcut-search:enabled kbd')?.textContent === 'Ctrl+K' && q('#shortcuts-reset:disabled')");
  await click('#settings-browser');
  await check('browser settings with history entry', "q('#manage-browser-history:enabled') && !q('#history-search')");
  await capture('desktop-settings-browser.png');
  await click('#manage-browser-history');
  await check('history management opens its own page', "q('#history-search') && q('[data-history-url] [data-record-action=pin]:enabled')");
  await run("input('#history-search', '项目资料 /9')");
  await check('filter history by title', "document.querySelectorAll('[data-history-url]').length === 1 && q('[data-history-url$=\"/9\"]')");
  await click('[data-history-url] [data-record-action=pin]');
  await check('pin shared with browser', "q('[data-history-url] [data-record-action=pin][aria-pressed=true]:enabled') && (await window.harness.browser.state()).recent[0]?.pinned");
  await click('[data-history-url] [data-record-action=pin]');
  await check('unpin in settings', "q('[data-history-url] [data-record-action=pin][aria-pressed=false]:enabled') && !(await window.harness.browser.state()).recent[0]?.pinned");
  await click('[data-history-url] [data-record-action=delete]');
  await check('remove filtered visit', "!q('[data-history-url]') && !(await window.harness.browser.state()).recent.some(item => item.url.endsWith('/9'))");
  await click('#browser-history-clear');
  await check('clear all history requires a second click', "q('#browser-history-clear[data-armed=true]') && (await window.harness.browser.listHistory()).length > 0");
  await click('#browser-history-clear');
  await check('clearing history also clears the launcher', "q('#browser-history-clear:disabled') && !(await window.harness.browser.state()).recent.length");
  await click('#browser-record-back');
  await check('browser history back restores the manage button focus', "document.activeElement === q('#manage-browser-history')");
  await click('#settings-integrations');
  await check('extension controls', "q('#import-plugin:enabled') && q('#import-skill:enabled') && q('#add-mcp:enabled')");
  await click('#add-mcp');
  await check('MCP connection form', "q('#mcp-name')?.checkVisibility() && q('#mcp-url')?.checkVisibility()");
  await capture('desktop-settings-integrations.png');
  await click('#cancel-mcp-form');
  await close();
}
