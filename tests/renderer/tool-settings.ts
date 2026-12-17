import { clipboard } from 'electron';
import type { ExternalAccessStatus } from '../../src/shared/app/external-access.js';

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
  await click('#settings-external-access');
  await check('application access is the default external connections tab',
    "q('#integration-tab-app-access[aria-selected=true]') && q('#integration-panel-app-access')?.checkVisibility()");
  const connections = await run<ExternalAccessStatus>('window.harness.externalAccess.status()');
  await click('.external-cli-profile summary');
  await check('application access shows the live desktop connection state', `
    q('.external-cli-profile[open] code')?.checkVisibility() &&
    q('.external-cli-profile[open] code')?.textContent === await window.harness.externalAccess.officialProfile() &&
    q('.external-websocket-address code')?.textContent === ${JSON.stringify(connections.webSocketUrl ?? '—')} &&
    q('.external-stdio > button.external-copy')?.disabled === ${!connections.bridgeReady || !connections.launcher} &&
    q('.app-server-connection button.external-copy')?.disabled === ${!connections.webSocketUrl}
  `);
  await click('.external-cli-profile summary');
  await capture('desktop-settings-external-access.png');

  const writeClipboard = clipboard.writeText;
  let copiedConfiguration = '';
  clipboard.writeText = value => { copiedConfiguration = value; };
  try {
    await click('.external-command-line button');
    await check('official CLI command is copied', "q('.external-command-line button')?.textContent.includes('已复制路径')");
    if (copiedConfiguration !== 'dsh') throw new Error('Application access copied an unexpected CLI command.');
    await click('.external-common-commands button');
    await check('official ACP setup is copied', "q('.external-common-commands button')?.textContent.includes('已复制 ACP 配置')");
    const acp = JSON.parse(copiedConfiguration) as { command: string; args: string[] };
    if (acp.command !== 'dsh' || acp.args.join(' ') !== 'acp') throw new Error('Application access copied an unexpected ACP configuration.');
    if (!connections.bridgeReady || !connections.launcher) throw new Error('Application access desktop stdio bridge did not start.');
    await click('.external-stdio > button.external-copy');
    await check('stdio connection configuration is copied', "q('.external-stdio > button.external-copy')?.textContent.includes('已复制配置')");
    const stdio = JSON.parse(copiedConfiguration) as { command: string; args: string[] };
    if (stdio.command !== connections.launcher || stdio.args.join(' ') !== 'app-server --listen stdio://') {
      throw new Error('Application access copied an unexpected stdio connection configuration.');
    }
  } finally {
    clipboard.writeText = writeClipboard;
  }

  await click('.external-stdio .external-connection-example summary');
  await check('stdio connection example opens', "q('.external-stdio details[open] dl')?.textContent.includes('codex')");
  await click('.external-websocket-settings > button');
  await check('WebSocket settings open', "q('.external-websocket-settings > button[aria-expanded=true]')");
  await click('.app-server-port-modes button:first-child');
  await check('automatic port hides the port field',
    "q('.app-server-port-modes button:first-child[aria-pressed=true]') && !q('.app-server-port-input')");
  await click('.app-server-port-modes button:last-child');
  await check('fixed port shows the port field',
    "q('.app-server-port-modes button:last-child[aria-pressed=true]') && q('.app-server-port-input:enabled')");
  await run("input('.app-server-port-input', " + JSON.stringify(connections.configuredPort === 62993 ? '62994' : '62993') + ")");
  await check('edited port shows Save and Cancel',
    "q('.app-server-port-detail button[type=submit]:enabled') && q('.app-server-port-detail button[type=button]:enabled')");
  await click('.app-server-port-detail button[type=button]');
  await check('cancelling port changes preserves the running address and port', `
    q('.app-server-port-modes button:${connections.configuredPort ? 'last-child' : 'first-child'}[aria-pressed=true]') &&
    (await window.harness.externalAccess.status()).configuredPort === ${connections.configuredPort} &&
    (await window.harness.externalAccess.status()).webSocketUrl === ${JSON.stringify(connections.webSocketUrl)}
  `);

  await click('#integration-tab-tool-integrations');
  await check('extension controls', "q('#import-plugin:enabled') && q('#import-skill:enabled') && q('#add-mcp:enabled')");
  await click('#add-mcp');
  await check('MCP connection form', "q('#mcp-name')?.checkVisibility() && q('#mcp-url')?.checkVisibility()");
  await capture('desktop-settings-integrations.png');
  await click('#cancel-mcp-form');
  await close();
}
