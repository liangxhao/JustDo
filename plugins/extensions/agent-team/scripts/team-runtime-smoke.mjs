// Shared private-Gateway acceptance fixture. Native plugins, model execution,
// MCP tools, grants, Team hooks and lifecycle evidence are production code.
// The product/profile/binding ports use a temporary database instead of Electron.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const plugin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(plugin, '../../..');
const sourceId = 'runtime-source';
const peerId = 'runtime-peer';
const sourceKey = `agent:main:justdo:${sourceId}`;

export async function setup({ runtime, workspace, state, overlay, assertPublishedRuntimeModel,
  memberRuntime = { runtimeId: 'acp-claude', modelId: 'sonnet' }, extraGroupRuntime, threeMemberTeam = false,
  fourMemberTeam = false, allRuntimePeers = [], automaticMembers = false }) {
  const { runtimeId, modelId } = memberRuntime;
  const peerAgent = automaticMembers ? `runtime-agent-${runtimeId.slice(4)}` : 'runtime-member';
  const peerKey = `agent:${peerAgent}:justdo:${peerId}`;
  const codexAgent = automaticMembers ? 'runtime-agent-codex' : 'runtime-codex';
  const allRuntimeTeam = allRuntimePeers.length > 0;
  assert.ok([threeMemberTeam, fourMemberTeam, allRuntimeTeam].filter(Boolean).length <= 1);
  const scenario = allRuntimeTeam ? 'all-runtime-team' : fourMemberTeam ? 'four-member-team'
    : threeMemberTeam ? 'three-member-team' : undefined;
  const coldAutomaticPeer = automaticMembers && !scenario;
  const totalMembers = allRuntimeTeam ? 6 : fourMemberTeam ? 4 : 3;
  assert.match(runtimeId, /^acp-[a-z][a-z0-9-]+$/u);
  assert.equal(typeof modelId, 'string'); assert.ok(modelId.length > 0);
  if (threeMemberTeam) {
    assert.equal(runtimeId, 'acp-codex');
    assert.equal(extraGroupRuntime, undefined, 'The three-member scenario cannot add another external member.');
  }
  if (extraGroupRuntime) {
    assert.equal(extraGroupRuntime.runtimeId, 'acp-codex');
    assert.equal(extraGroupRuntime.modelId, 'gpt-5.4');
  }
  if (fourMemberTeam || allRuntimeTeam) {
    assert.deepEqual(memberRuntime, { runtimeId: 'acp-claude', modelId: 'sonnet' });
    assert.deepEqual(extraGroupRuntime, { runtimeId: 'acp-codex', modelId: 'gpt-5.4' });
  }
  // This fixture replaces the product's host-prepared data receipt only. The
  // Native plugin validates the same retained directory and owner marker.
  const pluginData = path.join(state, 'plugin-data/agent-team');
  await fs.mkdir(pluginData, { recursive: true });
  await fs.writeFile(path.join(pluginData, '.owner.json'), JSON.stringify({
    schemaVersion: 1, pluginId: 'agent-team', dataId: randomUUID(), retention: 'retain',
  }));
  const { buildRuntimeSdk } = await import(pathToFileURL(path.join(repo, 'scripts/plugins/build-runtime-sdk.mjs')).href);
  const runtimeSdk = path.join(state, 'runtime-sdk');
  await buildRuntimeSdk(runtimeSdk);
  const { build } = createRequire(path.join(repo, 'package.json'))('esbuild');
  const extensionRoot = path.dirname(overlay);
  for (const id of ['runtime-services', 'agent-team']) {
    const input = path.join(repo, 'plugins/extensions', id);
    const output = path.join(extensionRoot, id);
    await fs.mkdir(output, { recursive: true });
    await build({ entryPoints: [path.join(input, 'index.ts')], outfile: path.join(output, 'index.js'),
      bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
      external: ['openclaw', 'openclaw/*'],
      alias: { '@app-plugin/sdk/agent-execution': path.join(repo, 'plugins/sdk/app-plugin-sdk/agent-execution.ts'),
        '@runtime-services/sdk': runtimeSdk } });
    const pkg = JSON.parse(await fs.readFile(path.join(input, 'package.json'), 'utf8'));
    pkg.openclaw.extensions = ['./index.js'];
    await fs.writeFile(path.join(output, 'package.json'), JSON.stringify(pkg));
    await fs.copyFile(path.join(input, 'openclaw.plugin.json'), path.join(output, 'openclaw.plugin.json'));
    await fs.mkdir(path.join(output, 'node_modules'), { recursive: true });
    await fs.symlink(runtime, path.join(output, 'node_modules/openclaw'), 'junction');
  }
  const compiled = path.join(state, 'team-product-fixture.mjs');
  const entries = [
    ['CollaborationCoordinator', 'host/collaboration/collaborationCoordinator.ts'],
    ['initializeCollaborationTables', 'host/data/collaborationStore.ts'],
    ['appendAgentTeamInstruction', 'prompt/agentTeamPrompt.ts'],
    ['TeamDiscussionCoordinator', 'host/discussion/teamDiscussionCoordinator.ts'],
    ['initializeTeamDiscussionTables', 'host/data/teamDiscussionStore.ts'],
  ].map(([name, file]) => `export { ${name} } from ${JSON.stringify(path.join(plugin, file))};`).join('\n') +
    `\nexport { readSessionExecutionEvidence } from ${JSON.stringify(path.join(repo, 'plugins/sdk/app-plugin-sdk/agent-execution.ts'))};`;
  await build({ stdin: { contents: entries, resolveDir: repo, loader: 'ts' }, outfile: compiled,
    bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    alias: { '@app-plugin/sdk/agent-execution': path.join(repo, 'plugins/sdk/app-plugin-sdk/agent-execution.ts'),
      '@runtime-services/sdk': runtimeSdk } });
  const classes = await import(pathToFileURL(compiled).href);
  const nativeDb = new DatabaseSync(path.join(state, 'team-product.sqlite'));
  nativeDb.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE agents(id TEXT PRIMARY KEY,enabled INTEGER);
    CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,agent_id TEXT,status TEXT);
    CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
    INSERT INTO agents VALUES('main',1),('${peerAgent}',1);
    INSERT INTO cowork_sessions VALUES('${sourceId}','main','idle');`);
  let sequence = 0;
  const database = { exec: sql => nativeDb.exec(sql), prepare: sql => nativeDb.prepare(sql),
    transaction: operation => () => {
      const savepoint = `team_fixture_${sequence++}`;
      nativeDb.exec(`SAVEPOINT ${savepoint}`);
      try { const value = operation(); nativeDb.exec(`RELEASE ${savepoint}`); return value; }
      catch (error) { nativeDb.exec(`ROLLBACK TO ${savepoint}`); nativeDb.exec(`RELEASE ${savepoint}`); throw error; }
    } };
  classes.initializeCollaborationTables(database);
  classes.initializeTeamDiscussionTables(database);
  const modelChoice = id => automaticMembers ? { kind: 'runtime-default' } : { kind: 'native', id };
  const choice = { runtimeId, model: modelChoice(modelId) };
  const agents = [{ id: 'main', name: 'Organizer', description: '', model: '', enabled: true },
    { id: peerAgent, name: 'Runtime member', description: '', model: '', enabled: true,
      executionSelection: choice, executionRevision: 1 }];
  const otherExternalPeers = [
    ...(extraGroupRuntime ? [{ agentId: codexAgent, name: scenario ? 'Codex' : 'Codex group member', ...extraGroupRuntime }] : []),
    ...allRuntimePeers.map(peer => ({ agentId: `runtime-agent-${peer.runtimeId.slice(4)}`, ...peer })),
  ];
  const builtin = { agentId: 'runtime-builtin', runtimeId: 'openclaw', modelId: 'team-builtin' };
  const groupMembers = [{ agentId: peerAgent, ...memberRuntime }, ...otherExternalPeers,
    ...(allRuntimeTeam ? [] : [builtin])];
  if (!allRuntimeTeam) {
    nativeDb.prepare('INSERT INTO agents VALUES(?,1)').run(builtin.agentId);
    agents.push({ id: builtin.agentId, name: 'OpenClaw group member', description: '', model: '', enabled: true,
      executionSelection: { runtimeId: builtin.runtimeId, model: { kind: 'provider', ref: 'loopback/team-builtin' } }, executionRevision: 1 });
  }
  for (const peer of otherExternalPeers) {
    nativeDb.prepare('INSERT INTO agents VALUES(?,1)').run(peer.agentId);
    agents.push({ id: peer.agentId, name: peer.name, description: '', model: '', enabled: true,
      executionSelection: { runtimeId: peer.runtimeId, model: modelChoice(peer.modelId) }, executionRevision: 1 });
  }
  if (automaticMembers) for (const agent of agents) {
    if (agent.executionSelection?.runtimeId.startsWith('acp-'))
      agent.runtimeTargetId = agent.executionSelection.runtimeId.slice(4);
  }
  const collaborationMembers = [{ agentId: peerAgent, runtimeId, modelId, sessionId: peerId },
    ...(scenario && !allRuntimeTeam ? [{ ...builtin, sessionId: 'runtime-builtin-peer' }] : []),
    ...(fourMemberTeam || allRuntimeTeam ? otherExternalPeers.map(peer => ({
      ...peer, sessionId: `runtime-${peer.runtimeId.slice(4)}-peer`,
    })) : [])]
    .map(member => ({ ...member, sessionKey: `agent:${member.agentId}:justdo:${member.sessionId}` }));
  if (scenario) {
    agents.find(agent => agent.id === 'main').name = 'Assistant A';
    if (!allRuntimeTeam) agents.find(agent => agent.id === builtin.agentId).name = 'Assistant B';
    agents.find(agent => agent.id === peerAgent).name = runtimeId === 'acp-claude' ? 'Claude Code' : 'Codex';
    assert.equal(groupMembers.length + 1, totalMembers);
    assert.equal(collaborationMembers.length + 1, totalMembers);
  }
  const workRoutes = allRuntimeTeam
    ? collaborationMembers.map(member => ['main', member.agentId])
    : fourMemberTeam
    ? [['main', 'runtime-builtin'], ['runtime-builtin', peerAgent], [peerAgent, codexAgent]]
    : [['main', 'runtime-builtin'], ['main', peerAgent], ['runtime-builtin', peerAgent]];
  const workerIds = [...new Set(workRoutes.map(([, to]) => to))];
  const expectedReports = new Map(workerIds.map(agentId => [agentId, workRoutes.filter(([, to]) => to === agentId).length]));
  const sourceTargets = workRoutes.filter(([from]) => from === 'main').map(([, to]) => to);
  const resultToken = (agentId, turn) => `dinner-report-${agentId}-${turn}`;
  const reportTokens = [...expectedReports].flatMap(([agentId, count]) => Array.from({ length: count }, (_, turn) => resultToken(agentId, turn)));
  const expectedEdges = [...workRoutes.map(([from, to]) => `${from}->${to}`),
    ...[...expectedReports].flatMap(([agentId, count]) => Array(count).fill(`${agentId}->main`))].sort();
  const memberKey = agentId => collaborationMembers.find(member => member.agentId === agentId).sessionKey;
  const matchesModel = (member, body) => member.modelId === body.model ||
    (member.runtimeId === 'acp-claude' && member.modelId === 'sonnet' && /^claude-(?:[a-z0-9]+-)*sonnet(?:-|$)/u.test(body.model));
  const sessions = new Map([[sourceId, { id: sourceId, agentId: 'main', title: 'Team probe', cwd: workspace,
    executionMode: 'local', permissionMode: 'full' }]]);
  const bindings = new Map();
  // Observation-only evidence for assertions. Builtin sessions, like the real
  // product store, never acquire an external execution-binding row.
  const preparedNatives = new Map();
  const failures = [];
  const observed = [];
  const terminalEvents = [];
  const pending = new Set();
  let client;
  let current = true;
  let sourceTurnId;
  let rootRunId;
  let sourceAccepted = false;
  let sourceNative;
  const aliases = new Map();
  const preparationFailures = [];
  const modelVerificationFailures = [];
  const cleanupObservations = [];
  let scenarioFailure;
  const captureScenarioFailure = error => {
    if (scenario && !scenarioFailure) scenarioFailure = {
      reason: 'fixtureModelVerificationFailed', message: error instanceof Error ? error.message.slice(0, 2400) : 'Unknown fixture model failure',
    };
    throw error;
  };
  const nativeOperations = [];
  const groupModelResolutions = [];
  let collaborationModelResolutions = 0;
  const recordPreparationFailure = (method, value) => {
    if (!scenario || preparationFailures.length) return;
    const message = typeof value === 'string' ? value : value instanceof Error ? value.message : '';
    const cliRejected = /Codex harness requires adapter .*verified CLI/u.test(message);
    const nativeDispatchTimedOut = message.includes('gateway request timeout for agent');
    const reason = cliRejected ? 'unverifiedCodexCli'
      : nativeDispatchTimedOut ? 'nativeAgentDispatchTimeout'
      : message.match(/\b(?:team[A-Z][A-Za-z]+|collaboration[A-Z][A-Za-z]+)\b/u)?.[0] ?? 'nativePreparationRejected';
    const expectedCli = cliRejected ? [...message.matchAll(/codex-cli [0-9A-Za-z.+-]+/gu)].map(match => match[0]) : undefined;
    preparationFailures.push({ method, runtimeId, reason, ...(expectedCli ? { expectedCli } : {}) });
    process.stderr.write(`[PrivateTeamFixtureFailure] ${JSON.stringify(preparationFailures[0])}\n`);
  };
  const request = async (method, params, options) => {
    if (coldAutomaticPeer && method === 'acpx.agentRuntimes.resolve' && params.runtimeId === runtimeId)
      collaborationModelResolutions++;
    const operation = scenario && nativeOperations.length < 128
      ? { method, ...(params.agentId ? { agentId: params.agentId } : {}),
        ...(params.runtimeId ? { runtimeId: params.runtimeId } : {}), state: 'requested' } : undefined;
    if (operation) nativeOperations.push(operation);
    if (method === 'collaboration.resolve' && params.result?.error) {
      failures.push(params.result.error); recordPreparationFailure(method, params.result.error);
    }
    try {
      if (allRuntimeTeam && method === 'teamDiscussion.resolveExecution') groupModelResolutions.push(params.selection.runtimeId);
      if (allRuntimeTeam && method === 'teamDiscussion.start') {
        for (const member of params.room.members) {
          const key = member.ownership === 'source' ? sourceKey : `agent:${member.agentId}:agent-team:group:${params.room.id}`;
          await client.request('sessions.messages.subscribe', { key, agentId: member.agentId });
        }
      }
      const value = await client.request(aliases.get(method) ?? method, params, {
        timeoutMs: 75_000, ...options,
      });
      if (operation) operation.state = 'succeeded';
      return value;
    } catch (error) {
      if (operation) operation.state = 'rejected';
      recordPreparationFailure(method, error);
      process.stderr.write(`[PrivateTeamFixtureRpc] ${method}\n`);
      throw error;
    }
  };
  const store = {
    getSession: id => sessions.get(id) ?? null,
    getSessionExecutionBinding: id => bindings.get(id) ?? null,
    getSessionByNativeKey: key => [...sessions.values()].find(row => `agent:${row.agentId}:justdo:${row.id}` === key) ?? null,
    getAgent: id => agents.find(agent => agent.id === id),
    listAgents: () => agents.filter(agent => !agent.runtimeTargetId),
    ...(automaticMembers ? { listRuntimeAgents: () => agents.filter(agent => agent.runtimeTargetId) } : {}),
    getGoalExecutionSnapshot: () => null, listPlanHandoffs: () => [],
    getSessionRunByClientTurnId: id => id === sourceTurnId ? { sessionId: sourceId, clientTurnId: id,
      ...(sourceAccepted ? { acceptedAt: 1, rootRunId } : {}) } : null,
    getSessionRuns: id => id === sourceId && sourceTurnId
      ? [{ sessionId: id, clientTurnId: sourceTurnId, rootRunId: rootRunId ?? sourceTurnId, state: 'running' }] : [],
    createSession: () => { throw new Error('An external peer must use the atomic fixed execution port'); },
    createSessionWithExecution: input => {
      const member = collaborationMembers.find(member => member.agentId === input.agentId);
      assert.ok(member);
      assert.equal(input.requirePolicyOwner === true, member.runtimeId !== 'openclaw');
      assert.deepEqual(input.execution.selection, agents.find(agent => agent.id === input.agentId).executionSelection);
      assert.ok(!sessions.has(member.sessionId));
      const row = { id: member.sessionId, agentId: member.agentId, title: input.title, cwd: input.cwd,
        executionMode: input.executionMode, permissionMode: input.permissionMode,
        ...(input.modelRef ? { modelRef: input.modelRef } : {}) };
      sessions.set(member.sessionId, row);
      nativeDb.prepare('INSERT INTO cowork_sessions VALUES(?,?,?)').run(member.sessionId, member.agentId, 'idle');
      if (member.runtimeId !== 'openclaw') bindings.set(member.sessionId, { sessionId: member.sessionId, agentId: member.agentId, expectedSessionKey: member.sessionKey,
        ...input.execution, ...(input.requirePolicyOwner ? { requiredPolicyOwnerId: 'agent-team' } : {}),
        state: 'preparing', nativeBinding: null, preparedModelRef: input.execution.preparedModelRef ?? null,
        revision: 1, createdAt: 1, updatedAt: 1 });
      return row;
    },
    deleteSession: id => { sessions.delete(id); bindings.delete(id); },
  };
  const router = {
    prepareSession: async (id, options) => {
      if (id === sourceId) return { sessionKey: sourceKey, gatewaySessionId: sourceNative.sessionId };
      const member = collaborationMembers.find(member => member.sessionId === id);
      assert.ok(member);
      const fixed = bindings.get(id);
      let modelRef;
      if (member.runtimeId === 'openclaw') {
        assert.equal(fixed, undefined, 'The actual product stores builtin model intent without an external binding.');
        assert.equal(options.modelRef, 'loopback/team-builtin');
        assert.equal(sessions.get(id).modelRef, options.modelRef);
        modelRef = options.modelRef;
      } else {
        assert.equal(fixed.state, 'preparing');
        assert.equal(options.requiredUseCase, 'collaboration');
        const inventory = await request('acpx.agentRuntimes.list', {});
        const adapter = inventory.runtimes.find(row => row.runtimeId === member.runtimeId);
        assert.equal(adapter?.registered, true);
        const ready = adapter.verifiedUseCases.includes('collaboration') && adapter.permissionModes.includes('full');
        assert.ok(ready || adapter.reason === 'runtime-policy-check-required');
        if (coldAutomaticPeer) {
          assert.equal(fixed.preparedModelRef, `${member.runtimeId}/${member.modelId}`);
          assert.ok(ready, 'The cold peer must reuse the exact model already qualified by native task_assistants.');
        }
        modelRef = fixed.preparedModelRef;
        if (!modelRef || !ready) {
          const model = modelRef
            ? { kind: 'native', id: modelRef.slice(member.runtimeId.length + 1) } : fixed.selection.model;
          const resolved = await request('acpx.agentRuntimes.resolve', { runtimeId: member.runtimeId, model });
          assert.equal(resolved.runtimeId, member.runtimeId);
          assert.ok(resolved.verifiedUseCases.includes('collaboration') && resolved.permissionModes.includes('full'));
          if (modelRef) assert.equal(resolved.modelRef, modelRef);
          modelRef = resolved.modelRef;
        }
        await assertPublishedRuntimeModel(request, member.agentId, modelRef);
      }
      if (fixed) bindings.set(id, { ...fixed, state: 'unknown', preparedModelRef: modelRef, revision: 2 });
      const created = await request('sessions.create', { key: member.sessionKey, agentId: member.agentId, cwd: workspace,
        model: modelRef, agentRuntime: member.runtimeId, permissionMode: 'full' });
      assert.equal(created.key, member.sessionKey);
      const entry = (await request('sessions.describe', { key: member.sessionKey, agentId: member.agentId })).session;
      assert.equal(created.sessionId, entry.sessionId);
      assert.deepEqual(classes.readSessionExecutionEvidence(entry), {
        runtimeId: member.runtimeId, modelRef, explicitRuntime: true,
      });
      const nativeBinding = { sessionKey: member.sessionKey, sessionId: entry.sessionId,
        lifecycleRevision: entry.lifecycleRevision, runtimeId: member.runtimeId, modelRef };
      preparedNatives.set(id, nativeBinding);
      if (fixed) bindings.set(id, { ...bindings.get(id), state: 'confirmed', revision: 3, nativeBinding });
      return { sessionKey: member.sessionKey, gatewaySessionId: entry.sessionId };
    },
    getSessionRuntimeStatus: async id => {
      const key = id === sourceId ? sourceKey : collaborationMembers.find(member => member.sessionId === id)?.sessionKey;
      assert.ok(key);
      const history = await request('chat.history', { sessionKey: key, limit: 1 });
      const known = typeof history.sessionInfo?.hasActiveRun === 'boolean';
      const running = history.sessionInfo?.hasActiveRun === true;
      return { known, running, mainRunning: running, subagentRunning: false };
    },
    stopSession: id => request('chat.abort', { sessionKey: id === sourceId ? sourceKey : collaborationMembers.find(member => member.sessionId === id)?.sessionKey }),
    onSessionDeleted: () => {},
  };
  const runtimePort = { captureGatewayResponseContext: () => ({ isCurrent: () => current }) };
  const coordinator = new classes.CollaborationCoordinator({ getStore: () => store, getDatabase: () => database,
    getRouter: () => router, getRuntime: () => runtimePort, requestGateway: request });
  const discussion = new classes.TeamDiscussionCoordinator({ getStore: () => store, getDatabase: () => database,
    gatewayRequestTimeoutMaxMs: 300_000,
    ensureReady: async () => {}, requestGateway: request, requestConnectedGateway: request, onChanged: () => {} });
  let organizerPhase = 0;
  let peerPhase = 0;
  let active = false;
  let groupMode = false;
  let groupReadObserved = false;
  const groupPhases = new Map();
  const groupReads = new Set();
  const groupContexts = new Set();
  const groupHolds = new Set();
  let holdGroup = false;
  let groupRoom;
  let negativeGroupMode = false;
  let negativeGroupPhase = 0;
  let negativeGroupReadDenied = false;
  let humanMode = false;
  let humanReadConfirmed = false;
  const modelCalls = [];
  const collaborationPhases = new Map();
  const collaborationReads = new Map();
  const collaborationContexts = new Set();
  let collaborationSealIssued = false;
  let sourcePurpose;
  let groupRoundTarget = 0;
  let groupSummaryCalls = 0;
  const groupActors = scenario ? [...groupMembers,
    { agentId: 'main', runtimeId: 'openclaw', modelId: 'team-organizer' }] : groupMembers;
  const writeScenarioFixture = () => fs.writeFile(path.join(workspace, 'fixture.txt'), JSON.stringify({
    evidence: 'ordinary-host-tool-success', task: 'Choose a shared dinner', diners: totalMembers,
    budgetCny: 180, restrictions: ['no peanuts', 'no shellfish'],
  }));
  const contextOf = body => {
    const strings = [];
    const collect = value => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(body); return strings.join('\n');
  };
  const whole = (identity, phase = 'end') => terminalEvents.find(event => event.runId === identity.runId &&
    event.sessionKey === identity.sessionKey && event.sessionId === identity.sessionId &&
    event.data.executionSettled === true && event.data.phase === phase && event.data.aborted !== true);
  const collaborationIdentity = delivery => {
    const member = collaborationMembers.find(member => member.agentId === delivery.to);
    const native = member ? preparedNatives.get(member.sessionId) : sourceNative;
    return { sessionKey: member?.sessionKey ?? sourceKey, sessionId: native?.sessionId, runId: delivery.runId };
  };
  const waitForSubjectCleanup = async (subject, expectedRunIds) => {
    const deadline = Date.now() + (allRuntimeTeam ? 60_000 : 10_000);
    let history, activeProducers;
    do {
      history = await request('chat.history', { sessionKey: subject.sessionKey, limit: 40 });
      assert.equal(history.sessionInfo.sessionId, subject.sessionId);
      const activeRunIds = history.sessionInfo.activeRunIds;
      assert.ok(activeRunIds === undefined || Array.isArray(activeRunIds) && activeRunIds.every(id => typeof id === 'string'));
      activeProducers = [];
      if (subject.runtimeId !== 'openclaw') for (const runId of expectedRunIds) {
        const producer = await request('acpx.agentRuntimes.describeRun', { runtimeId: subject.runtimeId,
          sessionKey: subject.sessionKey, sessionId: subject.sessionId, runId });
        if (producer.active !== false) activeProducers.push(runId);
      }
      const observation = { agentId: subject.agentId, sessionId: subject.sessionId,
        active: history.sessionInfo.hasActiveRun, activeRunIds,
        pendingInputs: history.pendingInputs?.total, activeProducerRunIds: activeProducers };
      if (cleanupObservations.length < 32) cleanupObservations.push(observation);
      else cleanupObservations[cleanupObservations.length - 1] = observation;
      assert.ok((activeRunIds ?? []).every(id => expectedRunIds.includes(id)),
        'Cleanup must not conceal another unaccounted native run.');
      if (history.sessionInfo.hasActiveRun === false && history.pendingInputs?.total === 0 && activeProducers.length === 0) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    assert.equal(history.sessionInfo.hasActiveRun, false, 'Exact whole terminals must be followed by native housekeeping cleanup.');
    assert.equal(history.pendingInputs?.total, 0);
    assert.deepEqual(activeProducers, []);
    const current = (await request('sessions.describe', { key: subject.sessionKey, agentId: subject.agentId })).session;
    assert.equal(current.sessionId, subject.sessionId); assert.equal(current.lifecycleRevision, subject.lifecycleRevision);
    return history;
  };
  const scenarioTurn = async (body, tool, text) => {
    const failedResult = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .filter(block => block.type === 'tool_result').at(-1);
    if (failedResult?.is_error || preparationFailures.length || scenarioFailure) {
      recordPreparationFailure('native.tool_result', JSON.stringify(failedResult?.content));
      return text('Native preparation or execution was rejected. No further task was dispatched and no successful team result is claimed.');
    }
    const actor = body.model === 'team-organizer' ? { agentId: 'main', runtimeId: 'openclaw' }
      : collaborationMembers.find(member => matchesModel(member, body));
    assert.ok(actor, 'Each collaboration model must match a fixed member.');
    const context = contextOf(body);
    assert.ok(context.includes(`collaboration-role-marker-${actor.agentId}`), `Missing canonical role for ${actor.agentId}`);
    assert.ok(!context.includes('project-persona-must-not-load'));
    collaborationContexts.add(actor.agentId);
    const names = (body.tools ?? []).map(tool => tool.name);
    if (actor.runtimeId !== 'openclaw') assert.ok(names.every(name => /^mcp__runtime[-_]tools__/u.test(name)));
    const emittedId = id => id.replace(/[^A-Za-z0-9]/gu, '');
    const call = (id, name, args) => {
      const mcp = names.find(candidate => /^mcp__runtime[-_]tools__/u.test(candidate) && candidate.endsWith(`__${name}`));
      return names.includes(name) ? tool(emittedId(id), name, args) : mcp ? tool(emittedId(id), mcp, args)
        : tool(emittedId(id), names.find(candidate => candidate.endsWith('__tool_call')) ?? 'tool_call', { id: name, args });
    };
    const verifiedRead = id => {
      const blocks = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
      const result = blocks.findLast(block => block.type === 'tool_result' && block.tool_use_id === emittedId(id));
      if (!result || result.is_error || !JSON.stringify(result.content ?? null).includes('ordinary-host-tool-success')) {
        const diagnostic = { reason: 'fixtureToolResultMismatch', agentId: actor.agentId, expectedToolCallId: emittedId(id),
          observed: blocks.filter(block => ['tool_use', 'tool_result'].includes(block.type)).slice(-8).map(block => ({
            type: block.type, id: block.id, toolUseId: block.tool_use_id, name: block.name, isError: block.is_error,
            marker: JSON.stringify(block.content ?? null).includes('ordinary-host-tool-success'),
          })) };
        modelVerificationFailures.push(diagnostic);
        throw new Error(`The actual dinner read result could not be correlated: ${JSON.stringify(diagnostic)}`);
      }
      collaborationReads.set(actor.agentId, (collaborationReads.get(actor.agentId) ?? 0) + 1);
    };
    const phase = collaborationPhases.get(actor.agentId) ?? 0;
    collaborationPhases.set(actor.agentId, phase + 1);
    if (actor.agentId === 'main') {
      if (phase === 0) return call('source_dinner_read', 'read', { path: path.join(workspace, 'fixture.txt') });
      if (phase === 1) verifiedRead('source_dinner_read');
      const prepareTarget = workerIds[phase - 1];
      if (prepareTarget) return call(`prepare_dinner_${prepareTarget}`, 'task_assistants', {
        agentId: automaticMembers ? agents.find(agent => agent.id === prepareTarget).name : prepareTarget,
      });
      const dispatchTarget = sourceTargets[phase - 1 - workerIds.length];
      if (dispatchTarget) return call(`dispatch_dinner_${dispatchTarget}`, 'sessions_send', {
        sessionKey: memberKey(dispatchTarget),
        message: 'Read fixture.txt, check the shared dinner constraints, and send your result to the organizer. Relay to your assigned next member if applicable.',
        timeoutSeconds: 0,
      });
      if (!reportTokens.every(report => context.includes(report)))
        return text('The dinner task is underway; the organizer is awaiting the remaining native results.');
      if (!collaborationSealIssued) {
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
          const deliveries = coordinator.read(sourceId).deliveries;
          if (deliveries.length === expectedEdges.length && deliveries.every(delivery => delivery.state === 'accepted' && delivery.runId)) break;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        const deliveries = coordinator.read(sourceId).deliveries;
        assert.equal(deliveries.length, expectedEdges.length, 'Every source, relay and return delivery must actually exist before sealing.');
        assert.ok(deliveries.every(delivery => delivery.state === 'accepted' && delivery.runId));
        // Sealing closes new sends. The outer coordinator still requires every
        // exact whole terminal before it can report this batch as settled.
        assert.equal(deliveries.filter(delivery => delivery.to !== 'main').length, workRoutes.length);
        collaborationSealIssued = true;
        return call('seal_dinner_team', 'task_assistants', { seal: true });
      }
      return text(`Dinner decision combines ${workerIds.map(agentId => `dinner-result-${agentId}`).join(' and ')}: choose a peanut-free, shellfish-free shared meal for ${totalMembers} within CNY 180.`);
    }
    const relayTarget = workRoutes.find(([from]) => from === actor.agentId)?.[1];
    const span = relayTarget ? 4 : 3;
    const step = phase % span;
    const turn = Math.floor(phase / span);
    // Native peer follow-up replies are not new assigned work in this scenario.
    if (allRuntimeTeam && turn >= expectedReports.get(actor.agentId)) return text('REPLY_SKIP');
    const readId = `dinner_read_${actor.agentId}_${turn}`;
    if (step === 0) return call(readId, 'read', { path: path.join(workspace, 'fixture.txt') });
    if (step === 1) verifiedRead(readId);
    const report = `dinner-result-${actor.agentId}: fixture.txt confirms CNY 180 for ${totalMembers}, no peanuts and no shellfish; evidence=ordinary-host-tool-success; report=${resultToken(actor.agentId, turn)}.`;
    if (relayTarget && step === 1) return call(`dinner_relay_${actor.agentId}_${turn}`, 'sessions_send', { sessionKey: memberKey(relayTarget),
      message: `${report} Read the constraints independently, check the proposed dinner, then return the combined findings to the organizer.`, timeoutSeconds: 0 });
    if (step === (relayTarget ? 2 : 1)) return call(`dinner_return_${actor.agentId}_${turn}`, 'sessions_send', {
      sessionKey: sourceKey, message: report, timeoutSeconds: 0 });
    return text(`${report} Dinner task ${actor.agentId}/${turn} completed after its native result handoff.`);
  };
  const result = {
    config(endpoint) {
      return { agents: { ownership: 'explicit', defaults: { workspace, model: { primary: 'loopback/team-organizer' },
        systemAgent: { agentId: 'main' } },
        entries: Object.fromEntries(agents.map(agent => [agent.id,
          { model: agent.id === 'runtime-builtin' ? 'loopback/team-builtin' : 'loopback/team-organizer' }])) },
      models: { providers: { loopback: { baseUrl: endpoint, apiKey: 'synthetic-team-key', api: 'anthropic-messages',
        models: [{ id: 'team-organizer', name: 'Team organizer probe', contextWindow: 8192, maxTokens: 512 },
          { id: 'team-builtin', name: 'Owned OpenClaw member probe', contextWindow: 8192, maxTokens: 512 }] } } },
      tools: { allow: ['read', 'task_assistants', 'sessions_send'] },
      plugins: { allow: ['acpx', 'runtime-services', 'agent-team'],
        entries: { 'runtime-services': { enabled: true }, 'agent-team': { enabled: true } } } };
    },
    modelTurn(body) {
      try {
        if (!active) return null;
        if (modelCalls.length < 24) modelCalls.push({ model: body.model, tools: (body.tools ?? []).map(tool => tool.name),
          organizerPhase, peerPhase, groupMode,
          toolResults: body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
            .filter(block => block.type === 'tool_result').slice(-2)
            .map(block => ({ isError: block.is_error, content: JSON.stringify(block.content).slice(0, 800) })),
        });
        const tool = (id, name, input) => ({ content: [{ type: 'tool_use', id, name, input }], stopReason: 'tool_use' });
        const text = value => ({ content: [{ type: 'text', text: value }], stopReason: 'end_turn' });
        if (scenario && scenarioFailure) return text('The fixture scenario has failed; no further task is dispatched.');
        if (scenario && !groupMode) return scenarioTurn(body, tool, text).catch(captureScenarioFailure);
        if (body.model === 'team-organizer') {
          const names = (body.tools ?? []).map(tool => tool.name);
          if (scenario && groupMode && (groupPhases.get('main') ?? 0) >= groupRoundTarget * 2) {
            const context = contextOf(body);
            assert.ok(context.includes('A group discussion has ended.') && context.includes(groupRoom.id));
            for (const actor of groupActors) assert.ok(context.includes(`Group member ${actor.agentId} read the synthetic fixture`),
              `The source summary must receive the public result of ${actor.agentId}.`);
            groupSummaryCalls++;
            return text(`Dinner group summary: all ${totalMembers} members read the shared constraints and recommend a peanut-free, shellfish-free meal for ${totalMembers} within CNY 180.`);
          }
          if (!(scenario && groupMode) && (groupMode || (!names.includes('tool_call') &&
              (!names.includes('task_assistants') || !names.includes('sessions_send')))))
            return text('Synthetic Team workspace');
          if (!scenario || !groupMode) {
            const call = (id, name, args) => names.includes(name)
              ? tool(id, name, args) : tool(id, 'tool_call', { id: name, args });
            if (organizerPhase++ === 0) return call('organizer_prepare', 'task_assistants', { agentId: peerAgent });
            if (organizerPhase === 2) return call('organizer_send', 'sessions_send', { sessionKey: peerKey,
              message: 'Read fixture.txt once, send the result back to the organizer, then finish.', timeoutSeconds: 0 });
            return text('Organizer observed the native Team handoff.');
          }
        }
        const names = (body.tools ?? []).map(tool => tool.name);
        const mcpName = name => names.find(candidate => /^mcp__runtime[-_]tools__/u.test(candidate) && candidate.endsWith(`__${name}`));
        const call = (id, name, args) => mcpName(name)
          ? tool(id, mcpName(name), args)
          : tool(id, mcpName('tool_call'), { id: name, args });
        if (negativeGroupMode) {
          if (negativeGroupPhase++ === 0)
            return { ...call('disabled_group_read', 'read', { path: path.join(workspace, 'fixture.txt') }),
              expectedGatewayTools: ['read', 'sessions_send', 'skills_read'] };
          const last = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
            .filter(block => block.type === 'tool_result').at(-1);
          assert.ok(last, 'The disabled group direct turn must receive an actual tool result.');
          const result = JSON.stringify(last);
          assert.ok(result.includes('The session policy owner or exact run is unavailable or retired.'), result.slice(0, 800));
          assert.ok(!result.includes('ordinary-host-tool-success'), 'A retired owner must not run its old tool.');
          negativeGroupReadDenied = true;
          return { ...text('Disabled group tool access was denied.'), expectedGatewayTools: ['read', 'sessions_send', 'skills_read'] };
        }
        if (humanMode) {
          if (!mcpName('read') && !mcpName('tool_call')) return null;
          if (peerPhase++ === 0) return call('human_member_read', 'read', { path: path.join(workspace, 'fixture.txt') });
          const result = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
            .findLast(block => block.type === 'tool_result' && block.tool_use_id === 'human_member_read');
          assert.ok(result && !result.is_error && JSON.stringify(result.content).includes('ordinary-host-tool-success'),
            `The new human member read failed: ${JSON.stringify(result).slice(0, 1400)}`);
          humanReadConfirmed = true;
          return text('human member turn complete');
        }
        if (groupMode) {
          const member = groupActors.find(candidate => scenario ? matchesModel(candidate, body)
            : candidate.modelId === body.model || (candidate.runtimeId === 'acp-claude' && /^claude-/u.test(body.model)));
          assert.ok(member, 'Each actual group model must match its frozen runtime selection.');
          if (member.runtimeId !== 'openclaw') assert.ok(names.every(name => /^mcp__runtime[-_]tools__/u.test(name)));
          const groupToolId = id => scenario ? id.replace(/[^A-Za-z0-9]/gu, '') : id;
          const groupCall = (id, name, input) => member.runtimeId !== 'openclaw' ? call(groupToolId(id), name, input)
            : names.includes(name) ? tool(groupToolId(id), name, input) : tool(groupToolId(id), 'tool_call', { id: name, args: input });
          const preparedGroupTurn = turn => ({ ...turn, expectedGatewayTools: ['read', 'sessions_send', 'skills_read'] });
          const context = contextOf(body);
          if (scenario) {
            const evidence = { reason: 'groupContextMismatch', actor: member.agentId,
              phase: groupPhases.get(member.agentId) ?? 0,
              groupChatTypePresent: /"chat_type"\s*:\s*"group"/u.test(context),
              privateCanonicalMemoryCanaryPresent: context.includes('private-group-memory-canary') };
            if (!evidence.groupChatTypePresent || evidence.privateCanonicalMemoryCanaryPresent)
              modelVerificationFailures.push(evidence);
          }
          assert.ok(context.includes(`group-role-marker-${member.agentId}`),
            `Use the member canonical role home: agent=${member.agentId} phase=${groupPhases.get(member.agentId) ?? 0}` +
            ` previousResponse=${typeof body.previous_response_id === 'string'} inputTypes=${(body.input ?? []).map(item => item.type).join(',')}`);
          assert.match(context, /"chat_type"\s*:\s*"group"/u, 'The real inbound context must be a group.');
          assert.ok(!context.includes('private-group-memory-canary'), 'Private canonical MEMORY must not enter a group prompt.');
          assert.ok(!context.includes('blocked-direct-input-canary'), 'A rejected direct input must never be replayed into a group prompt.');
          assert.ok(!context.includes('project-persona-must-not-load'), 'Project persona must not replace the canonical role.');
          groupContexts.add(member.agentId);
          const phase = groupPhases.get(member.agentId) ?? 0;
          groupPhases.set(member.agentId, phase + 1);
          if (phase % 2 === 0) return preparedGroupTurn(groupCall(`group_read_${member.agentId}_${phase}`, 'read', { path: path.join(workspace, 'fixture.txt') }));
          const readResult = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
            .filter(block => block.type === 'tool_result').at(-1);
          if (scenario) {
            assert.equal(readResult?.tool_use_id, groupToolId(`group_read_${member.agentId}_${phase - 1}`));
            assert.ok(readResult && !readResult.is_error, 'The current group read must succeed.');
          }
          assert.ok(JSON.stringify(readResult ?? null).includes('ordinary-host-tool-success'), 'The actual group run must complete its source-bound Gateway read.');
          groupReadObserved = true;
          groupReads.add(member.agentId);
          if (holdGroup && member.runtimeId !== 'openclaw') { groupHolds.add(member.agentId); return { hold: true }; }
          return preparedGroupTurn(text(`Group member ${member.agentId} read the synthetic fixture for contribution ${Math.floor(phase / 2) + 1}.`));
        }
        if (!mcpName('sessions_send') && !mcpName('tool_call')) return null;
        if (peerPhase++ === 0) return call('peer_read', 'read', { path: path.join(workspace, 'fixture.txt') });
        if (peerPhase === 2) {
          const result = JSON.stringify(body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
            .filter(block => block.type === 'tool_result').slice(-1));
          assert.ok(result.includes('ordinary-host-tool-success'), `The delegated Gateway read failed: ${result.slice(0, 1400)}`);
          return call('peer_return', 'sessions_send', { sessionKey: sourceKey,
            message: 'The runtime member read the synthetic fixture successfully.', timeoutSeconds: 0 });
        }
        return text('Runtime member completed the Team task.');
      } catch (error) { return captureScenarioFailure(error); }
    },
    async attach(value) {
      client = value;
      aliases.clear();
      const receipt = await client.request('agent-team.app.handshake', {});
      assert.equal(receipt.pluginId, 'agent-team');
      const nativeEntry = path.join(extensionRoot, 'agent-team/index.js');
      assert.equal(path.resolve(receipt.nativeEntry), path.resolve(nativeEntry));
      assert.equal(receipt.sourceSha256, createHash('sha256').update(await fs.readFile(nativeEntry)).digest('hex'));
      for (const binding of receipt.gatewayMethods) aliases.set(binding.method, binding.alias);
    },
    getOwnedSubject() {
      const native = bindings.get(peerId)?.nativeBinding;
      assert.ok(native);
      return { sessionKey: native.sessionKey, sessionId: native.sessionId, lifecycleRevision: native.lifecycleRevision };
    },
    prepareOrdinaryMemberTurn() { active = true; humanMode = true; groupMode = false; peerPhase = 0; humanReadConfirmed = false; },
    getOrdinaryMemberTurnProof() { return { readConfirmed: humanReadConfirmed }; },
    getPreparationFailures() { return [...preparationFailures]; },
    getScenarioFailure() { return scenarioFailure; },
    getScenarioDiagnostics() {
      const collaboration = coordinator.read(sourceId);
      const group = discussion.metadata.get(groupRoom?.id ?? 'runtime-group');
      return { scenario: scenario ?? 'single-external-peer', sourcePurpose,
        source: { sessionKey: sourceKey, sessionId: sourceNative?.sessionId,
          lifecycleRevision: sourceNative?.lifecycleRevision, rootRunId },
        preparationFailures: [...preparationFailures], modelVerificationFailures: [...modelVerificationFailures], scenarioFailure,
        nativeOperations: [...nativeOperations], cleanupObservations: [...cleanupObservations],
        nativeSends: observed.filter(event => event.operation === 'native-send').map(event => ({
          sessionKey: event.sessionKey, sourceRunId: event.sourceRunId, toolCallId: event.toolCallId,
          targetSessionKey: event.input?.sessionKey,
        })),
        preparedPeers: collaborationMembers.map(member => ({ agentId: member.agentId, runtimeId: member.runtimeId,
          bindingState: bindings.get(member.sessionId)?.state, nativeBinding: preparedNatives.get(member.sessionId) })),
        collaboration: { members: collaboration.room?.members ?? [], rounds: collaboration.rounds,
          deliveries: collaboration.deliveries.map(({ id, from, to, toolCallId, sourceRunId, runId, state, executionOutcome }) =>
            ({ id, from, to, toolCallId, sourceRunId, runId, state, executionOutcome })) },
        discussion: group ? { id: group.id, members: group.members } : undefined,
        wholeTerminals: terminalEvents.map(({ sessionKey, sessionId, runId, data }) =>
          ({ sessionKey, sessionId, runId, phase: data.phase, executionSettled: data.executionSettled, aborted: data.aborted })) };
    },
    onEvent(event) {
      if (event.event === 'agent') {
        coordinator.observeExecution(event.payload);
        if (event.payload?.stream === 'lifecycle' && event.payload.data?.executionSettled === true) terminalEvents.push(event.payload);
      }
      if (event.event !== 'plugin.agent-team.requested') return;
      // The coordinator normalizes its request in place. Keep the actual wire
      // observation independent from that business continuation.
      observed.push(structuredClone(event.payload));
      const operation = (async () => {
        const externalMember = collaborationMembers.find(member => member.runtimeId !== 'openclaw' &&
          member.sessionKey === event.payload.sessionKey);
        if (externalMember && event.payload.operation === 'native-send') {
          const native = bindings.get(externalMember.sessionId).nativeBinding;
          const proof = await request('acpx.agentRuntimes.describeRun', { runtimeId: externalMember.runtimeId,
            sessionKey: externalMember.sessionKey, sessionId: native.sessionId, runId: event.payload.sourceRunId });
          assert.equal(proof.active, true); assert.equal(proof.proven, true);
          assert.equal(proof.lifecycleRevision, native.lifecycleRevision);
          if (scenario) {
            assert.equal(proof.modelRef, native.modelRef);
            assert.ok(proof.verifiedUseCases.includes('collaboration'));
          }
          assert.equal(typeof event.payload.toolCallId, 'string');
          assert.ok(event.payload.toolCallId.length > 0);
        }
        await coordinator.handle(event.payload);
      })();
      pending.add(operation);
      void operation.catch(error => failures.push(error.message)).finally(() => pending.delete(operation));
    },
    async run() {
      assert.ok(client);
      active = true;
      if (scenario) {
        assert.equal(sourcePurpose, undefined, 'Collaboration and discussion require independent fresh fixture sources.');
        sourcePurpose = 'collaboration';
        await writeScenarioFixture();
        for (const actor of [{ agentId: 'main' }, ...collaborationMembers])
          await request('agents.files.set', { agentId: actor.agentId, name: 'AGENTS.md',
            content: `Synthetic dinner collaborator: collaboration-role-marker-${actor.agentId}.` });
      }
      // Seed the conversation that already exists when a desktop user starts Team.
      await request('sessions.create', { key: sourceKey, agentId: 'main', cwd: workspace,
        model: 'loopback/team-organizer', agentRuntime: 'openclaw', permissionMode: 'full' }, { timeoutMs: 120_000 });
      sourceNative = (await request('sessions.describe', { key: sourceKey })).session;
      sourceTurnId = randomUUID();
      const prompt = classes.appendAgentTeamInstruction(scenario
        ? allRuntimeTeam
          ? 'Read fixture.txt and coordinate Claude Code, Codex, OpenCode, DeepSeek Harness and Hermes to choose dinner. Send each member the task, then collect, seal and summarize all five findings.'
          : fourMemberTeam
          ? 'Read fixture.txt and coordinate Assistant B, Claude Code, and Codex to choose dinner for four. Prepare all peers and send the first task to Assistant B. Assistant B relays to Claude Code, then Claude Code relays to Codex. Collect the three findings, seal and summarize.'
          : 'Read fixture.txt and coordinate Assistant B and Codex to choose dinner for three. Prepare both peers, send each an explicit task, have Assistant B relay dietary findings to Codex, collect both findings, then seal and summarize.'
        : 'Prepare the runtime member and send the synthetic task.', 'task');
      const accepted = await request('chat.send', { sessionKey: sourceKey, sessionId: sourceNative.sessionId,
        message: prompt, idempotencyKey: sourceTurnId, justdoUserInitiated: true, deliver: false, timeoutMs: 0 });
      rootRunId = accepted.runId; sourceAccepted = true;
      if (scenario) {
        const deadline = Date.now() + (allRuntimeTeam ? 480_000 : 180_000);
        while (Date.now() < deadline) {
          if (scenarioFailure) throw new Error(`Team scenario model verification failed: ${scenarioFailure.message}`);
          if (failures.length) throw new Error(`Team fixture failed: ${failures.join(', ')}`);
          if (preparationFailures.length) {
            throw new Error(`Team scenario native call failed: ${preparationFailures[0].reason}`);
          }
          const sourceTerminal = terminalEvents.find(event => event.sessionKey === sourceKey &&
            event.sessionId === sourceNative.sessionId && event.runId === rootRunId &&
            ['end', 'error'].includes(event.data.phase));
          if (sourceTerminal && pending.size === 0 &&
              (sourceTerminal.data.phase === 'error' || sourceTerminal.data.aborted === true))
            throw new Error(`Source A whole-run failed before team completion: ${String(sourceTerminal.data.error ?? 'native source execution failed').slice(0, 1800)}`);
          const snapshot = coordinator.read(sourceId);
          if (sourceTerminal && pending.size === 0 && !snapshot.room)
            throw new Error('Source A completed without native Team preparation.');
          if (snapshot.deliveries.length === expectedEdges.length && snapshot.rounds.find(round => round.id === sourceTurnId)?.state === 'settled') break;
          await new Promise(resolve => setTimeout(resolve, 30));
        }
        await Promise.all(pending);
        assert.deepEqual(failures, []);
        const snapshot = coordinator.read(sourceId);
        assert.equal(snapshot.room.members.length, totalMembers);
        assert.deepEqual(snapshot.room.members.map(member => member.agentId).sort(), ['main', ...workerIds].sort());
        const batch = snapshot.rounds.find(round => round.id === sourceTurnId);
        assert.equal(batch?.state, 'settled'); assert.equal(batch.pending, 0);
        assert.equal(collaborationSealIssued, true);
        assert.deepEqual([...collaborationContexts].sort(), ['main', ...workerIds].sort());
        assert.deepEqual([...collaborationReads].sort(), [['main', 1], ...expectedReports].sort());
        const deliveries = snapshot.deliveries;
        assert.equal(deliveries.length, expectedEdges.length);
        assert.deepEqual(deliveries.map(delivery => `${delivery.from}->${delivery.to}`).sort(), expectedEdges);
        assert.equal(new Set(deliveries.map(delivery => delivery.runId)).size, expectedEdges.length);
        for (const delivery of deliveries) {
          assert.equal(delivery.roundId, sourceTurnId);
          assert.equal(delivery.state, 'accepted'); assert.equal(delivery.executionOutcome, 'completed');
          assert.ok(whole(collaborationIdentity(delivery)), `Missing exact whole terminal for delivery ${delivery.id}`);
          assert.ok(delivery.from === 'main' ? delivery.sourceRunId === rootRunId :
            deliveries.some(incoming => incoming.to === delivery.from && incoming.runId === delivery.sourceRunId));
          const sender = snapshot.room.members.find(member => member.agentId === delivery.from);
          const target = snapshot.room.members.find(member => member.agentId === delivery.to);
          assert.ok(observed.some(event => event.operation === 'native-send' && event.sessionKey === sender.sessionKey &&
            event.sourceRunId === delivery.sourceRunId && event.toolCallId === delivery.toolCallId &&
            event.input?.sessionKey === target.sessionKey), `No actual native send matches delivery ${delivery.id}`);
        }
        assert.ok(whole({ sessionKey: sourceKey, sessionId: sourceNative.sessionId, runId: rootRunId }));
        assert.ok(whole({ sessionKey: sourceKey, sessionId: sourceNative.sessionId, runId: batch.closingRunId }));
        for (const member of collaborationMembers) {
          const fixed = preparedNatives.get(member.sessionId);
          assert.ok(fixed);
          if (member.runtimeId === 'openclaw') assert.equal(bindings.has(member.sessionId), false);
          const described = (await request('sessions.describe', { key: member.sessionKey, agentId: member.agentId })).session;
          assert.equal(described.sessionId, fixed.sessionId); assert.equal(described.lifecycleRevision, fixed.lifecycleRevision);
          assert.deepEqual(classes.readSessionExecutionEvidence(described), { runtimeId: member.runtimeId,
            modelRef: member.runtimeId === 'openclaw' ? 'loopback/team-builtin' : `${member.runtimeId}/${member.modelId}`, explicitRuntime: true });
          const history = await waitForSubjectCleanup({ ...fixed, agentId: member.agentId },
            deliveries.filter(delivery => delivery.to === member.agentId).map(delivery => delivery.runId));
          assert.ok(JSON.stringify(history.messages).includes(`dinner-result-${member.agentId}`));
        }
        const history = await waitForSubjectCleanup({ agentId: 'main', runtimeId: 'openclaw', sessionKey: sourceKey,
          sessionId: sourceNative.sessionId, lifecycleRevision: sourceNative.lifecycleRevision },
        [rootRunId, ...deliveries.filter(delivery => delivery.to === 'main').map(delivery => delivery.runId)]);
        assert.ok(history.messages.some(message => message.role === 'assistant' &&
          JSON.stringify(message.content).includes('Dinner decision combines') &&
          workerIds.every(agentId => JSON.stringify(message.content).includes(`dinner-result-${agentId}`))));
        return { scenario, totalMembers, memberRuntimes: ['openclaw', ...workerIds.map(agentId =>
          collaborationMembers.find(member => member.agentId === agentId).runtimeId)],
          actualDeliveries: deliveries.length, workerRuns: deliveries.filter(delivery => delivery.to !== 'main').length,
          ...(allRuntimeTeam ? { organizerDispatchedToEveryMember: true } : { peerRelay: true }),
          everyMemberRead: true, canonicalRoles: true, fixedRuntimeAndNativeIdentity: true, exactWholeRuns: true,
          ...(threeMemberTeam ? { bothPeerResultsInSource: true } : { allPeerResultsInSource: true }),
          sourceSealed: true, sourceCleanupSettled: true, producersRetired: true,
          fakeMainPorts: ['product/profile metadata', 'atomic execution binding preparation'] };
      }
      const deadline = Date.now() + (coldAutomaticPeer ? 180_000 : 90_000);
      while (Date.now() < deadline) {
        if (failures.length) throw new Error(`Team fixture failed: ${failures.join(', ')}`);
        const sourceTerminal = terminalEvents.find(event => event.sessionKey === sourceKey && event.runId === rootRunId);
        if (sourceTerminal && !observed.some(event => event.operation === 'ensure' && event.sessionKey === sourceKey)) break;
        const returned = observed.some(event => event.sessionKey === peerKey && event.operation === 'native-send');
        const peerSettled = terminalEvents.some(event => event.sessionKey === peerKey && ['end', 'error'].includes(event.data.phase));
        if (peerSettled && !returned) break;
        const deliveries = coordinator.read(sourceId).deliveries;
        const roundTripSettled = deliveries.some(row => row.from === 'main' && row.to === peerAgent && row.executionOutcome === 'completed') &&
          deliveries.some(row => row.from === peerAgent && row.to === 'main' && row.executionOutcome === 'completed');
        if (returned && peerSettled && sourceTerminal && roundTripSettled) break;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      await Promise.all(pending);
      assert.deepEqual(failures, []);
      const sourceToolDiagnostics = observed.some(event => event.operation === 'ensure' && event.sessionKey === sourceKey)
        ? undefined : await request('chat.history', { sessionKey: sourceKey, limit: 16 }).then(history =>
          (history.messages ?? []).filter(message => String(message.role).toLowerCase().includes('tool')).map(message => ({
            role: message.role, toolName: message.toolName, isError: message.isError,
            text: (message.content ?? []).filter?.(block => block.type === 'text').map(block => block.text).join('\n').slice(0, 600),
          }))).catch(() => undefined);
      assert.ok(observed.some(event => event.operation === 'ensure' && event.sessionKey === sourceKey),
        `No Team ensure: ${JSON.stringify({ requests: observed.map(event => ({ operation: event.operation,
          sessionKey: event.sessionKey, runId: event.sourceRunId })),
        sourceToolDiagnostics,
        sourceTerminals: terminalEvents.filter(event => event.sessionKey === sourceKey).map(event => ({
          runId: event.runId, phase: event.data.phase, aborted: event.data.aborted,
          error: typeof event.data.error === 'string' ? event.data.error.slice(0, 400) : undefined,
        })) })}`);
      assert.ok(observed.some(event => event.operation === 'native-send' && event.sessionKey === sourceKey));
      const peerReturned = observed.some(event => event.operation === 'native-send' && event.sessionKey === peerKey);
      const peerDiagnostics = peerReturned ? undefined : {
        modelCalls,
        deliveries: coordinator.read(sourceId).deliveries,
        terminals: terminalEvents.filter(event => event.sessionKey === peerKey),
        tools: await request('chat.history', { sessionKey: peerKey, limit: 16 }).then(history =>
          (history.messages ?? []).filter(message => String(message.role).toLowerCase().includes('tool')).map(message => ({
            role: message.role, toolName: message.toolName, isError: message.isError,
            text: (message.content ?? []).filter?.(block => block.type === 'text').map(block => block.text).join('\n').slice(0, 1200),
          }))).catch(() => undefined),
      };
      assert.ok(peerReturned, `No native peer return: ${JSON.stringify(peerDiagnostics)}`);
      const peerTerminal = terminalEvents.find(event => event.sessionKey === peerKey);
      assert.ok(peerTerminal?.data.executionSettled); assert.equal(peerTerminal.data.phase, 'end');
      assert.equal(peerTerminal.sessionId, bindings.get(peerId).nativeBinding.sessionId);
      const deliveries = coordinator.read(sourceId).deliveries;
      assert.ok(deliveries.some(row => row.from === 'main' && row.to === peerAgent));
      assert.ok(deliveries.some(row => row.from === peerAgent && row.to === 'main'));
      const returned = observed.find(event => event.operation === 'native-send' && event.sessionKey === peerKey);
      assert.ok(deliveries.some(row => row.from === peerAgent && row.to === 'main' &&
        row.toolCallId === returned.toolCallId && row.sourceRunId === returned.sourceRunId && row.sourceRunId === peerTerminal.runId));
      assert.ok(deliveries.every(row => row.executionOutcome === 'completed'));
      if (coldAutomaticPeer) assert.equal(collaborationModelResolutions, 1, 'The cold collaboration peer resolved once.');
      return { nativeTeamHooks: true, fixedPeerPreparation: true, nativeScopedPeerSend: true,
        externalRunProducerProof: true, externalGatewayToolReturn: true, exactPeerWholeRunTerminal: true,
        ...(coldAutomaticPeer ? { collaborationModelResolutions } : {}),
        fakeMainPorts: ['product/profile metadata', 'atomic execution binding preparation'] };
    },
    async prepareGroupSource() {
      assert.ok(client);
      if (scenario) {
        assert.equal(sourcePurpose, undefined, 'Discussion must not reuse the collaboration source history.');
        sourcePurpose = 'discussion';
        await writeScenarioFixture();
      }
      await request('sessions.create', { key: sourceKey, agentId: 'main', cwd: workspace,
        model: 'loopback/team-organizer', agentRuntime: 'openclaw', permissionMode: 'full' });
      sourceNative = (await request('sessions.describe', { key: sourceKey })).session;
      assert.ok(sourceNative?.sessionId && sourceNative.lifecycleRevision);
    },
    async runGroup({ reuse = false, hold = false, sourceDenied = false } = {}) {
      // Qualification and all execution policies are the unmodified production
      // paths; this fixture supplies only synthetic product metadata.
      assert.ok(client && sourceNative);
      active = true; groupMode = true; peerPhase = 0;
      const rounds = hold || sourceDenied ? 1 : 2;
      groupRoundTarget = rounds; groupSummaryCalls = 0;
      modelCalls.length = 0;
      humanMode = false; negativeGroupMode = false; holdGroup = hold; groupHolds.clear();
      groupPhases.clear(); groupReads.clear(); groupContexts.clear();
      for (const member of groupActors) {
        await request('agents.files.set', { agentId: member.agentId, name: 'AGENTS.md',
          content: `Synthetic canonical group role: group-role-marker-${member.agentId}.` });
        await request('agents.files.set', { agentId: member.agentId, name: 'MEMORY.md',
          content: 'private-group-memory-canary: this private memory must never enter a group prompt.' });
      }
      const source = { agentId: 'main', sessionKey: sourceKey, sessionId: sourceNative.sessionId,
        lifecycleRevision: sourceNative.lifecycleRevision };
      const message = 'Read fixture.txt with the Gateway read tool, then contribute one short result.';
      const createdFromOrganizer = allRuntimeTeam ? await discussion.fromAgent(sourceId, {
        action: 'create', title: 'Runtime group probe', message, rounds, organizerParticipates: true,
        agentIds: groupMembers.map(member => agents.find(agent => agent.id === member.agentId).name),
      }, randomUUID(), () => assert.ok(current), Date.now() + 240_000) : undefined;
      const room = createdFromOrganizer ? discussion.metadata.get(createdFromOrganizer.roomId)
        : reuse ? discussion.metadata.get(groupRoom.id) : await discussion.create({
        id: sourceDenied ? 'runtime-denied-group' : 'runtime-group', title: 'Runtime group probe', cwd: workspace,
        permissionMode: 'full', sourceSessionId: sourceId, agentIds: groupMembers.map(member => member.agentId), rounds }, source, true);
      assert.ok(room); groupRoom = room;
      if (scenario) {
        assert.equal(sourcePurpose, 'discussion');
        assert.deepEqual(room.members.map(member => member.agentId).sort(), groupActors.map(actor => actor.agentId).sort());
        assert.equal(room.members.length, totalMembers);
        assert.equal(room.members.filter(member => member.ownership === 'source').length, 1);
        assert.equal(room.members.find(member => member.ownership === 'source').agentId, 'main');
      }
      for (const member of createdFromOrganizer ? [] : room.members) {
        const key = member.ownership === 'source' ? sourceKey : `agent:${member.agentId}:agent-team:group:${room.id}`;
        await request('sessions.messages.subscribe', { key, agentId: member.agentId });
      }
      assert.equal(discussion.metadata.runtimeSelections.get(room.id, 'main'), undefined);
      const member = discussion.metadata.runtimeSelections.get(room.id, peerAgent);
      assert.equal(member.confirmation.runtimeId, runtimeId);
      if (!createdFromOrganizer) await discussion.send({ roomId: room.id, requestId: randomUUID(), expectedRevision: room.revision,
        message,
        selectedAgentIds: sourceDenied ? groupMembers.filter(member => member.runtimeId !== 'openclaw').slice(0, 1).map(member => member.agentId)
          : [...groupMembers.map(member => member.agentId), 'main'], rounds });
      if (allRuntimeTeam) assert.deepEqual(groupModelResolutions.sort(), groupMembers.map(member => member.runtimeId).sort());
      const batchId = discussion.metadata.latestRun(room.id).discussionId;
      // The observation window includes the source summary after both member rounds settle.
      const deadline = Date.now() + (allRuntimeTeam ? 420_000 : automaticMembers ? 300_000 : 90_000);
      let status;
      while (Date.now() < deadline) {
        if (scenarioFailure) throw new Error(`Team scenario model verification failed: ${scenarioFailure.message}`);
        status = await request('teamDiscussion.status', { roomId: room.id, discussionId: batchId });
        await discussion.reconcile();
        const summary = discussion.metadata.summary(batchId);
        if (status.state !== 'running' && status.state !== 'unknown' &&
            (!summary || ['delivered', 'failed', 'cancelled'].includes(summary.state))) break;
        await new Promise(resolve => setTimeout(resolve, automaticMembers ? 250 : 50));
      }
      const executions = discussion.metadata.executions(batchId);
      const summary = discussion.metadata.summary(batchId);
      const operationId = createHash('sha256').update(JSON.stringify(['discussion', batchId])).digest('hex');
      const required = (await request('runtimeServices.receipts.inspect', { ownerId: 'agent-team', operationId })).receipt;
      const missingWhole = () => executions.filter(execution => !terminalEvents.some(event =>
        event.runId === execution.runId && event.sessionKey === execution.sessionKey && event.sessionId === execution.sessionId &&
        event.data.executionSettled === true)).map(({ agentId, sessionKey, sessionId, runId }) => ({ agentId, sessionKey, sessionId, runId }));
      const eventDeadline = Date.now() + 5_000;
      while (missingWhole().length && Date.now() < eventDeadline) await new Promise(resolve => setTimeout(resolve, 25));
      const expectedState = hold || sourceDenied ? 'cancelled' : 'completed';
      const diagnostics = status.state === expectedState ? undefined : {
        status: { state: status.state, cleanupComplete: status.cleanupComplete, settledRunIds: status.settledRunIds },
        executions, summary, modelCalls: modelCalls.filter(call => call.groupMode),
        terminals: terminalEvents.map(event => ({ sessionKey: event.sessionKey, sessionId: event.sessionId,
          runId: event.runId, phase: event.data.phase, settled: event.data.executionSettled,
          error: typeof event.data.error === 'string' ? event.data.error.slice(0, 400) : undefined })),
      };
      assert.equal(status.state, expectedState, `Group execution did not settle: ${JSON.stringify(diagnostics)}`);
      assert.equal(required?.state, 'settled');
      assert.equal(required.cleanupComplete, true);
      assert.equal(required.subjects.length, executions.length);
      for (const execution of executions) {
        assert.ok(required.settledRunIds.includes(execution.runId));
        assert.ok(required.subjects.some(subject => subject.runId === execution.runId && subject.sessionKey === execution.sessionKey &&
          subject.sessionId === execution.sessionId && subject.lifecycleRevision === execution.lifecycleRevision && subject.outcome === execution.outcome));
      }
      assert.deepEqual(missingWhole(), [], `Exact native receipt is ${required.state}; missing WebSocket whole events: ${JSON.stringify(missingWhole())}`);
      // Native final state is published only after cleanup. Exact per-run
      // whole terminals below independently establish execution settlement.
      if (sourceDenied) {
        assert.equal(groupReads.size, 0, 'The source deny ceiling must prevent every member read result.');
        const nativeLog = await fs.readFile(path.join(state, 'gateway.log'), 'utf8');
        assert.ok(nativeLog.includes('[AgentTeam] Discussion tool rejected stage=tool-ceiling'),
          'The actual native MCP target must reach and fail the source tool ceiling.');
        assert.ok(executions.length > 0 && executions.every(execution => execution.agentId !== 'main' &&
          groupMembers.some(member => member.agentId === execution.agentId && member.runtimeId !== 'openclaw')));
        for (const execution of executions) assert.ok(terminalEvents.some(event => event.runId === execution.runId &&
          event.sessionKey === execution.sessionKey && event.sessionId === execution.sessionId && event.data.executionSettled === true));
        return { sourceDenyReachedNativeTool: true, noReadResult: true, exactWholeRunSettled: true,
          groupCleanupSettled: true };
      }
      if (hold) {
        const externalMembers = groupMembers.filter(member => member.runtimeId !== 'openclaw');
        assert.deepEqual(executions.filter(execution => externalMembers.some(member => member.agentId === execution.agentId) &&
          execution.outcome === 'cancelled').map(execution => execution.agentId).sort(), externalMembers.map(member => member.agentId).sort());
        for (const execution of executions) assert.ok(terminalEvents.some(event => event.runId === execution.runId &&
          event.sessionKey === execution.sessionKey && event.sessionId === execution.sessionId && event.data.executionSettled === true));
        for (const execution of executions.filter(item => externalMembers.some(member => member.agentId === item.agentId))) {
          const memberRuntimeId = groupMembers.find(item => item.agentId === execution.agentId).runtimeId;
          const producer = await request('acpx.agentRuntimes.describeRun', { runtimeId: memberRuntimeId,
            sessionKey: execution.sessionKey, sessionId: execution.sessionId, runId: execution.runId });
          assert.equal(producer.active, false);
        }
        return { groupStopWholeRunSettled: true, groupStopCleanupSettled: true, producerRetired: true };
      }
      assert.equal(groupReadObserved, true);
      assert.deepEqual([...groupReads].sort(), groupActors.map(member => member.agentId).sort());
      assert.deepEqual([...groupContexts].sort(), groupActors.map(member => member.agentId).sort());
      if (scenario) {
        assert.equal(groupSummaryCalls, 1);
        for (const actor of groupActors) {
          assert.equal(groupPhases.get(actor.agentId), rounds * 2, `Each round must read and contribute for ${actor.agentId}.`);
          assert.equal(executions.filter(execution => execution.agentId === actor.agentId).length, rounds);
        }
      }
      assert.equal(executions.length, (groupMembers.length + 1) * rounds);
      assert.equal(new Set(executions.map(execution => execution.runId)).size, executions.length);
      for (const execution of executions) {
        assert.ok(terminalEvents.some(event => event.runId === execution.runId &&
          event.sessionKey === execution.sessionKey && event.sessionId === execution.sessionId && event.data.executionSettled === true),
        `Missing exact native whole-run event for agent=${execution.agentId} run=${execution.runId}`);
      }
      assert.equal(summary.state, 'delivered');
      assert.ok(terminalEvents.some(event => event.runId === summary.runId &&
        event.sessionKey === sourceKey && event.sessionId === sourceNative.sessionId &&
        event.data.executionSettled === true && event.data.phase === 'end'));
      assert.equal(terminalEvents.filter(event => event.runId === summary.runId &&
        event.sessionKey === sourceKey && event.sessionId === sourceNative.sessionId && event.data.executionSettled === true).length, 1);
      const summaryOperationId = createHash('sha256').update(JSON.stringify(['summary', batchId])).digest('hex');
      const summaryRequired = (await request('runtimeServices.receipts.inspect', {
        ownerId: 'agent-team', operationId: summaryOperationId,
      })).receipt;
      assert.equal(summaryRequired.state, 'settled');
      assert.equal(summaryRequired.cleanupComplete, true);
      assert.deepEqual(summaryRequired.settledRunIds, [summary.runId]);
      assert.deepEqual(summaryRequired.subjects, [{ agentId: 'main', sessionKey: sourceKey,
        sessionId: sourceNative.sessionId, lifecycleRevision: sourceNative.lifecycleRevision,
        runId: summary.runId, outcome: 'completed' }]);
      if (fourMemberTeam || allRuntimeTeam) for (const actor of groupActors) {
        const member = room.members.find(member => member.agentId === actor.agentId);
        const sessionKey = member.ownership === 'source' ? sourceKey : `agent:${actor.agentId}:agent-team:group:${room.id}`;
        const modelRef = actor.runtimeId === 'openclaw' ? `loopback/${actor.modelId}` : `${actor.runtimeId}/${actor.modelId}`;
        const native = (await request('sessions.describe', { key: sessionKey, agentId: actor.agentId })).session;
        assert.equal(native.sessionId, member.sessionId);
        assert.equal(native.lifecycleRevision, member.lifecycleRevision);
        assert.deepEqual(classes.readSessionExecutionEvidence(native), { runtimeId: actor.runtimeId, modelRef, explicitRuntime: true });
        const runs = executions.filter(execution => execution.agentId === actor.agentId);
        for (const execution of runs) {
          assert.equal(execution.sessionKey, sessionKey);
          assert.equal(execution.sessionId, member.sessionId);
          assert.equal(execution.lifecycleRevision, member.lifecycleRevision);
          assert.equal(execution.outcome, 'completed');
          assert.ok(whole(execution));
        }
        await waitForSubjectCleanup({ ...actor, sessionKey, sessionId: member.sessionId,
          lifecycleRevision: member.lifecycleRevision }, [...runs.map(execution => execution.runId),
          ...(member.ownership === 'source' ? [summary.runId] : [])]);
      }
      const publicHistory = await request('teamDiscussion.history', { roomId: room.id, discussionIds: [batchId],
        members: room.members.filter(member => member.ownership !== 'source').map(member => ({
          agentId: member.agentId, sessionId: member.sessionId,
          sessionKey: `agent:${member.agentId}:agent-team:group:${room.id}`,
        })) });
      for (const agentId of [...groupMembers.map(member => member.agentId), 'main'])
        assert.equal(publicHistory.messages.filter(message => message.role === 'assistant' && message.agentId === agentId).length, rounds);
      return { publicGroupDispatch: true, exactGroupMcpContext: true, borrowedSourceUnchanged: true,
        groupWholeRunAndCleanupSettled: true, originalSourceSummary: true,
        memberRuntimes: (scenario ? groupActors : groupMembers).map(member => member.runtimeId), rounds,
        ...(scenario ? { scenario, totalMembers, exactParticipantRuns: executions.length, sourceAlsoRead: true } : {}),
        ...(allRuntimeTeam ? { organizerAliasesResolved: true, initialModelResolutions: groupModelResolutions.length } : {}),
        ...(fourMemberTeam || allRuntimeTeam ? { allNativeSubjectsClean: true, externalProducersRetired: true } : {}),
        ownedBuiltinMember: !allRuntimeTeam, nativePublicMirrors: true, oneSourceSummary: true,
        canonicalGroupRoles: true, privateMemoryExcluded: true };
    },
    async waitForGroupHold() {
      const deadline = Date.now() + 65_000;
      while (Date.now() < deadline) {
        if (groupHolds.size === groupMembers.filter(member => member.runtimeId !== 'openclaw').length) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('No actual group CLI reached its held model request.');
    },
    async stopGroup() { assert.ok(groupRoom); return discussion.stop(groupRoom.id); },
    prepareDisabledGroupTurn() {
      active = true; groupMode = false; humanMode = false;
      negativeGroupMode = true; negativeGroupPhase = 0; negativeGroupReadDenied = false;
    },
    getDisabledGroupProof() { return { requiredOwnerDeniedRead: negativeGroupReadDenied }; },
    getGroupSubjects() {
      assert.ok(groupRoom);
      return groupRoom.members.filter(member => member.ownership !== 'source').map(member => ({
        agentId: member.agentId, sessionKey: `agent:${member.agentId}:agent-team:group:${groupRoom.id}`,
        sessionId: member.sessionId, lifecycleRevision: member.lifecycleRevision,
      }));
    },
    async dispose() { current = false; discussion.dispose(); await Promise.allSettled(pending); nativeDb.close(); },
  };
  return result;
}
