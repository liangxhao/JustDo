import { createHash } from 'node:crypto';

import { type BrowserAgentProfile, isBrowserAgentProfile } from '../../../shared/browser/browser';
import {
  type BrowserRecordingDraft,
  type BrowserRecordingStep,
  parseRecordingContext,
  RECORDING_LIMITS,
  recordingText,
} from '../../../shared/browser/browserRecording';
import {
  BROWSER_RECORDING_FILE_PAGE_SIZE,
  BROWSER_RECORDING_FILES_DIRECTORY,
  isRecordingFileId,
  isRecordingFileRevision,
  type RecordingFileArtifact,
  type RecordingFileBody,
  type RecordingFileBodyDirection,
  type RecordingFileBodyFormat,
  type RecordingFileReference,
  type RecordingFileRequest,
  type RecordingFilesCommand,
  type RecordingFilesReply,
} from '../../../shared/browser/browserRecordingFiles';
import {
  isRecordingNetworkEntrySelected,
  readRecordingNetworkSummary,
  RECORDING_NETWORK_LIMITS,
  type RecordingNetworkCapture,
  type RecordingNetworkCapturedEntry,
  RecordingNetworkCoverage,
  RecordingNetworkGroup,
  sanitizeRecordingNetworkAddress,
} from '../../../shared/browser/browserRecordingNetwork';
import { TASK_WORKSPACE_DIRECTORY } from '../../../shared/cowork/taskWorkspace';
import { RECORDING_BODY_MAX_BYTES, RECORDING_BODY_TOTAL_BYTES } from './browserRecordingBody';
import {
  appendRecordingFile,
  type BrowserRecordingDirectory,
  locateRecordingDirectory,
  readRecordingFile,
  removeRecordingStaging,
  reserveRecordingDirectory,
  resolveRecordingWorkspace,
  writeRecordingFile,
} from './browserRecordingFilesDisk';
import {
  keepRecordingNetworkEvidence,
  type RecordingNetworkJournalCutoff,
  type RecordingNetworkJournalObservation,
} from './browserRecordingNetworkObserver';

const UNAVAILABLE = { status: 'unavailable' } as const;
const EMPTY = { status: 'empty' } as const;
const MAX_RECORDING_ROWS = 5_000;
const MAX_RECORDING_BODY_STATES = MAX_RECORDING_ROWS * 2;
const MAX_JSON_FILE = 24 * 1024 * 1024;
const MAX_REQUEST_ROW = 16 * 1024;
const REQUEST_ID = /^req-\d{6}$/;
const MANIFEST = ['manifest.json'];
const STEPS = ['steps.json'];
const REQUESTS = ['network', 'requests.jsonl'];
const INDEX = ['network', 'index.json'];
const STAGED_REQUESTS = ['staging', 'requests.jsonl'];
const STAGED_STEPS = ['staging', 'steps.json'];

type BodyMetadata = NonNullable<RecordingFileRequest['requestBody']> & { sha256?: string };
type UnsavedBody = Exclude<RecordingFileBody, { state: 'saved' }>;
const UNSAVED_BODY_STATES: ReadonlySet<unknown> = new Set<UnsavedBody['state']>([
  'empty', 'unavailable', 'too-large', 'unsupported', 'budget',
]);
type FileRequest = Omit<RecordingFileRequest, 'requestBody' | 'responseBody' | 'selectedByDefault'> & {
  requestBody: BodyMetadata;
  responseBody: BodyMetadata;
};
type DiskBody = BodyMetadata & { file?: string };
type DiskRequest = Omit<FileRequest, 'origin' | 'path' | 'search' | 'requestBody' | 'responseBody'> & {
  url: string;
  requestBody: DiskBody;
  responseBody: DiskBody;
};
type FilePosition = { line: number; offset: number; length: number; sha256: string };
type RequestLineRange = { firstLine: number; count: number };
type RecordingIndex = {
  byStep: Record<string, RequestLineRange>;
  byLoad: Record<string, RequestLineRange>;
  other: RequestLineRange[];
  byRequest: Record<string, FilePosition>;
};
type RecordingManifest = {
  schemaVersion: 1;
  recordingId: string;
  title: string;
  startedAt: number;
  finishedAt: number;
  stepCount: number;
  requestCount: number;
  stepCounts: Record<string, number>;
  otherCount: number;
  omittedCount: number;
  partial?: true;
  files: { steps: string; index: string; requests: string };
};
type RecordingRevision = {
  schemaVersion: 1;
  recordingId: string;
  revision: string;
  manifestSha256: string;
  title: string;
  note: string;
  stepCount: number;
  requestCount: number;
  partial?: true;
  steps: string;
  network: { index: string; requests: string };
  files: { steps: string; index: string; requests: string };
};
export type RecordingWorkspaceBinding = {
  sourceSessionId: string;
  workspace: string;
  startedAt: number;
  profile?: BrowserAgentProfile;
  sessionIds: string[];
  manifestSha256?: string;
  legacyDigest?: string;
};
type RecordingFilesOptions = {
  workspaceForSession: (sessionId: string) => string | null;
  canTransfer: (fromSessionId: string, toSessionId: string) => boolean;
  getBinding?: (recordingId: string) => RecordingWorkspaceBinding | undefined;
  setBinding?: (recordingId: string, binding: RecordingWorkspaceBinding) => void;
  getLegacyRecordingId?: (identity: string) => string | undefined;
  setLegacyRecordingId?: (identity: string, recordingId: string) => void;
  getInterruptedRecordingId?: (sessionId: string) => string | undefined;
  setInterruptedRecordingId?: (sessionId: string, recordingId: string | undefined) => void;
};
type RecordingCapture = {
  sourceSessionId: string;
  directory: BrowserRecordingDirectory;
  operations: Promise<void>;
  seal?: Promise<RecordingFileArtifact>;
  pendingRows: string[];
  flushTimer?: ReturnType<typeof setTimeout>;
  observedIds: Set<string>;
  bodies: Map<string, BodyMetadata>;
  bodyBytes: number;
  stagingFailed: boolean;
};

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function journalTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function shortId(value: unknown, max = 160): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function isDraft(value: unknown): value is BrowserRecordingDraft {
  const candidate = object(value);
  return !!candidate && shortId(candidate.id, 80) && shortId(candidate.sessionId) &&
    typeof candidate.title === 'string' && typeof candidate.note === 'string' &&
    typeof candidate.startedAt === 'number' && Number.isFinite(candidate.startedAt) &&
    isBrowserAgentProfile(candidate.profile) && Array.isArray(candidate.steps) &&
    candidate.steps.length <= RECORDING_LIMITS.steps && candidate.steps.every(step => !!object(step)) &&
    Array.isArray(candidate.images) &&
    candidate.images.length <= RECORDING_LIMITS.screenshots &&
    (candidate.capturedNetwork === undefined ||
      (Array.isArray(object(candidate.capturedNetwork)?.entries) &&
       (object(candidate.capturedNetwork)!.entries as unknown[]).length <= MAX_RECORDING_ROWS)) &&
    (candidate.network === undefined ||
      (Array.isArray(object(candidate.network)?.entries) &&
       (object(candidate.network)!.entries as unknown[]).length <= MAX_RECORDING_ROWS));
}

function isAssociation(value: unknown): boolean {
  const association = object(value);
  const finite = (time: unknown): boolean => typeof time === 'number' && Number.isFinite(time) && time >= 0;
  const target = (id: unknown): boolean => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
  const coverage: string[] = Object.values(RecordingNetworkCoverage);
  return !!association &&
    Array.isArray(association.actions) && association.actions.length <= RECORDING_LIMITS.steps * 3 &&
    association.actions.every(value => {
      const action = object(value);
      return !!action && shortId(action.stepId, 80) && finite(action.at) &&
        (action.firstInputAt === undefined || finite(action.firstInputAt)) &&
        target(action.webContentsId) && typeof action.childFrame === 'boolean';
    }) &&
    Array.isArray(association.navigations) &&
    association.navigations.length <= RECORDING_NETWORK_LIMITS.documents * 3 &&
    association.navigations.every(value => {
      const navigation = object(value);
      return !!navigation && shortId(navigation.pageId, 80) && finite(navigation.at) &&
        (navigation.stepId === undefined || shortId(navigation.stepId, 80)) &&
        target(navigation.webContentsId) &&
        (navigation.kind === 'start' || navigation.kind === 'commit' || navigation.kind === 'in-page');
    }) &&
    Array.isArray(association.coverage) && association.coverage.length <= coverage.length &&
    association.coverage.every(value => coverage.includes(value));
}

export function parseRecordingFilesCommand(value: unknown): RecordingFilesCommand | null {
  const command = object(value);
  if (!command || !shortId(command.sessionId)) return null;
  if (command.action === 'reserve' || command.action === 'checkpoint' || command.action === 'archive') {
    if (!shortId(command.captureId, 80)) return null;
  }
  if (command.action === 'reserve' || command.action === 'prepare') {
    if (command.workspaceRoot !== undefined && !shortId(command.workspaceRoot, 32_768)) return null;
  }
  switch (command.action) {
    case 'reserve':
    case 'recover':
      break;
    case 'checkpoint':
      if (!Array.isArray(command.steps) || command.steps.length > RECORDING_LIMITS.steps) return null;
      break;
    case 'archive':
    case 'prepare':
      if (!isDraft(command.draft)) return null;
      if (command.action === 'archive' && command.association !== undefined && !isAssociation(command.association))
        return null;
      break;
    case 'inspect':
    case 'list':
    case 'body':
      if (!isRecordingFileId(command.recordingId) ||
          (command.revision !== undefined && !isRecordingFileRevision(command.revision))) return null;
      if (command.action === 'list' &&
        ((command.stepId !== undefined && !shortId(command.stepId, 80)) ||
         (command.offset !== undefined && (typeof command.offset !== 'number' ||
           !Number.isSafeInteger(command.offset) || command.offset < 0 || command.offset > MAX_RECORDING_ROWS)) ||
         (command.detachedStepIds !== undefined && (!Array.isArray(command.detachedStepIds) ||
          command.detachedStepIds.length > RECORDING_LIMITS.steps ||
          command.detachedStepIds.some(id => !shortId(id, 80)))))) return null;
      if (command.action === 'body' &&
        (typeof command.requestId !== 'string' || !REQUEST_ID.test(command.requestId) ||
         (command.direction !== 'request' && command.direction !== 'response'))) return null;
      break;
    case 'resolveRecovery':
      if (!isRecordingFileId(command.recordingId)) return null;
      break;
    default:
      return null;
  }
  return command as RecordingFilesCommand;
}

function json(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function parseJson<T>(value: Buffer): T {
  return JSON.parse(value.toString('utf8')) as T;
}

function recordingRequestId(id: string): string | undefined {
  if (REQUEST_ID.test(id)) return id;
  if (/^[1-9]\d{0,5}$/.test(id)) return `req-${id.padStart(6, '0')}`;
  return undefined;
}

function bodyFile(requestId: string, direction: RecordingFileBodyDirection, format: RecordingFileBodyFormat): string[] {
  return ['network', 'bodies', `${requestId}.${direction}.${format === 'json' ? 'json' : 'form.txt'}`];
}

function stagedBodyMetadata(requestId: string, direction: RecordingFileBodyDirection): string[] {
  return ['staging', 'bodies', `${requestId}.${direction}.meta.json`];
}

function recordingSteps(steps: readonly BrowserRecordingStep[]): BrowserRecordingStep[] {
  // Reuse the existing per-step sanitization without sharing the message budget.
  return steps.flatMap(step => {
    if (!object(step)) return [];
    const safeStep = step.sensitive ? { ...step, value: undefined, target: undefined } : step;
    const payload = { kind: 'browser_operation_demonstration', version: 1, steps: [safeStep] };
    const parsed = parseRecordingContext(JSON.stringify(payload))?.steps[0];
    if (!parsed || !shortId(parsed.id, 80) || !shortId(parsed.pageId, 80)) return [];
    const { screenshotFiles: _screenshots, screenshotFingerprints: _fingerprints, ...safe } = parsed;
    return [safe];
  });
}

function cleanEntry(raw: unknown, steps: readonly BrowserRecordingStep[]): Omit<RecordingNetworkCapturedEntry, 'id'> | undefined {
  const candidate = object(raw);
  if (!candidate) return;
  return readRecordingNetworkSummary({ entries: [candidate] }, steps).summary?.entries[0];
}

function groupKey(row: Pick<RecordingFileRequest, 'stepId' | 'pageId' | 'group' | 'loadSequence'>): string {
  if (row.stepId) return `step:${row.stepId}`;
  if (row.group === RecordingNetworkGroup.Load) return `load:${row.pageId}:${row.loadSequence ?? 0}`;
  return 'other';
}

function workspaceRelativePath(recordingId: string, components: readonly string[]): string {
  return [TASK_WORKSPACE_DIRECTORY, BROWSER_RECORDING_FILES_DIRECTORY, recordingId, ...components].join('/');
}

function diskRequest(recordingId: string, request: FileRequest): DiskRequest {
  const { origin, path, search, requestBody, responseBody, ...properties } = request;
  const forDisk = (body: BodyMetadata, direction: RecordingFileBodyDirection): DiskBody =>
    body.state === 'saved' && body.format
      ? { ...body, file: workspaceRelativePath(recordingId, bodyFile(request.id, direction, body.format)) }
      : body;
  return {
    ...properties,
    url: `${origin}${path}${search ?? ''}`,
    requestBody: forDisk(requestBody, 'request'),
    responseBody: forDisk(responseBody, 'response'),
  };
}

function recordedRequest(request: DiskRequest, steps: readonly BrowserRecordingStep[]): FileRequest {
  const address = sanitizeRecordingNetworkAddress(request.url);
  if (!address || !REQUEST_ID.test(request.id)) throw new Error('Invalid stored recording request');
  const data = cleanEntry({
    ...request,
    ...address,
    ...(request.url === address.origin || request.url.startsWith(`${address.origin}?`) ? { path: '' } : {}),
  }, steps);
  if (!data) throw new Error('Invalid stored recording request');
  const { file: _requestFile, ...requestBody } = request.requestBody;
  const { file: _responseFile, ...responseBody } = request.responseBody;
  return {
    ...data,
    id: request.id,
    requestBody,
    responseBody,
  };
}

function detachedRequest(row: FileRequest, detached: ReadonlySet<string>): FileRequest {
  if (!row.stepId || !detached.has(row.stepId)) return row;
  const { stepId: _stepId, loadSequence, ...request } = row;
  return row.group === RecordingNetworkGroup.Load
    ? { ...request, loadSequence, group: RecordingNetworkGroup.Load }
    : { ...request, group: RecordingNetworkGroup.Unassigned };
}

function buildNetworkFiles(recordingId: string, rows: readonly FileRequest[]): { requests: Buffer; index: RecordingIndex } {
  const groups = new Map<string, FileRequest[]>();
  for (const row of rows) {
    const key = groupKey(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const lines: Buffer[] = [];
  const byStep = new Map<string, RequestLineRange>();
  const byLoad = new Map<string, RequestLineRange>();
  const other: RequestLineRange[] = [];
  const positions = new Map<string, FilePosition>();
  let offset = 0;
  for (const [key, group] of groups) {
    const range = { firstLine: lines.length + 1, count: group.length };
    if (key.startsWith('step:')) byStep.set(key.slice(5), range);
    else if (key.startsWith('load:')) byLoad.set(key.slice(5), range);
    else other.push(range);
    for (const row of group) {
      const buffer = Buffer.from(`${JSON.stringify(diskRequest(recordingId, row))}\n`);
      const line = buffer.subarray(0, -1);
      if (line.length > MAX_REQUEST_ROW) throw new Error('Recording request row is too large');
      positions.set(row.id, {
        line: lines.length + 1, offset, length: line.length, sha256: sha256(line),
      });
      offset += buffer.length;
      lines.push(buffer);
    }
  }
  return {
    requests: Buffer.concat(lines),
    index: {
      byStep: Object.fromEntries(byStep),
      byLoad: Object.fromEntries(byLoad),
      other,
      byRequest: Object.fromEntries(positions),
    },
  };
}

function recordingArtifact(manifest: RecordingManifest): RecordingFileArtifact {
  return {
    recordingId: manifest.recordingId,
    requestCount: manifest.requestCount,
    stepCounts: manifest.stepCounts,
    otherCount: manifest.otherCount,
    ...(manifest.partial ? { partial: true } : {}),
  };
}

type PublishedRecording = {
  directory: BrowserRecordingDirectory;
  manifest: RecordingManifest;
  manifestSha256: string;
  steps: BrowserRecordingStep[];
  index: RecordingIndex;
  stepsPath: readonly string[];
  indexPath: readonly string[];
  requestsPath: readonly string[];
};

export class BrowserRecordingFiles {
  private readonly captures = new Map<string, Promise<RecordingCapture>>();
  private readonly reserved = new Set<string>();
  private readonly bindings = new Map<string, RecordingWorkspaceBinding>();
  private readonly liveRecordings = new Set<string>();
  private readonly recoveries = new Map<string, Promise<RecordingFileArtifact>>();
  private readonly revisions = new Map<string, Promise<RecordingFileReference | undefined>>();
  private readonly legacyImports = new Map<string, Promise<PublishedRecording>>();
  private readonly legacyIds = new Map<string, string>();
  private readonly interruptedIds = new Map<string, string | undefined>();

  constructor(private readonly options: RecordingFilesOptions) {}

  isReserved(ownerId: number, captureId: string): boolean {
    return this.reserved.has(`${ownerId}:${captureId}`);
  }

  async bindFirstTurnReference(
    sourceSessionId: string,
    destinationSessionId: string,
    workspaceRoot: string,
    reference: RecordingFileReference,
  ): Promise<boolean> {
    if ((sourceSessionId !== '__home__' && !/^temp-\d+$/u.test(sourceSessionId)) ||
        destinationSessionId === '__home__' || /^temp-\d+$/u.test(destinationSessionId) ||
        !workspaceRoot ||
        !this.options.canTransfer(sourceSessionId, destinationSessionId) ||
        !isRecordingFileId(reference.recordingId) || !isRecordingFileRevision(reference.revision)) return false;
    try {
      const workspace = await this.workspace(destinationSessionId, workspaceRoot);
      const binding = this.binding(reference.recordingId);
      if (workspace !== binding.workspace || !binding.sessionIds.includes(sourceSessionId)) return false;
      const source = await this.loadPublished({
        sessionId: sourceSessionId, recordingId: reference.recordingId, revision: reference.revision,
      });
      if (source.manifest.requestCount !== reference.requestCount ||
          !!source.manifest.partial !== !!reference.partial) return false;
      await this.addSession(reference.recordingId, destinationSessionId, true);
      return true;
    } catch {
      return false;
    }
  }

  release(ownerId: number, captureId: string): void {
    const key = `${ownerId}:${captureId}`;
    const reservation = this.captures.get(key);
    this.captures.delete(key);
    this.reserved.delete(key);
    void reservation?.then(async capture => {
      try {
        await (capture.seal ?? this.flush(capture));
      } finally {
        this.liveRecordings.delete(capture.directory.id);
      }
    }).catch(() => {});
  }

  async transfer(ownerId: number, captureId: string, sessionId: string): Promise<void> {
    const capture = await this.captures.get(`${ownerId}:${captureId}`);
    if (capture) await this.addSession(capture.directory.id, sessionId, true);
  }

  async request(ownerId: number, command: RecordingFilesCommand, profile?: BrowserAgentProfile): Promise<RecordingFilesReply> {
    try {
      switch (command.action) {
        case 'reserve':
          return await this.reserve(ownerId, command, profile);
        case 'checkpoint':
          return await this.checkpoint(ownerId, command);
        case 'archive':
          return await this.archive(ownerId, command);
        case 'prepare': {
          const reference = await this.prepare(command);
          return reference ? { status: 'prepared', reference } : EMPTY;
        }
        case 'inspect': {
          const { manifest } = await this.loadPublished(command);
          return { status: 'inspected', artifact: recordingArtifact(manifest) };
        }
        case 'list':
          return await this.list(command);
        case 'body':
          return await this.readBody(command);
        case 'recover':
          return await this.recoverDraft(command.sessionId);
        case 'resolveRecovery': {
          if (this.interrupted(command.sessionId) === command.recordingId &&
              !this.liveRecordings.has(command.recordingId)) {
            const binding = this.binding(command.recordingId);
            if (binding.manifestSha256 && binding.sessionIds.includes(command.sessionId))
              this.clearInterrupted(command.recordingId);
          }
          return { status: 'resolved' };
        }
      }
    } catch {
      return UNAVAILABLE;
    }
  }

  journalRequest(ownerId: number, captureId: string, observation: RecordingNetworkJournalObservation): void {
    const reservation = this.captures.get(`${ownerId}:${captureId}`);
    if (!reservation) return;
    void reservation.then(capture => {
      if (capture.seal || !recordingRequestId(observation.id)) return;
      if (capture.observedIds.size >= MAX_RECORDING_ROWS && !capture.observedIds.has(observation.id)) {
        capture.stagingFailed = true;
        return;
      }
      capture.observedIds.add(observation.id);
      this.appendJournal(capture, observation);
    }).catch(() => {});
  }

  async journalCutoff(ownerId: number, captureId: string, cutoff: RecordingNetworkJournalCutoff): Promise<void> {
    const reservation = this.captures.get(`${ownerId}:${captureId}`);
    if (!reservation) return;
    const capture = await reservation;
    if (capture.seal) throw new Error('Recording is already sealed');
    capture.pendingRows.push(JSON.stringify(cutoff));
    if (!await this.flush(capture)) throw new Error('Recording cutoff was not saved');
  }

  async putBody(
    ownerId: number,
    captureId: string,
    requestId: string,
    direction: RecordingFileBodyDirection,
    body: RecordingFileBody,
  ): Promise<void> {
    const capture = await this.captures.get(`${ownerId}:${captureId}`)?.catch((): undefined => undefined);
    const id = recordingRequestId(requestId);
    if (!capture || capture.seal || !id) return;
    const key = `${id}:${direction}`;
    if (capture.bodies.has(key)) return;
    if (capture.bodies.size >= MAX_RECORDING_BODY_STATES) {
      capture.stagingFailed = true;
      return;
    }
    if (body.state !== 'saved') {
      capture.bodies.set(key, { state: body.state });
      this.appendJournal(capture, { kind: 'body-state', id, direction, state: body.state });
      return;
    }
    const bytes = Buffer.byteLength(body.text);
    if (bytes > RECORDING_BODY_MAX_BYTES || capture.bodyBytes + bytes > RECORDING_BODY_TOTAL_BYTES) {
      const state = bytes > RECORDING_BODY_MAX_BYTES ? 'too-large' : 'budget';
      capture.bodies.set(key, { state });
      this.appendJournal(capture, { kind: 'body-state', id, direction, state });
      return;
    }
    capture.bodyBytes += bytes;
    capture.bodies.set(key, { state: 'unavailable' });
    await this.queue(capture, async () => {
      const file = bodyFile(id, direction, body.format);
      await writeRecordingFile(capture.directory, ['staging', ...file.slice(1)], body.text);
      const metadata = { state: 'saved', format: body.format, sha256: sha256(body.text) } as const;
      await writeRecordingFile(capture.directory, stagedBodyMetadata(id, direction), json(metadata));
      capture.bodies.set(key, metadata);
    });
  }

  private queue(capture: RecordingCapture, task: () => Promise<void>): Promise<void> {
    capture.operations = capture.operations.then(task).catch(() => {
      capture.stagingFailed = true;
    });
    return capture.operations;
  }

  private appendJournal(capture: RecordingCapture, entry: object): void {
    capture.pendingRows.push(JSON.stringify(entry));
    capture.flushTimer ??= setTimeout(() => void this.flush(capture), 120);
    if (capture.pendingRows.length >= 50) void this.flush(capture);
  }

  private async flush(capture: RecordingCapture): Promise<boolean> {
    if (capture.flushTimer) clearTimeout(capture.flushTimer);
    capture.flushTimer = undefined;
    if (!capture.pendingRows.length) {
      await capture.operations;
      return true;
    }
    const contents = `${capture.pendingRows.splice(0).join('\n')}\n`;
    let saved = false;
    await this.queue(capture, async () => {
      await appendRecordingFile(capture.directory, STAGED_REQUESTS, contents);
      saved = true;
    });
    return saved;
  }

  private binding(recordingId: string): RecordingWorkspaceBinding {
    const binding = this.bindings.get(recordingId) ?? this.options.getBinding?.(recordingId);
    if (!binding) throw new Error('Recording workspace is unavailable');
    return binding;
  }

  private remember(recordingId: string, binding: RecordingWorkspaceBinding): void {
    const previous = this.bindings.get(recordingId) ?? this.options.getBinding?.(recordingId);
    if (previous && (previous.workspace !== binding.workspace || previous.sourceSessionId !== binding.sourceSessionId))
      throw new Error('Recording workspace binding changed');
    this.options.setBinding?.(recordingId, binding);
    this.bindings.set(recordingId, binding);
  }

  private interrupted(sessionId: string): string | undefined {
    if (this.interruptedIds.has(sessionId)) return this.interruptedIds.get(sessionId);
    const id = this.options.getInterruptedRecordingId?.(sessionId);
    return isRecordingFileId(id) ? id : undefined;
  }

  private rememberInterrupted(sessionId: string, recordingId: string | undefined): void {
    this.options.setInterruptedRecordingId?.(sessionId, recordingId);
    this.interruptedIds.set(sessionId, recordingId);
  }

  private clearInterrupted(recordingId: string): void {
    for (const sessionId of this.binding(recordingId).sessionIds) {
      if (this.interrupted(sessionId) === recordingId) this.rememberInterrupted(sessionId, undefined);
    }
  }

  private reserveDirectory(workspace: string): Promise<BrowserRecordingDirectory> {
    return reserveRecordingDirectory(
      workspace, undefined,
      recordingId => this.bindings.has(recordingId) || !!this.options.getBinding?.(recordingId),
    );
  }

  private async addSession(recordingId: string, sessionId: string, transfer = false): Promise<void> {
    const binding = this.binding(recordingId);
    if (binding.sessionIds.includes(sessionId)) return;
    if (!transfer || !binding.sessionIds.some(source => this.options.canTransfer(source, sessionId))) {
      throw new Error('Recording session is unavailable');
    }
    const candidate = this.options.workspaceForSession(sessionId);
    if (candidate && await resolveRecordingWorkspace(candidate) !== binding.workspace) {
      throw new Error('Recording workspace changed');
    }
    // Re-read after resolving the workspace so concurrent transfers retain all aliases.
    const updated = this.binding(recordingId);
    this.remember(recordingId, { ...updated, sessionIds: [...new Set([...updated.sessionIds, sessionId])] });
    if (!updated.manifestSha256 && this.liveRecordings.has(recordingId))
      this.rememberInterrupted(sessionId, recordingId);
  }

  private async workspace(sessionId: string, expected?: string): Promise<string> {
    const established = this.options.workspaceForSession(sessionId);
    if (!established) throw new Error('Recording workspace is unavailable');
    const workspace = await resolveRecordingWorkspace(established);
    if (expected && await resolveRecordingWorkspace(expected) !== workspace) {
      throw new Error('Recording workspace changed');
    }
    return workspace;
  }

  private async reserve(
    ownerId: number,
    command: Extract<RecordingFilesCommand, { action: 'reserve' }>,
    profile: BrowserAgentProfile | undefined,
  ): Promise<RecordingFilesReply> {
    const key = `${ownerId}:${command.captureId}`;
    let reservation = this.captures.get(key);
    if (!reservation) {
      reservation = this.workspace(command.sessionId, command.workspaceRoot).then(async (workspace): Promise<RecordingCapture> => {
        const directory = await this.reserveDirectory(workspace);
        this.remember(directory.id, {
          sourceSessionId: command.sessionId, workspace, startedAt: Date.now(), profile,
          sessionIds: [command.sessionId],
        });
        this.liveRecordings.add(directory.id);
        this.rememberInterrupted(command.sessionId, directory.id);
        return {
          directory, sourceSessionId: command.sessionId,
          operations: Promise.resolve(), pendingRows: [], observedIds: new Set(),
          bodies: new Map(), bodyBytes: 0, stagingFailed: false,
        };
      });
      this.captures.set(key, reservation);
    }
    try {
      const capture = await reservation;
      if (this.captures.get(key) !== reservation || capture.sourceSessionId !== command.sessionId)
        return UNAVAILABLE;
      this.reserved.add(key);
      return { status: 'reserved' };
    } catch {
      if (this.captures.get(key) === reservation) this.captures.delete(key);
      return UNAVAILABLE;
    }
  }

  private async checkpoint(
    ownerId: number,
    command: Extract<RecordingFilesCommand, { action: 'checkpoint' }>,
  ): Promise<RecordingFilesReply> {
    const capture = await this.captures.get(`${ownerId}:${command.captureId}`);
    if (!capture || capture.sourceSessionId !== command.sessionId || capture.seal) return UNAVAILABLE;
    const steps = recordingSteps(command.steps);
    await this.queue(capture, () => writeRecordingFile(capture.directory, STAGED_STEPS, json({ steps })));
    return capture.stagingFailed ? UNAVAILABLE : { status: 'checkpointed' };
  }

  private async archive(
    ownerId: number,
    command: Extract<RecordingFilesCommand, { action: 'archive' }>,
  ): Promise<RecordingFilesReply> {
    const capture = await this.captures.get(`${ownerId}:${command.captureId}`);
    if (!capture || capture.sourceSessionId !== command.sessionId || command.draft.id !== command.captureId)
      return UNAVAILABLE;
    await this.addSession(capture.directory.id, command.draft.sessionId, true);
    capture.seal ??= this.flush(capture).then(() => this.publishCapture(capture, command.draft));
    return { status: 'archived', artifact: await capture.seal };
  }

  private async publishCapture(
    capture: RecordingCapture,
    draft: BrowserRecordingDraft,
  ): Promise<RecordingFileArtifact> {
    const steps = recordingSteps(draft.steps);
    const rows = await this.prepareRows(capture, draft, steps);
    const partial = capture.stagingFailed || draft.incomplete === true || draft.network?.partial === true ||
      (draft.capturedNetwork?.omittedCount ?? 0) > 0 ||
      !!draft.capturedNetwork?.coverage.some(coverage => coverage !== 'clock');
    const artifact = await this.publish(capture.directory, draft, steps, rows, partial);
    this.clearInterrupted(capture.directory.id);
    return artifact;
  }

  private async prepareRows(
    capture: RecordingCapture | undefined,
    draft: BrowserRecordingDraft,
    steps: readonly BrowserRecordingStep[],
    legacyIds?: Map<string, string>,
  ): Promise<FileRequest[]> {
    const entries = draft.capturedNetwork?.entries ?? draft.network?.entries ?? [];
    const usedIds = new Set<string>();
    const rows: FileRequest[] = [];
    for (const entry of entries) {
      if (!object(entry)) continue;
      const sourceId = 'id' in entry && typeof entry.id === 'string' ? entry.id : undefined;
      // Main's finished snapshot has already applied the exact recording
      // cutoffs. The observational journal is only a crash recovery source.
      const clean = cleanEntry(entry, steps);
      if (!clean) continue;
      const id = recordingRequestId((capture ? sourceId : undefined) ?? String(rows.length + 1)) ??
        recordingRequestId(String(rows.length + 1))!;
      if (usedIds.has(id)) continue;
      usedIds.add(id);
      if (legacyIds && sourceId) legacyIds.set(sourceId, id);
      const requestBody = await this.publishBody(capture, id, 'request');
      const responseBody = await this.publishedResponseBody(capture, id, clean.outcome);
      rows.push({ id, ...clean, requestBody, responseBody });
    }
    return rows;
  }

  private async publishBody(
    capture: RecordingCapture | undefined,
    id: string,
    direction: RecordingFileBodyDirection,
  ): Promise<BodyMetadata> {
    const metadata = capture?.bodies.get(`${id}:${direction}`);
    if (!capture || !metadata) return { state: 'unavailable' };
    if (metadata.state !== 'saved' || !metadata.format) return metadata;
    const file = bodyFile(id, direction, metadata.format);
    try {
      const contents = await readRecordingFile(capture.directory, ['staging', ...file.slice(1)], RECORDING_BODY_MAX_BYTES);
      if (sha256(contents) !== metadata.sha256) return { state: 'unavailable' };
      await writeRecordingFile(capture.directory, file, contents);
      return metadata;
    } catch {
      capture.stagingFailed = true;
      return { state: 'unavailable' };
    }
  }

  private async publishedResponseBody(
    capture: RecordingCapture | undefined, id: string, outcome: FileRequest['outcome'],
  ): Promise<BodyMetadata> {
    if (outcome === 'unfinished') return { state: 'unavailable' };
    return this.publishBody(capture, id, 'response');
  }

  private async publish(
    directory: BrowserRecordingDirectory,
    draft: BrowserRecordingDraft,
    steps: BrowserRecordingStep[],
    rows: FileRequest[],
    partial: boolean,
  ): Promise<RecordingFileArtifact> {
    const allSteps = await this.writeScreenshots(directory, steps, draft.images);
    const { requests, index } = buildNetworkFiles(directory.id, rows);
    const stepsData = json({ steps: allSteps });
    const indexData = json(index);
    const manifest: RecordingManifest = {
      schemaVersion: 1, recordingId: directory.id, title: recordingText(draft.title, 500),
      startedAt: draft.startedAt, finishedAt: Date.now(), stepCount: steps.length,
      requestCount: rows.length,
      stepCounts: Object.fromEntries(Object.entries(index.byStep).map(([id, range]) => [id, range.count])),
      otherCount: rows.length - Object.values(index.byStep).reduce((count, range) => count + range.count, 0),
      omittedCount: draft.capturedNetwork?.omittedCount ?? draft.network?.omittedCount ?? 0,
      ...(partial ? { partial: true } : {}),
      files: { steps: sha256(stepsData), index: sha256(indexData), requests: sha256(requests) },
    };
    if (stepsData.length > MAX_JSON_FILE || indexData.length > MAX_JSON_FILE || requests.length > MAX_JSON_FILE) {
      throw new Error('Recording exceeds its storage limit');
    }
    await writeRecordingFile(directory, STEPS, stepsData);
    await writeRecordingFile(directory, REQUESTS, requests);
    await writeRecordingFile(directory, INDEX, indexData);
    const manifestData = json(manifest);
    await writeRecordingFile(directory, MANIFEST, manifestData);
    const binding = this.binding(directory.id);
    this.remember(directory.id, { ...binding, manifestSha256: sha256(manifestData) });
    await removeRecordingStaging(directory).catch(() => {});
    return recordingArtifact(manifest);
  }

  private async writeScreenshots(
    directory: BrowserRecordingDirectory,
    steps: BrowserRecordingStep[],
    images: BrowserRecordingDraft['images'],
  ): Promise<BrowserRecordingStep[]> {
    let total = 0;
    const result: BrowserRecordingStep[] = [];
    for (const step of steps) {
      const screenshotFiles: string[] = [];
      for (const image of images) {
        if (!image || image.stepId !== step.id || typeof image.dataUrl !== 'string') continue;
        const data = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(image.dataUrl);
        if (!data || data[1].length > Math.ceil(RECORDING_LIMITS.imageBytes * 4 / 3) + 8) continue;
        const bytes = Buffer.from(data[1], 'base64');
        if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 ||
            total + bytes.length > RECORDING_LIMITS.imageBytes) continue;
        const name = `step-${String(result.length + 1).padStart(6, '0')}-${String(screenshotFiles.length + 1).padStart(2, '0')}.jpg`;
        await writeRecordingFile(directory, ['screenshots', name], bytes);
        screenshotFiles.push(`screenshots/${name}`);
        total += bytes.length;
      }
      result.push(screenshotFiles.length ? { ...step, screenshotFiles } : step);
    }
    return result;
  }

  private async prepare(
    command: Extract<RecordingFilesCommand, { action: 'prepare' }>,
  ): Promise<RecordingFileReference | undefined> {
    let { draft } = command;
    const { sessionId } = command;
    if (draft.recordingArtifact?.include === false || draft.capturedNetwork?.include === false)
      return undefined;
    const workspace = await this.workspace(sessionId, command.workspaceRoot);
    const recordingId = draft.recordingArtifact?.recordingId ?? draft.recordingRef?.recordingId;
    const revision = draft.recordingRef?.revision;
    let source: PublishedRecording;
    if (isRecordingFileId(recordingId)) {
      const binding = this.binding(recordingId);
      if (workspace !== binding.workspace) throw new Error('Recording workspace changed');
      await this.addSession(recordingId, sessionId, true);
      source = await this.loadPublished({ sessionId, recordingId, revision });
    } else {
      if (!draft.capturedNetwork?.entries.length && !draft.network?.entries.length) return undefined;
      const steps = recordingSteps(draft.steps);
      const oldIds = new Map<string, string>();
      const rows = await this.prepareRows(undefined, draft, steps, oldIds);
      if (!rows.length) return undefined;
      source = await this.importLegacy(workspace, sessionId, draft, steps, rows);
      const remap = <T>(values: Record<string, T> | undefined): Record<string, T> | undefined => {
        if (values === undefined) return undefined;
        return Object.fromEntries(Object.entries(values).flatMap(([old, value]) => {
          const id = oldIds.get(old);
          return id ? [[id, value]] : [];
        }));
      };
      const { selections, addressModes } = draft.capturedNetwork ?? {};
      draft = { ...draft, recordingArtifact: {
        ...recordingArtifact(source.manifest), selections: remap(selections), addressModes: remap(addressModes),
      } };
    }
    const key = `${source.directory.id}:${sha256(JSON.stringify({
      sessionId, revision, title: draft.title, note: draft.note,
      steps: draft.steps, images: draft.images.map(image => image?.fileName),
      settings: draft.recordingArtifact ? {
        selections: draft.recordingArtifact.selections,
        addressModes: draft.recordingArtifact.addressModes,
        detachedStepIds: draft.recordingArtifact.detachedStepIds,
      } : draft.capturedNetwork?.selections,
    }))}`;
    const existing = this.revisions.get(key);
    if (existing) return existing;
    const operation = this.publishRevision(source, draft);
    this.revisions.set(key, operation);
    try {
      return await operation;
    } finally {
      if (this.revisions.get(key) === operation) this.revisions.delete(key);
    }
  }

  private async importLegacy(
    workspace: string,
    sessionId: string,
    draft: BrowserRecordingDraft,
    steps: BrowserRecordingStep[],
    rows: FileRequest[],
  ): Promise<PublishedRecording> {
    const identity = sha256(json({
      workspace, sessionId,
      source: {
        id: draft.id, profile: draft.profile, startedAt: draft.startedAt, incomplete: draft.incomplete,
        partial: draft.network?.partial, coverage: draft.capturedNetwork?.coverage,
        omittedCount: draft.network?.omittedCount ?? draft.capturedNetwork?.omittedCount,
      },
      steps, rows,
      screenshots: draft.images.map(image => image && ({
        stepId: image.stepId,
        image: typeof image.dataUrl === 'string' ? sha256(image.dataUrl) : null,
      })),
    }));
    const pending = this.legacyImports.get(identity);
    if (pending) return pending;
    const operation = this.publishLegacy(identity, workspace, sessionId, draft, steps, rows);
    this.legacyImports.set(identity, operation);
    try {
      return await operation;
    } finally {
      if (this.legacyImports.get(identity) === operation) this.legacyImports.delete(identity);
    }
  }

  private async publishLegacy(
    identity: string,
    workspace: string,
    sessionId: string,
    draft: BrowserRecordingDraft,
    steps: BrowserRecordingStep[],
    rows: FileRequest[],
  ): Promise<PublishedRecording> {
    const known = this.legacyIds.get(identity) ?? this.options.getLegacyRecordingId?.(identity);
    let directory: BrowserRecordingDirectory;
    if (isRecordingFileId(known)) {
      const binding = this.binding(known);
      if (binding.workspace !== workspace || binding.sourceSessionId !== sessionId ||
          binding.legacyDigest !== identity) throw new Error('Legacy recording binding changed');
      if (binding.manifestSha256) return this.loadPublished({ sessionId, recordingId: known });
      directory = await locateRecordingDirectory(workspace, known);
    } else {
      directory = await this.reserveDirectory(workspace);
      this.remember(directory.id, {
        workspace, startedAt: draft.startedAt, sourceSessionId: sessionId,
        sessionIds: [sessionId], legacyDigest: identity,
      });
      this.options.setLegacyRecordingId?.(identity, directory.id);
      this.legacyIds.set(identity, directory.id);
    }
    this.liveRecordings.add(directory.id);
    try {
      await this.publish(directory, draft, steps, rows, draft.network?.partial === true || draft.incomplete === true);
      return this.loadPublished({ sessionId, recordingId: directory.id });
    } finally {
      this.liveRecordings.delete(directory.id);
    }
  }

  private async publishRevision(
    source: PublishedRecording,
    draft: BrowserRecordingDraft,
  ): Promise<RecordingFileReference | undefined> {
    const steps = recordingSteps(draft.steps);
    const editedSteps = new Map(steps.map(step => [step.id, step]));
    const settings = draft.recordingArtifact ?? draft.capturedNetwork;
    const detached = new Set([
      ...(draft.recordingArtifact?.detachedStepIds ?? []),
      ...source.steps.flatMap(step => {
        const edited = editedSteps.get(step.id);
        return !edited || edited.value !== step.value || edited.action !== step.action ||
          edited.url !== step.url || edited.sensitive !== step.sensitive ? [step.id] : [];
      }),
    ]);
    const options: RecordingNetworkCapture = {
      entries: [],
      omittedCount: 0,
      coverage: [],
      selections: settings?.selections,
    };
    const requests = await this.readHashed(source.directory, source.requestsPath, source.manifest.files.requests);
    const rows: FileRequest[] = [];
    for (const line of requests.toString('utf8').split('\n')) {
      if (!line) continue;
      const original = recordedRequest(JSON.parse(line) as DiskRequest, source.steps);
      const row = detachedRequest(original, detached);
      const selected = settings?.selections?.[row.id] ??
        (original.stepId && detached.has(original.stepId) ? false : undefined);
      if (selected === false ||
          (selected !== true && !draft.network && !draft.recordingRef && !isRecordingNetworkEntrySelected(options, row)))
        continue;
      const mode = settings?.addressModes?.[row.id];
      rows.push(!mode ? row : {
        ...row, path: mode === 'origin' ? '' : row.path, search: undefined,
      });
    }
    if (!rows.length) return undefined;
    const retainImages = new Set(draft.images.map(image => image?.stepId));
    const initialSteps = new Map(source.steps.map(step => [step.id, step]));
    const stepsData = json({ steps: steps.map(step => {
      const screenshots = initialSteps.get(step.id)?.screenshotFiles;
      return screenshots && (retainImages.has(step.id) || draft.recordingRef) && !detached.has(step.id)
        ? { ...step, screenshotFiles: screenshots }
        : step;
    }) });
    const network = buildNetworkFiles(source.directory.id, rows);
    const indexData = json(network.index);
    const referenceData = {
      schemaVersion: 1 as const,
      recordingId: source.directory.id,
      manifestSha256: source.manifestSha256,
      title: recordingText(draft.title, 500),
      note: recordingText(draft.note, 2_000),
      stepCount: steps.length,
      requestCount: rows.length,
      ...(source.manifest.partial ? { partial: true as const } : {}),
      files: { steps: sha256(stepsData), index: sha256(indexData), requests: sha256(network.requests) },
    };
    const revision = `rev-${sha256(json(referenceData)).slice(0, 12)}`;
    const stepsPath = source.stepsPath === STEPS && referenceData.files.steps === source.manifest.files.steps
      ? STEPS : ['revisions', `${revision}.steps.json`];
    const indexPath = source.indexPath === INDEX && referenceData.files.index === source.manifest.files.index
      ? INDEX : ['revisions', `${revision}.index.json`];
    const requestsPath = source.requestsPath === REQUESTS && referenceData.files.requests === source.manifest.files.requests
      ? REQUESTS : ['revisions', `${revision}.requests.jsonl`];
    const version: RecordingRevision = {
      ...referenceData, revision,
      steps: workspaceRelativePath(source.directory.id, stepsPath),
      network: {
        index: workspaceRelativePath(source.directory.id, indexPath),
        requests: workspaceRelativePath(source.directory.id, requestsPath),
      },
    };
    // Each name is content-derived. Concurrent prepares of the same version
    // publish identical files, and the version entry is visible last.
    if (stepsPath !== STEPS) await writeRecordingFile(source.directory, stepsPath, stepsData);
    if (indexPath !== INDEX) await writeRecordingFile(source.directory, indexPath, indexData);
    if (requestsPath !== REQUESTS) await writeRecordingFile(source.directory, requestsPath, network.requests);
    await writeRecordingFile(source.directory, ['revisions', `${revision}.json`], json(version));
    return {
      recordingId: source.directory.id, revision, requestCount: rows.length,
      ...(version.partial ? { partial: true } : {}),
    };
  }

  private async readHashed(
    directory: BrowserRecordingDirectory,
    file: readonly string[],
    hash: string,
  ): Promise<Buffer> {
    const contents = await readRecordingFile(directory, file, MAX_JSON_FILE);
    if (sha256(contents) !== hash) throw new Error('Recording file was changed');
    return contents;
  }

  private async loadPublished(
    location: { sessionId: string; recordingId: string; revision?: string },
  ): Promise<PublishedRecording> {
    let binding = this.binding(location.recordingId);
    if (!binding.sessionIds.includes(location.sessionId))
      throw new Error('Recording is unavailable');
    const directory = await locateRecordingDirectory(binding.workspace, location.recordingId);
    if (!binding.manifestSha256 && !location.revision && !this.liveRecordings.has(location.recordingId)) {
      await this.recover(directory, binding);
      binding = this.binding(location.recordingId);
    }
    if (!binding.manifestSha256) throw new Error('Recording is unavailable');
    const original = parseJson<RecordingManifest>(
      await this.readHashed(directory, MANIFEST, binding.manifestSha256),
    );
    if (original.recordingId !== location.recordingId || original.schemaVersion !== 1)
      throw new Error('Recording manifest is unavailable');
    let manifest = original;
    let stepsPath = STEPS;
    let indexPath = INDEX;
    let requestsPath = REQUESTS;
    if (location.revision) {
      const revision = location.revision;
      const version = parseJson<RecordingRevision>(
        await readRecordingFile(directory, ['revisions', `${revision}.json`], MAX_REQUEST_ROW),
      );
      const { revision: actual, steps, network, ...material } = version;
      if (actual !== revision || material.manifestSha256 !== binding.manifestSha256 ||
          material.recordingId !== location.recordingId || material.schemaVersion !== 1 ||
          revision !== `rev-${sha256(json(material)).slice(0, 12)}`) {
        throw new Error('Recording revision is unavailable');
      }
      const allowedPath = (value: string, base: string[], suffix: string): string[] => {
        if (value === workspaceRelativePath(directory.id, base)) return base;
        const expected = ['revisions', `${revision}.${suffix}`];
        if (value !== workspaceRelativePath(directory.id, expected)) throw new Error('Invalid revision path');
        return expected;
      };
      stepsPath = allowedPath(steps, STEPS, 'steps.json');
      indexPath = allowedPath(network.index, INDEX, 'index.json');
      requestsPath = allowedPath(network.requests, REQUESTS, 'requests.jsonl');
      manifest = { ...original, ...material, files: material.files };
    }
    const steps = parseJson<{ steps: BrowserRecordingStep[] }>(
      await this.readHashed(directory, stepsPath, manifest.files.steps),
    ).steps;
    const index = parseJson<RecordingIndex>(
      await this.readHashed(directory, indexPath, manifest.files.index),
    );
    if (location.revision) {
      manifest.stepCounts = Object.fromEntries(
        Object.entries(index.byStep).map(([id, range]) => [id, range.count]),
      );
      manifest.otherCount = manifest.requestCount -
        Object.values(manifest.stepCounts).reduce((sum, count) => sum + count, 0);
    }
    return {
      directory, manifest, manifestSha256: binding.manifestSha256, steps, index, stepsPath, indexPath, requestsPath,
    };
  }

  private async readRow(source: PublishedRecording, id: string, position: FilePosition): Promise<FileRequest> {
    const data = await readRecordingFile(source.directory, source.requestsPath, MAX_REQUEST_ROW, position);
    if (sha256(data) !== position.sha256) throw new Error('Recording request was changed');
    const row = recordedRequest(parseJson<DiskRequest>(data), source.steps);
    if (row.id !== id) throw new Error('Recording request does not match its index');
    return row;
  }

  private async list(command: Extract<RecordingFilesCommand, { action: 'list' }>): Promise<RecordingFilesReply> {
    const source = await this.loadPublished(command);
    const detached = new Set(command.revision ? [] : command.detachedStepIds ?? []);
    const inherited = Object.entries(source.index.byStep)
      .filter(([stepId]) => detached.has(stepId)).map(([, range]) => range);
    const target = command.stepId
      ? !detached.has(command.stepId) && Object.hasOwn(source.index.byStep, command.stepId)
        ? [source.index.byStep[command.stepId]] : []
      : [...source.index.other, ...Object.values(source.index.byLoad), ...inherited];
    const records = Object.entries(source.index.byRequest).filter(([, position]) =>
      target.some(range => position.line >= range.firstLine && position.line < range.firstLine + range.count),
    ).sort(([, a], [, b]) => a.line - b.line);
    const offset = command.offset ?? 0;
    const end = offset + BROWSER_RECORDING_FILE_PAGE_SIZE;
    const rows = await Promise.all(records.slice(offset, end).map(async ([id, position]) => {
      const original = await this.readRow(source, id, position);
      const row = detachedRequest(original, detached);
      const { sha256: _requestHash, ...requestBody } = row.requestBody;
      const { sha256: _responseHash, ...responseBody } = row.responseBody;
      const selectedByDefault = command.revision !== undefined ||
        (!(original.stepId && detached.has(original.stepId)) &&
          isRecordingNetworkEntrySelected({ entries: [], coverage: [], omittedCount: 0 }, row));
      return { ...row, requestBody, responseBody, selectedByDefault };
    }));
    return { status: 'listed', rows, ...(end < records.length ? { nextOffset: end } : {}) };
  }

  private async readBody(command: Extract<RecordingFilesCommand, { action: 'body' }>): Promise<RecordingFilesReply> {
    const source = await this.loadPublished(command);
    if (!Object.hasOwn(source.index.byRequest, command.requestId)) return UNAVAILABLE;
    const row = await this.readRow(source, command.requestId, source.index.byRequest[command.requestId]);
    const metadata = command.direction === 'request' ? row.requestBody : row.responseBody;
    if (metadata.state !== 'saved')
      return { status: 'body', body: { state: metadata.state } };
    if (metadata.format !== 'json' && metadata.format !== 'form')
      return { status: 'body', body: { state: 'unavailable' } };
    try {
      const file = bodyFile(command.requestId, command.direction, metadata.format);
      const contents = await readRecordingFile(source.directory, file, RECORDING_BODY_MAX_BYTES);
      if (sha256(contents) !== metadata.sha256) throw new Error('Recording body was changed');
      return { status: 'body', body: { state: 'saved', format: metadata.format, text: contents.toString('utf8') } };
    } catch {
      return { status: 'body', body: { state: 'unavailable' } };
    }
  }

  private async recover(directory: BrowserRecordingDirectory, binding: RecordingWorkspaceBinding): Promise<RecordingFileArtifact> {
    const existing = this.recoveries.get(directory.id);
    if (existing) return existing;
    const operation = this.recoverStaged(directory, binding);
    this.recoveries.set(directory.id, operation);
    try {
      return await operation;
    } finally {
      if (this.recoveries.get(directory.id) === operation) this.recoveries.delete(directory.id);
    }
  }

  private async recoverDraft(sessionId: string): Promise<RecordingFilesReply> {
    const recordingId = this.interrupted(sessionId);
    if (!recordingId || this.liveRecordings.has(recordingId)) return EMPTY;
    const binding = this.binding(recordingId);
    if (!binding.sessionIds.includes(sessionId)) return UNAVAILABLE;
    let source: PublishedRecording;
    try {
      source = await this.loadPublished({ sessionId, recordingId });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'No staged recording evidence') throw error;
      if (this.interrupted(sessionId) === recordingId) this.rememberInterrupted(sessionId, undefined);
      return EMPTY;
    }
    if (this.interrupted(sessionId) !== recordingId || this.liveRecordings.has(recordingId) ||
        (!source.steps.length && !source.manifest.requestCount)) return EMPTY;
    return {
      status: 'recovered',
      draft: {
        id: recordingId,
        sessionId,
        profile: binding.profile ?? 'embedded',
        title: source.manifest.title,
        note: '',
        startedAt: source.manifest.startedAt,
        steps: source.steps,
        images: [],
        incomplete: !!source.manifest.partial,
        recordingArtifact: recordingArtifact(source.manifest),
      },
    };
  }

  private async recoverStaged(
    directory: BrowserRecordingDirectory,
    binding: RecordingWorkspaceBinding,
  ): Promise<RecordingFileArtifact> {
    const [stepsFile, log] = await Promise.all([
      readRecordingFile(directory, STAGED_STEPS, MAX_JSON_FILE).catch((): undefined => undefined),
      readRecordingFile(directory, STAGED_REQUESTS, MAX_JSON_FILE * 2).catch((): undefined => undefined),
    ]);
    let steps: BrowserRecordingStep[] = [];
    if (stepsFile) {
      try {
        const parsed = parseJson<{ steps: BrowserRecordingStep[] }>(stepsFile).steps;
        if (Array.isArray(parsed)) steps = recordingSteps(parsed.slice(0, RECORDING_LIMITS.steps));
      } catch {
        // The request journal may still contain complete evidence.
      }
    }
    const journalRows = new Map<string, {
      entry: Omit<RecordingNetworkCapturedEntry, 'id'>;
      segmentId: number;
      startedAtMs: number;
      responseAtMs?: number;
      terminalAtMs?: number;
    }>();
    const cutoffs = new Map<number, Pick<RecordingNetworkJournalCutoff, 'endedAtMs' | 'grace'>>();
    const bodyStates = new Map<string, BodyMetadata>();
    const lines = log?.toString('utf8').split('\n') ?? [];
    lines.pop(); // The final segment is either empty or an incomplete line.
    for (const line of lines) {
      try {
        const row = object(JSON.parse(line));
        if (!row) continue;
        if (row.kind === 'cutoff') {
          if (typeof row.segmentId === 'number' && Number.isSafeInteger(row.segmentId) &&
              journalTime(row.endedAtMs) && typeof row.grace === 'boolean') {
            cutoffs.set(row.segmentId, { endedAtMs: row.endedAtMs, grace: row.grace });
          }
          continue;
        }
        if (typeof row.id !== 'string') continue;
        const id = recordingRequestId(row.id);
        if (!id) continue;
        if (row.kind === 'body-state') {
          if ((row.direction === 'request' || row.direction === 'response') &&
              UNSAVED_BODY_STATES.has(row.state)) {
            const key = `${id}:${row.direction}`;
            if (bodyStates.size < MAX_RECORDING_BODY_STATES || bodyStates.has(key))
              bodyStates.set(key, { state: row.state as UnsavedBody['state'] });
          }
          continue;
        }
        if (typeof row.segmentId !== 'number' || !Number.isSafeInteger(row.segmentId) ||
            !journalTime(row.startedAtMs)) continue;
        const group = (row.type === 'document' || row.withinLoad) && row.loadSequence !== undefined
          ? RecordingNetworkGroup.Load : RecordingNetworkGroup.Unassigned;
        const entry = cleanEntry({ ...row, group }, steps);
        if (entry && (journalRows.has(id) || journalRows.size < MAX_RECORDING_ROWS)) {
          journalRows.set(id, {
            entry, segmentId: row.segmentId, startedAtMs: row.startedAtMs,
            responseAtMs: journalTime(row.responseAtMs) ? row.responseAtMs : undefined,
            terminalAtMs: journalTime(row.terminalAtMs) ? row.terminalAtMs : undefined,
          });
        }
      } catch {
        // Continue with the complete, valid rows; the resulting recording is partial.
      }
    }
    const committedRows = [...journalRows].flatMap(([id, row]) => {
      const cutoff = cutoffs.get(row.segmentId);
      if (cutoff && row.startedAtMs > cutoff.endedAtMs) return [];
      const entry = { id, ...row.entry };
      if (cutoff && !cutoff.grace) {
        if (row.terminalAtMs !== undefined && row.terminalAtMs > cutoff.endedAtMs) {
          entry.outcome = 'unfinished';
          delete entry.failure;
        }
        if (row.responseAtMs !== undefined && row.responseAtMs > cutoff.endedAtMs) delete entry.status;
      }
      return keepRecordingNetworkEvidence(entry) ? [entry] : [];
    });
    if (!steps.length && !committedRows.length) throw new Error('No staged recording evidence');
    const capture: RecordingCapture = {
      directory, sourceSessionId: binding.sourceSessionId,
      operations: Promise.resolve(), pendingRows: [], observedIds: new Set(),
      bodies: bodyStates, bodyBytes: 0, stagingFailed: true,
    };
    const rows: FileRequest[] = [];
    for (const row of committedRows) {
      for (const direction of ['request', 'response'] as const) {
        if ((direction === 'response' && row.outcome === 'unfinished') ||
            capture.bodies.has(`${row.id}:${direction}`)) continue;
        try {
          const metadata = parseJson<BodyMetadata>(
            await readRecordingFile(directory, stagedBodyMetadata(row.id, direction), MAX_REQUEST_ROW),
          );
          if (metadata.state === 'saved' && (metadata.format === 'json' || metadata.format === 'form') &&
              typeof metadata.sha256 === 'string' && /^[a-f0-9]{64}$/.test(metadata.sha256))
            capture.bodies.set(`${row.id}:${direction}`, metadata);
        } catch {
          // No completed body is available for this direction.
        }
      }
      rows.push({
        ...row,
        requestBody: await this.publishBody(capture, row.id, 'request'),
        responseBody: await this.publishedResponseBody(capture, row.id, row.outcome),
      });
    }
    return this.publish(directory, {
      id: directory.id, sessionId: binding.sourceSessionId, title: '', note: '', profile: binding.profile ?? 'embedded',
      startedAt: binding.startedAt, steps, images: [],
    }, steps, rows, true);
  }
}
