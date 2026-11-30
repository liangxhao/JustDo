import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BrowserRecordingDraft } from '../../../shared/browser/browserRecording';
import { recordingFileEntryPath } from '../../../shared/browser/browserRecordingFiles';
import type { RecordingNetworkCapturedEntry } from '../../../shared/browser/browserRecordingNetwork';
import { BrowserRecordingFiles, parseRecordingFilesCommand, type RecordingWorkspaceBinding } from './browserRecordingFiles';
import { reserveRecordingDirectory } from './browserRecordingFilesDisk';

const CAPTURE = 'capture-1';
const SESSION = 'session-1';
const OWNER = 24;

function request(id: number): RecordingNetworkCapturedEntry {
  return {
    id: String(id), pageId: 'page-1', stepId: 'step-1', group: 'action', type: 'fetch',
    method: 'POST', origin: 'https://orders.example.test', path: '/api/order', search: `?order=${id}`,
    outcome: 'complete', status: 201,
  };
}

function draft(entries: RecordingNetworkCapturedEntry[]): BrowserRecordingDraft {
  return {
    id: CAPTURE, sessionId: SESSION, profile: 'embedded', title: '新建订单', note: '',
    startedAt: 123, images: [],
    steps: [{ id: 'step-1', pageId: 'page-1', action: 'click', at: 0, title: '订单 🌐', url: 'https://orders.example.test/' }],
    capturedNetwork: { entries, coverage: [], omittedCount: 0 },
  };
}

describe('BrowserRecordingFiles', () => {
  let root: string;
  let workspace: string;
  let otherWorkspace: string;
  let activeWorkspace: string;
  let bindings: Map<string, RecordingWorkspaceBinding>;
  let imports: Map<string, string>;
  let interrupted: Map<string, string | undefined>;
  let files: BrowserRecordingFiles;

  function openStore(allowHomePromotion = false): BrowserRecordingFiles {
    return new BrowserRecordingFiles({
      workspaceForSession: id => id === SESSION || (allowHomePromotion && id === '__home__')
        ? activeWorkspace : otherWorkspace,
      canTransfer: (from, to) => allowHomePromotion && from === '__home__' && to === SESSION,
      getBinding: id => bindings.get(id),
      setBinding: (id, binding) => bindings.set(id, binding),
      getLegacyRecordingId: identity => imports.get(identity),
      setLegacyRecordingId: (identity, id) => imports.set(identity, id),
      getInterruptedRecordingId: id => interrupted.get(id),
      setInterruptedRecordingId: (id, recordingId) => interrupted.set(id, recordingId),
    });
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-recording-files-'));
    workspace = path.join(root, '工作 空间');
    otherWorkspace = path.join(root, 'other');
    await Promise.all([fs.mkdir(workspace), fs.mkdir(otherWorkspace)]);
    activeWorkspace = workspace;
    bindings = new Map();
    imports = new Map();
    interrupted = new Map();
    files = openStore();
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('owns directory reservations exclusively and only retries a conflict', async () => {
    const first = await reserveRecordingDirectory(workspace, () => 'rec-aaaaaaaaaa');
    const candidates = ['rec-aaaaaaaaaa', 'rec-bbbbbbbbbb'];
    const next = vi.fn(() => candidates.shift()!);
    const second = await reserveRecordingDirectory(workspace, next);

    expect(next).toHaveBeenCalledTimes(2);
    expect(first.id).toBe('rec-aaaaaaaaaa');
    expect(second.id).toBe('rec-bbbbbbbbbb');
    expect(path.relative(workspace, second.directory)).toBe(
      path.join('.agent-tasks', 'browser-recordings', second.id),
    );
  });

  it('pages one step across 1,000 rows and verifies the selected body in the sealed version', async () => {
    const capture = draft(Array.from({ length: 1000 }, (_, offset) => request(offset + 1)));
    expect(await files.request(OWNER, { action: 'reserve', sessionId: SESSION, captureId: CAPTURE })).toEqual({ status: 'reserved' });
    expect(files.isReserved(OWNER, CAPTURE)).toBe(true);
    await files.putBody(OWNER, CAPTURE, '1000', 'response', {
      state: 'saved', format: 'json', text: '{"订单号":9007199254740993}',
    });
    const archive = await files.request(OWNER, { action: 'archive', sessionId: SESSION, captureId: CAPTURE, draft: capture });
    expect(archive.status).toBe('archived');
    if (archive.status !== 'archived') throw new Error('Missing archive');
    expect(archive.artifact).toMatchObject({ requestCount: 1000, stepCounts: { 'step-1': 1000 } });
    const id = archive.artifact.recordingId;
    const page = await files.request(OWNER, {
      action: 'list', sessionId: SESSION, recordingId: id, stepId: 'step-1', offset: 999,
    });
    expect(page).toMatchObject({
      status: 'listed', rows: [{ id: 'req-001000', responseBody: { state: 'saved', format: 'json' } }],
    });
    expect(JSON.stringify(page)).not.toContain('9007199254740993');
    files.release(OWNER, CAPTURE);

    const reviewed = { ...capture, capturedNetwork: undefined, recordingArtifact: {
      ...archive.artifact, include: true, selections: { 'req-000001': false },
      addressModes: { 'req-001000': 'without-query' as const },
    } };
    const prepared = await files.request(OWNER, { action: 'prepare', sessionId: SESSION, draft: reviewed });
    expect(prepared.status).toBe('prepared');
    if (prepared.status !== 'prepared') throw new Error('Missing revision');
    const { reference } = prepared;
    expect(reference.requestCount).toBe(999);
    const version = JSON.parse(await fs.readFile(path.join(workspace, recordingFileEntryPath(reference)), 'utf8'));
    expect(version.revision).toBe(reference.revision);
    const diskRows = (await fs.readFile(path.join(workspace, version.network.requests), 'utf8')).trimEnd().split('\n');
    expect(diskRows).toHaveLength(999);
    const lastDiskRow = JSON.parse(diskRows.at(-1)!);
    expect(lastDiskRow.responseBody).toMatchObject({
      file: `.agent-tasks/browser-recordings/${id}/network/bodies/req-001000.response.json`,
    });
    expect(await fs.readFile(path.join(workspace, lastDiskRow.responseBody.file), 'utf8'))
      .toBe('{"订单号":9007199254740993}');
    const comparison = await files.request(OWNER, { action: 'prepare', sessionId: SESSION, draft: reviewed });
    expect(comparison).toEqual(prepared);
    const last = await files.request(OWNER, {
      action: 'list', sessionId: SESSION, recordingId: id, revision: reference.revision,
      stepId: 'step-1', offset: 998,
    });
    expect(last).toMatchObject({ status: 'listed', rows: [{ id: 'req-001000' }] });
    expect(JSON.stringify(last)).not.toContain('?order=1000');
    expect(JSON.stringify(last)).not.toContain('.agent-tasks');
    expect(await files.request(OWNER, {
      action: 'body', sessionId: SESSION, recordingId: id, revision: reference.revision,
      requestId: 'req-001000', direction: 'response',
    })).toEqual({ status: 'body', body: { state: 'saved', format: 'json', text: '{"订单号":9007199254740993}' } });
    expect(await files.request(OWNER, {
      action: 'body', sessionId: SESSION, recordingId: id, revision: reference.revision,
      requestId: 'req-000001', direction: 'response',
    })).toEqual({ status: 'unavailable' });
    expect(await files.request(OWNER, {
      action: 'prepare', sessionId: SESSION, draft: { ...reviewed, steps: [{ ...capture.steps[0], value: 'changed' }] },
    })).toEqual({ status: 'empty' });
    activeWorkspace = otherWorkspace;
    expect(await files.request(OWNER, { action: 'prepare', sessionId: SESSION, draft: reviewed }))
      .toEqual({ status: 'unavailable' });
    expect(await openStore().request(OWNER, {
      action: 'inspect', sessionId: SESSION, recordingId: id, revision: reference.revision,
    })).toMatchObject({ status: 'inspected', artifact: { requestCount: 999 } });
    expect(await files.request(OWNER, { action: 'inspect', sessionId: 'other', recordingId: id }))
      .toEqual({ status: 'unavailable' });
    const entry = path.join(workspace, recordingFileEntryPath(reference));
    const saved = JSON.parse(await fs.readFile(entry, 'utf8'));
    await fs.writeFile(entry, JSON.stringify({ ...saved, network: { ...saved.network, requests: '../../other.txt' } }));
    expect(await files.request(OWNER, {
      action: 'inspect', sessionId: SESSION, recordingId: id, revision: reference.revision,
    })).toEqual({ status: 'unavailable' });
  });

  it('recovers only complete staged evidence through the bound workspace after an interruption', async () => {
    await files.request(OWNER, { action: 'reserve', sessionId: SESSION, captureId: CAPTURE });
    const [recordingId] = bindings.keys();
    expect(await files.request(OWNER, { action: 'recover', sessionId: SESSION })).toEqual({ status: 'empty' });
    await files.request(OWNER, { action: 'checkpoint', sessionId: SESSION, captureId: CAPTURE, steps: draft([]).steps });
    const { stepId: _stepId, group: _group, ...row } = request(1);
    files.journalRequest(OWNER, CAPTURE, { ...row, startedAtMs: 123, segmentId: 1 });
    await files.putBody(OWNER, CAPTURE, '1', 'response', { state: 'saved', format: 'json', text: '{"ok":true}' });
    files.release(OWNER, CAPTURE);
    const staged = path.join(workspace, '.agent-tasks', 'browser-recordings', recordingId, 'staging', 'requests.jsonl');
    await vi.waitFor(async () => expect(await fs.readFile(staged, 'utf8')).toMatch(/\n$/));
    await fs.appendFile(staged, '{"id":');
    const restarted = openStore();

    expect(await restarted.request(OWNER, { action: 'recover', sessionId: SESSION }))
      .toMatchObject({ status: 'recovered', draft: {
        steps: [{ id: 'step-1' }],
        recordingArtifact: { partial: true, requestCount: 1, otherCount: 1 },
      } });
    expect(await restarted.request(OWNER, { action: 'recover', sessionId: SESSION }))
      .toMatchObject({ status: 'recovered' });
    expect(await restarted.request(OWNER, { action: 'resolveRecovery', sessionId: SESSION, recordingId }))
      .toEqual({ status: 'resolved' });
    expect(await openStore().request(OWNER, { action: 'recover', sessionId: SESSION })).toEqual({ status: 'empty' });
    expect(await restarted.request(OWNER, {
      action: 'body', sessionId: SESSION, recordingId, requestId: 'req-000001', direction: 'response',
    })).toEqual({ status: 'body', body: { state: 'saved', format: 'json', text: '{"ok":true}' } });
  });

  it('uses the authoritative finished snapshot when the journal differs or lacks a retained request', async () => {
    await files.request(OWNER, { action: 'reserve', sessionId: SESSION, captureId: CAPTURE });
    const { stepId: _step, group: _group, ...late } = request(1);
    files.journalRequest(OWNER, CAPTURE, {
      ...late, startedAtMs: 10, segmentId: 1, responseAtMs: 40, terminalAtMs: 50,
    });
    await files.putBody(OWNER, CAPTURE, '1', 'request', { state: 'empty' });
    await files.putBody(OWNER, CAPTURE, '1', 'response', { state: 'saved', format: 'json', text: '{"afterPause":true}' });
    const archive = await files.request(OWNER, {
      action: 'archive', sessionId: SESSION, captureId: CAPTURE, draft: draft([
        { ...request(1), outcome: 'unfinished', status: undefined },
        { ...request(2), outcome: 'unfinished', status: 404 },
      ]),
    });
    if (archive.status !== 'archived') throw new Error('Missing archive');
    const recordingId = archive.artifact.recordingId;
    const page = await files.request(OWNER, { action: 'list', sessionId: SESSION, recordingId, stepId: 'step-1' });
    expect(page).toMatchObject({ status: 'listed', rows: [
      { id: 'req-000001', outcome: 'unfinished', requestBody: { state: 'empty' }, responseBody: { state: 'unavailable' } },
      { id: 'req-000002', outcome: 'unfinished', status: 404 },
    ] });
    if (page.status !== 'listed') throw new Error('Missing requests');
    expect(page.rows[0]).not.toHaveProperty('status');
    const body = path.join(workspace, '.agent-tasks', 'browser-recordings', recordingId,
      'network', 'bodies', 'req-000001.response.json');
    await expect(fs.access(body)).rejects.toMatchObject({ code: 'ENOENT' });
    files.release(OWNER, CAPTURE);
  });

  it('recovers without reviving paused evidence and preserves the admitted stop grace', async () => {
    await files.request(OWNER, { action: 'reserve', sessionId: SESSION, captureId: CAPTURE });
    const [recordingId] = bindings.keys();
    const observed = (id: number) => {
      const { group: _group, stepId: _stepId, ...row } = request(id);
      return row;
    };
    files.journalRequest(OWNER, CAPTURE, {
      ...observed(1), method: 'GET', startedAtMs: 10, segmentId: 1, responseAtMs: 40, terminalAtMs: 50,
    });
    await files.putBody(OWNER, CAPTURE, '1', 'request', { state: 'empty' });
    await files.putBody(OWNER, CAPTURE, '1', 'response', { state: 'saved', format: 'json', text: '{"afterPause":true}' });
    files.journalRequest(OWNER, CAPTURE, {
      ...observed(2), startedAtMs: 31, segmentId: 1, responseAtMs: 42, terminalAtMs: 52,
    });
    await files.journalCutoff(OWNER, CAPTURE, { kind: 'cutoff', segmentId: 1, endedAtMs: 30, grace: false });
    files.journalRequest(OWNER, CAPTURE, {
      ...observed(3), startedAtMs: 60, segmentId: 2, responseAtMs: 75, terminalAtMs: 80,
    });
    await files.putBody(OWNER, CAPTURE, '3', 'response', { state: 'saved', format: 'json', text: '{"withinGrace":true}' });
    await files.journalCutoff(OWNER, CAPTURE, { kind: 'cutoff', segmentId: 2, endedAtMs: 70, grace: true });
    files.release(OWNER, CAPTURE);
    const staged = path.join(workspace, '.agent-tasks', 'browser-recordings', recordingId, 'staging', 'requests.jsonl');
    expect(await fs.readFile(staged, 'utf8')).toMatch(/"grace":true}\n$/);
    const restarted = openStore();

    expect(await restarted.request(OWNER, { action: 'recover', sessionId: SESSION }))
      .toMatchObject({ status: 'recovered', draft: { recordingArtifact: { partial: true, requestCount: 2 } } });
    const page = await restarted.request(OWNER, { action: 'list', sessionId: SESSION, recordingId });
    expect(page).toMatchObject({ status: 'listed', rows: [
      { id: 'req-000001', outcome: 'unfinished', requestBody: { state: 'empty' }, responseBody: { state: 'unavailable' } },
      { id: 'req-000003', outcome: 'complete', status: 201, responseBody: { state: 'saved' } },
    ] });
    if (page.status !== 'listed') throw new Error('Missing requests');
    expect(page.rows[0]).not.toHaveProperty('status');
    expect(await restarted.request(OWNER, {
      action: 'body', sessionId: SESSION, recordingId, requestId: 'req-000003', direction: 'response',
    })).toEqual({ status: 'body', body: { state: 'saved', format: 'json', text: '{"withinGrace":true}' } });
  });

  it('materializes exact old draft evidence once and preserves the old request selection', async () => {
    const source = draft([{ ...request(1), id: 'first' }, { ...request(2), id: 'second' }]);
    const capturedNetwork = { ...source.capturedNetwork!, include: true, selections: { first: false } };
    const command = { action: 'prepare', sessionId: SESSION, draft: { ...source, capturedNetwork } } as const;
    const prepared = await Promise.all([files.request(OWNER, command), files.request(OWNER, command)]);
    const result = prepared[0];
    expect(result).toMatchObject({ status: 'prepared', reference: { requestCount: 1 } });
    expect(prepared[1]).toEqual(result);
    expect(await openStore().request(OWNER, command)).toEqual(result);
    expect(bindings.size).toBe(1);
    if (result.status !== 'prepared') throw new Error('Missing reference');
    const { recordingId, revision } = result.reference;
    const rows = await files.request(OWNER, { action: 'list', sessionId: SESSION, recordingId, revision, stepId: 'step-1' });
    expect(rows).toMatchObject({
      status: 'listed', rows: [{ id: 'req-000002', search: '?order=2', selectedByDefault: true }],
    });
    const noSelection = await files.request(OWNER, {
      ...command,
      draft: { ...source, capturedNetwork: { ...capturedNetwork, selections: { first: false, second: false } } },
    });
    expect(noSelection).toEqual({ status: 'empty' });
    expect(bindings.size).toBe(1);
  });

  it('rejects malformed lookups and does not treat a provided workspace as authority', async () => {
    expect(parseRecordingFilesCommand({
      action: 'list', sessionId: SESSION, recordingId: 'rec-aaaaaaaaaa', offset: -1,
    })).toBeNull();
    expect(parseRecordingFilesCommand({
      action: 'body', sessionId: SESSION, recordingId: 'rec-aaaaaaaaaa',
      requestId: '../../secret', direction: 'response',
    })).toBeNull();
    expect(await files.request(OWNER, {
      action: 'reserve', sessionId: SESSION, captureId: CAPTURE, workspaceRoot: otherWorkspace,
    })).toEqual({ status: 'unavailable' });
    expect(bindings.size).toBe(0);
  });

  it('binds the precise first-turn revision from home to the created session in the same workspace', async () => {
    const homeStore = openStore(true);
    const home = { ...draft([request(1)]), sessionId: '__home__' };
    const result = await homeStore.request(OWNER, { action: 'prepare', sessionId: '__home__', draft: home });
    if (result.status !== 'prepared') throw new Error('Missing home reference');
    const { reference } = result;
    const locate = {
      action: 'inspect' as const, sessionId: SESSION, recordingId: reference.recordingId, revision: reference.revision,
    };
    expect(await homeStore.request(OWNER, locate)).toEqual({ status: 'unavailable' });
    expect(await homeStore.bindFirstTurnReference('__home__', SESSION, otherWorkspace, reference)).toBe(false);
    expect(await homeStore.bindFirstTurnReference('__home__', SESSION, workspace, { ...reference, requestCount: 2 })).toBe(false);
    expect(await homeStore.bindFirstTurnReference('__home__', SESSION, workspace, reference)).toBe(true);
    expect(await openStore(true).request(OWNER, locate)).toMatchObject({
      status: 'inspected', artifact: { requestCount: 1 },
    });
  });
});
