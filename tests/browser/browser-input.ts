import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

import type { WebContents, WebContentsView } from 'electron';

import { acquireBrowserDebugger } from '../../src/main/browser/agent/browser-debugger.js';

export async function verifyMenuBesideBrowser(
  run: <T>(code: string) => Promise<T>, view: WebContentsView, selector: string,
) {
  const menu = await run<{ left: number; right: number; top: number; bottom: number }>(
    `q(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
  for (let attempt = 0; attempt < 100; attempt++) {
    const page = view.getBounds();
    if (view.getVisible() && (page.x + page.width <= menu.left || page.x >= menu.right ||
        page.y + page.height <= menu.top || page.y >= menu.bottom)) return;
    await delay(30);
  }
  assert.fail(`The live browser and ${selector} must both be visible without overlap`);
}

export async function activatePageButton(page: WebContents, selector: string) {
  const activation = acquireBrowserDebugger(page);
  try {
    // Use Chromium's trusted keyboard activation even when the test window is transparent.
    await activation.session.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    assert.equal(await page.executeJavaScript(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      button?.focus();
      return !!button && button === document.activeElement;
    })()`), true);
    const key = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
    await activation.session.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: ' ' });
    await activation.session.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  } finally {
    await activation.session.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    activation.release();
  }
}
