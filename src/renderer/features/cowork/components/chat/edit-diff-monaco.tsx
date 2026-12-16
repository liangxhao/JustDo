import type { StructuredPatchHunk } from 'diff';
import type { editor } from 'monaco-editor';
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { isFileEditorMonacoThemeInUse, observeFileEditorMonacoTheme } from '@/shared/editor/file-editor-monaco-theme';
import {
  VS_CODE_MONOKAI_FONT_FAMILY, VS_CODE_MONOKAI_FONT_SIZE, VS_CODE_MONOKAI_LINE_HEIGHT,
  VS_CODE_MONOKAI_THEME, VS_CODE_MONOKAI_THEME_ID,
} from '@/shared/editor/vscode-code-theme';

type MonacoApi = typeof import('monaco-editor');

type DiffRequest = {
  token: symbol;
  original: string;
  modified: string;
  path: string;
  split: boolean;
  patch: boolean;
  beforeLabel: string;
  afterLabel: string;
};

type NativeDiff = {
  reveal(hit: DiffMatch): boolean;
  clear(): void;
};

type DiffMatch = { original: boolean; line: number; column: number; length: number };

const nativeDiffs = new WeakMap<HTMLElement, NativeDiff>();
const diffSearchTargets = new WeakMap<HTMLElement, (hit?: DiffMatch) => void>();
const noThemeSubscription = () => () => {};
let themeDefined = false;

export function revealMonacoDiff(range: Range) {
  const row = range.startContainer.parentElement?.closest<HTMLElement>('.edit-diff .file-line');
  const host = row?.closest<HTMLElement>('.edit-diff__hunk');
  if (!row || !host) return;
  const original = row.dataset.sign === '-';
  const line = Number(original ? row.dataset.diffOriginalLine : row.dataset.diffModifiedLine);
  const hit = { original, line, column: range.startOffset + 1, length: range.toString().length };
  const native = nativeDiffs.get(host);
  const setTarget = diffSearchTargets.get(host);
  if (native) {
    const selected = native.reveal(hit);
    setTarget?.(selected ? hit : undefined);
    return { host, selected };
  }
  // The visible hunk can still be loading, or a collapsed group may have just
  // opened for search. Only the selected match can request a native editor.
  if (!setTarget) return;
  if (original && host.closest('.edit-diff')?.getAttribute('data-mode') !== 'split') setTarget();
  else setTarget(hit);
  return { host, selected: false };
}

export function clearMonacoDiffSearch(host: HTMLElement | undefined) {
  if (!host) return;
  nativeDiffs.get(host)?.clear();
  diffSearchTargets.get(host)?.();
}

function diffSources(hunk: StructuredPatchHunk, patch: boolean) {
  const original: string[] = [];
  const modified: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  let contextAfterChange = false;
  for (const line of hunk.lines) {
    const sign = line[0];
    if (sign === '\\') continue;
    const text = line.slice(1);
    if (sign !== '+') original.push(text);
    if (sign !== '-') modified.push(text);
    if (patch && contextAfterChange && sign !== ' ') return;
    if (sign === '+') added.push(text);
    else if (sign === '-') removed.push(text);
    else if (added.length || removed.length) contextAfterChange = true;
  }
  if (!added.length || !removed.length) return;
  const before = original.join('\n');
  const after = modified.join('\n');
  if (before === after) return;
  if (patch) {
    // Monaco can realign identical rows. Keep the patch's own marks when that
    // could turn an authored change into context or merge separate changes.
    if (!before || !after) return;
    const originalRows = new Set(original.map(line => line.trim()));
    const modifiedRows = new Set(modified.map(line => line.trim()));
    if (added.some(line => originalRows.has(line.trim())) || removed.some(line => modifiedRows.has(line.trim()))) return;
  } else if (before.replace(/^[ \t]+|[ \t]+$/gm, '') === after.replace(/^[ \t]+|[ \t]+$/gm, '')) return;
  return { original: before, modified: after, splitLines: Math.max(original.length, modified.length),
    unifiedLines: original.length + added.length };
}

function mountDiff(monaco: MonacoApi, node: HTMLElement, host: HTMLElement, data: DiffRequest, ready: () => void, language: string) {
  if (!themeDefined) {
    monaco.editor.defineTheme(VS_CODE_MONOKAI_THEME_ID, VS_CODE_MONOKAI_THEME);
    themeDefined = true;
  }

  let original: editor.ITextModel | undefined;
  let modified: editor.ITextModel | undefined;
  let diff: editor.IStandaloneDiffEditor | undefined;
  let viewModel: editor.IDiffEditorViewModel | undefined;
  let updates: { dispose(): void } | undefined;
  let active: NativeDiff | undefined;
  const fallback = node.previousElementSibling;
  const dispose = () => {
    if (active) {
      nativeDiffs.delete(host);
      active.clear();
      fallback?.removeAttribute('aria-hidden');
      node.setAttribute('aria-hidden', 'true');
    }
    updates?.dispose();
    diff?.dispose();
    viewModel?.dispose();
    original?.dispose();
    modified?.dispose();
  };

  try {
    original = monaco.editor.createModel(data.original, language);
    modified = monaco.editor.createModel(data.modified, language);
    const widget = diff = monaco.editor.createDiffEditor(node, {
      automaticLayout: true,
      autoDetectHighContrast: false,
      compactMode: false,
      contextmenu: false,
      diffAlgorithm: 'advanced',
      diffCodeLens: false,
      enableSplitViewResizing: true,
      fixedOverflowWidgets: true,
      folding: false,
      fontFamily: VS_CODE_MONOKAI_FONT_FAMILY,
      fontLigatures: false,
      fontSize: VS_CODE_MONOKAI_FONT_SIZE,
      fontWeight: 'normal',
      glyphMargin: false,
      ignoreTrimWhitespace: !data.patch,
      lineHeight: VS_CODE_MONOKAI_LINE_HEIGHT,
      lineNumbers: 'on',
      lineNumbersMinChars: 3,
      links: false,
      minimap: { enabled: false },
      modifiedAriaLabel: data.afterLabel,
      originalAriaLabel: data.beforeLabel,
      originalEditable: false,
      overviewRulerLanes: 0,
      padding: { top: 4, bottom: 4 },
      readOnly: true,
      renderGutterMenu: false,
      renderIndicators: true,
      renderLineHighlight: 'none',
      renderMarginRevertIcon: false,
      renderOverviewRuler: false,
      renderSideBySide: data.split,
      scrollBeyondLastLine: false,
      scrollbar: {
        alwaysConsumeMouseWheel: false,
        horizontalScrollbarSize: 8,
        verticalScrollbarSize: 8,
      },
      stickyScroll: { enabled: false },
      theme: VS_CODE_MONOKAI_THEME_ID,
      useInlineViewWhenSpaceIsLimited: false,
      useShadowDOM: true,
      wordWrap: 'off',
    });
    viewModel = widget.createViewModel({ original, modified });
    const restoreSelections = new Map<editor.ICodeEditor, ReturnType<editor.ICodeEditor['getSelection']>>();
    function showFallback(show: boolean) {
      host.toggleAttribute('data-monaco-search-fallback', show);
      node.toggleAttribute('inert', show);
      if (show) node.setAttribute('aria-hidden', 'true');
      else node.removeAttribute('aria-hidden');
      if (show) fallback?.removeAttribute('aria-hidden');
      else fallback?.setAttribute('aria-hidden', 'true');
    }
    updates = widget.onDidUpdateDiff(() => {
      if (active || !widget.getLineChanges()?.length) return;
      active = {
        reveal({ original: fromOriginal, line, column, length }) {
          // Unified deletions live in view zones and cannot be selected in
          // Monaco. Retain the same editor while showing the authored rows.
          if (!Number.isInteger(line) || line < 1 || (fromOriginal && !data.split)) {
            showFallback(true);
            return false;
          }
          const pane = fromOriginal ? widget.getOriginalEditor() : widget.getModifiedEditor();
          const range = { startLineNumber: line, endLineNumber: line, startColumn: column, endColumn: column + length };
          if (!restoreSelections.has(pane)) restoreSelections.set(pane, pane.getSelection());
          showFallback(false);
          pane.setSelection(range);
          pane.revealRangeInCenter(range);
          const viewport = host.closest('.file-code');
          const bounds = pane.getDomNode()?.getBoundingClientRect();
          if (viewport && bounds) {
            const clip = viewport.getBoundingClientRect();
            if (bounds.left < clip.left || bounds.width > clip.width) viewport.scrollLeft += bounds.left - clip.left;
            else if (bounds.right > clip.right) viewport.scrollLeft += bounds.right - clip.right;
          }
          return true;
        },
        clear() {
          for (const [pane, selection] of restoreSelections) if (selection) pane.setSelection(selection);
          restoreSelections.clear();
          showFallback(false);
        },
      };
      nativeDiffs.set(host, active);
      updates?.dispose();
      updates = undefined;
      ready();
    });
    widget.setModel(viewModel);
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}

export function EditDiffHunk({ hunk, split, patch, searching, path, beforeLabel, afterLabel, children }: {
  hunk: StructuredPatchHunk; split: boolean; patch: boolean; searching: boolean; path: string;
  beforeLabel: string; afterLabel: string; children: ReactNode;
}) {
  const sources = useMemo(() => diffSources(hunk, patch), [hunk, patch]);
  const fileEditorOwnsTheme = useSyncExternalStore(sources ? observeFileEditorMonacoTheme : noThemeSubscription,
    isFileEditorMonacoThemeInUse);
  const { original, modified } = sources ?? {};
  const request = useMemo<DiffRequest | undefined>(() =>
    fileEditorOwnsTheme || original === undefined || modified === undefined ? undefined :
      { token: Symbol(), original, modified, split, patch, path, beforeLabel, afterLabel },
  [fileEditorOwnsTheme, original, modified, split, patch, path, beforeLabel, afterLabel]);
  const hunkHost = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const searchActive = useRef(searching);
  const reconcile = useRef<() => void>();
  const searchTarget = useRef<{ token: symbol; hit: DiffMatch }>();
  const [selected, setSelected] = useState<symbol>();
  const [ready, setReady] = useState<symbol>();
  const showEditor = request !== undefined && ready === request.token;
  const shouldMount = request !== undefined && (!searching || showEditor || selected === request.token);

  useLayoutEffect(() => {
    const host = hunkHost.current;
    if (!request || !host) return;
    const token = request.token;
    const select = (hit?: DiffMatch) => {
      if (hit) {
        searchTarget.current = { token, hit };
        setSelected(token);
      } else if (searchTarget.current?.token === token) {
        searchTarget.current = undefined;
        setSelected(undefined);
        reconcile.current?.();
      }
    };
    diffSearchTargets.set(host, select);
    return () => {
      diffSearchTargets.delete(host);
      if (searchTarget.current?.token === token) searchTarget.current = undefined;
    };
  }, [request]);

  useLayoutEffect(() => {
    searchActive.current = searching;
    if (!searching) reconcile.current?.();
  }, [searching]);

  useLayoutEffect(() => {
    const node = target.current;
    const host = node?.parentElement;
    if (!shouldMount || !request || !node || !host) return;
    // Search can scroll the wide split fallback beyond the native editor's box.
    const viewport = node.closest('.file-code');
    if (viewport?.scrollLeft) viewport.scrollLeft = 0;
    let current = true;
    let near = false;
    let loading = false;
    let failed = false;
    let dispose: (() => void) | undefined;
    const isSearchTarget = () => searchTarget.current?.token === request.token;
    const searchCanMount = () => !searchActive.current || isSearchTarget();
    const sync = () => {
      if (!current) return;
      if (!near) {
        if (dispose && !(searchActive.current && isSearchTarget())) {
          dispose();
          dispose = undefined;
          setReady(value => value === request.token ? undefined : value);
        }
        return;
      }
      if (dispose || loading || failed || !searchCanMount()) return;
      loading = true;
      void import('@/shared/editor/monaco').then(({ monaco, fileEditorLanguage }) => {
        if (!current || !near || !searchCanMount() || !node.isConnected || isFileEditorMonacoThemeInUse()) return;
        dispose = mountDiff(monaco, node, host, request, () => {
          if (!current) return;
          setReady(request.token);
          const targetMatch = searchTarget.current;
          if (searchActive.current && targetMatch?.token === request.token) {
            nativeDiffs.get(host)?.reveal(targetMatch.hit);
          }
        }, fileEditorLanguage(request.path));
      }).catch(() => { failed = true; }).finally(() => { loading = false; });
    };
    reconcile.current = sync;
    const observer = new IntersectionObserver(entries => {
      near = entries.at(-1)?.isIntersecting === true;
      sync();
    }, { root: host.closest('.chat-scroll, .side-chat-history'), rootMargin: '180px 0px' });
    observer.observe(host);
    return () => {
      current = false;
      reconcile.current = undefined;
      observer.disconnect();
      dispose?.();
    };
  }, [request, shouldMount]);

  const lines = split ? sources?.splitLines : sources?.unifiedLines;
  const height = Math.min(Math.max((lines ?? 0) * VS_CODE_MONOKAI_LINE_HEIGHT + 16, 76), 360);
  return <div className="edit-diff__hunk" ref={hunkHost} data-monaco-ready={showEditor || undefined}
    style={shouldMount ? { height } : undefined}>
    <div className="edit-diff__fallback" aria-hidden={showEditor || undefined}>{children}</div>
    {shouldMount && <div ref={target} className="edit-diff__monaco" aria-hidden={!showEditor || undefined} />}
  </div>;
}
