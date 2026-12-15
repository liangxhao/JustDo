import assert from 'node:assert/strict';
import { existsSync, rmdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  directory: string;
}

export async function verifyFileTreeControls({ run, click, check, directory }: Controls) {
  const original = '树操作 验证';
  const renamed = '树操作 已改名';
  const row = (name: string) => '[data-directory="' + name + '"]';
  const entry = (name: string) => 'q(' + JSON.stringify(row(name)) + ')';
  const inWorkspace = (name: string) => resolve(directory, 'workspace', name);
  const key = (selector: string, value: string) =>
    run('q(' + JSON.stringify(selector) + ').dispatchEvent(new KeyboardEvent("keydown", { key:' +
      JSON.stringify(value) + ', bubbles: true, cancelable: true }))');

  await check('file tree can accept context-menu operations', "q('#workspace-file-tree')?.checkVisibility()");
  await run("q('#workspace-file-tree').dispatchEvent(new MouseEvent('contextmenu', " +
    "{ bubbles: true, cancelable: true, clientX: 500, clientY: 300 }))");
  await check('file tree context menu offers a new folder', "q('.file-tree-menu:popover-open [data-tree-action=new-folder]:enabled')");
  await click('[data-tree-action=new-folder]');
  await check('new folder opens a name form', "q('#file-tree-mutation[open] input:enabled')");
  await run("input('#file-tree-mutation input', " + JSON.stringify(original) + ')');
  await click('#file-tree-confirm');
  await check('created folder appears and receives focus', "!q('#file-tree-mutation[open]') && document.activeElement === " + entry(original));
  assert.ok(statSync(inWorkspace(original)).isDirectory());

  let existing = original;
  if (process.platform === 'win32') {
    await key(row(original), 'F2');
    await check('F2 opens the rename dialog for the folder', "q('#file-tree-mutation[open] input')?.value === " + JSON.stringify(original));
    await run("input('#file-tree-mutation input', " + JSON.stringify(renamed) + ')');
    await click('#file-tree-confirm');
    await check('renamed folder has focus and replaces the old entry', '!' + entry(original) + ' && document.activeElement === ' + entry(renamed));
    assert.equal(existsSync(inWorkspace(original)), false);
    assert.ok(statSync(inWorkspace(renamed)).isDirectory());
    existing = renamed;

    await key(row(renamed), 'Delete');
    await check('Delete asks before use of the system recycle bin', "q('#file-tree-mutation[open] #file-tree-confirm:enabled') && !q('#file-tree-mutation input')");
    await click('#file-tree-mutation button[type=button]');
    await check('cancel leaves the renamed folder intact', "!q('#file-tree-mutation[open]') && " + entry(renamed));
    assert.ok(statSync(inWorkspace(renamed)).isDirectory());
  }

  await run("input('#file-tree-filter', " + JSON.stringify(existing) + ')');
  await check('file filter shows matching rows', entry(existing) + " && document.querySelectorAll('#workspace-file-tree [role=treeitem]').length === 1");
  await run("input('#file-tree-filter', '')");
  rmdirSync(inWorkspace(existing));
  await click('#files-refresh');
  await check('tree refresh drops the removed fixture folder', '!' + entry(existing));
}
