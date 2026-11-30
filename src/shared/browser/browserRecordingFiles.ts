import { TASK_WORKSPACE_DIRECTORY } from '../cowork/taskWorkspace';
import type { BrowserRecordingDraft, BrowserRecordingStep } from './browserRecording';
import type {
  RecordingNetworkCapture,
  RecordingNetworkCapturedEntry,
  RecordingNetworkCoverageIssue,
} from './browserRecordingNetwork';
import type { RecordingNetworkAction, RecordingNetworkNavigation } from './browserRecordingNetworkAssociation';

export const BROWSER_RECORDING_FILES_CHANNEL = 'browser:recording-files';
export const BROWSER_RECORDING_FILES_DIRECTORY = 'browser-recordings';
export const BROWSER_RECORDING_FILE_PAGE_SIZE = 20;

export type RecordingFileReference = {
  recordingId: string;
  revision: string;
  requestCount: number;
  partial?: true;
};

export type RecordingFileArtifact = {
  recordingId: string;
  fileSessionId?: string;
  requestCount: number;
  stepCounts: Record<string, number>;
  otherCount: number;
  partial?: true;
  include?: boolean;
  selections?: RecordingNetworkCapture['selections'];
  addressModes?: RecordingNetworkCapture['addressModes'];
  detachedStepIds?: string[];
};

export type RecordingFileBodyDirection = 'request' | 'response';
export type RecordingFileBodyFormat = 'json' | 'form';
export type RecordingFileBody =
  | { state: 'saved'; format: RecordingFileBodyFormat; text: string }
  | { state: 'empty' | 'unavailable' | 'too-large' | 'unsupported' | 'budget' };

export type RecordingFileRequest = RecordingNetworkCapturedEntry & {
  selectedByDefault?: boolean;
  requestBody?: Omit<RecordingFileBody, 'text'> & { format?: RecordingFileBodyFormat };
  responseBody?: Omit<RecordingFileBody, 'text'> & { format?: RecordingFileBodyFormat };
};

type RecordingFileLocation = {
  sessionId: string;
  recordingId: string;
  revision?: string;
};

export type RecordingFileAssociation = {
  actions: RecordingNetworkAction[];
  navigations: RecordingNetworkNavigation[];
  coverage: RecordingNetworkCoverageIssue[];
};

export type RecordingFilesCommand =
  | { action: 'reserve'; sessionId: string; captureId: string; workspaceRoot?: string }
  | { action: 'recover'; sessionId: string }
  | { action: 'resolveRecovery'; sessionId: string; recordingId: string }
  | { action: 'checkpoint'; sessionId: string; captureId: string; steps: BrowserRecordingStep[] }
  | { action: 'archive'; sessionId: string; captureId: string; draft: BrowserRecordingDraft; association?: RecordingFileAssociation }
  | { action: 'prepare'; sessionId: string; draft: BrowserRecordingDraft; workspaceRoot?: string }
  | ({ action: 'inspect' } & RecordingFileLocation)
  | ({ action: 'list'; stepId?: string; detachedStepIds?: string[]; offset?: number } & RecordingFileLocation)
  | ({ action: 'body'; requestId: string; direction: RecordingFileBodyDirection } & RecordingFileLocation);

export type RecordingFilesReply =
  | { status: 'reserved' | 'checkpointed' | 'resolved' | 'empty' | 'unavailable' }
  | { status: 'recovered'; draft: BrowserRecordingDraft }
  | { status: 'archived' | 'inspected'; artifact: RecordingFileArtifact }
  | { status: 'prepared'; reference: RecordingFileReference }
  | { status: 'listed'; rows: RecordingFileRequest[]; nextOffset?: number }
  | { status: 'body'; body: RecordingFileBody };

export function isRecordingFileId(value: unknown): value is string {
  return typeof value === 'string' && /^rec-[a-z0-9]{10}$/.test(value);
}

export function isRecordingFileRevision(value: unknown): value is string {
  return typeof value === 'string' && /^rev-[\da-f]{6,16}$/.test(value);
}

export function recordingFileDirectory(recordingId: string): string {
  return `${TASK_WORKSPACE_DIRECTORY}/${BROWSER_RECORDING_FILES_DIRECTORY}/${recordingId}`;
}

export function recordingFileEntryPath(file: Pick<RecordingFileReference, 'recordingId' | 'revision'>): string {
  return `${recordingFileDirectory(file.recordingId)}/revisions/${file.revision}.json`;
}

export function readRecordingFileReference(value: unknown): RecordingFileReference | undefined {
  if (!value || typeof value !== 'object') return;
  const { recordingId, revision, requestCount, partial } = value as Partial<RecordingFileReference>;
  if (
    !isRecordingFileId(recordingId) || !isRecordingFileRevision(revision) ||
    typeof requestCount !== 'number' || !Number.isSafeInteger(requestCount) || requestCount < 1
  ) return;
  return { recordingId, revision, requestCount, ...(partial === true ? { partial } : {}) };
}
