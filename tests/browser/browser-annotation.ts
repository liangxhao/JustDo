import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

import { type BrowserWindow, nativeImage, type WebContentsView } from 'electron';

import type { BrowserState } from '../../src/shared/browser/browser.js';
import { verifyMenuBesideBrowser } from './browser-input.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
}

export async function verifyBrowserAnnotation(harness: Harness, owner: BrowserWindow, view: WebContentsView) {
  const page = view.webContents;
  const capture = page.capturePage;
  // The desktop harness can run without a Chromium display surface.
  // The recording integration separately verifies native page capture.
  const width = 640;
  const height = 480;
  page.capturePage = async () => nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), { width, height });
  try {
    await verifyAnnotationTools(harness, owner, view);
  } finally {
    page.capturePage = capture;
  }
}

async function verifyAnnotationTools({ run, click, check }: Harness, owner: BrowserWindow, view: WebContentsView) {
  const page = view.webContents;
  const point = await page.executeJavaScript(`(() => {
    const bounds = document.querySelector('#next').getBoundingClientRect();
    return { x: (bounds.left + bounds.width / 2) / innerWidth, y: (bounds.top + bounds.height / 2) / innerHeight };
  })()`) as { x: number; y: number };
  const initial = await run<BrowserState>('window.harness.browser.state()');
  const transcript = await run<Snapshot['messages']>('(await window.harness.state()).messages');
  const setPromptEmpty = () => run("input('#prompt', '')");
  const action = "#browser-annotation-button";
  const open = "#browser-annotation-switch";
  const stage = ".browser-annotation-stage";
  const menu = ".browser-annotation-menu";
  await check('browser annotation gets a loaded tab', "q('#browser-annotation-button:enabled') && q('#browser-annotation-switch:enabled')");
  await click(open);
  await check('annotation selector focuses the checked choice', `q('${menu}')?.checkVisibility() &&
    document.activeElement === q('${menu} [aria-checked=true][data-annotation-mode=inspect]')`);
  await verifyMenuBesideBrowser(run, view, menu);
  assert.deepEqual(await run(`Array.from(document.querySelectorAll('${menu} [role=menuitemradio]'), item => item.textContent)`),
    ['添加注释', '画笔标注', '矩形标注']);
  const key = (value: string) => run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${value}', bubbles: true, cancelable: true }))`);
  await key('ArrowDown');
  await check('arrow navigates annotation choices', "document.activeElement?.getAttribute('data-annotation-mode') === 'pen'");
  await key('Escape');
  await check('closing picker restores focus', `!q('${menu}') && document.activeElement === q('${open}')`);

  const [windowWidth, windowHeight] = owner.getSize();
  const viewportHeight = await run<number>("q('#browser-viewport').offsetHeight");
  await run(`(() => {
    const original = Image.prototype.decode;
    Image.prototype.decode = function () {
      const decoded = original.call(this);
      if (!this.src.startsWith('data:image/jpeg;')) return decoded;
      return new Promise((resolve, reject) => {
        window.releaseAnnotationFrame = () => decoded.then(resolve, reject);
      });
    };
    window.restoreAnnotationDecode = () => {
      Image.prototype.decode = original;
      window.releaseAnnotationFrame?.();
      delete window.releaseAnnotationFrame;
      delete window.restoreAnnotationDecode;
    };
  })()`);
  try {
    await click(action);
    await check('annotation is waiting for its decoded frame',
      `typeof window.releaseAnnotationFrame === 'function' && !q('${stage}')`);
    owner.setSize(windowWidth, windowHeight + 48);
    await check('a window resize changes the browser viewport during capture',
      `q('#browser-viewport').offsetHeight > ${viewportHeight}`);
    await run('window.releaseAnnotationFrame()');
    await check('the old frame is discarded and annotation can be retried', `!q('${stage}') && q('${action}:enabled')`);
  } finally {
    await run('window.restoreAnnotationDecode()');
    owner.setSize(windowWidth, windowHeight);
  }
  await check('browser viewport returns to its starting size', `q('#browser-viewport').offsetHeight === ${viewportHeight}`);

  const visible = async () => {
    for (let i = 0; i < 100 && !view.getVisible(); i++) await delay(20);
    assert.equal(view.getVisible(), true, 'the original web view must be restored');
  };
  async function pointer(start: { x: number; y: number }, end?: { x: number; y: number }) {
    const position = (ratio: { x: number; y: number }) => run<{ x: number; y: number }>(`(() => {
      const box = q('${stage}').getBoundingClientRect();
      return { x: box.left + box.width * ${ratio.x}, y: box.top + box.height * ${ratio.y} };
    })()`);
    const from = await position(start);
    const to = end ? await position(end) : from;
    const mouse = owner.webContents.debugger;
    mouse.attach('1.3');
    try {
      await mouse.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...from });
      if (end) await mouse.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, ...to });
      await mouse.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...to });
    } finally {
      mouse.detach();
    }
  }
  function ready(tool: string) {
    return check('annotation frame ready for ' + tool, `q('${stage}[data-mode=${tool}] img')?.naturalWidth > 0`);
  }
  await visible();
  await click(action);
  await ready('inspect');
  for (let i = 0; i < 100 && view.getVisible(); i++) await delay(20);
  assert.equal(view.getVisible(), false, 'the annotation overlay owns the viewport');
  await pointer(point);
  await check('selected live element opens the comment editor',
    `q('#browser-annotation-comment:enabled') && q('[aria-label="展开 HTML 元素详情"]:enabled')`);
  await click('[aria-label="展开 HTML 元素详情"]');
  await check('real DOM element details match the fixture link', "q('.browser-annotation-details')?.textContent.includes('a#next')");
  await run("input('#browser-annotation-comment', '检查上一页的链接元素')");
  await click('.browser-annotation-apply');
  await check('annotation adds text and an image to the prompt without sending', `
    q('#prompt')?.value.includes('检查上一页的链接元素') && q('#prompt')?.value.includes('a#next') &&
    q('[data-attachments=draft] [data-preview="0"] img')?.src.startsWith('data:image/jpeg;base64,') && !q('${stage}')
  `);
  await check('the marked outline is composited into the draft JPEG', `(() => {
    const source = q('[data-attachments=draft] img');
    if (!source?.naturalWidth) return false;
    const canvas = document.createElement('canvas');
    canvas.width = source.naturalWidth;
    canvas.height = source.naturalHeight;
    const pixels = canvas.getContext('2d');
    pixels.drawImage(source, 0, 0);
    const rgba = pixels.getImageData(0, 0, canvas.width, canvas.height).data;
    return rgba.some((red, index) => index % 4 === 0 && red > 140 && red - rgba[index + 1] > 30 && red - rgba[index + 2] > 30);
  })()`);
  assert.deepEqual(await run('(await window.harness.state()).messages'), transcript);
  assert.equal(page.getURL(), initial.url);
  await setPromptEmpty();
  await click('[data-attachments=draft] [data-remove="0"]');
  await check('annotation test leaves the original composer empty', "!q('[data-attachments=draft]') && !q('#prompt').value");
  await visible();

  for (const tool of ['pen', 'rectangle']) {
    await click(open);
    await click(`[data-annotation-mode=${tool}]`);
    await ready(tool);
    await pointer({ x: .25, y: .25 }, { x: .55, y: .45 });
    const shape = tool === 'pen' ? 'polyline' : 'rect';
    await check(tool + ' can mark a region and open its comment', `q('${stage} svg ${shape}') && q('#browser-annotation-comment:enabled')`);
    await key('Escape');
    await check('Escape cancels the ' + tool + ' overlay', `!q('${stage}') && q('${action}[aria-pressed=false]')`);
    await visible();
  }
  try {
    await page.executeJavaScript(`(() => {
      const field = document.createElement('input');
      field.id = 'annotation-sensitive-fixture';
      field.type = 'password';
      document.body.insertBefore(field, document.body.firstChild);
    })()`);
    await click(action);
    await check('annotation preserves the browser capture guard',
      `q('.app-toast [role=alert]')?.textContent.includes('无法标注此网页') && !q('${stage}')`);
    assert.equal(view.getVisible(), true);
  } finally {
    await page.executeJavaScript("document.querySelector('#annotation-sensitive-fixture')?.remove()");
  }
  assert.equal((await run<BrowserState>('window.harness.browser.state()')).activeId, initial.activeId);
}
