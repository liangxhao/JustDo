import type { SessionEvent } from '@deepseek-ai/dsh-session';

import { drawioUpdateTool } from './contracts.js';
import { drawioUpdateViewKey } from './index.js';

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function diagramId(result: unknown) {
  if (!object(result) || !object(result.structuredContent)) return;
  const id = result.structuredContent.diagramId;
  return typeof id === 'string' && id.length > 0 && id.length <= 128 ? id : undefined;
}

interface View { input: Record<string, unknown>; result: unknown }

/** Restore confirmed changes following this exact result in the same native branch. */
export function latestDrawioView(view: View, events: readonly SessionEvent[], seq: number,
  read: (seq: number, tool: string, key: string) => View): View {
  const origin = diagramId(view.result);
  if (!origin) return view;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.seq <= seq || event.type !== 'tool/result' || event.data.message.isError) continue;
    const { meta } = event.data;
    if (!object(meta) || meta.mcpView !== drawioUpdateViewKey || diagramId(meta.result) !== origin) continue;
    try {
      return { ...view, result: read(event.seq, drawioUpdateTool, drawioUpdateViewKey).result };
    } catch { /* A result lacking its exact native call cannot replace the last verified view. */ }
  }
  return view;
}
