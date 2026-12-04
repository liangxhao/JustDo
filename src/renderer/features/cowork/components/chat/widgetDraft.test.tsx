// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { Provider } from 'react-redux';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setDraftPrompt } from '@/features/cowork/coworkSlice';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';

import CoworkPromptInput, { type CoworkPromptInputRef } from '../composer/CoworkPromptInput';
import { captureComposerDraftLifetime } from '../composer/submission/composerSubmissionTiming';

// Exercise the host's admission callback with the mounted composer and its Redux draft.
function widgetDraftCallback() {
  const file = '../CoworkView.tsx';
  const source = ts.createSourceFile(
    file,
    readFileSync(new URL(file, import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let expression: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxAttribute(node) &&
      node.name.getText() === 'onWidgetDraft' &&
      node.initializer &&
      ts.isJsxExpression(node.initializer)
    ) {
      expression = node.initializer.expression;
      return;
    }
    if (!expression) ts.forEachChild(node, visit);
  };
  visit(source);
  if (!expression) throw new Error('Missing widget draft callback');
  return ts.transpileModule(`(${expression.getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const widgetDraftExpression = widgetDraftCallback();
const sessionId = 'temp-widget-draft';
const otherSessionId = 'temp-widget-draft-other';
const initialDraft = 'Existing draft';

beforeEach(() => {
  vi.stubGlobal('electron', {
    extensions: {
      list: vi.fn().mockResolvedValue({ success: true, extensions: [] }),
      onChanged: () => () => {},
    },
    localAsr: { getStatus: vi.fn().mockResolvedValue({ available: false }) },
    localSpeechModels: { onChanged: () => () => {} },
  });
  store.dispatch(setDraftPrompt({ sessionId, draft: initialDraft }));
});

afterEach(() => {
  cleanup();
  store.dispatch(setDraftPrompt({ sessionId, draft: '' }));
  store.dispatch(setDraftPrompt({ sessionId: otherSessionId, draft: '' }));
  vi.unstubAllGlobals();
});

function fixture(
  options: { mountComposer?: boolean; readOnly?: boolean; mutating?: boolean } = {},
) {
  const promptInputRef = createRef<CoworkPromptInputRef>();
  const currentSessionIdRef = { current: sessionId };
  const onSubmit = vi.fn();
  const page = (draftId: string) => (
    <Provider store={store}>
      <CoworkPromptInput ref={promptInputRef} sessionId={draftId} onSubmit={onSubmit} />
    </Provider>
  );
  const view = options.mountComposer === false ? undefined : render(page(sessionId));
  const callback = runInNewContext(widgetDraftExpression, {
    sessionTranscriptMutation: options.mutating ? { pending: true } : null,
    currentSession: { external: options.readOnly ? { readOnly: true } : undefined },
    store: {
      getState: () => ({
        cowork: { ...store.getState().cowork, currentSession: { id: sessionId } },
      }),
    },
    currentSessionIdRef,
    currentGatewaySessionKeyRef: { current: 'native-key-1' },
    promptInputRef,
    dispatch: store.dispatch,
    setDraftPrompt,
  }) as ((sessionKey: string, text: string) => boolean) | undefined;
  return { callback, currentSessionIdRef, page, view };
}

describe('native widget draft integration', () => {
  it('appends to the restored session draft after navigating through another conversation', () => {
    const state = fixture();
    state.view!.rerender(state.page(otherSessionId));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Another draft' } });
    state.view!.rerender(state.page(sessionId));

    act(() => { state.callback!('native-key-1', 'Current-session widget suggestion'); });

    expect(screen.getByRole('textbox')).toHaveProperty(
      'value',
      `${initialDraft}\n\nCurrent-session widget suggestion`,
    );
  });

  it('appends to an empty draft after the focus-and-clear event', () => {
    const state = fixture();
    const isDraftCurrent = captureComposerDraftLifetime(sessionId);
    act(() => {
      window.dispatchEvent(new CustomEvent('cowork:focus-input', { detail: { clear: true } }));
      state.callback!('native-key-1', 'Widget suggestion');
    });

    expect(screen.getByRole('textbox')).toHaveProperty('value', 'Widget suggestion');
    expect(isDraftCurrent()).toBe(false);
  });

  it.each(['cut', 'paste'] as const)(
    'preserves the latest context-menu %s before appending a widget suggestion',
    async action => {
      const state = fixture();
      vi.stubGlobal('navigator', Object.assign(Object.create(navigator), {
        clipboard: {
          readText: vi.fn().mockResolvedValue('Pasted text'),
          writeText: vi.fn().mockResolvedValue(undefined),
        },
      }));
      const input = screen.getByRole('textbox') as HTMLTextAreaElement;
      input.setSelectionRange(0, input.value.length);
      fireEvent.contextMenu(input, { clientX: 20, clientY: 20 });
      const label = i18nService.t(action === 'cut' ? 'contextMenuCut' : 'contextMenuPaste');
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      const edited = action === 'cut' ? '' : 'Pasted text';
      await waitFor(() => expect(input.value).toBe(edited));

      act(() => { state.callback!('native-key-1', 'Widget suggestion'); });

      expect(input.value).toBe(edited ? `${edited}\n\nWidget suggestion` : 'Widget suggestion');
    },
  );

  it('preserves fresh typing and consecutive suggestions before React renders again', () => {
    const state = fixture();
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Fresh typing' } });

    act(() => {
      state.callback!('native-key-1', 'First widget suggestion');
      state.callback!('native-key-1', 'Second widget suggestion');
    });

    expect(input).toHaveProperty(
      'value',
      'Fresh typing\n\nFirst widget suggestion\n\nSecond widget suggestion',
    );
  });

  it('restores an accepted suggestion added before the composer mounts', () => {
    const state = fixture({ mountComposer: false });

    state.callback!('native-key-1', 'Widget suggestion');
    render(state.page(sessionId));

    expect(screen.getByRole('textbox')).toHaveProperty('value', `${initialDraft}\n\nWidget suggestion`);
  });

  it('keeps stale sessions, commands and oversized or empty suggestions out of the composer', () => {
    const state = fixture();

    act(() => {
      state.callback!('another-native-key', 'Wrong session');
      for (const text of ['', '   ', ' /execute', '!execute', 'x'.repeat(4001)])
        state.callback!('native-key-1', text);
      state.currentSessionIdRef.current = otherSessionId;
      state.callback!('native-key-1', 'Old mounted session');
    });

    expect(screen.getByRole('textbox')).toHaveProperty('value', initialDraft);
  });

  it('does not expose a draft callback for read-only chats or transcript mutations', () => {
    expect(fixture({ readOnly: true, mountComposer: false }).callback).toBeUndefined();
    expect(fixture({ mutating: true, mountComposer: false }).callback).toBeUndefined();
  });
});
