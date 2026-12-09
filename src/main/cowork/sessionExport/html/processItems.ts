import { matchesSurfaceResult, type SurfaceCall, type SurfaceResult } from './surfaces';

export type SessionExportToolResultView = {
  body: string;
  status?: 'failed' | 'cancelled' | 'completed';
  textPreview?: true;
};

export type SessionExportToolPart = SessionExportToolResultView & {
  kind: 'tool';
  phase: 'call' | 'result';
  id?: string;
  runId?: string;
  title: string;
  summary?: string;
  toolName?: string;
  surfaceCall?: SurfaceCall;
  surfaceResult?: SurfaceResult;
  surfaceOutput?: string;
  parameterChars?: number;
  nativeExec?: true;
  nativeWidgetDispatch?: true;
  pairedExecView?: () => SessionExportToolResultView;
  pairedWidget?: { surfaceResult: SurfaceResult; surfaceOutput?: string };
  hasNativeImageArtifact?: true;
};

type ProcessPart = { kind: 'process'; html: string };
type ThinkingPart = { kind: 'thinking'; html: string };

export type SessionExportProcessPart = ProcessPart | ThinkingPart | SessionExportToolPart;

export type PairedToolPart = {
  kind: 'tool';
  title: string;
  call?: SessionExportToolPart;
  result?: SessionExportToolPart;
};

type GroupedProcessPart = ProcessPart | { kind: 'summary'; items: Array<PairedToolPart | ThinkingPart> }
  | { kind: 'surface'; item: PairedToolPart };

function matchingToolResult(call: SessionExportToolPart, result: SessionExportToolPart): boolean {
  if (result.surfaceResult?.reference) {
    return Boolean(call.runId && call.runId === result.runId && call.toolName === result.toolName);
  }
  return (!call.runId || !result.runId || call.runId === result.runId) &&
    (!result.surfaceResult || matchesSurfaceResult(call.surfaceCall, result.surfaceResult, result.toolName));
}

/** Let a known result complete its buffered call before the batch is flushed. */
export function completesBufferedToolPair(
  parts: readonly SessionExportProcessPart[],
  next: SessionExportProcessPart,
): boolean {
  if (next.kind !== 'tool' || next.phase !== 'result' || !next.id) return false;
  return parts.some(part => part.kind === 'tool' && part.phase === 'call' &&
    part.id === next.id && matchingToolResult(part, next));
}

/** Pair prior calls within one process batch, leaving ambiguous rows in their original order. */
export function pairSessionExportProcessParts(
  parts: readonly SessionExportProcessPart[],
): Array<ProcessPart | ThinkingPart | PairedToolPart> {
  const output: Array<ProcessPart | ThinkingPart | PairedToolPart | undefined> = [];
  const pending = new Map<string, Array<{ call: SessionExportToolPart; index: number }>>();

  for (const part of parts) {
    if (part.kind !== 'tool') {
      output.push(part);
      continue;
    }

    const id = part.id && part.id === part.id.trim() ? part.id : undefined;
    if (part.phase === 'call') {
      if (id) {
        const calls = pending.get(id) ?? [];
        calls.push({ call: part, index: output.length });
        pending.set(id, calls);
      }
      output.push({ kind: 'tool', title: part.title, call: part });
      continue;
    }

    const calls = id ? pending.get(id) : undefined;
    const matching = calls?.filter(({ call }) => matchingToolResult(call, part));
    if (calls && matching?.length === 1) {
      const candidate = matching[0];
      const widget = part.pairedWidget;
      const result = widget && candidate.call.nativeWidgetDispatch &&
        matchesSurfaceResult(candidate.call.surfaceCall, widget.surfaceResult, part.toolName)
        ? { ...part, ...widget }
        : part;
      const paired: PairedToolPart = { kind: 'tool', title: candidate.call.title, call: candidate.call, result };
      if (result.surfaceResult) {
        // Keep the card at the native result position, after preceding process rows.
        output[candidate.index] = undefined;
        output.push(paired);
      } else {
        output[candidate.index] = paired;
      }
      calls.splice(calls.indexOf(candidate), 1);
    } else {
      output.push({ kind: 'tool', title: part.title, result: part });
    }
  }

  return output.filter(part => part !== undefined);
}

/** Summary groups end at visible commentary or a static surface card. */
export function* groupSessionExportProcessParts(
  parts: readonly SessionExportProcessPart[],
): Generator<GroupedProcessPart> {
  let items: Array<PairedToolPart | ThinkingPart> = [];
  for (const part of pairSessionExportProcessParts(parts)) {
    const surface = part.kind === 'tool' && part.result?.surfaceResult ? part : undefined;
    if (part.kind !== 'process' && !surface) {
      items.push(part);
      continue;
    }
    if (items.length) {
      yield { kind: 'summary', items };
      items = [];
    }
    if (surface) yield { kind: 'surface', item: surface };
    else if (part.kind === 'process') yield part;
  }
  if (items.length) yield { kind: 'summary', items };
}
