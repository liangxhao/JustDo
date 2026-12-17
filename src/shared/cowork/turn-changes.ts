export interface TurnChangesRef {
  seq: number;
  turn: number;
}

export interface TurnChangedFile {
  index: number;
  path: string;
  added: number;
  deleted: number;
  binary?: true;
  oversized?: true;
}

export interface TurnChangesSummary {
  turn: number;
  files: TurnChangedFile[];
}

export type TurnFileDiff =
  | {
    kind: 'text';
    before: boolean;
    after: boolean;
    coarse: boolean;
    hunks: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }[];
  }
  | { kind: 'binary' | 'oversized' };

export type TurnChangesResult = { summary: TurnChangesSummary } | { diff: TurnFileDiff };

export interface TurnChangesReply {
  requestId: number;
  accepted: boolean;
  turnChanges?: TurnChangesResult;
  turnChangesError?: true;
}
