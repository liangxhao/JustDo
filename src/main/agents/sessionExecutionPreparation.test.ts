import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentExecutionSelectionOrigin, SessionExecutionPreparationState as State } from '../../shared/agents/agentExecutionSelection';
import type { CoworkSession,CoworkStore } from '../data/coworkStore';
import { AgentExecutionStore } from './agentExecutionStore';
import {
  assertFixedSessionExecutionEntry,
  assertFixedSessionPolicyOwner,
  assertUnboundSessionExecution,
  prepareSessionExecution,
} from './sessionExecutionPreparation';

const key = 'agent:reviewer:justdo:conversation-1';
const choice = { runtimeId: 'acp-claude', model: { kind: 'native' as const, id: 'Vendor/Model' } };
const databases: Database.Database[] = [];
afterEach(() => databases.splice(0).forEach(db => db.close()));
function fixture() {
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, deleted_at INTEGER);
    CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, agent_id TEXT);
    INSERT INTO agents VALUES ('reviewer', NULL);
    INSERT INTO cowork_sessions VALUES ('conversation-1','reviewer');`);
  const selections = new AgentExecutionStore(db);
  const session = { id: 'conversation-1', agentId: 'reviewer', permissionMode: 'full', executionMode: 'local' } as CoworkSession;
  let native: Record<string, unknown> | null = null;
  let verified = true;
  let policyPending = false;
  let catalogPublished = true;
  let resolvedModelRef = 'acp-claude/Vendor/Model';
  const request = vi.fn(async (method: string, params?: { reuseVerifiedModelFor?: string; model?: { id?: string } }) => {
    if (method === 'sessions.describe') return { session: native };
    if (method === 'acpx.agentRuntimes.resolve') {
      if (!verified) throw new Error('The managed agent runtime is unavailable.');
      const reused = !policyPending && params?.reuseVerifiedModelFor === 'conversation';
      return { runtimeId: 'acp-claude', target: 'claude', registered: true, verifiedUseCases: ['conversation'],
        permissionModes: ['full'], modelRef: reused ? `acp-claude/${params.model?.id}` : resolvedModelRef, reused };
    }
    if (method === 'models.list') return { models: catalogPublished ? [{ provider: 'acp-claude', id: 'Vendor/Model' }] : [] };
    throw new Error('Unexpected native mutation');
  });
  const assertCurrent = vi.fn();
  const getSessionExecutionBinding = vi.fn((sessionId: string) => selections.getSessionBinding(sessionId));
  const prepare = (permissionMode = session.permissionMode) => prepareSessionExecution({ store: { executionSelections: selections,
    getSessionExecutionBinding,
    getAgent: () => ({ enabled: true }),
  } as CoworkStore,
    session: { ...session, executionSelection: session.executionSelection ?? selections.getSessionBinding(session.id)?.selection },
    sessionKey: key, permissionMode, request: request as never,
    assertCurrent, readExistingSession: async () => (await request('sessions.describe') as { session: typeof native }).session,
  });
  const reserve = (runtimeDefault = false) => selections.createSessionBinding({ sessionId: session.id, agentId: session.agentId,
    selection: runtimeDefault ? { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } } : choice,
    origin: AgentExecutionSelectionOrigin.AssistantDefault, expectedSessionKey: key });
  const entry = { key, sessionId: 'native-1', lifecycleRevision: 'incarnation-1',
    providerOverride: 'acp-claude', modelOverride: 'Vendor/Model', agentRuntimeOverride: 'acp-claude' };
  const publicEntry = { key, sessionId: 'native-1', lifecycleRevision: 'incarnation-1',
    agentRuntime: { id: 'acp-claude', source: 'session-key' }, modelProvider: 'acp-claude', model: 'Vendor/Model' };
  return { selections, session, request, assertCurrent, getSessionExecutionBinding, prepare, reserve, entry, publicEntry,
    setNative(value: Record<string, unknown> | null) { native = value; },
    setResolved(value: string) { resolvedModelRef = value; },
    setVerified(value: boolean) { verified = value; },
    setPolicyPending() { policyPending = true; },
    setCatalogPublished(value: boolean) { catalogPublished = value; } };
}

describe('session execution preparation', () => {
  it('rejects retired owners and owner receipts for another native subject before dispatch', async () => {
    const h = fixture();
    h.selections.createSessionBinding({ sessionId: h.session.id, agentId: h.session.agentId, selection: choice,
      origin: AgentExecutionSelectionOrigin.MemberOverride, expectedSessionKey: key, requiredPolicyOwnerId: 'fixture-policy' });
    h.setNative(h.publicEntry);
    await h.prepare();
    const binding = h.selections.getSessionBinding(h.session.id)!;
    const receipt = { version: 1, id: 'policy-receipt', generation: 1, sessionKey: key,
      sessionId: 'native-1', lifecycleRevision: 'incarnation-1',
      owner: { pluginId: 'fixture-policy', registrationId: 'owner-1', providerScope: 'scope-1' } };
    const request = vi.fn().mockResolvedValue({ state: 'retired', generation: 1, receipt });
    await expect(assertFixedSessionPolicyOwner(binding, request, h.assertCurrent))
      .rejects.toMatchObject({ message: 'agentExecutionPolicyOwnerUnavailable', requestSent: false });
    expect(request).toHaveBeenCalledWith('runtimeServices.sessionPolicyOwner', {
      operation: 'inspect', waitForActive: true, sessionKey: key,
      sessionId: 'native-1', lifecycleRevision: 'incarnation-1',
    });
    request.mockResolvedValue({ state: 'active', generation: 1, receipt: { ...receipt, sessionId: 'foreign-native' } });
    await expect(assertFixedSessionPolicyOwner(binding, request, h.assertCurrent)).rejects.toMatchObject({ requestSent: false });
    request.mockResolvedValue({ state: 'active', generation: 1, receipt: { ...receipt,
      owner: { ...receipt.owner, pluginId: 'foreign-policy' } } });
    await expect(assertFixedSessionPolicyOwner(binding, request, h.assertCurrent)).rejects.toMatchObject({ requestSent: false });
  });
  it('does not reinterpret an existing conversation when its assistant default changes', async () => {
    const h = fixture();
    h.selections.savePreference({ agentId: 'reviewer', selection: choice, expectedRevision: 0 });
    await expect(h.prepare()).resolves.toBeNull();
    expect(h.getSessionExecutionBinding).not.toHaveBeenCalled();
    expect(h.request).not.toHaveBeenCalled();
    expect(h.selections.getSessionBinding('conversation-1')).toBeNull();
  });
  it('does not adopt an external native route without a fixed product binding', async () => {
    const h = fixture(); h.setNative(h.publicEntry);
    await expect(h.prepare()).resolves.toBeNull();
    expect(() => assertUnboundSessionExecution(h.publicEntry)).toThrow('agentExecutionBindingConflict');
    expect(h.request).not.toHaveBeenCalled();
    expect(h.selections.getSessionBinding('conversation-1')).toBeNull();
  });
  it('rejects a projected external selection when its binding is missing', async () => {
    const h = fixture();
    h.session.executionSelection = choice;

    await expect(h.prepare()).rejects.toThrow('agentExecutionBindingConflict');

    expect(h.request).not.toHaveBeenCalled();
  });
  it('does not infer a runtime from the spelling of a configured provider name', () => {
    expect(() => assertUnboundSessionExecution({ providerOverride: 'acp-internal', modelOverride: 'custom' }))
      .not.toThrow();
  });
  it('recognizes native ACP without requiring managed harness metadata', () => {
    expect(() => assertUnboundSessionExecution({ key: 'agent:reviewer:acp:standalone' }))
      .toThrow('agentExecutionBindingConflict');
  });
  it('blocks an unverified runtime before any native creation or input', async () => {
    const h = fixture(); h.reserve(); h.setVerified(false);
    await expect(h.prepare()).rejects.toThrow('agentExecutionRuntimeNotVerified');
    expect(h.selections.getSessionBinding('conversation-1')?.state).toBe(State.Blocked);
    expect(h.request.mock.calls.map(([method]) => method)).toEqual(['sessions.describe', 'acpx.agentRuntimes.resolve']);
  });
  it('preserves a confirmed native binding when a prospective permission mode is unsupported', async () => {
    const h = fixture();
    h.reserve();
    (await h.prepare())!.confirm({ key, entry: h.entry });
    h.setNative(h.publicEntry);
    const binding = h.selections.getSessionBinding(h.session.id);
    h.setPolicyPending();

    await expect(h.prepare('ask')).rejects.toThrow('agentExecutionRuntimeNotVerified');

    expect(h.selections.getSessionBinding(h.session.id)).toEqual(binding);
    await expect(h.prepare()).resolves.toMatchObject({ existingEntry: h.publicEntry, modelRef: binding?.preparedModelRef });
  });
  it('admits a selected workspace alias when it points at the confirmed native directory', async () => {
    const h = fixture();
    h.reserve();
    (await h.prepare())!.confirm({ key, entry: h.entry });
    const binding = h.selections.getSessionBinding(h.session.id)!;
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'session-workspace-'));
    const workspace = path.join(parent, 'workspace');
    const selected = path.join(parent, 'selected');
    fs.mkdirSync(workspace);
    try {
      fs.symlinkSync(workspace, selected, process.platform === 'win32' ? 'junction' : 'dir');
      const entry = { ...h.publicEntry, permissionMode: 'full', sessionRoot: await fs.promises.realpath(selected) };

      expect(() => assertFixedSessionExecutionEntry(binding, entry, entry.sessionId, 'full', selected))
        .not.toThrow();
      expect(() => assertFixedSessionExecutionEntry(binding, entry, entry.sessionId, 'full', parent))
        .toThrow('agentExecutionBindingConflict');
    } finally {
      fs.rmSync(selected, { force: true });
      fs.rmdirSync(workspace);
      fs.rmdirSync(parent);
    }
  });
  it('rejects a sandbox product subject before preparing a host-only runtime', async () => {
    const h = fixture(); h.reserve(); h.session.executionMode = 'sandbox';
    await expect(h.prepare()).rejects.toThrow('agentExecutionRuntimeNotVerified');
    expect(h.request).not.toHaveBeenCalled();
  });
  it('resolves only the selected native runtime before publishing the assistant catalog for a new subject', async () => {
    const h = fixture(); h.reserve();
    await expect(h.prepare()).resolves.toMatchObject({ runtimeId: 'acp-claude' });
    expect(h.request.mock.calls.map(([method]) => method)).toEqual([
      'sessions.describe', 'acpx.agentRuntimes.resolve', 'models.list',
    ]);
    expect(h.request).toHaveBeenCalledWith('acpx.agentRuntimes.resolve', choice, { timeoutMs: 60_000 });
    expect(h.request).toHaveBeenCalledWith('models.list', { agentId: 'reviewer', provider: 'acp-claude', refresh: true });
  });
  it('uses the owner’s fixed model with current qualification and native publication without resolving twice', async () => {
    const h = fixture();
    const modelRef = 'acp-claude/Vendor/Model';
    h.selections.createSessionBinding({ sessionId: h.session.id, agentId: h.session.agentId,
      expectedSessionKey: key, selection: { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } },
      origin: AgentExecutionSelectionOrigin.MemberOverride, requiredPolicyOwnerId: 'fixture-policy', preparedModelRef: modelRef });
    h.setResolved('acp-claude/changed-default');

    await expect(h.prepare()).resolves.toMatchObject({ runtimeId: 'acp-claude', modelRef });
    expect(h.request.mock.calls.map(([method]) => method)).toEqual([
      'sessions.describe', 'acpx.agentRuntimes.resolve', 'models.list',
    ]);
    expect(h.request).toHaveBeenCalledWith('acpx.agentRuntimes.resolve', {
      runtimeId: 'acp-claude', model: { kind: 'native', id: 'Vendor/Model' }, reuseVerifiedModelFor: 'conversation',
    }, { timeoutMs: 60_000 });
    expect(h.request).toHaveBeenCalledWith('models.list', { agentId: 'reviewer', provider: 'acp-claude', refresh: true });
  });
  it('does not reserve a native create when the fixed model has no published owner', async () => {
    const h = fixture(); h.reserve(); h.setCatalogPublished(false);
    await expect(h.prepare()).rejects.toThrow('agentExecutionModelUnresolved');
    expect(h.selections.getSessionBinding('conversation-1')).toMatchObject({
      state: State.Preparing, preparedModelRef: 'acp-claude/Vendor/Model', nativeBinding: null,
    });
  });
  it('reuses an existing native session without refreshing the Gateway model catalog', async () => {
    const h = fixture();
    h.reserve();
    (await h.prepare())!.confirm({ key, entry: h.entry });
    h.setNative(h.publicEntry);
    h.request.mockClear();

    await expect(h.prepare()).resolves.toMatchObject({ existingEntry: h.publicEntry });

    expect(h.request.mock.calls.map(([method]) => method)).toEqual(['sessions.describe', 'acpx.agentRuntimes.resolve']);
  });
  it('opens the same historical conversation when the cold model catalog is published', async () => {
    const h = fixture();
    h.reserve();
    (await h.prepare())!.confirm({ key, entry: h.entry });
    h.setNative(h.publicEntry);
    h.setPolicyPending();
    const read = h.request.getMockImplementation()!;
    let firstCatalogRead = true;
    h.request.mockClear().mockImplementation(async method => {
      if (method === 'models.list' && firstCatalogRead) {
        firstCatalogRead = false;
        return { models: [] };
      }
      return read(method);
    });

    await expect(h.prepare()).resolves.toMatchObject({ existingEntry: h.publicEntry });

    expect(h.request.mock.calls.map(([method]) => method)).toEqual([
      'sessions.describe', 'acpx.agentRuntimes.resolve', 'models.list', 'models.list',
    ]);
    expect(h.selections.getSessionBinding(h.session.id)?.nativeBinding?.sessionId).toBe(h.entry.sessionId);
  });
  it('reserves uncertainty before native creation and confirms the exact response', async () => {
    const h = fixture(); h.reserve();
    const prepared = (await h.prepare())!;
    expect(prepared.modelRef).toBe('acp-claude/Vendor/Model');
    prepared.markCreationUnknown();
    expect(h.selections.getSessionBinding('conversation-1')?.state).toBe(State.Unknown);
    prepared.confirm({ key, entry: h.entry });
    expect(prepared.isCurrent()).toBe(true);
    expect(h.selections.getSessionBinding('conversation-1')?.nativeBinding?.sessionId).toBe('native-1');
  });
  it('does not replay an uncertain creation even when the current native lookup is empty', async () => {
    const h = fixture(); h.reserve(); (await h.prepare())!.markCreationUnknown();
    h.request.mockClear();
    await expect(h.prepare()).rejects.toThrow('agentExecutionBindingUnknown');
    expect(h.request.mock.calls.map(([method]) => method)).toEqual(['sessions.describe']);
    expect(h.selections.getSessionBinding('conversation-1')?.state).toBe(State.Unknown);
  });
  it('reconciles an uncertain response only from exact native evidence', async () => {
    const h = fixture(); h.reserve(); (await h.prepare())!.markCreationUnknown(); h.setNative(h.publicEntry);
    const prepared = (await h.prepare())!;
    expect(prepared.existingEntry).toEqual(h.publicEntry);
    expect(h.selections.getSessionBinding('conversation-1')?.state).toBe(State.Confirmed);
  });
  it('rejects a replacement native incarnation and keeps the original binding', async () => {
    const h = fixture(); h.reserve(); (await h.prepare())!.confirm({ key, entry: h.entry });
    h.setNative({ ...h.publicEntry, sessionId: 'replacement' });
    await expect(h.prepare()).rejects.toThrow('agentExecutionBindingConflict');
    expect(h.selections.getSessionBinding('conversation-1')?.nativeBinding?.sessionId).toBe('native-1');
  });
  it('does not promote a historical harness field to a prepared runtime', async () => {
    const h = fixture(); h.reserve();
    h.setNative({ ...h.publicEntry, agentRuntime: { id: 'acp-claude', source: 'model' }, agentHarnessId: 'acp-claude' });
    await expect(h.prepare()).rejects.toThrow('agentExecutionBindingConflict');
  });
  it('freezes a resolved default before creation and keeps it when the native default changes', async () => {
    const h = fixture(); h.reserve(true);
    const prepared = (await h.prepare())!;
    expect(h.selections.getSessionBinding('conversation-1')?.preparedModelRef).toBe(prepared.modelRef);
    prepared.markCreationUnknown();
    h.setResolved('acp-claude/changed-default'); h.setNative(h.publicEntry);
    expect((await h.prepare())?.modelRef).toBe('acp-claude/Vendor/Model');
    expect(h.request.mock.calls.filter(([method]) => method === 'acpx.agentRuntimes.resolve').map(([, params]) => params))
      .toEqual([
        { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } },
        { runtimeId: 'acp-claude', model: { kind: 'native', id: 'Vendor/Model' }, reuseVerifiedModelFor: 'conversation' },
      ]);
  });
  it('rejects a resolver that selects a different runtime or explicit model', async () => {
    const h = fixture(); h.reserve(); h.setResolved('acp-codex/Vendor/Model');
    await expect(h.prepare()).rejects.toThrow('agentExecutionModelUnresolved');
    expect(h.selections.getSessionBinding('conversation-1')?.preparedModelRef).toBeNull();
  });
});
