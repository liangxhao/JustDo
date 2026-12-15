import { ArrowTurnDownLeftIcon } from '@heroicons/react/24/outline';
import * as monaco from 'monaco-editor';
import { useLayoutEffect, useRef, useState } from 'react';

import { i18nService, useLanguage } from '@/services/i18n';
import './file-source-editor.css';

const editorWorker = () => import('monaco-editor/esm/vs/editor/editor.worker.js?worker&inline');
const cssWorker = () => import('monaco-editor/esm/vs/language/css/css.worker.js?worker&inline');
const htmlWorker = () => import('monaco-editor/esm/vs/language/html/html.worker.js?worker&inline');
const jsonWorker = () => import('monaco-editor/esm/vs/language/json/json.worker.js?worker&inline');
const typeScriptWorker = () => import('monaco-editor/esm/vs/language/typescript/ts.worker.js?worker&inline');

const workerLoaders = new Map<string, typeof editorWorker>([
  ['css', cssWorker], ['less', cssWorker], ['scss', cssWorker],
  ['html', htmlWorker], ['handlebars', htmlWorker], ['razor', htmlWorker],
  ['json', jsonWorker], ['javascript', typeScriptWorker], ['typescript', typeScriptWorker],
]);

// Load only the worker Monaco requests. Its bundled source runs as a local Blob
// URL under the file:// renderer's existing content security policy.
const environment = globalThis as typeof globalThis & { MonacoEnvironment?: monaco.Environment };
environment.MonacoEnvironment = {
  async getWorker(_moduleId, label) {
    const loadWorker = workerLoaders.get(label) ?? editorWorker;
    const { default: Worker } = await loadWorker();
    return new Worker();
  },
};

const darkTheme = 'file-source-dark';
const lightTheme = 'file-source-light';
monaco.editor.defineTheme(darkTheme, {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: 'E6EDF3' },
    { token: 'comment', foreground: '8B949E' },
    { token: 'keyword', foreground: 'FF7B72' },
    { token: 'string', foreground: 'A5D6FF' },
    { token: 'number', foreground: '79C0FF' },
    { token: 'type', foreground: 'D2A8FF' },
    { token: 'type.identifier', foreground: 'D2A8FF' },
    { token: 'class', foreground: 'D2A8FF' },
    { token: 'function', foreground: 'D2A8FF' },
    { token: 'variable', foreground: 'FFA657' },
    { token: 'constant', foreground: '79C0FF' },
    { token: 'delimiter', foreground: 'E6EDF3' },
    { token: 'operator', foreground: 'FF7B72' },
    { token: 'tag', foreground: '7EE787' },
    { token: 'attribute.name', foreground: '79C0FF' },
  ],
  colors: {
    'editor.background': '#0D1117',
    'editor.foreground': '#E6EDF3',
    'editorGutter.background': '#0D1117',
    'editorLineNumber.foreground': '#6E7681',
    'editorLineNumber.activeForeground': '#E6EDF3',
    'editor.selectionBackground': '#264F78',
    'editor.inactiveSelectionBackground': '#264F7866',
    'editor.lineHighlightBackground': '#161B22',
    'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': '#58A6FF',
    'editorIndentGuide.background1': '#21262D',
    'editorIndentGuide.activeBackground1': '#30363D',
    'editorBracketHighlight.foreground1': '#79C0FF',
    'editorBracketHighlight.foreground2': '#D2A8FF',
    'editorBracketHighlight.foreground3': '#FFA657',
    'scrollbarSlider.background': '#FFFFFF18',
    'scrollbarSlider.hoverBackground': '#FFFFFF2A',
    'scrollbarSlider.activeBackground': '#FFFFFF38',
  },
});
monaco.editor.defineTheme(lightTheme, {
  base: 'vs',
  inherit: true,
  rules: [
    { token: '', foreground: '1F2328' },
    { token: 'comment', foreground: '6E7781' },
    { token: 'keyword', foreground: 'CF222E' },
    { token: 'string', foreground: '0A3069' },
    { token: 'number', foreground: '0550AE' },
    { token: 'type', foreground: '8250DF' },
    { token: 'type.identifier', foreground: '8250DF' },
    { token: 'class', foreground: '8250DF' },
    { token: 'function', foreground: '8250DF' },
    { token: 'variable', foreground: '953800' },
    { token: 'constant', foreground: '0550AE' },
    { token: 'delimiter', foreground: '1F2328' },
    { token: 'operator', foreground: 'CF222E' },
    { token: 'tag', foreground: '116329' },
    { token: 'attribute.name', foreground: '0550AE' },
  ],
  colors: {
    'editor.background': '#FFFFFF',
    'editor.foreground': '#1F2328',
    'editorGutter.background': '#FFFFFF',
    'editorLineNumber.foreground': '#8C959F',
    'editorLineNumber.activeForeground': '#1F2328',
    'editor.selectionBackground': '#B6D7FF',
    'editor.inactiveSelectionBackground': '#DDF4FF',
    'editor.lineHighlightBackground': '#F6F8FA',
    'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': '#0969DA',
    'editorIndentGuide.background1': '#D8DEE4',
    'editorIndentGuide.activeBackground1': '#AFB8C1',
    'editorBracketHighlight.foreground1': '#0550AE',
    'editorBracketHighlight.foreground2': '#8250DF',
    'editorBracketHighlight.foreground3': '#953800',
    'scrollbarSlider.background': '#11182716',
    'scrollbarSlider.hoverBackground': '#11182728',
    'scrollbarSlider.activeBackground': '#11182738',
  },
});

const labels = {
  zh: {
    label: '源文件编辑器', wrap: '自动换行', goto: '转到行和列', lineColumn: '行:列', save: 'Ctrl+S 保存', text: '纯文本',
    position: (line: number, col: number) => '第 ' + line + ' 行，第 ' + col + ' 列',
  },
  en: {
    label: 'Source editor', wrap: 'Wrap lines', goto: 'Go to line and column', lineColumn: 'Line:column', save: 'Save with Ctrl+S', text: 'Plain text',
    position: (line: number, col: number) => 'Ln ' + line + ', Col ' + col,
  },
};

function languageFor(path: string) {
  const name = path.split('/').at(-1)?.toLowerCase() ?? '';
  const languages = monaco.languages.getLanguages();
  const detected = languages.find(item => item.filenames?.some(file => file.toLowerCase() === name)) ??
    languages.find(item => item.extensions?.some(extension => name.endsWith(extension.toLowerCase())));
  return detected?.id ?? 'plaintext';
}

export default function FileSourceEditor({ path, value, visible, readOnly, onChange, onSave, onFindReady }: {
  path: string; value: string; visible: boolean; readOnly: boolean;
  onChange(value: string): void; onSave(): void; onFindReady(find?: () => void): void;
}) {
  const t = labels[useLanguage()];
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<monaco.editor.IStandaloneCodeEditor>();
  const latest = useRef({ value, onChange, onSave });
  const [position, setPosition] = useState({ lineNumber: 1, column: 1 });
  const [wrap, setWrap] = useState(() => /^(?:plaintext|markdown)$/.test(languageFor(path)));
  const [target, setTarget] = useState<string>();
  const [invalidTarget, setInvalidTarget] = useState(false);
  const targetInput = useRef<HTMLInputElement>(null);
  const goto = target !== undefined;
  const name = path.split('/').at(-1) ?? '';
  const extension = /[^.]\.([^.]+)$/.exec(name)?.[1];
  useLayoutEffect(() => { if (goto) { targetInput.current?.focus(); targetInput.current?.select(); } }, [goto]);
  useLayoutEffect(() => { latest.current = { value, onChange, onSave }; });
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    const model = monaco.editor.createModel(latest.current.value, languageFor(path));
    const editor = monaco.editor.create(node, {
      model, automaticLayout: true, editContext: false,
      fontFamily: "'SFMono-Regular', 'Cascadia Code', 'Fira Code', Consolas, monospace",
      fontLigatures: true, fontSize: 14, lineHeight: 22, cursorBlinking: 'smooth',
      minimap: { enabled: false }, stickyScroll: { enabled: false },
      bracketPairColorization: { enabled: true }, guides: { bracketPairs: true, indentation: true },
      renderLineHighlight: 'all', smoothScrolling: true, scrollBeyondLastLine: false, padding: { top: 18, bottom: 24 },
      unicodeHighlight: { allowedLocales: { 'zh-hans': true, 'zh-hant': true }, invisibleCharacters: true },
      links: false, quickSuggestions: false, contextmenu: true,
    });
    instance.current = editor;
    const change = model.onDidChangeContent(() => {
      const text = model.getValue();
      if (text !== latest.current.value) latest.current.onChange(text);
    });
    const cursor = editor.onDidChangeCursorPosition(({ position }) => setPosition(position));
    const save = editor.addAction({
      id: 'workspace.save-file',
      label: i18nService.getLanguage() === 'zh' ? '保存' : 'Save',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => latest.current.onSave(),
    });
    const applyTheme = () => monaco.editor.setTheme(document.documentElement.classList.contains('dark') ? darkTheme : lightTheme);
    const jump = editor.addAction({
      id: 'workspace.goto-line',
      label: labels[i18nService.getLanguage()].goto,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyG],
      run: () => {
        setInvalidTarget(false);
        setTarget(String(editor.getPosition()?.lineNumber ?? 1));
      },
    });
    const style = new MutationObserver(applyTheme);
    style.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    applyTheme();
    onFindReady(() => {
      editor.focus();
      void editor.getAction('actions.find')?.run();
    });
    return () => {
      onFindReady();
      style.disconnect();
      jump.dispose();
      save.dispose();
      cursor.dispose();
      change.dispose();
      instance.current = undefined;
      editor.dispose();
      model.dispose();
    };
  }, [path, onFindReady]);
  useLayoutEffect(() => {
    if (visible) {
      instance.current?.layout();
      instance.current?.focus();
    }
  }, [visible]);
  useLayoutEffect(() => {
    const model = instance.current?.getModel();
    if (model && model.getValue() !== value) model.setValue(value);
  }, [value]);
  useLayoutEffect(() => {
    instance.current?.updateOptions({ readOnly, wordWrap: wrap ? 'on' : 'off', ariaLabel: t.label });
  }, [readOnly, t.label, wrap]);
  function openJump() {
    setInvalidTarget(false);
    setTarget(String(position.lineNumber));
  }

  function jumpToLine() {
    const editor = instance.current;
    const model = editor?.getModel();
    const match = /^([1-9]\d*)(?::([1-9]\d*))?$/.exec(target?.trim() ?? '');
    if (!editor || !model || !match) { setInvalidTarget(true); return; }
    const lineNumber = Number(match[1]);
    const column = Number(match[2] ?? 1);
    if (lineNumber > model.getLineCount() || column > model.getLineMaxColumn(lineNumber)) {
      setInvalidTarget(true);
      return;
    }
    const next = { lineNumber, column };
    setTarget(undefined);
    editor.setPosition(next);
    editor.revealPositionInCenter(next);
    editor.focus();
  }

  return <div className="file-editor-shell">
    <header className="file-editor-meta">
      <span>{extension ?? t.text}</span>
      <div className="file-editor-status">
        {goto ? <>
          <input id="file-editor-line-column" ref={targetInput} value={target} maxLength={20}
            aria-label={t.lineColumn} placeholder={t.lineColumn} aria-invalid={invalidTarget}
            spellCheck={false} onChange={event => { setTarget(event.target.value); setInvalidTarget(false); }}
            onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); jumpToLine(); }
              if (event.key === 'Escape') { event.preventDefault(); setTarget(undefined); instance.current?.focus(); }
            }} />
          <button type="button" onClick={jumpToLine}>{t.goto}</button>
        </> : <span>{t.save}</span>}
        <button id="file-editor-position" aria-label={t.goto + ' · ' + t.position(position.lineNumber, position.column)}
          title={t.goto} type="button" onClick={openJump}>{t.position(position.lineNumber, position.column)}</button>
        <button id="file-editor-wrap" type="button" aria-label={t.wrap} title={t.wrap} aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          <ArrowTurnDownLeftIcon />
        </button>
      </div>
    </header>
    <div id="file-editor" className="file-monaco" ref={host} />
  </div>;
}
