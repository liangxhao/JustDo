import {
  isSettledCompactionMarker,
  readCompactionMarker,
} from '../../../../shared/openclaw/compactionDisplay';
import { stripOpenClawLogHintText } from '../../../../shared/openclaw/errorDisplay';
import { isHiddenNativeMessage } from '../../../../shared/openclaw/messageVisibility';
import { isNativeFailedRunMessage } from '../../../../shared/openclaw/runFailureDisplay';
import { isGatewayInjectedModelRef, readModelRef } from '../../../../shared/providers/modelRef';
import { isRecord } from '../messages';
import { readSessionExportFailure } from './historyFailures';
import { readSessionExportHtmlMedia } from './media';
import { readSessionExportReset } from './reset';
import { isTrustedPeerInput, partitionAssistantDisplayText, stripAssistantControlReply, stripInternalRuntimeContext } from './text';
import { splitExportMedia } from './transcriptMedia';

type Row = Record<string, unknown>;

export function hasSessionExportCompaction(row: unknown): boolean {
  return isRecord(row) && readCompactionMarker(row.__openclaw) !== undefined;
}

function text(...values: unknown[]): string {
  return values.find((value): value is string => typeof value === 'string' && Boolean(value.trim())) ?? '';
}

const breaksText = new Set([
  'toolcall', 'tooluse', 'functioncall', 'tool', 'toolresult', 'toolresponse', 'function', 'widget', 'canvas', 'mcpapp',
]);

function* assistantTextSlices(row: Row): Generator<string> {
  if (!Array.isArray(row.content)) {
    yield text(row.content, row.text);
    return;
  }
  const pending: string[] = [];
  for (const block of row.content) {
    if (!isRecord(block) || typeof block.type !== 'string') continue;
    const kind = block.type.replace(/[_-]/gu, '').toLowerCase();
    if (kind === 'text' || kind === 'inputtext' || kind === 'outputtext') {
      pending.push(text(block.text, block.content));
    } else if (pending.length && (
      breaksText.has(kind) || readSessionExportHtmlMedia(block) ||
      ((kind === 'thinking' || kind === 'reasoning') && stripInternalRuntimeContext(
        text(block.thinking, block.reasoning, block.text, block.content),
      ))
    )) {
      yield pending.join('\n');
      pending.length = 0;
    }
  }
  if (pending.length) yield pending.join('\n');
}

function containsProse(raw: string): boolean {
  const visible = stripOpenClawLogHintText(partitionAssistantDisplayText(raw).text).replaceAll('[[audio_as_voice]]', '');
  const prose = splitExportMedia(visible).flatMap(segment => segment.type === 'text' ? [segment.text] : []);
  return prose.length > 1 || Boolean(stripAssistantControlReply(prose[0] ?? '', true).trim());
}

function hasVisibleAnswer(row: Row): boolean {
  if (row.role !== 'assistant') return false;
  const stopReason = text(row.stopReason ?? row.stop_reason).replace(/[_-]/gu, '').toLowerCase();
  const phase = typeof row.phase === 'string' ? row.phase.replace(/[_-]/gu, '').toLowerCase() : '';
  const streamFallback = isRecord(row.openclawStreamFallback) && row.openclawStreamFallback.source === 'segment';
  if (phase !== 'finalanswer' && (phase === 'commentary' || streamFallback || stopReason === 'tooluse')) return false;

  const marker = isRecord(row.__openclaw) ? row.__openclaw : undefined;
  const metadata = isRecord(row.metadata) ? row.metadata : undefined;
  if ([row, marker, metadata].some(source => {
    if (!source) return false;
    const model = readModelRef(source);
    return source.openclawDeliveryMirror !== undefined || isGatewayInjectedModelRef(model) ||
      Boolean(model && /(?:^|\/)delivery-mirror$/iu.test(model)) ||
      [source.runId, source.run_id].some(id => typeof id === 'string' && id.startsWith('announce:v1:'));
  })) return false;

  for (const raw of assistantTextSlices(row)) {
    if (containsProse(raw)) return true;
  }
  return false;
}

/** Index physical marker positions without keeping the displayed turn in memory. */
export function createSessionExportCompactionIndex() {
  const pending: number[] = [];
  const foldable = new Set<number>();
  return {
    add(row: Row, index: number) {
      if (isHiddenNativeMessage(row) || isTrustedPeerInput(row)) return;
      const marker = readCompactionMarker(row.__openclaw);
      if (marker) {
        if (isSettledCompactionMarker(marker)) pending.push(index);
        return;
      }
      if (!pending.length) return;
      const failure = readSessionExportFailure(row);
      if (row.role === 'user' || row.role === 'system' || readSessionExportReset(row) ||
        isNativeFailedRunMessage(row) || failure?.emptyContent) {
        pending.length = 0;
      } else if (hasVisibleAnswer(row)) {
        for (const candidate of pending) foldable.add(candidate);
        pending.length = 0;
      } else if (failure) {
        pending.length = 0;
      }
    },
    clear() {
      pending.length = 0;
      foldable.clear();
    },
    folds(index: number): boolean {
      return foldable.has(index);
    },
  };
}
