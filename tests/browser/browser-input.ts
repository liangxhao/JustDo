import assert from 'node:assert/strict';

import type { WebContents } from 'electron';

import { acquireBrowserDebugger } from '../../src/main/browser/agent/browser-debugger.js';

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
