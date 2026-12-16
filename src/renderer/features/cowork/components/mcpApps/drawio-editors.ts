import { useCallback, useMemo, useRef, useState } from 'react';

import { canRetainMcpEditor, type McpUiEditorState, type McpUiTarget } from '@shared/plugins/mcp-ui.js';
import type { MessageAppTab } from './message-app-scope';

export { drawioAppId } from '../../../../../../plugins/extensions/drawio/contracts.js';

interface Editor extends McpUiEditorState {
  id: string;
  target: McpUiTarget;
  attached: boolean;
  onDiscard?: () => void;
}

type FocusedEditor = { target: McpUiTarget; tab?: MessageAppTab };
type EditorScope = readonly McpUiTarget[] | { sessionIds: readonly string[] };

function editorKey({ sessionId, appId, tool, seq, resultId, file }: McpUiTarget) {
  return JSON.stringify([sessionId, appId, tool, seq, resultId, file?.workspace, file?.path]);
}

export function useDrawioEditors(discard: string, sessionId?: string) {
  const editors = useRef(new Map<string, Editor>());
  const selected = useRef(new Map<string, FocusedEditor>());
  const [openSessions, setOpenSessions] = useState<ReadonlySet<string>>(() => new Set());
  const refresh = useCallback(() => {
    const open = new Set([...editors.current.values()]
      .filter(state => state.attached && (state.target.seq === undefined || state.dirty || state.busy))
      .map(state => state.target.sessionId));
    setOpenSessions(current => current.size === open.size && [...current].every(id => open.has(id)) ? current : open);
  }, []);

  const update = useCallback((target: McpUiTarget, id: string, state?: McpUiEditorState, onDiscard?: () => void) => {
    const key = editorKey(target);
    const previous = editors.current.get(key);
    editors.current.set(key, {
      ...previous, ...state,
      id, target, attached: true, ready: state?.ready ?? previous?.ready ?? false,
      dirty: state?.dirty ?? previous?.dirty ?? false, busy: state?.busy ?? previous?.busy ?? false,
      onDiscard: onDiscard ?? (previous?.id === id ? previous.onDiscard : undefined),
    });
    refresh();
  }, [refresh]);

  const forget = useCallback((target: McpUiTarget, id: string) => {
    const key = editorKey(target);
    if (editors.current.get(key)?.id !== id) return;
    editors.current.delete(key);
    refresh();
  }, [refresh]);

  const detach = useCallback((target: McpUiTarget, id: string) => {
    const current = editors.current.get(editorKey(target));
    if (current?.id !== id) return;
    if (!canRetainMcpEditor(current)) {
      forget(target, id);
      return;
    }
    current.attached = false;
    current.onDiscard = undefined;
    refresh();
  }, [forget, refresh]);

  const matching = useCallback((scope?: EditorScope): Editor[] => {
    if (!scope) return [...editors.current.values()];
    if ('sessionIds' in scope) {
      const ids = new Set(scope.sessionIds);
      return [...editors.current.values()].filter(editor => ids.has(editor.target.sessionId));
    }
    return scope.flatMap(target => {
      const state = editors.current.get(editorKey(target));
      return state ? [state] : [];
    });
  }, []);

  const allowClose = useCallback((scope?: EditorScope) => {
    const states = matching(scope);
    return !states.some(state => state.busy && state.attached) &&
      (!states.some(state => state.dirty) || window.confirm(discard));
  }, [discard, matching]);

  const close = useCallback((scope?: EditorScope) => {
    for (const state of matching(scope)) {
      const key = editorKey(state.target);
      editors.current.delete(key);
      const last = selected.current.get(state.target.sessionId);
      if (last && editorKey(last.target) === key) selected.current.delete(state.target.sessionId);
      state.onDiscard?.();
      void window.harness.mcpUi.close(state.id).catch(() => undefined);
    }
    refresh();
  }, [matching, refresh]);

  const focus = useCallback((target: McpUiTarget, tab?: MessageAppTab) => {
    selected.current.set(target.sessionId, { target, tab });
  }, []);
  const isRetained = useCallback((target: McpUiTarget) => canRetainMcpEditor(editors.current.get(editorKey(target))), []);

  const restore = useCallback((owner: string, workspace?: string) => {
    const retained = [...editors.current.values()]
      .filter(editor => canRetainMcpEditor(editor) && editor.target.sessionId === owner &&
        (!editor.target.file || editor.target.file.workspace === workspace))
      .map(({ target }) => target);
    const previous = selected.current.get(owner);
    const active = previous && retained.some(target => editorKey(target) === editorKey(previous.target)) ? previous : undefined;
    return { retained, active };
  }, []);

  const open = !!sessionId && openSessions.has(sessionId);
  return useMemo(() => ({ open, update, forget, detach, allowClose, close, focus, restore, isRetained }),
    [open, update, forget, detach, allowClose, close, focus, restore, isRetained]);
}
