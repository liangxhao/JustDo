import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, writeFile } from 'node:fs/promises';

import { demoLimit, type BrowserExchange, type BrowserStep } from '../../../shared/browser/browser.js';
import { RecordingAction, type BrowserRecordingTarget } from '../../../shared/browser/browser-recording-guest.js';
import { parseElementDetails, parseInteraction, RecordingDetailLimits } from '../../../shared/browser/recording-details.js';
import {
  type RecordingBody, type RecordingExchangeBodies, recordingNetworkTotalBodyLimit,
} from '../../../shared/browser/recording-network.js';
import { sanitizeRecordingLocation, sanitizeRecordingText } from '../../../shared/browser/recording-privacy.js';
import { browserRecordingDirectory, browserRecordingReference } from '../../../shared/browser/recording-reference.js';
import type { createBrowserWorkspaceFiles } from '../agent/browser-workspace-files.js';
import { sameFileVersion } from '../../storage/preview-file.js';
import { sanitizeRecordingBody } from './browser-recording-body.js';
import { protectedRecordingBodyRoute, recordingNetworkMethods } from './browser-evidence.js';

const lineage = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const artifactByteLimit = 8 * 1024 * 1024;
// The Harness read tool truncates individual lines at 2,000 characters.
const artifactLineLimit = 1600;
const artifactVersion = 2;
const actionKinds = new Set<string>(['page', 'note', 'picture', ...Object.values(RecordingAction)]);
const outcomes = new Set(['complete', 'failed', 'cancelled', 'redirected']);
const failures = new Set(['dns', 'tls', 'timeout', 'blocked', 'connection', 'other']);
const bodyStates = new Set(['empty', 'unavailable', 'too-large', 'protected', 'unsupported']);
export const recordingArtifactMethods = new Set([...recordingNetworkMethods, 'CONNECT', 'TRACE', 'OTHER']);

export type BrowserRecordingArtifact = {
  id?: string;
  title: string;
  note?: string;
  steps: readonly BrowserStep[];
  requests: readonly BrowserExchange[];
  bodies?: ReadonlyMap<number, RecordingExchangeBodies>;
};

function stepTarget(target: BrowserRecordingTarget | undefined, sensitive: boolean): Partial<BrowserRecordingTarget> | undefined {
  if (!target) return;
  const tag = sanitizeRecordingText(target.tag, 40);
  if (sensitive) return { tag };
  const selector = sanitizeRecordingText(target.selector, RecordingDetailLimits.selector);
  return {
    ...parseElementDetails(target), tag, role: sanitizeRecordingText(target.role, 40), name: sanitizeRecordingText(target.name, 160),
    ...(selector === target.selector && selector && { selector }),
    ...(target.html && { html: sanitizeRecordingText(target.html, RecordingDetailLimits.html) }),
    ...(target.frameUrl && { frameUrl: sanitizeRecordingLocation(target.frameUrl) }),
  };
}

function selectStep(step: BrowserStep, selected: ReadonlySet<number>) {
  const sensitive = step.sensitive === true;
  return {
    id: step.id,
    kind: step.kind,
    address: sanitizeRecordingLocation(step.address),
    text: sensitive ? '' : sanitizeRecordingText(step.text, 400),
    ...(step.note && { note: sanitizeRecordingText(step.note, 2000) }),
    ...(sensitive && { sensitive }),
    target: stepTarget(step.target, sensitive),
    ...(!sensitive && step.value !== undefined && { value: sanitizeRecordingText(step.value, 2000) }),
    ...(!sensitive && step.interaction && { interaction: parseInteraction(step.interaction) }),
    ...(step.captureFor !== undefined && selected.has(step.captureFor) && { captureFor: step.captureFor }),
    ...(step.relatedStep !== undefined && selected.has(step.relatedStep) && { relatedStep: step.relatedStep }),
  };
}

export function selectRequest(row: BrowserExchange, selected: ReadonlySet<number>) {
  const address = row.address?.split(/[?#]/u, 1)[0];
  return {
    id: row.id, site: row.site, method: row.method, status: row.status, milliseconds: row.milliseconds,
    ...(row.step !== undefined && selected.has(row.step) && { step: row.step }),
    ...(address && { address: sanitizeRecordingLocation(address) }),
    resource: row.resource, outcome: row.outcome, failure: row.failure, crossOrigin: row.crossOrigin,
  };
}

function readBody(value: unknown): RecordingBody | undefined {
  if (!value || typeof value !== 'object') return;
  const body = value as { state?: RecordingBody['state']; format?: string; text?: unknown };
  if (body.state === 'saved' && (body.format === 'json' || body.format === 'form')) {
    const text = unpackText(body.text);
    if (text !== undefined) return sanitizeRecordingBody(text, body.format);
  }
  if (body.state && bodyStates.has(body.state)) return { state: body.state as Exclude<RecordingBody['state'], 'saved'> };
}

export function eligibleRecordedBodies(row: BrowserExchange) {
  if (row.crossOrigin || row.status === 401 || row.status === 407 || !row.address || !recordingNetworkMethods.has(row.method)) return false;
  const url = URL.parse(row.address);
  return !!url && !protectedRecordingBodyRoute(url);
}

export function selectedBodies(
  row: BrowserExchange, evidence: RecordingExchangeBodies | undefined, budget: { bytes: number },
) {
  if (!evidence) return;
  const bodies: RecordingExchangeBodies = {};
  const eligible = eligibleRecordedBodies(row);
  for (const direction of ['request', 'response'] as const) {
    const body = readBody(evidence[direction]);
    if (!body) continue;
    if (body.state !== 'saved') { bodies[direction] = body; continue; }
    if (!eligible) { bodies[direction] = { state: 'protected' }; continue; }
    const bytes = Buffer.byteLength(body.text);
    if (budget.bytes + bytes > recordingNetworkTotalBodyLimit) bodies[direction] = { state: 'too-large' };
    else {
      budget.bytes += bytes;
      bodies[direction] = body;
    }
  }
  return bodies;
}

export function reviewedRecordingStep(step: BrowserStep, stepIds: ReadonlySet<number>): BrowserStep {
  const clean = selectStep(step, stepIds);
  const target = clean.target;
  return {
    ...clean, target: target && { ...target, tag: target.tag ?? '', role: target.role ?? '',
      name: target.name ?? '', selector: target.selector ?? '' },
  };
}

type ReadRange = { offset: number; limit: number };

function rangeFrom(lines: string[], start: number): ReadRange {
  return { offset: start + 1, limit: lines.length - start };
}

function appendTextChunks(lines: string[], text: string, indent: string) {
  const chunkLimit = artifactLineLimit - indent.length - 3;
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + chunkLimit, text.length);
    let chunk: string;
    while (true) {
      // Keep surrogate pairs together, including at boundaries in escaped bodies.
      if (end < text.length && (text.codePointAt(end - 1) ?? 0) > 0xffff) end--;
      chunk = JSON.stringify(text.slice(start, end));
      if (chunk.length <= chunkLimit) break;
      end = start + Math.floor((end - start) / 2);
    }
    lines.push(indent + chunk + (end < text.length ? ',' : ''));
    start = end;
  }
}

function appendRecord(lines: string[], value: object, indent: string, key: string, suffix: string): ReadRange {
  const start = lines.length;
  const text = JSON.stringify(value);
  if (indent.length + key.length + text.length + suffix.length <= artifactLineLimit) {
    lines.push(indent + key + text + suffix);
  } else {
    lines.push(indent + key + '[');
    appendTextChunks(lines, text, indent + '  ');
    lines.push(indent + ']' + suffix);
  }
  return rangeFrom(lines, start);
}

function appendBody(
  lines: string[], direction: 'request' | 'response', body: RecordingBody | undefined, suffix: string,
): ReadRange | undefined {
  if (!body) return;
  if (body.state !== 'saved') return appendRecord(lines, body, '        ', '"' + direction + '": ', suffix);
  const start = lines.length;
  lines.push('        "' + direction + '": { "state": "saved", "format": "' + body.format + '", "text": [');
  appendTextChunks(lines, body.text, '          ');
  lines.push('        ] }' + suffix);
  return rangeFrom(lines, start);
}

function reserveIndex(lines: string[], name: string, count: number): ReadRange {
  lines.push('  "' + name + '": [');
  const start = lines.length;
  for (let i = 0; i < count; i++) lines.push('');
  lines.push('  ],');
  return { offset: start + 1, limit: count };
}

function recordingDocument(recording: BrowserRecordingArtifact, id: string): string {
  const selected = new Set(recording.steps.map(step => step.id));
  const budget = { bytes: 0 };
  const lines = [
    '{',
    '  "version": ' + artifactVersion + ',',
    '  "id": ' + JSON.stringify(id) + ',',
    '  "revision": ' + JSON.stringify(randomUUID()) + ',',
    '  "title": ' + JSON.stringify(sanitizeRecordingText(recording.title, 160)) + ',',
    '  "readGuide": "Read index ranges with offset and limit. Find a step or request by id or address, then read its record or body range. Join text chunks in order. For a record stored as string chunks, join and parse the JSON.",',
  ];
  const header = lines.push('') - 1;
  const steps = reserveIndex(lines, 'stepIndex', recording.steps.length);
  const requests = reserveIndex(lines, 'requestIndex', recording.requests.length);
  let note: ReadRange | undefined;
  if (recording.note) {
    const start = lines.length;
    lines.push('  "note": [');
    appendTextChunks(lines, sanitizeRecordingText(recording.note, 2000), '    ');
    lines.push('  ],');
    note = rangeFrom(lines, start);
  }
  lines[header] = '  "index": ' + JSON.stringify({ note, steps, requests }) + ',';

  lines.push('  "steps": [');
  recording.steps.forEach((step, i) => {
    const suffix = i + 1 < steps.limit ? ',' : '';
    const value = selectStep(step, selected);
    const record = appendRecord(lines, value, '    ', '', suffix);
    lines[steps.offset - 1 + i] = '    ' + JSON.stringify({
      id: value.id, kind: value.kind, text: value.text.slice(0, 180), record,
    }) + suffix;
  });
  lines.push('  ],', '  "requests": [');
  recording.requests.forEach((row, i) => {
    const suffix = i + 1 < requests.limit ? ',' : '';
    const value = selectRequest(row, selected);
    const bodies = selectedBodies(row, recording.bodies?.get(row.id), budget);
    const hasBodies = bodies?.request || bodies?.response;
    lines.push('    {');
    const record = appendRecord(lines, value, '      ', '"record": ', hasBodies ? ',' : '');
    let requestBody: ReadRange | undefined;
    let responseBody: ReadRange | undefined;
    if (hasBodies) {
      lines.push('      "bodies": {');
      requestBody = appendBody(lines, 'request', bodies.request, bodies.response ? ',' : '');
      responseBody = appendBody(lines, 'response', bodies.response, '');
      lines.push('      }');
    }
    lines.push('    }' + suffix);
    const { id, step, method, status, address } = value;
    lines[requests.offset - 1 + i] = '    ' + JSON.stringify({
      id, step, method, status, address: address?.slice(0, 220), record, requestBody, responseBody,
    }) + suffix;
  });
  lines.push('  ]', '}', '');
  return lines.join('\n');
}

function unpackText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every(chunk => typeof chunk === 'string')) return value.join('');
}

function unpackRecord(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const text = unpackText(value);
  return text === undefined ? undefined : JSON.parse(text);
}

/** Publish only the user's reviewed recording subset using the current workspace write lease. */
export async function publishBrowserRecording(
  workspace: Pick<ReturnType<typeof createBrowserWorkspaceFiles>, 'prepareOutput'>,
  recording: BrowserRecordingArtifact,
): Promise<string> {
  if (recording.steps.length > demoLimit.steps || recording.requests.length > demoLimit.requests)
    throw new Error('The browser recording exceeds the workspace export limits.');
  const id = recording.id && lineage.test(recording.id) ? recording.id : randomUUID();
  const text = recordingDocument(recording, id);
  if (Buffer.byteLength(text) > artifactByteLimit) throw new Error('The browser recording export is too large.');

  const filename = 'rev-' + createHash('sha256').update(text).digest('hex') + '.json';
  const output = workspace.prepareOutput(browserRecordingDirectory + '/rec-' + id + '/revisions/' + filename, filename);
  const stage = output.stage();
  try {
    await writeFile(stage.file, text, { encoding: 'utf8', flag: 'wx' });
    stage.publish();
    return output.path;
  } finally {
    stage.dispose();
  }
}

function readRecordingDocument(data: unknown, id: string): BrowserRecordingArtifact | undefined {
  if (!data || typeof data !== 'object') return;
  const value = data as { version?: unknown; id?: unknown; title?: unknown; note?: unknown; steps?: unknown; requests?: unknown };
  if (value.version !== artifactVersion || value.id !== id || typeof value.title !== 'string' ||
      !Array.isArray(value.steps) || value.steps.length > demoLimit.steps ||
      !Array.isArray(value.requests) || value.requests.length > demoLimit.requests) return;
  const seen = new Set<number>();
  const validId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && !seen.has(id);
  const steps: BrowserStep[] = [];
  for (const item of value.steps as unknown[]) {
    const record = unpackRecord(item);
    if (!record || typeof record !== 'object') return;
    const step = record as BrowserStep;
    if (!validId(step.id) || !actionKinds.has(step.kind) || typeof step.address !== 'string' || typeof step.text !== 'string') return;
    seen.add(step.id);
    // Screenshot bytes live in the confirmed image attachments, not the portable recording file.
    if (step.kind !== 'picture') steps.push(step);
  }
  const stepIds = new Set(steps.map(step => step.id));
  const requests: BrowserExchange[] = [];
  const bodies = new Map<number, RecordingExchangeBodies>();
  const budget = { bytes: 0 };
  for (const item of value.requests as unknown[]) {
    if (!item || typeof item !== 'object') return;
    const { record, bodies: recordedBodies } = item as { record?: unknown; bodies?: RecordingExchangeBodies };
    const data = unpackRecord(record);
    if (!data || typeof data !== 'object') return;
    const row = data as BrowserExchange;
    if (!validId(row.id) || !recordingArtifactMethods.has(row.method) || !Number.isInteger(row.status) || row.status < 0 ||
        row.status >= 600 || !Number.isSafeInteger(row.site) || row.site < 1 ||
        !Number.isFinite(row.milliseconds) || row.milliseconds < 0) return;
    seen.add(row.id);
    const request: BrowserExchange = selectRequest({
      id: row.id, site: row.site, method: row.method, status: row.status, milliseconds: row.milliseconds,
      crossOrigin: row.crossOrigin === true ? true : undefined, step: row.step,
      address: typeof row.address === 'string' ? row.address : undefined,
      resource: row.resource === 'api' || row.resource === 'document' ? row.resource : undefined,
      outcome: row.outcome && outcomes.has(row.outcome) ? row.outcome : undefined,
      failure: row.failure && failures.has(row.failure) ? row.failure : undefined,
    }, stepIds);
    const detail = selectedBodies(request, recordedBodies, budget);
    if (detail) {
      bodies.set(row.id, detail);
      request.bodies = { request: detail.request?.state, response: detail.response?.state };
    }
    requests.push(request);
  }
  return {
    id, title: sanitizeRecordingText(value.title, 160), note: sanitizeRecordingText(unpackText(value.note), 2000),
    steps: steps.map(step => reviewedRecordingStep(step, stepIds)), requests, bodies,
  };
}

/** Open only a complete, immutable revision in the selected workspace. */
export async function openBrowserRecording(
  workspace: Pick<ReturnType<typeof createBrowserWorkspaceFiles>, 'prepareInputs'>, path: string,
): Promise<BrowserRecordingArtifact | undefined> {
  const reference = browserRecordingReference(path);
  if (!reference) return;
  try {
    const text = await readWorkspaceRecordingFile(workspace, reference.path, artifactByteLimit);
    if (createHash('sha256').update(text).digest('hex') !== reference.digest) return;
    return readRecordingDocument(JSON.parse(text.toString('utf8')), reference.recordingId);
  } catch { return; }
}

export async function readWorkspaceRecordingFile(
  workspace: Pick<ReturnType<typeof createBrowserWorkspaceFiles>, 'prepareInputs'>, path: string, limit: number,
) {
  const input = workspace.prepareInputs([path]);
  const file = input.resolve()[0];
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.size > BigInt(limit) ||
        !sameFileVersion(info, await lstat(file, { bigint: true }))) throw new Error('Recording file is unavailable.');
    const bytes = Buffer.alloc(Number(info.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    input.resolve();
    if (length !== Number(info.size) || !sameFileVersion(info, await handle.stat({ bigint: true })))
      throw new Error('Recording file changed.');
    return bytes.subarray(0, length);
  } finally {
    await handle.close();
  }
}
