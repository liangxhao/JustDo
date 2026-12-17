import assert from 'node:assert/strict';
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BrowserWindow, WebContentsView } from 'electron';
import { WindowsFileClipboard } from '../../src/main/core/filesystem/windows-file-clipboard.js';
import { verifyFileTreeControls } from './file-tree-ui.js';
import { showLauncher } from './panel.js';
import { largeDiagramName, verifyLargeDrawingFile, writeLargeDrawingFixture } from '../plugins/drawio/drawio.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  directory: string;
}

export async function verifyTurnReview({ run, click, check, capture, directory }: Harness) {
  const path = resolve(directory, 'workspace', '项目记录.txt');
  const original = readFileSync(path, 'utf8');
  const card = '.chat-turn:last-child [data-turn-changes]';
  const change = card + ' button[data-turn-change-index]';
  const review = card + ' .chat-turn-change-review';
  const diff = '[data-turn-review] .file-line';
  await check('the changed-files card shows its count and file row separately',
    `q('${card} header strong')?.textContent === '已改动 1 个文件' && q('${review}:enabled') &&
      q('${change} .chat-turn-change-path')?.textContent === '项目记录.txt' && q('${change} .workspace-file-icon') &&
      !q('${card} .chat-turn-change-toggle')`);
  await check('the changed-files card aligns with the main composer', `(() => {
    const card = q('${card}').getBoundingClientRect();
    const composer = q('.thread > .composer').getBoundingClientRect();
    return Math.abs(card.left - composer.left) < 1 && Math.abs(card.right - composer.right) < 1;
  })()`);
  writeFileSync(path, '用户后来手动编辑');
  try {
    await run(`q('${change}').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))`);
    await check('hover previews the same turn diff',
      `q('[data-turn-change-preview] [data-sign="+"]')?.textContent.includes('四件')`);
    await click(change);
    await check('turn review preserves the original diff after another disk edit',
      `q('${diff}[data-sign="-"]')?.textContent.includes('三件') &&
       q('${diff}[data-sign="+"]')?.textContent.includes('四件') &&
       !q('[data-turn-review]').textContent.includes('用户后来手动编辑') && !q('[data-turn-change-preview]')`);
    await capture('desktop-turn-review.png');
    await click('#panel-close');
    await showLauncher({ run, click, check });
    await click(review);
    await check('the card header also opens this turn’s review', `q('${diff}[data-sign="+"]')?.textContent.includes('四件')`);
    await click('#panel-close');
    await showLauncher({ run, click, check });
  } finally {
    writeFileSync(path, original);
  }
}

export async function verifyFiles({ run, click, check, capture, directory }: Harness) {
  const folder = resolve(directory, 'workspace');
  const sample = resolve(folder, '资料', '示例.txt');
  mkdirSync(resolve(folder, '资料'));
  writeFileSync(sample, '<b>仅文本预览</b>');
  writeFileSync(resolve(folder, '.env'), 'hidden');
  linkSync(resolve(directory, 'outside.txt'), resolve(folder, '链接.txt'));
  await click('#tool-files');
  await check('workspace files', "q('[data-directory=\"资料\"]')?.checkVisibility()");
  await click('#toggle-file-tree');
  await check('closing the tree on the files start tab returns to workspace tools', "q('#tool-files')?.checkVisibility()");
  await click('#tool-files');
  await check('the files start tab reopens the tree', "q('[data-directory=\"资料\"]')?.checkVisibility()");
  await click('[data-directory="资料"]');
  await check('nested files', "q('[data-file=\"资料/示例.txt\"]')");
  await click('[data-file="资料/示例.txt"]');
  const source = "q('#file-editor .view-lines')?.textContent";
  await check('literal source editor', source + " === '<b>仅文本预览</b>' && !q('#file-editor b')");
  await click('#panel-close');
  await click('#panel-home');
  await check('preview in recent visits', "q('[data-recent-file=\"资料/示例.txt\"] .recent-open')?.checkVisibility()");
  await click('[data-recent-file="资料/示例.txt"] .recent-open');
  await check('recent file reopens the workspace preview', source + " === '<b>仅文本预览</b>'");
  if (await run<boolean>("q('[data-directory=资料]')?.getAttribute('aria-expanded') !== 'true'")) await click('[data-directory="资料"]');
  await check('nested file in the reopened tree', "q('[data-file=\"资料/示例.txt\"]')");
  for (const path of ['../outside.txt', '链接.txt']) {
    assert.equal(await run("window.harness.files.preview((await window.harness.modelInfo()).workspace, '" + path + "')"), null);
  }
  assert.equal(await run("window.harness.files.list('other', '')"), null);
  const editor = editingControls(check);
  await editor('旧草稿');
  await check('edited draft can be saved', "q('#file-commit:enabled')");
  await click('#panel-hide');
  await check('workspace closes without losing the draft', "q('.workspace.panel[hidden]')");
  await click('[data-testid=toggle-workspace]');
  await check('inline draft restored', "q('#file-commit:enabled') && " + source + " === '旧草稿'");
  assert.equal(await run("(() => { const confirm = window.confirm; let prompted = false; " +
    "window.confirm = () => { prompted = true; return false; }; " +
    "try { q('#new-session').click(); return prompted; } finally { window.confirm = confirm; } })()"), true);
  await check('declining to discard keeps the file and workspace', "q('#file-commit:enabled') && " + source + " === '旧草稿'");
  writeFileSync(sample, '外部修改');
  await click('#file-commit');
  await check('stale save retains draft', "q('.file-preview-notice [role=alert]') && " + source + " === '旧草稿'");
  assert.equal(readFileSync(sample, 'utf8'), '外部修改');
  await run("(() => { const confirm = window.confirm; window.confirm = () => true; " +
    "try { q('#file-editor-reload').click(); } finally { window.confirm = confirm; } })()");
  await check('reload conflicting source', source + " === '外部修改'");
  await click('#files-refresh');
  await check('refresh open preview', source + " === '外部修改'");
  await capture('desktop-files.png');
  await editor('手动保存');
  await check('manual source updates are ready to save', "q('#file-commit:enabled')");
  await click('#file-commit');
  await check('save edited file', "!q('#file-commit') && " + source + " === '手动保存'");
  assert.equal(readFileSync(sample, 'utf8'), '手动保存');
  const taken = resolve(folder, '资料', '已存在.txt');
  writeFileSync(taken, '保留');
  const treeAction = async (path: string, action: string) => {
    await run("q(" + JSON.stringify('[data-file="' + path + '"]') + ").dispatchEvent(new MouseEvent('contextmenu'," +
      "{ bubbles: true, cancelable: true, clientX: 500, clientY: 300 }))");
    await click('.file-tree-menu:popover-open [data-tree-action=' + action + ']');
  };
  await treeAction('资料/示例.txt', 'rename');
  await run("input('#file-tree-mutation input', '已存在.txt')");
  await click('#file-tree-confirm');
  await check('reject existing filename', "q('#file-tree-mutation[open] [role=alert]') && " + source + " === '手动保存'");
  assert.equal(readFileSync(taken, 'utf8'), '保留');
  unlinkSync(taken);
  await run("input('#file-tree-mutation input', '改名.txt')");
  await click('#file-tree-confirm');
  await check('renamed preview', "!q('#file-tree-mutation[open]') && " + source +
    " === '手动保存' && q('[data-file-tab=\"资料/改名.txt\"][data-selected=true]') && q('[data-file=\"资料/改名.txt\"]')");
  const recycled = resolve(directory, 'recycled.txt');
  const trash = WindowsFileClipboard.prototype.trash;
  try {
    // Exercise the confirmation and path checks without modifying the user's recycling bin.
    WindowsFileClipboard.prototype.trash = async path => {
      assert.equal(path, resolve(folder, '资料', '改名.txt'));
      renameSync(path, recycled);
    };
    await treeAction('资料/改名.txt', 'trash');
    await check('trash confirmation', "q('#file-tree-mutation[open] #file-tree-confirm:enabled')");
    await click('#file-tree-confirm');
    await check('trash refresh', "!q('#file-tree-mutation[open]') && !q('[data-file=\"资料/改名.txt\"]')");
    assert.equal(readFileSync(recycled, 'utf8'), '手动保存');
    renameSync(recycled, sample);
  } finally {
    WindowsFileClipboard.prototype.trash = trash;
  }
  await verifyFileTreeControls({ run, click, check, directory });
  await click('#panel-close');
  await showLauncher({ run, click, check });
  assert.equal(await run("!!q('[data-recent-file=\"资料/示例.txt\"], [data-recent-file=\"资料/改名.txt\"]')"), false);
  await click('#tool-review');
  await check('added files', "q('[data-change=\"核对结果.txt\"][data-status=added]') && q('[data-change=\"资料/示例.txt\"]')");
  await run("input('#review-filter', '项目')");
  await check('filter changed paths', "!q('[data-status=added][data-change]') && q('[data-change=\"项目记录.txt\"][data-status=modified]')");
  await click('[data-change="项目记录.txt"]');
  await check('approved edit in diff', "q('#review-diff [data-sign=\"-\"]')?.textContent.includes('三件') && q('#review-diff [data-sign=\"+\"]')?.textContent.includes('四件')");
  await capture('desktop-review.png');
  await click('#review-split');
  await check('side by side changes', "q('#review-diff[data-mode=split]')");
  await run("input('#review-filter', '')");
  await check('clear filter', "q('[data-change=\"资料/示例.txt\"]')");
  unlinkSync(sample);
  await click('#review-refresh');
  await check('refresh disk changes', "!q('[data-change=\"资料/示例.txt\"]') && q('[data-change=\"项目记录.txt\"]')");
  await click('#panel-close');
  await showLauncher({ run, click, check });
}

function editingControls(check: Harness['check']) {
  return async (text: string) => {
    const owner = BrowserWindow.getAllWindows()[0];
    assert.ok(owner);
    const input = "q('#file-editor textarea.inputarea')";
    await check('source editor owns keyboard focus', `((${input})?.focus(), document.activeElement === (${input}))`);
    // The verification window remains hidden. Send real editing input without moving OS focus.
    const debuggerSession = owner.webContents.debugger;
    debuggerSession.attach('1.3');
    try {
      const selectAll = { key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 };
      await debuggerSession.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...selectAll });
      await debuggerSession.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...selectAll });
      await debuggerSession.sendCommand('Input.insertText', { text });
    } finally {
      debuggerSession.detach();
    }
  };
}

function pdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 160] /Contents 4 0 R >>',
    '<< /Length 15 >>\nstream\n1 0 0 rg 0 0 m\nendstream',
  ];
  let data = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, body] of objects.entries()) {
    offsets.push(data.length);
    data += (index + 1) + ' 0 obj\n' + body + '\nendobj\n';
  }
  return data + 'xref\n0 5\n0000000000 65535 f \n' +
    offsets.slice(1).map(value => String(value).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n' + data.length + '\n%%EOF\n';
}

function wav() {
  const pcm = Buffer.alloc(16000);
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function writeMediaFixtures(folder: string) {
  writeFileSync(resolve(folder, '声音.wav'), wav());
  // A local two-frame colour sample, encoded as VP9/WebM.
  writeFileSync(resolve(folder, '视频.webm'), Buffer.from([
    'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIIEU2bdLpNu4tTq4QVSalmU6yBoU27i1O',
    'rhBZUrmtTrIHYTbuMU6uEElTDZ1OsggElTbuMU6uEHFO7a1OsggHy7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalms',
    'irXsYMPQkBNgI1MYXZmNjIuMTIuMTAxV0GNTGF2ZjYyLjEyLjEwMUSJiEB5AAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgG',
    '3ccsQriR5JyBACK1nIN1bmSIgQCGhVZfVlA5g4EBI+ODhAvrwgDgkLCBILqBIJqBAlWwhFW5gQESVMNnQIBzc6BjwIBnyJp',
    'Fo4dFTkNPREVSRIeNTGF2ZjYyLjEyLjEwMXNz2mPAi2PFiAbdxyxCuJHkZ8ilRaOHRU5DT0RFUkSHmExhdmM2Mi4yOC4xMD',
    'EgbGlidnB4LXZwOWfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDAuNDAwMDAwMDAwAB9DtnXC54EAo6iBAACAgkmDQgAB8AH2A',
    'DgkHBhKAAAwYAAAcPn/+TYM8vl//+EAywYYo5OBAMgAhgBAkpwAUAAAAyAAAENAHFO7a5G7j7OBALeK94EB8YIBq/CBAw==',
  ].join(''), 'base64'));
}

export async function verifyFilePreviews({ run, click, check, capture, directory }: Harness) {
  const folder = resolve(directory, 'workspace');
  const md = resolve(folder, '项目说明.md');
  writeFileSync(md, '\ufeff# 文件预览\n\n| 名称 | 状态 |\n| --- | ---: |\n| Markdown | 完成 |\n\n' +
    '![相对图片](./小图.svg)\n\n[打开源码](./example.ts)\n\n' +
    '网页：**https://example.com/guide**（参考文档）。\n\n[同一文件章节](./项目说明.md#章节)\n\n## 章节\n\n' +
    '<script>document.title="should not run"</script>\n');
  writeFileSync(resolve(folder, '小图.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="42" height="24"><rect width="42" height="24" fill="#258970"/></svg>');
  writeFileSync(resolve(folder, 'example.ts'), 'const message = "offline";\n');
  writeFileSync(resolve(folder, '无效编码.txt'), Buffer.from([0xff, 0x61, 0xfb]));
  writeFileSync(resolve(folder, '浏览.html'), '<title>本地网页</title><p id="native-file">项目文档</p><link rel="stylesheet" href="样式.css">');
  writeFileSync(resolve(folder, '样式.css'), '#native-file { color: rgb(25, 51, 73); }');
  writeFileSync(resolve(folder, '样例.pdf'), pdf());
  writeMediaFixtures(folder);
  writeFileSync(resolve(folder, '没有处理器.docx'), Buffer.from([0x50, 0x4b, 0x01, 0x02, 0x00]));
  writeLargeDrawingFixture(folder);

  const openFile = async (path: string) => {
    const selector = '[data-file="' + path + '"]';
    await check('locate ' + path + ' in the workspace tree', 'q(' + JSON.stringify(selector) + ')?.checkVisibility()');
    await click(selector);
  };
  const activePreview = '.file-content:not([hidden]) ';
  const opened = (path: string) => '[data-file-tab="' + path + '"]';
  const nativeView = (suffix: string) => BrowserWindow.getAllWindows().flatMap(win => win.contentView.children)
    .find((view): view is WebContentsView => view instanceof WebContentsView && !view.webContents.isDestroyed() &&
      decodeURIComponent(view.webContents.getURL()).endsWith(suffix));
  async function nativeReady(suffix: string) {
    for (let i = 0; i < 100; i++) {
      const view = nativeView(suffix);
      if (view?.getVisible() && !view.webContents.isLoadingMainFrame()) return view;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Native file preview did not load ' + suffix);
  }

  await click('#tool-files');
  await openFile('项目说明.md');
  await check('Markdown renders headings, tables and workspace images', `
    q('${activePreview}#file-markdown h1')?.textContent === '文件预览' &&
    q('${activePreview}#file-markdown table td')?.textContent === 'Markdown' &&
    q('${activePreview}#file-markdown table td:last-child')?.style.textAlign === 'right' &&
    q('${activePreview}#file-markdown img')?.naturalWidth === 42 && !q('${activePreview}#file-markdown script')
  `);
  await check('relative link to the current Markdown file scrolls to its heading', `(() => {
    const preview = q('${activePreview}#file-markdown');
    const heading = preview.querySelector('[data-file-anchor="章节"]');
    let scrolled = false;
    heading.scrollIntoView = () => { scrolled = true; };
    try {
      [...preview.querySelectorAll('a')].find(node => node.textContent === '同一文件章节').click();
      return scrolled;
    } finally { delete heading.scrollIntoView; }
  })()`);
  await check('Markdown preview leaves surrounding CJK prose outside a bold URL', `
    [...document.querySelectorAll('${activePreview}#file-markdown p')].some(p =>
      p.textContent === '网页：https://example.com/guide（参考文档）。' &&
      p.querySelector('strong a[data-file-link]')?.textContent === 'https://example.com/guide')
  `);
  await check('workspace uses shared file tabs above a right-hand tree and preview', `
    q('.panel-tabs [data-file-tab="项目说明.md"][data-selected=true]') &&
    q('#file-markdown').getBoundingClientRect().right <= q('.file-tree').getBoundingClientRect().left &&
    q('.file-workspace-toolbar').getBoundingClientRect().height === 44 &&
    q('.file-workspace-toolbar').getBoundingClientRect().bottom <= q('.file-tree').getBoundingClientRect().top
  `);
  await capture('desktop-files-markdown.png');
  const localLink = activePreview + '#file-markdown a';
  await click(localLink);
  await check('Markdown links reuse the file tree and open source', `
    q('${activePreview}#file-editor .view-lines')?.textContent.includes('offline') &&
    q('${opened('项目说明.md')}') && q('${opened('example.ts')}[data-selected=true]')
  `);
  await click(opened('项目说明.md') + ' [role=tab]');
  await click('#file-edit');
  await check('Markdown source editor', "q('#file-editor .view-lines')?.textContent.includes('文件预览')");
  await editingControls(check)('# 已验证的 Markdown\n\n渲染模式和源码编辑共用同一文件。');
  await check('editing Markdown enables save', "q('#file-commit:enabled') && q('#file-editor .view-lines')?.textContent.includes('已验证的')");
  await capture('desktop-files-editor.png');
  await click('#file-commit');
  await check('editor reflects successful save', "!q('#file-commit') && q('#file-preview-mode:enabled')");
  await click('#file-preview-mode');
  await check('saved Markdown re-renders', "q('.file-content:not([hidden]) #file-markdown h1')?.textContent === '已验证的 Markdown'");
  assert.ok(readFileSync(md).subarray(0, 3).equals(Buffer.from('efbbbf', 'hex')));
  await click('#toggle-file-tree');
  await check('hide the tree without hiding the file', "!q('.file-tree')?.checkVisibility() && q('.file-content:not([hidden]) #file-markdown')");
  await click('#toggle-file-tree');

  await openFile('浏览.html');
  const html = await nativeReady('/浏览.html');
  assert.equal(html.webContents.getTitle(), '本地网页');
  const debuggerSession = html.webContents.debugger;
  debuggerSession.attach('1.3');
  try {
    await debuggerSession.sendCommand('DOM.enable');
    await debuggerSession.sendCommand('CSS.enable');
    const { root } = await debuggerSession.sendCommand('DOM.getDocument');
    const { nodeId } = await debuggerSession.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#native-file' });
    assert.ok(nodeId);
    const { computedStyle } = await debuggerSession.sendCommand('CSS.getComputedStyleForNode', { nodeId });
    assert.equal(computedStyle.find((style: { name: string }) => style.name === 'color')?.value, 'rgb(25, 51, 73)');
  } finally {
    debuggerSession.detach();
  }
  await check('HTML also exposes source editing', "q('#file-edit:enabled')");
  await openFile('样例.pdf');
  const document = await nativeReady('/样例.pdf');
  let pdfLoaded = false;
  for (let i = 0; i < 120 && !pdfLoaded; i++) {
    const viewer = document.webContents.mainFrame.framesInSubtree.find(frame => frame.url.startsWith('chrome-extension://'));
    pdfLoaded = !!viewer && await viewer.executeJavaScript("document.querySelector('pdf-viewer')?.loadState_ === 'success'")
      .catch(() => false) === true;
    if (!pdfLoaded) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(pdfLoaded, 'Chromium loaded the PDF document in its native viewer');
  await check('PDF is read-only', "!q('#file-edit')");
  await run(`(() => {
    const preview = q('.file-content:not([hidden]) #file-native-preview');
    const bounds = preview.getBoundingClientRect();
    q('#workspace-file-tree').dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: bounds.left + 12, clientY: bounds.top + 12,
    }));
  })()`);
  await check('file menu overlaps the PDF', "q('.file-tree-menu:popover-open')?.checkVisibility()");
  for (let i = 0; i < 100 && document.getVisible(); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(document.getVisible(), false, 'Native PDF yields to the file menu');
  await run("q('.file-tree-menu:popover-open').hidePopover()");
  assert.equal(await nativeReady('/样例.pdf'), document, 'Closing the menu restores the same PDF viewer');
  await openFile('小图.svg');
  await check('the image tab decodes the local SVG', "q('.file-content:not([hidden]) #file-image')?.naturalWidth === 42");
  await openFile('声音.wav');
  await check('native controls load the audio metadata', "q('.file-content:not([hidden]) audio[controls]')?.duration === 1");
  await openFile('视频.webm');
  await check('native controls load the video metadata', "q('.file-content:not([hidden]) video[controls]')?.videoWidth === 32");
  await openFile('无效编码.txt');
  await check('invalid UTF-8 remains read-only', "!q('#file-edit') && q('.file-content:not([hidden]) .file-preview-message')");
  await openFile('没有处理器.docx');
  await check('unsupported document remains in the preview', "!q('#file-edit') && q('[data-file-tab=\"没有处理器.docx\"][data-selected=true]')");
  await check('overflow has a tab list', "q('#panel-tab-list')?.checkVisibility()");
  await click('#panel-tab-list');
  await check('overflow list includes earlier files', "q('.panel-tab-list:not([hidden])')?.textContent.includes('项目说明.md')");
  await click('.panel-tab-list [aria-current=true]');
  await check('overflow selection returns to the file', "q('.panel-tab-list[hidden]') && q('[data-file-tab=\"没有处理器.docx\"][data-selected=true]')");

  await verifyLargeDrawingFile({ click, check });
  await check('diagram tree row and active file tab share the same Draw.io catalog icon', `(() => {
    const src = parent => [...document.querySelectorAll(parent + ' [data-app-icon=drawio] img')]
      .find(image => image.checkVisibility() && image.naturalWidth > 0)?.currentSrc;
    const row = src('[data-file="${largeDiagramName}"]');
    return !!row && row === src('[data-file-tab="${largeDiagramName}"][data-selected=true]');
  })()`);
  await click('#panel-close');
  await check('return to the existing file tabs', "q('[data-file-tab=\"项目说明.md\"]') && q('#tool-files') === null");
  await click('#panel-close');
  await click('#panel-home');
  await check('launcher after file previews', "q('#tool-files:enabled')");
  await check('the recent diagram keeps the Draw.io icon',
    `q('[data-recent-file="${largeDiagramName}"] [data-app-icon=drawio]')?.checkVisibility()`);
}
