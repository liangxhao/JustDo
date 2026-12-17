import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { clipboard, shell } from 'electron';

export async function verifyChromeDesktopSettings({ click, check, capture, waitFor }: {
  click(selector: string): Promise<void>;
  check(step: string, expression: string): Promise<void>;
  capture(name: string): Promise<void>;
  waitFor(step: string, ready: () => boolean): Promise<void>;
}) {
  const bundledVersion = JSON.parse(readFileSync(resolve(__dirname, 'chrome-extension', 'manifest.json'), 'utf8')).version;
  await check('extension setup shows the packaged version and starts collapsed', `
    q('#chrome-extension-bundled-version')?.textContent.includes(${JSON.stringify(bundledVersion)}) &&
    q('details#chrome-extension-install-steps:not([open])') &&
    q('#copy-chrome-extension-page:enabled') && q('#open-chrome-extension-folder:enabled') &&
    q('#chrome-extension-connection-toggle[aria-expanded=false]') &&
    q('#test-chrome-extension-connection:enabled')
  `);
  await capture('desktop-browser-settings.png');
  const openExtensionFolder = shell.openPath;
  let revealedExtensionFolder: string | undefined;
  try {
    shell.openPath = async path => { revealedExtensionFolder = path; return ''; };
    await click('#open-chrome-extension-folder');
    await waitFor('the installed Chrome extension folder opens', () => !!revealedExtensionFolder);
    assert.equal(revealedExtensionFolder, resolve(__dirname, 'chrome-extension'));
  } finally {
    shell.openPath = openExtensionFolder;
  }
  await click('#chrome-extension-install-steps summary');
  await check('Chrome install steps expand in place', "q('details#chrome-extension-install-steps[open]')");
  await click('#test-chrome-extension-connection');
  await check('Chrome connection test reports the live disconnected state',
    "q('#browser-chrome-connections [data-result=disconnected] [role=alert]')?.checkVisibility() && q('#chrome-extension-connection-toggle[aria-expanded=false]')");
  await click('#chrome-extension-connection-toggle');
  await check('Chrome connection row exposes collapsible manual pairing',
    "q('#chrome-extension-connection-toggle[aria-expanded=true]') && q('#chrome-manual-pairing:not([open])')?.checkVisibility()");
  await click('#chrome-manual-pairing summary');
  await check('Chrome manual pairing is a single copy action', "q('#copy-chrome-pairing:enabled')?.checkVisibility()");
  const writeClipboard = clipboard.writeText;
  let pairingText = '';
  try {
    clipboard.writeText = text => { pairingText = text; };
    await click('#copy-chrome-pairing');
    await waitFor('the Chrome manual pairing ticket is copied', () => /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/.test(pairingText));
    await check('Chrome pairing confirms the copied ticket', "q('#chrome-manual-pairing[open] [role=status]')?.checkVisibility()");
  } finally {
    clipboard.writeText = writeClipboard;
  }
  await click('#chrome-extension-connection-toggle');
  await check('Chrome connection row closes in place', "q('#chrome-extension-connection-toggle[aria-expanded=false]')");
  await check('CDP connection has its own collapsed row and test action',
    "q('#chrome-cdp-connection-toggle[aria-expanded=false]') && q('#test-chrome-cdp-connection')");
  await click('#chrome-cdp-connection-toggle');
  await click('#refresh-chrome-cdp-status:enabled');
  await check('CDP uses the detected readiness and provides all four setup steps',
    "q('#chrome-cdp-connection-toggle[aria-expanded=true]') && q('#refresh-chrome-cdp-status:enabled') && " +
    "document.querySelectorAll('#chrome-cdp-connection-details .browser-chrome-setup-step').length === 4 && " +
    "q('#copy-chrome-debugging-address')?.checkVisibility() && " +
    "q('#test-chrome-cdp-connection').disabled === (q('#chrome-cdp-connection-details .browser-chrome-cdp-status').dataset.ready !== 'true')");
  await capture('desktop-browser-settings-cdp.png');
  await click('#chrome-cdp-connection-toggle');
}
