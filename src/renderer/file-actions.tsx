import { useEffect, useRef, useState } from 'react';

import type { FileEdit, FilePreview } from '../files.js';
import { useLanguage } from './i18n';

const labels = {
  zh: {
    save: '保存', edit: '编辑', rename: '重命名', trash: '移入回收站', cancel: '取消',
    discard: '放弃当前未保存的更改？', confirm: '确认将此文件移入系统回收站？',
    error: '操作未完成。文件可能已被修改、同名文件已存在或权限不足。请保留编辑内容，刷新后再试。',
  },
  en: {
    save: 'Save', edit: 'Edit', rename: 'Rename', trash: 'Move to trash', cancel: 'Cancel',
    discard: 'Discard unsaved changes?', confirm: 'Move this file to the system trash?',
    error: 'Could not apply changes. The file may have changed, the new name may exist, or access may be denied. Copy any edits before refreshing.',
  },
};

type Action = FileEdit['type'];

export function FileActions({ workspace, path, file, done }: {
  workspace: string; path: string; file: FilePreview; done(next: string): void;
}) {
  const t = labels[useLanguage()];
  const [action, select] = useState<Action>();
  const [value, change] = useState('');
  const [busy, lock] = useState(false);
  const [failed, fail] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const name = path.split('/').at(-1)!;
  const text = file.type === 'text' ? file.text : '';
  const start = (kind: Action) => kind === 'save' ? text.replace(/\r\n/g, '\n') : name;
  const dirty = action && value !== start(action);
  useEffect(() => {
    if (!dirty && !busy) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, busy]);
  useEffect(() => {
    if (!action) return;
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, [action]);
  function open(kind: Action) {
    fail(false);
    change(start(kind));
    select(kind);
  }
  function cancel() {
    if (!busy && (!dirty || window.confirm(t.discard))) select(undefined);
  }
  async function submit() {
    if (!action || busy) return;
    const base = { path, version: file.version };
    const next: FileEdit = action === 'save' ? {
      ...base, type: action, text: text.includes('\r\n') && !/(?<!\r)\n/.test(text) ? value.replace(/\n/g, '\r\n') : value,
    } : action === 'rename' ? { ...base, type: action, name: value } : { ...base, type: action };
    lock(true);
    const ok = await window.harness.files.change(workspace, next).catch(() => false);
    lock(false);
    if (!ok) { fail(true); return; }
    select(undefined);
    done(action === 'save' ? path : action === 'trash' ? '' : path.slice(0, -name.length) + value);
  }
  return <>
    <div className="file-toolbar file-actions">
      {file.type === 'text' && <button id="file-edit" onClick={() => open('save')}>{t.edit}</button>}
      <button id="file-rename" onClick={() => open('rename')}>{t.rename}</button>
      <button id="file-trash" onClick={() => open('trash')}>{t.trash}</button>
    </div>
    {action && <dialog ref={dialog} id="file-action" aria-label={t[action]} data-action={action}
      onCancel={event => { event.preventDefault(); cancel(); }}>
      <form onSubmit={event => { event.preventDefault(); void submit(); }}>
        <strong dir="ltr">{path}</strong>
        {action === 'save' ? <textarea id="file-editor" aria-label={t.edit} value={value} disabled={busy}
          spellCheck={false} onChange={event => change(event.target.value)} onKeyDown={event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
              event.preventDefault();
              if (dirty) void submit();
            }
          }} /> : action === 'rename' ? <input id="file-name" aria-label={t.rename} disabled={busy} maxLength={255}
            value={value} onChange={event => change(event.target.value)} /> : <p>{t.confirm}</p>}
        {failed && <p role="alert">{t.error}</p>}
        <footer>
          <button id="file-cancel" type="button" disabled={busy} onClick={cancel}>{t.cancel}</button>
          <button id="file-commit" className="primary-action" disabled={busy || (action !== 'trash' && !dirty) ||
            (action === 'rename' && !value.trim())}>{t[action]}</button>
        </footer>
      </form>
    </dialog>}
  </>;
}
