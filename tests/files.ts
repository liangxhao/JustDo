import assert from 'node:assert/strict';
import { linkSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
  for (const path of ['../outside.txt', '链接.txt', '.env']) {
    assert.equal(await run("window.harness.files.preview((await window.harness.modelInfo()).workspace, '" + path + "')"), null);
  }
  assert.equal(await run("window.harness.files.list('other', '')"), null);
  writeFileSync(sample, '外部修改');
  await click('#files-refresh');
  await check('refresh open preview', "q('#file-text')?.textContent === '外部修改'");
  await capture('desktop-files.png');
  await click('#panel-close');
  await check('return to launcher', "q('#tool-review')");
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
