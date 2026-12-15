import {
  ArrowDownTrayIcon, ArrowPathIcon, ArrowTopRightOnSquareIcon, ArrowUturnLeftIcon, EyeIcon,
  FolderOpenIcon, MagnifyingGlassIcon, PencilSquareIcon, Squares2X2Icon,
} from '@heroicons/react/24/outline';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import type { FilePreview } from '@shared/preview/files.js';
import { useLanguage } from '@/services/i18n';

const SourceEditor = lazy(() => import('./file-source-editor'));

const labels = {
  zh: {
    save: '保存 (Ctrl+S)', edit: '编辑源码', preview: '预览', saveAndPreview: '保存并预览', revert: '还原更改',
    find: '查找 (Ctrl+F)', unsaved: '未保存', discard: '放弃当前未保存的更改？',
    error: '操作未完成。文件可能已被修改或权限不足。', refreshError: '已保存更改，重新加载文件后可继续编辑。',
    reload: '从磁盘重新加载', loading: '正在加载源码编辑器…', invalidJson: '当前内容不是有效的 JSON。仍要保存吗？',
    open: '使用系统默认应用打开', reveal: '在文件夹中显示', choose: '选择打开方式', openError: '无法打开此文件。',
  },
  en: {
    save: 'Save (Ctrl+S)', edit: 'Edit source', preview: 'Preview', saveAndPreview: 'Save and preview', revert: 'Revert changes',
    find: 'Find (Ctrl+F)', unsaved: 'Unsaved', discard: 'Discard unsaved changes?',
    error: 'Could not apply changes. The file may have changed or access may be denied.', refreshError: 'Changes saved. Reload the file to continue editing.',
    reload: 'Reload from disk', loading: 'Loading the source editor…', invalidJson: 'The current content is invalid JSON. Save it anyway?',
    open: 'Open with the default app', reveal: 'Show in folder', choose: 'Choose an app', openError: 'Could not open this file.',
  },
};

type SystemAction = 'default' | 'reveal' | 'choose';

function sourceText(file: FilePreview) {
  return file.type === 'text' || file.type === 'html' ? file.text : undefined;
}

function normalize(text?: string) {
  return text?.replace(/\r\n/g, '\n') ?? '';
}

export function FileActions({ workspace, path, file, active, visible, readOnly = false, toolbarTarget, onReload, onNavigationCheck,
  onDirtyChange, children }: {
  workspace: string; path: string; file: FilePreview; active: boolean; visible: boolean; readOnly?: boolean;
  toolbarTarget?: HTMLElement | null; onReload?(): void;
  onNavigationCheck?(check?: () => boolean): void; onDirtyChange?(dirty: boolean): void;
  children(file: FilePreview): ReactNode;
}) {
  const t = labels[useLanguage()];
  const [current, setCurrent] = useState(file);
  const [draft, change] = useState<string>();
  const [editMode, setEditMode] = useState(false);
  const [busy, lock] = useState(false);
  const [failed, fail] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [systemBusy, setSystemBusy] = useState<SystemAction>();
  const [systemFailed, setSystemFailed] = useState(false);
  const [find, setFind] = useState<() => void>();
  const flight = useRef(false);
  const registerFind = useCallback((command?: () => void) => setFind(() => command), []);
  const text = sourceText(current);
  const locked = busy || readOnly;
  const normalized = normalize(text);
  const value = draft ?? normalized;
  const dirty = value !== normalized;
  const markdown = current.type === 'text' && current.format === 'markdown';
  const rendered = markdown || current.type === 'html';
  const editing = active && typeof text === 'string' && (!rendered || editMode);
  const fallback = ['binary', 'large', 'invalid-text', 'drawio'].includes(current.type);

  useEffect(() => {
    if (!active) {
      change(undefined);
      setEditMode(false);
      if (!needsReload) fail(false);
    }
  }, [active, needsReload]);

  useLayoutEffect(() => {
    if (!active || !onNavigationCheck) return;
    onNavigationCheck(() => !readOnly && !flight.current && (!dirty || window.confirm(t.discard)));
    return () => onNavigationCheck(undefined);
  }, [active, dirty, onNavigationCheck, readOnly, t.discard]);

  useLayoutEffect(() => {
    if (!active || !onDirtyChange) return;
    onDirtyChange(dirty || locked);
    return () => onDirtyChange(false);
  }, [active, dirty, locked, onDirtyChange]);

  async function refreshSaved() {
    const fresh = await window.harness.files.preview(workspace, path).catch(() => null);
    if (!fresh || typeof sourceText(fresh) !== 'string') return false;
    setCurrent(fresh);
    change(undefined);
    setNeedsReload(false);
    return true;
  }

  async function reload() {
    if (readOnly || flight.current || (dirty && !window.confirm(t.discard))) return;
    flight.current = true;
    lock(true);
    try { fail(!await refreshSaved()); }
    finally {
      flight.current = false;
      lock(false);
    }
  }

  async function save() {
    if (readOnly || flight.current || needsReload || !dirty) return false;
    if (/\.json$/i.test(path)) {
      try { JSON.parse(value); } catch { if (!window.confirm(t.invalidJson)) return false; }
    }
    const written = text?.includes('\r\n') && !/(?<!\r)\n/.test(text) ? value.replace(/\n/g, '\r\n') : value;
    flight.current = true;
    lock(true);
    try {
      const ok = await window.harness.files.change(workspace, { type: 'save', path, version: current.version, text: written })
        .catch(() => false);
      if (!ok) { fail(true); return false; }
      const refreshed = await refreshSaved();
      fail(!refreshed);
      if (!refreshed && (current.type === 'text' || current.type === 'html')) {
        setCurrent({ ...current, text: written });
        change(undefined);
        setNeedsReload(true);
      }
      return refreshed;
    } finally {
      flight.current = false;
      lock(false);
    }
  }

  function preview() {
    if (current.type === 'html' && dirty) {
      void save().then(saved => { if (saved) setEditMode(false); });
    } else {
      setEditMode(false);
    }
  }

  async function system(kind: SystemAction) {
    if (systemBusy) return;
    setSystemBusy(kind);
    const ok = await window.harness.files.open(workspace, path, kind).catch(() => false);
    setSystemFailed(!ok);
    setSystemBusy(undefined);
  }

  const previewLabel = current.type === 'html' && dirty ? t.saveAndPreview : t.preview;
  const toolbar = <div className="file-preview-actions">
    {dirty && <span className="file-preview-unsaved" role="status">{t.unsaved}</span>}
    {rendered && typeof text === 'string' && <div className="file-preview-mode" role="group" aria-label={t.preview}>
      <button id="file-preview-mode" type="button" aria-label={previewLabel} title={previewLabel} aria-pressed={!editing}
        onClick={preview} disabled={locked || (current.type === 'html' && needsReload)}><EyeIcon /></button>
      <button id="file-edit" type="button" aria-label={t.edit} title={t.edit} aria-pressed={editing}
        onClick={() => setEditMode(true)} disabled={locked}><PencilSquareIcon /></button>
    </div>}
    {editing && <button id="file-editor-find" className="file-preview-icon-button" type="button" aria-label={t.find} title={t.find}
      disabled={!find} onClick={find}><MagnifyingGlassIcon /></button>}
    {dirty && <>
      <button id="file-cancel" className="file-preview-icon-button" type="button" aria-label={t.revert} title={t.revert}
        disabled={locked} onClick={() => { change(undefined); fail(false); }}><ArrowUturnLeftIcon /></button>
      <button id="file-commit" className="file-preview-icon-button file-preview-save" type="button" aria-label={t.save} title={t.save}
        disabled={locked || needsReload} onClick={() => void save()}>{busy ? <ArrowPathIcon className="file-preview-spin" /> : <ArrowDownTrayIcon />}</button>
    </>}
    {current.type === 'image' && onReload && <button type="button" className="file-preview-icon-button" aria-label={t.reload} title={t.reload}
      onClick={onReload} disabled={locked}><ArrowPathIcon /></button>}
    {fallback && <button id="file-open-default" className="file-preview-icon-button" type="button" aria-label={t.open} title={t.open}
      disabled={!!systemBusy} onClick={() => void system('default')}><ArrowTopRightOnSquareIcon /></button>}
    <button id="file-reveal" className="file-preview-icon-button" type="button" aria-label={t.reveal} title={t.reveal}
      disabled={!!systemBusy} onClick={() => void system('reveal')}>
      {systemBusy === 'reveal' ? <ArrowPathIcon className="file-preview-spin" /> : <FolderOpenIcon />}
    </button>
    {fallback && <button id="choose-application" className="file-preview-icon-button" type="button" aria-label={t.choose} title={t.choose}
      disabled={!!systemBusy} onClick={() => void system('choose')}><Squares2X2Icon /></button>}
  </div>;

  return <>
    {active && visible && (toolbarTarget ? createPortal(toolbar, toolbarTarget) : toolbar)}
    {active && (failed || systemFailed) && <div className="file-preview-notice">
      <span role="alert">{failed ? (needsReload ? t.refreshError : t.error) : t.openError}</span>
      {failed && <button id="file-editor-reload" type="button" disabled={locked} onClick={() => void reload()}>{t.reload}</button>}
    </div>}
    {editing ? <div id="file-action" data-action="save" className="file-editor-stage">
      <Suspense fallback={<p className="file-editor-loading" role="status">{t.loading}</p>}>
        <SourceEditor path={path} value={value} visible={visible} readOnly={locked || needsReload}
          onChange={next => { if (!locked && !needsReload) change(next); }}
          onSave={() => void save()} onFindReady={registerFind} />
      </Suspense>
    </div> : children(markdown && dirty ? { ...current, text: value } : current)}
  </>;
}
