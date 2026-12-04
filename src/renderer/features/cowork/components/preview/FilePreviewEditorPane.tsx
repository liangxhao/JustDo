import Editor, { type EditorProps } from '@monaco-editor/react';
import monacoEditorStyles from 'monaco-editor/min/vs/editor/editor.main.css?inline';
import { useCallback, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

import { useOwnerWindow } from '@/shared/dom/ownerDocument';

const editorStylesheets = new WeakMap<Document, CSSStyleSheet>();

export default function FilePreviewEditorPane({ loading, options, ...props }: EditorProps) {
  const ownerWindow = useOwnerWindow();
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  const workspaceOptions = useMemo(() => ({ ...options, editContext: false }), [options]);
  const attachRoot = useCallback((host: HTMLDivElement | null) => {
    if (!host) return;
    let stylesheet = editorStylesheets.get(host.ownerDocument);
    if (!stylesheet) {
      stylesheet = new ownerWindow.CSSStyleSheet();
      stylesheet.replaceSync(monacoEditorStyles);
      editorStylesheets.set(host.ownerDocument, stylesheet);
    }
    const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    shadowRoot.adoptedStyleSheets = [stylesheet];
    setRoot(shadowRoot);
  }, [ownerWindow]);

  if (ownerWindow === window) {
    return (
      <div className="file-preview-editor-pane">
        <Editor {...props} loading={loading} options={options} />
      </div>
    );
  }

  // Monaco's standalone focus tracker checks its source document or the editor's shadow root.
  // The textarea also reads screen-reader selection from the editor's own document.
  return (
    <div className="file-preview-editor-pane" ref={attachRoot}>
      <div slot="editor-loading">{loading}</div>
      {root &&
        createPortal(
          <Editor
            {...props}
            loading={<slot name="editor-loading" />}
            options={workspaceOptions}
          />,
          root,
        )}
    </div>
  );
}
