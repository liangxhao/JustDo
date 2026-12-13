import assert from 'node:assert/strict';
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { shell } from 'electron';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  directory: string;
}

export async function verifyFiles({ run, click, check, capture, directory }: Harness) {
  const folder = resolve(directory, 'workspace');
  const sample = resolve(folder, '资料', '示例.html');
  mkdirSync(resolve(folder, '资料'));
  writeFileSync(sample, '<b>仅文本预览</b>');
  writeFileSync(resolve(folder, '.env'), 'hidden');
  linkSync(resolve(directory, 'outside.txt'), resolve(folder, '链接.txt'));
  await click('#tool-files');
  await check('workspace files', "q('[data-directory=\"资料\"]')?.checkVisibility()");
  await click('[data-directory="资料"]');
  await check('nested files', "q('[data-file=\"资料/示例.html\"]')");
  await click('[data-file="资料/示例.html"]');
  await check('literal preview', "q('#file-text')?.textContent === '<b>仅文本预览</b>' && !q('#file-text b')");
  await click('#panel-close');
  await check('preview in recent visits', "q('[data-recent-file=\"资料/示例.html\"] .recent-open')?.checkVisibility()");
  await click('[data-recent-file="资料/示例.html"] .recent-open');
  await check('recent file reopens the workspace preview', "q('#file-text')?.textContent === '<b>仅文本预览</b>'");
  await click('[data-directory="资料"]');
  await check('nested file in the reopened tree', "q('[data-file=\"资料/示例.html\"]')");
  for (const path of ['../outside.txt', '链接.txt', '.env']) {
    assert.equal(await run("window.harness.files.preview((await window.harness.modelInfo()).workspace, '" + path + "')"), null);
  }
  assert.equal(await run("window.harness.files.list('other', '')"), null);
  await click('#file-edit');
  await check('edit file', "q('#file-action[open] #file-editor')");
  await run("input('#file-editor', '旧草稿')");
  writeFileSync(sample, '外部修改');
  await click('#file-commit');
  await check('stale save retains draft', "q('#file-action [role=alert]') && q('#file-editor')?.value === '旧草稿'");
  assert.equal(readFileSync(sample, 'utf8'), '外部修改');
  await run("input('#file-editor', '<b>仅文本预览</b>')");
  await click('#file-cancel');
  await click('#files-refresh');
  await check('refresh open preview', "q('#file-text')?.textContent === '外部修改'");
  await capture('desktop-files.png');
  await click('#file-edit');
  await run("input('#file-editor', '手动保存')");
  await click('#file-commit');
  await check('save edited file', "!q('#file-action') && q('#file-text')?.textContent === '手动保存'");
  assert.equal(readFileSync(sample, 'utf8'), '手动保存');
  const taken = resolve(folder, '资料', '已存在.txt');
  writeFileSync(taken, '保留');
  await click('#file-rename');
  await run("input('#file-name', '已存在.txt')");
  await click('#file-commit');
  await check('reject existing filename', "q('#file-action [role=alert]')");
  assert.equal(readFileSync(taken, 'utf8'), '保留');
  unlinkSync(taken);
  await run("input('#file-name', '改名.html')");
  await click('#file-commit');
  await check('renamed preview', "!q('#file-action') && q('#file-text')?.textContent === '手动保存' && q('[data-file=\"资料/改名.html\"]')");
  const recycled = resolve(directory, 'recycled.html');
  const trash = shell.trashItem;
  try {
    // Exercise the confirmation and path checks without modifying the user's recycling bin.
    shell.trashItem = async path => {
      assert.equal(path, resolve(folder, '资料', '改名.html'));
      renameSync(path, recycled);
    };
    await click('#file-trash');
    await check('trash confirmation', "q('#file-action[open][data-action=trash]')");
    await click('#file-commit');
    await check('trash refresh', "!q('#file-action') && !q('[data-file=\"资料/改名.html\"]')");
    assert.equal(readFileSync(recycled, 'utf8'), '手动保存');
    renameSync(recycled, sample);
  } finally {
    shell.trashItem = trash;
  }
  await click('#panel-close');
  await check('return to launcher', "q('#tool-review')");
  assert.equal(await run("!!q('[data-recent-file=\"资料/示例.html\"], [data-recent-file=\"资料/改名.html\"]')"), false);
  await click('#tool-review');
  await check('added files', "q('[data-change=\"核对结果.txt\"][data-status=added]') && q('[data-change=\"资料/示例.html\"]')");
  await run("input('#review-filter', '项目')");
  await check('filter changed paths', "!q('[data-status=added][data-change]') && q('[data-change=\"项目记录.txt\"][data-status=modified]')");
  await click('[data-change="项目记录.txt"]');
  await check('approved edit in diff', "q('#review-diff [data-sign=\"-\"]')?.textContent.includes('三件') && q('#review-diff [data-sign=\"+\"]')?.textContent.includes('四件')");
  await capture('desktop-review.png');
  await click('#review-split');
  await check('side by side changes', "q('#review-diff[data-mode=split]')");
  await run("input('#review-filter', '')");
  await check('clear filter', "q('[data-change=\"资料/示例.html\"]')");
  unlinkSync(sample);
  await click('#review-refresh');
  await check('refresh disk changes', "!q('[data-change=\"资料/示例.html\"]') && q('[data-change=\"项目记录.txt\"]')");
  await click('#panel-close');
  await check('back to workspace tools', "q('#tool-files')");
}
