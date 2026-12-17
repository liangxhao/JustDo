import type { TurnChangesSummary, TurnFileDiff } from '@shared/cowork/turn-changes.js';

export type TurnDiffState = TurnFileDiff | null | 'error';

export interface TurnReviewRequest {
  seq: number;
  summary: TurnChangesSummary;
  index: number;
  prefetched?: Promise<TurnDiffState>;
}

export function readTurnDiff(sessionId: string, seq: number, index: number): Promise<TurnDiffState> {
  return window.harness.reviewTurn(sessionId, seq, index).then(
    value => value && 'diff' in value ? value.diff : null,
    () => 'error',
  );
}
