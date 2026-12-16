import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';

export async function verifyPdfPage(page: WebContents) {
  const deadline = Date.now() + 4500;
  do {
    const frame = page.mainFrame.framesInSubtree.find(candidate =>
      candidate.url === 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html');
    if (await frame?.executeJavaScript(`(() => {
      const viewer = document.querySelector('pdf-viewer');
      return viewer?.loadState_ === 'success' && viewer?.documentDimensions?.pageDimensions?.length === 1;
    })()`)) return;
    await delay(40);
  } while (Date.now() < deadline);
  assert.fail('the Chromium PDF viewer did not load the document');
}
