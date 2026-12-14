export const ChromeExtensionCompactionKind = {
  Completed: 'compaction',
  Status: 'compaction-status',
  Skipped: 'compaction-skipped',
} as const;

/** Authenticated presentation facts; none of these fields establishes execution outcome. */
export interface ChromeExtensionMessageDisplay {
  /** Native message time in history; the browser may also display local send time while submitting. */
  timestampMs?: number;
  /** Actual native assistant model. */
  modelName?: string;
  nativeFailure?: true;
  stopReason?: 'error' | 'aborted';
  keepVisible?: true;
  kind?:
    | (typeof ChromeExtensionCompactionKind)[keyof typeof ChromeExtensionCompactionKind]
    | 'phase-boundary'
    | 'unsupported-content';
  phase?: string;
  sourceId?: string;
  sourceIndex?: number;
  sourceSegmentId?: string;
  /** Exact execution owning assistant content in authenticated native history. Null marks conflicting stamps. */
  sourceRunId?: string | null;
  /** A persisted cumulative Chat buffer saved when the native run stopped. */
  stoppedPartial?: true;
}
