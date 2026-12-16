import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { TextDecoder } from 'node:util';

import { demoLimit, type BrowserExchange, type BrowserStep } from '../../../shared/browser/browser.js';
import { RecordingAction, type BrowserRecordingTarget } from '../../../shared/browser/browser-recording-guest.js';
import { isSensitiveRecordingField, sanitizeRecordingText } from '../../../shared/browser/recording-privacy.js';
import { browserRecordingDirectory, devBrowserRecordingReference } from '../../../shared/browser/recording-reference.js';
import {
  recordingNetworkBodyLimit, recordingNetworkTotalBodyLimit,
  type RecordingBody, type RecordingBodyDirection, type RecordingExchangeBodies,
} from '../../../shared/browser/recording-network.js';
import type { createBrowserWorkspaceFiles } from '../agent/browser-workspace-files.js';
import {
  eligibleRecordedBodies, readWorkspaceRecordingFile, recordingArtifactMethods, reviewedRecordingStep, selectedBodies, selectRequest,
  type BrowserRecordingArtifact,
} from './browser-recording-artifact.js';
import { sanitizeRecordingBody } from './browser-recording-body.js';
import { networkAddress } from './browser-evidence.js';

type Files = ReturnType<typeof createBrowserWorkspaceFiles>;
type DiskObject = Record<string, unknown>;
type DiskFile = { path: string; contents: Buffer };
type ReadFile = (path: string, limit: number, hash?: unknown) => Promise<Buffer>;
type BodyFormat = 'json' | 'form';
type LineRange = { firstLine: number; count: number };
type FilePosition = { line: number; offset: number; length: number; sha256: string };

const requestId = /^req-[0-9]{6}$/u;
const fileLimit = 24 * 1024 * 1024;
const lineLimit = 16 * 1024;
const requestLimit = 5000;
const decoder = new TextDecoder('utf-8', { fatal: true });
const operationActions = new Set<string>(Object.values(RecordingAction));
const loadActions = new Set<string>([RecordingAction.Navigate, RecordingAction.OpenTab]);
const linkedActions = new Set<string>([
  RecordingAction.Click, RecordingAction.DoubleClick, RecordingAction.Input, RecordingAction.Select, RecordingAction.Key,
]);
const savedStates = new Set<string>(['empty', 'unavailable', 'too-large', 'unsupported']);
const failureMap = new Map<string, BrowserExchange['failure']>([
  ['dns', 'dns'], ['tls', 'tls'], ['timeout', 'timeout'], ['blocked', 'blocked'], ['cors', 'blocked'], ['other', 'other'],
]);

const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const jsonFile = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const numbered = (prefix: string, id: number) => prefix + String(id).padStart(6, '0');
const bodyPath = (id: string, direction: RecordingBodyDirection, format: BodyFormat) =>
  'network/bodies/' + id + '.' + direction + (format === 'json' ? '.json' : '.form.txt');
const baseSteps = 'steps.json';
const baseRequests = 'network/requests.jsonl';
const baseIndex = 'network/index.json';

function object(value: unknown): DiskObject {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as DiskObject;
  throw new Error('Invalid recording document.');
}

function parseFile(value: Buffer): DiskObject {
  return object(JSON.parse(decoder.decode(value)));
}

function stringId(value: unknown): string {
  if (typeof value === 'string' && value.length > 0 && value.length <= 80 && !/[\p{Cc}]/u.test(value)) return value;
  throw new Error('Invalid recording identifier.');
}

function httpUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 8192) return;
  const url = URL.parse(value);
  if (url && !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:')) return url;
}

function revisionFile(value: unknown, stem: string, original: string, revision: string, extension: string) {
  if (value === stem + original) return original;
  const alternate = 'revisions/' + revision + '.' + extension;
  if (value === stem + alternate) return alternate;
  throw new Error('Unexpected recording file path.');
}

function importedSteps(rows: unknown[], protectedAddress: (address: string) => boolean) {
  const byOriginalId = new Map<string, { step: BrowserStep; page: string; origin?: string }>();
  for (const item of rows) {
    const row = object(item);
    const key = stringId(row.id);
    const page = stringId(row.pageId);
    if (byOriginalId.has(key) || typeof row.action !== 'string' || !operationActions.has(row.action))
      throw new Error('Invalid recording step.');
    const url = httpUrl(row.url);
    const protectedPage = url && protectedAddress(url.href);
    const target = row.target && typeof row.target === 'object' ? row.target as BrowserRecordingTarget : undefined;
    const sensitive = row.sensitive === true || !!protectedPage || isSensitiveRecordingField(
      [target?.tag, target?.role, target?.name, target?.selector, target?.html].filter(value => typeof value === 'string').join(' '));
    const step: BrowserStep = {
      id: byOriginalId.size + 1, kind: row.action as BrowserStep['kind'],
      address: protectedPage ? '' : url?.href ?? '', text: protectedPage ? '' : sanitizeRecordingText(row.title, 400),
      ...(sensitive ? { sensitive: true } : {
        target, value: typeof row.value === 'string' ? row.value : undefined,
        interaction: row.interaction as BrowserStep['interaction'],
      }),
      note: protectedPage ? undefined : sanitizeRecordingText(row.note, 2000),
    };
    byOriginalId.set(key, { step, page, ...(url && !protectedPage && { origin: url.origin }) });
  }
  return byOriginalId;
}

async function importedBody(
  record: DiskObject, id: string, direction: RecordingBodyDirection, stem: string,
  allow: boolean, read: ReadFile, budget: { bytes: number },
): Promise<RecordingBody> {
  const { state, format, file, sha256 } = object(record[direction + 'Body']);
  if (state !== 'saved') {
    return typeof state === 'string' && savedStates.has(state) ? { state: state as 'empty' | 'unavailable' | 'too-large' | 'unsupported' }
      : { state: state === 'budget' ? 'too-large' : 'unavailable' };
  }
  if (!allow) return { state: 'protected' };
  if (format !== 'json' && format !== 'form') return { state: 'unsupported' };
  if (budget.bytes >= recordingNetworkTotalBodyLimit) return { state: 'too-large' };
  const relative = bodyPath(id, direction, format);
  if (file !== stem + relative || typeof sha256 !== 'string') return { state: 'unavailable' };
  try {
    const bytes = await read(relative, recordingNetworkBodyLimit, sha256);
    const safe = sanitizeRecordingBody(decoder.decode(bytes), format);
    if (safe.state !== 'saved') return safe;
    const size = Buffer.byteLength(safe.text);
    if (budget.bytes + size > recordingNetworkTotalBodyLimit) return { state: 'too-large' };
    budget.bytes += size;
    return safe;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'BROWSER_FILE_CONTEXT_CHANGED') throw error;
    return { state: 'unavailable' };
  }
}

/** Open an explicitly selected foreign recording without registering it as a native revision. */
export async function openDevBrowserRecording(
  workspace: Pick<Files, 'prepareInputs'>, path: string, protectedAddress: (address: string) => boolean,
): Promise<BrowserRecordingArtifact | undefined> {
  const reference = devBrowserRecordingReference(path);
  if (!reference) return;
  const { recordingId, revision } = reference;
  const stem = browserRecordingDirectory + '/' + recordingId + '/';
  const read: ReadFile = async (name, limit, expected) => {
    const bytes = await readWorkspaceRecordingFile(workspace, stem + name, limit);
    if (expected !== undefined && digest(bytes) !== expected) throw new Error('Recording integrity check failed.');
    return bytes;
  };
  try {
    const revisionBytes = await read('revisions/' + revision + '.json', lineLimit);
    const { revision: actual, steps: stepFile, network, ...material } = parseFile(revisionBytes);
    const { schemaVersion, manifestSha256, stepCount, requestCount } = material;
    if (schemaVersion !== 1 || material.recordingId !== recordingId || actual !== revision ||
        revision !== 'rev-' + digest(jsonFile(material)).slice(0, 12) ||
        typeof manifestSha256 !== 'string' || typeof material.title !== 'string') return;
    const manifest = parseFile(await read('manifest.json', fileLimit, manifestSha256));
    if (manifest.schemaVersion !== 1 || manifest.recordingId !== recordingId) return;

    const files = object(material.files);
    const networkFiles = object(network);
    if (![files.steps, files.index, files.requests].every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/u.test(hash))) return;
    const rawSteps = parseFile(await read(revisionFile(stepFile, stem, baseSteps, revision, 'steps.json'), fileLimit, files.steps)).steps;
    if (!Array.isArray(rawSteps) || rawSteps.length !== stepCount || rawSteps.length > demoLimit.steps) return;
    const indexFile = revisionFile(networkFiles.index, stem, baseIndex, revision, 'index.json');
    const requestsFile = revisionFile(networkFiles.requests, stem, baseRequests, revision, 'requests.jsonl');
    const index = object(parseFile(await read(indexFile, fileLimit, files.index)).byRequest);
    const rawRequests = await read(requestsFile, fileLimit, files.requests);
    const stepMap = importedSteps(rawSteps, protectedAddress);
    const steps = [...stepMap.values()];
    const ids = new Set(steps.map(({ step }) => step.id));
    const pageOrigins = new Map<string, Set<string>>();
    for (const { page, origin } of steps) {
      if (!origin) continue;
      const origins = pageOrigins.get(page) ?? new Set<string>();
      origins.add(origin);
      pageOrigins.set(page, origins);
    }
    const requests: BrowserExchange[] = [];
    const bodies = new Map<number, RecordingExchangeBodies>();
    const sites = new Map<string, number>();
    const seen = new Set<string>();
    const budget = { bytes: 0 };
    for (let offset = 0; offset < rawRequests.length;) {
      const end = rawRequests.indexOf(10, offset);
      if (seen.size >= requestLimit || end <= offset || end - offset > lineLimit) return;
      const line = rawRequests.subarray(offset, end);
      const row = parseFile(line);
      const key = stringId(row.id);
      if (seen.has(key) || !requestId.test(key)) return;
      const position = object(index[key]);
      if (position.line !== seen.size + 1 || position.offset !== offset ||
          position.length !== line.length || position.sha256 !== digest(line)) return;
      seen.add(key);
      offset = end + 1;
      const url = httpUrl(row.url);
      if (!url) return;
      if (protectedAddress(url.href)) continue;
      const page = stringId(row.pageId);
      const step = typeof row.stepId === 'string' ? stepMap.get(row.stepId) : undefined;
      const origins = pageOrigins.get(page);
      const origin = step?.page === page ? step.origin : origins?.size === 1 ? [...origins][0] : undefined;
      if (!sites.has(page)) sites.set(page, sites.size + 1);
      const stepId = step?.page === page && !step.step.sensitive ? step.step.id : undefined;
      const { status, outcome } = row;
      const method = typeof row.method === 'string' && recordingArtifactMethods.has(row.method) ? row.method : 'OTHER';
      const exchange: BrowserExchange = {
        id: steps.length + seen.size, step: stepId, site: sites.get(page)!, method, milliseconds: 0,
        status: typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0,
        address: url.href, crossOrigin: origin && url.origin !== origin ? true : undefined,
        resource: row.type === 'document' ? 'document' : 'api',
        outcome: outcome === 'canceled' ? 'cancelled' :
          outcome === 'complete' || outcome === 'failed' || outcome === 'redirected' ? outcome : undefined,
        failure: typeof row.failure === 'string' ? failureMap.get(row.failure) : undefined,
      };
      const allow = origin === url.origin && outcome !== 'redirected' && eligibleRecordedBodies(exchange);
      const request = await importedBody(row, key, 'request', stem, allow, read, budget);
      const response = await importedBody(row, key, 'response', stem, allow, read, budget);
      bodies.set(exchange.id, { request, response });
      requests.push({
        ...selectRequest({ ...exchange, address: networkAddress(url) }, ids),
        bodies: { request: request.state, response: response.state },
      });
    }
    if (seen.size !== requestCount || Object.keys(index).length !== seen.size) return;
    await read('revisions/' + revision + '.json', lineLimit, digest(revisionBytes));
    return {
      title: sanitizeRecordingText(material.title, 160), note: sanitizeRecordingText(material.note, 2000),
      steps: steps.map(({ step }) => reviewedRecordingStep(step, ids)), requests, bodies,
    };
  } catch { return; }
}

type DevRequest = {
  id: string; pageId: string; stepId?: string; group: 'action' | 'unassigned' | 'load'; loadSequence?: number;
  type: 'document' | 'xhr'; method: string; url: string; outcome: string; status?: number; failure?: string;
  requestBody: object; responseBody: object;
};

function exportNetworkFiles(rows: DevRequest[]) {
  const groups = new Map<string, DevRequest[]>();
  for (const row of rows) {
    const key = row.stepId ? 'step:' + row.stepId : row.group === 'load' ? 'load:' + row.pageId + ':1' : 'other';
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const byStep: Record<string, LineRange> = {};
  const byLoad: Record<string, LineRange> = {};
  const other: LineRange[] = [];
  const byRequest: Record<string, FilePosition> = {};
  const lines: Buffer[] = [];
  let offset = 0;
  for (const [key, group] of groups) {
    const range = { firstLine: lines.length + 1, count: group.length };
    if (key.startsWith('step:')) byStep[key.slice(5)] = range;
    else if (key.startsWith('load:')) byLoad[key.slice(5)] = range;
    else other.push(range);
    for (const row of group) {
      const line = Buffer.from(JSON.stringify(row) + '\n');
      const data = line.subarray(0, -1);
      if (data.length > lineLimit) throw new Error('Recording request is too large.');
      byRequest[row.id] = { line: lines.length + 1, offset, length: data.length, sha256: digest(data) };
      offset += line.length;
      lines.push(line);
    }
  }
  return { requests: Buffer.concat(lines), index: jsonFile({ byStep, byLoad, other, byRequest }), byStep };
}

/** Write the portable Dev layout, with the consumer-visible revision entry published last. */
export async function publishDevBrowserRecording(
  workspace: Pick<Files, 'reserveOutputDirectory'>, recording: BrowserRecordingArtifact, protectedAddress: (address: string) => boolean,
): Promise<string> {
  if (recording.steps.length > demoLimit.steps || recording.requests.length > requestLimit)
    throw new Error('Recording exceeds export limits.');
  const recordingId = 'rec-' + randomBytes(5).toString('hex');
  const stem = browserRecordingDirectory + '/' + recordingId + '/';
  const output: DiskFile[] = [];
  const selected = new Set(recording.steps.map(step => step.id));
  const pageIds = new Map<string, string>();
  const pageFor = (origin: string) => {
    const existing = pageIds.get(origin);
    if (existing) return existing;
    const pageId = numbered('page-', pageIds.size + 1);
    pageIds.set(origin, pageId);
    return pageId;
  };
  const stepRows = new Map<number, { id: string; pageId: string; url: string; title: string; action: string;
    sensitive?: true; target?: BrowserRecordingTarget; value?: string; note?: string; interaction?: BrowserStep['interaction'] }>();
  for (const original of recording.steps) {
    if (original.kind === 'picture' || protectedAddress(original.address)) continue;
    const step = reviewedRecordingStep(original, selected);
    const action = step.kind === 'page' ? RecordingAction.Navigate : step.kind === 'note' ? RecordingAction.Observe : step.kind;
    const url = httpUrl(step.address);
    stepRows.set(step.id, {
      id: numbered('step-', stepRows.size + 1), pageId: pageFor(url?.origin ?? ''), action, url: step.address,
      title: step.text, sensitive: step.sensitive ? true : undefined, value: step.value, interaction: step.interaction,
      target: step.target, note: step.note || (step.kind === 'note' ? step.text : undefined),
    });
  }
  const budget = { bytes: 0 };
  const rows: DevRequest[] = [];
  for (const row of recording.requests) {
    const url = httpUrl(row.address);
    if (!url || protectedAddress(url.href) || !recordingArtifactMethods.has(row.method)) continue;
    const id = numbered('req-', rows.length + 1);
    const type = row.resource === 'document' ? 'document' : 'xhr';
    const step = row.step === undefined ? undefined : stepRows.get(row.step);
    const actions = type === 'document' ? loadActions : linkedActions;
    const linked = step && !step.sensitive && actions.has(step.action) ? step : undefined;
    const bodies = selectedBodies(row, recording.bodies?.get(row.id), budget);
    const store = (direction: RecordingBodyDirection) => {
      const body = bodies?.[direction];
      if (body?.state !== 'saved') {
        return { state: !body || body.state === 'protected' ? 'unavailable' : body.state };
      }
      const path = bodyPath(id, direction, body.format);
      const contents = Buffer.from(body.text);
      output.push({ path, contents });
      return { state: body.state, format: body.format, sha256: digest(contents), file: stem + path };
    };
    rows.push({
      id, type, pageId: linked?.pageId ?? pageFor(url.origin), stepId: linked?.id,
      group: type === 'document' ? 'load' : linked ? 'action' : 'unassigned',
      ...(type === 'document' && { loadSequence: 1 }),
      method: row.method, url: new URL(networkAddress(url)).href,
      outcome: row.outcome === 'cancelled' ? 'canceled' : row.outcome ?? 'unfinished',
      ...(row.status >= 100 && row.status <= 599 && { status: row.status }),
      ...(row.failure && { failure: row.failure === 'connection' ? 'other' : row.failure }),
      requestBody: store('request'), responseBody: store('response'),
    });
  }
  if (!stepRows.size && !rows.length) throw new Error('No recording evidence to export.');
  const steps = jsonFile({ steps: [...stepRows.values()].map(step => ({ ...step, at: 0 })) });
  const network = exportNetworkFiles(rows);
  const files = { steps: digest(steps), index: digest(network.index), requests: digest(network.requests) };
  const title = sanitizeRecordingText(recording.title, 160);
  const note = sanitizeRecordingText(recording.note, 2000);
  const exportedAt = Date.now();
  const stepCounts = Object.fromEntries(Object.entries(network.byStep).map(([step, range]) => [step, range.count]));
  const manifest = jsonFile({
    schemaVersion: 1, recordingId, title, startedAt: exportedAt, finishedAt: exportedAt, stepCount: stepRows.size,
    requestCount: rows.length, stepCounts, otherCount: rows.length - Object.values(stepCounts).reduce((a, b) => a + b, 0),
    omittedCount: recording.requests.length - rows.length, files,
  });
  const material = {
    schemaVersion: 1, recordingId, manifestSha256: digest(manifest), title, note,
    stepCount: stepRows.size, requestCount: rows.length, files,
  };
  const revision = 'rev-' + digest(jsonFile(material)).slice(0, 12);
  const revisionPath = 'revisions/' + revision + '.json';
  output.push(
    { path: baseSteps, contents: steps },
    { path: baseRequests, contents: network.requests },
    { path: baseIndex, contents: network.index },
    { path: 'manifest.json', contents: manifest },
    { path: revisionPath, contents: jsonFile({
      ...material, revision, steps: stem + baseSteps, network: { index: stem + baseIndex, requests: stem + baseRequests },
    }) },
  );
  if (output.some(file => file.contents.length > fileLimit)) throw new Error('Recording export is too large.');

  const destination = workspace.reserveOutputDirectory(stem.slice(0, -1));
  try {
    for (const entry of output) {
      const stage = destination.prepare(entry.path).stage();
      try {
        await writeFile(stage.file, entry.contents, { flag: 'wx' });
        stage.publish();
      } finally {
        stage.dispose();
      }
    }
    return stem + revisionPath;
  } catch (error) {
    destination.discardIfEmpty();
    throw error;
  }
}
