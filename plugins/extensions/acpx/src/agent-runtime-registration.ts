import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import type { AgentHarnessV2 } from 'openclaw/plugin-sdk/agent-harness-runtime';

import type { OpenClawPluginApi } from '../runtime-api.js';
import type { ManagedAgentRuntimeDescriptor, ManagedUseCase } from './agent-runtime-candidates.js';
import { createManagedInputDisposition } from './harness/input-disposition.js';
import type { ActiveHarnessRun } from './harness/managed-harness.js';
import {
  MANAGED_ACP_TARGETS,
  MANAGED_AGENT_DEFINITIONS,
  type ManagedAcpTarget,
  type ManagedHarnessPolicy,
  verifiedDiscussionModels,
} from './harness/managed-targets.js';
import { managedHarnessSupport, managedHarnessToolPolicy } from './harness/runtime-support.js';
import {
  forgetRetiredRunToolProgress,
  matchesRunToolProgressRequest,
  retainRunToolProgress,
  type RunToolProgressRequest,
  type RunToolProgressSource,
} from './run-tool-progress.js';
import type { CompleteAcpxRuntime, HarnessRuntimeInput } from './runtime-proxy.js';

const PICKER_DISCOVERY_TIMEOUT_MS = 60_000;
type RuntimeConfig = ReturnType<OpenClawPluginApi['runtime']['config']['current']>;
type CatalogObservation = {
  settings: string;
  models: ReadonlyMap<string, { id: string; name: string }>;
  policy?: ManagedHarnessPolicy;
};
type CatalogDiscovery = { observation: CatalogObservation; currentModelId?: string };
type Catalogs = Map<ManagedAcpTarget, CatalogObservation>;
type PublishedRun = {
  readonly run: ActiveHarnessRun;
  isCurrent(): boolean;
};
const CATALOGS_KEY = Symbol.for('acpx.managed-model-catalogs');
const RUNS_KEY = Symbol.for('acpx.managed-run-proofs');
const processState = process as typeof process & {
  [CATALOGS_KEY]?: WeakMap<object, Catalogs>;
  [RUNS_KEY]?: WeakMap<object, Map<string, PublishedRun>>;
};

function isTargetEnabled(config: RuntimeConfig, target: ManagedAcpTarget): boolean {
  return config.plugins?.enabled !== false && config.plugins?.entries?.acpx?.enabled !== false &&
    config.acp?.allowedAgents?.includes(target) === true;
}

function catalogSettings(config: RuntimeConfig, target: ManagedAcpTarget): string | undefined {
  const settings = config.plugins?.entries?.acpx?.config;
  if (!isTargetEnabled(config, target) || settings?.permissionMode !== 'approve-all') return undefined;
  const serialized = JSON.stringify(settings, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value,
  );
  return createHash('sha256').update(serialized).digest('hex');
}

type RuntimeState = {
  target: ManagedAcpTarget;
  runtimeId: string;
  definition: (typeof MANAGED_AGENT_DEFINITIONS)[ManagedAcpTarget];
  toolProgressSource: RunToolProgressSource;
  disposed?: boolean;
  publication?: { catalogs: Catalogs; observation: CatalogObservation };
  pickerDiscovery?: { owner: object; settings: string; result: Promise<CatalogDiscovery> };
};

/** Lightweight registration; no executor, credential read or CLI process at startup. */
export function registerManagedAgentHarnesses(
  api: OpenClawPluginApi,
  getRuntime: () => Promise<CompleteAcpxRuntime>,
  getBackendOwner?: () => object | undefined,
) {
  // The Gateway and execution can load separate registrations of this plugin.
  // Only the active backend can observe the owner's catalog and live run proof.
  const catalogsByOwner = (processState[CATALOGS_KEY] ??= new WeakMap());
  const runsByOwner = (processState[RUNS_KEY] ??= new WeakMap());
  const localOwner = {};
  const backendOwner = getBackendOwner ?? (() => localOwner);
  const ownerGeneration = randomUUID();
  const localRuns = new Map<string, { runtimeId: string; retire(): void }>();
  const catalogOwners = new Map<ManagedAcpTarget, Set<() => Promise<void>>>();
  const states: RuntimeState[] = MANAGED_ACP_TARGETS.map(target => {
    const runtimeId = `acp-${target}`;
    return {
      target,
      definition: MANAGED_AGENT_DEFINITIONS[target],
      runtimeId,
      toolProgressSource: { active: true, runtimeId, signal: api.lifecycle.signal },
    };
  });
  const runKey = (value: {
    runtimeId: string;
    sessionKey: string;
    sessionId: string;
    runId: string;
  }) => JSON.stringify([value.runtimeId, value.sessionKey, value.sessionId, value.runId]);
  const enabled = (state: RuntimeState) =>
    !state.disposed && isTargetEnabled(api.runtime.config.current(), state.target);
  const targetPolicyAllowed = () =>
    api.runtime.config.current().plugins?.entries?.acpx?.config?.permissionMode === 'approve-all';
  const readCatalog = (state: RuntimeState, config = api.runtime.config.current()) => {
    if (state.disposed) return undefined;
    const owner = backendOwner();
    const observation = owner && catalogsByOwner.get(owner)?.get(state.target);
    return observation && observation.settings === catalogSettings(config, state.target)
      ? observation : undefined;
  };
  const retractCatalog = (state: RuntimeState, publication = state.publication) => {
    if (!publication) return;
    if (publication.catalogs.get(state.target) === publication.observation)
      publication.catalogs.delete(state.target);
    if (state.publication?.observation === publication.observation)
      state.publication = undefined;
  };
  const qualification = (state: RuntimeState, catalog = readCatalog(state)) =>
    !targetPolicyAllowed()
      ? { supported: false, reason: 'target-permission-restriction' }
      : catalog
        ? { supported: true }
        : { supported: false, reason: 'runtime-policy-check-required' };
  const createRuntime = async (input: HarnessRuntimeInput) => {
    const runtime = await getRuntime();
    if (!runtime.createHarnessRuntime)
      throw new Error('The prepared ACP runtime cannot create isolated run transports.');
    return runtime.createHarnessRuntime(input);
  };
  const getCatalogContext = (runtimeId: string) => {
    const state = states.find(value => value.runtimeId === runtimeId);
    const owner = backendOwner();
    const settings = state && catalogSettings(api.runtime.config.current(), state.target);
    if (!state || state.disposed || !owner || !settings)
      throw new Error('The managed agent runtime is unavailable.');
    const assertCurrent = () => {
      if (state.disposed || backendOwner() !== owner ||
          catalogSettings(api.runtime.config.current(), state.target) !== settings)
        throw new Error('The native runtime discovery owner was retired.');
    };
    const catalogs = catalogsByOwner.get(owner);
    const observation = catalogs?.get(state.target);
    const previous = catalogs && observation?.settings === settings ? { catalogs, observation } : undefined;
    return { state, owner, settings, assertCurrent, previous };
  };
  const publishCatalog = (state: RuntimeState, owner: object, observation: CatalogObservation) => {
    const catalogs = catalogsByOwner.get(owner) ?? new Map<ManagedAcpTarget, CatalogObservation>();
    catalogs.set(state.target, observation);
    catalogsByOwner.set(owner, catalogs);
    state.publication = { catalogs, observation };
  };
  const discoverCatalog = async (
    { state, settings, assertCurrent }: ReturnType<typeof getCatalogContext>,
    resolution?: { modelId?: string; invalidatePrevious: () => void },
  ) => {
    const started = performance.now();
    const { startRunToolBridge } = await import('./harness/run-tool-bridge.js');
    const { raceWithTimeout } = await import('openclaw/plugin-sdk/time-runtime');
    const grantId = randomUUID();
    let closed = false;
    const bridge = await startRunToolBridge({
      grantId,
      listTools: provided => {
        if (closed || provided !== grantId) throw new Error('Catalog transport is retired.');
        return [];
      },
      call: () => {
        throw new Error('Model discovery has no tool execution authority.');
      },
      revoke: () => {
        closed = true;
      },
      drain: async () => {
        closed = true;
      },
    });
    let runtime: CompleteAcpxRuntime | undefined;
    let handle: Awaited<ReturnType<CompleteAcpxRuntime['ensureSession']>> | undefined;
    let discoveryCleanupFailure: { reason: unknown } | undefined;
    let discovery: CatalogDiscovery | { reason: unknown };
    let finishDiscovery!: () => void;
    const discoveryFinished = new Promise<void>(resolve => {
      finishDiscovery = resolve;
    });
    const stopDiscovery = async () => {
      const results = await Promise.allSettled([
        bridge.stop(),
        ...(runtime ? [runtime.shutdown()] : []),
      ]);
      // A factory may still be resolving when disposal begins. Its owner
      // checks below prevent startup, and its finally owns any late cleanup.
      await discoveryFinished;
      if (discoveryCleanupFailure) throw discoveryCleanupFailure.reason;
      const failed = results.find(value => value.status === 'rejected');
      if (failed) throw failed.reason;
    };
    const owners = catalogOwners.get(state.target) ?? new Set<() => Promise<void>>();
    catalogOwners.set(state.target, owners);
    owners.add(stopDiscovery);
    try {
      assertCurrent();
      runtime = await createRuntime({
        target: state.target, mcpServer: bridge.mcpServer, modelId: resolution?.modelId,
      });
      assertCurrent();
      const opening = runtime.ensureSession({
        sessionKey: `agent:runtime-catalog:harness:${state.runtimeId}:${randomUUID()}`,
        agent: state.target,
        mode: 'oneshot',
      });
      // Some agents never answer session/new. Match the picker RPC budget,
      // then await the isolated runtime's shutdown before allowing a retry.
      handle = resolution ? await opening : await raceWithTimeout(
        opening,
        Math.max(1, PICKER_DISCOVERY_TIMEOUT_MS - (performance.now() - started)),
        () => { throw new Error('Native model catalog lookup timed out.'); },
        { ref: false },
      );
      assertCurrent();
      const status = await runtime.getStatus({ handle });
      assertCurrent();
      const nativePolicy = runtime.managedHarnessPolicy;
      const fixedModel = nativePolicy?.modelId;
      const { catalogModelIds, fixedModel: requiresFixedModel } = state.definition;
      if (requiresFixedModel &&
          (nativePolicy?.target !== state.target || !fixedModel || status.models?.currentModelId !== fixedModel))
        throw new Error('The native ACP catalog did not confirm its fixed model.');
      const models = new Map<string, { id: string; name: string }>();
      for (const model of status.models?.availableModels ?? [])
        if (
          model.modelId !== 'default' &&
          (!fixedModel || model.modelId === fixedModel) &&
          (!catalogModelIds || catalogModelIds.includes(model.modelId))
        )
          models.set(model.modelId, { id: model.modelId, name: model.name });
      if (!models.size) throw new Error('The verified native model catalog is empty.');
      discovery = {
        observation: { settings, models, policy: nativePolicy },
        currentModelId: status.models?.currentModelId,
      };
    } catch (error) {
      resolution?.invalidatePrevious();
      discovery = { reason: error };
    } finally {
      try {
        const results = await Promise.allSettled([
          bridge.stop(),
          ...(runtime
            ? [
                (async () => {
                  try {
                    if (handle)
                      await runtime.close({ handle, reason: 'model-discovery-complete' });
                  } finally {
                    await runtime.shutdown();
                  }
                })(),
              ]
            : []),
        ]);
        const failure = results.find(result => result.status === 'rejected');
        if (failure) {
          resolution?.invalidatePrevious();
          discoveryCleanupFailure = { reason: failure.reason };
        }
      } finally {
        owners.delete(stopDiscovery);
        if (owners.size === 0) catalogOwners.delete(state.target);
        finishDiscovery();
      }
    }
    if (discoveryCleanupFailure) throw discoveryCleanupFailure.reason;
    if ('reason' in discovery) throw discovery.reason;
    return discovery;
  };
  for (const state of states) {
    let loaded:
      | ReturnType<(typeof import('./harness/managed-harness.js'))['createManagedAcpHarness']>
      | undefined;
    const load = async () =>
      (loaded ??= (await import('./harness/managed-harness.js')).createManagedAcpHarness({
        target: state.target,
        generation: ownerGeneration,
        inputDispositions: createManagedInputDisposition(path.join(api.runtime.state.resolveStateDir(), 'acpx', 'managed-input-dispositions')),
        isEnabled: () => enabled(state),
        qualification: () => qualification(state),
        isModelSupported: id => readCatalog(state)?.models.has(id) === true,
        isDiscussionModelSupported: id => {
          const catalog = readCatalog(state);
          return catalog?.models.has(id) === true &&
            verifiedDiscussionModels(state.target, catalog.policy).includes(id);
        },
        createRuntime: (server, input) =>
          createRuntime({
            target: state.target,
            mcpServer: server,
            modelId: input.modelId,
            cwd: input.workspaceDir,
            scopeKey: JSON.stringify([input.agentId, input.sessionKey, input.sessionId]),
          }),
        onRun: run => {
          const owner = backendOwner() ?? localOwner;
          const key = runKey(run);
          const published = runsByOwner.get(owner) ?? new Map<string, PublishedRun>();
          if (localRuns.has(key) || published.has(key))
            throw new Error('The exact managed ACP run is already registered.');
          forgetRetiredRunToolProgress(owner, run);
          const proof: PublishedRun = {
            run,
            isCurrent: () => backendOwner() === owner && run.isCurrent(),
          };
          const retire = () => {
            if (published.get(key) === proof) {
              published.delete(key);
              try {
                if (backendOwner() === owner && state.toolProgressSource.active && run.isToolProgressCurrent()) {
                  retainRunToolProgress(owner, state.toolProgressSource, run.lifecycleRevision,
                    run.toolProgress.retired(run));
                }
              } catch {
                // Observational metadata cannot block native cleanup.
              }
            }
            if (localRuns.get(key)?.retire === retire) localRuns.delete(key);
          };
          localRuns.set(key, { runtimeId: run.runtimeId, retire });
          published.set(key, proof);
          runsByOwner.set(owner, published);
          return retire;
        },
      }));
    const harness: AgentHarnessV2 = {
      id: state.runtimeId,
      label: `Managed ${state.definition.label}`,
      modelCatalogProviderIds: [state.runtimeId],
      authBootstrap: 'harness',
      autoSelection: { providerIds: [] },
      ...managedHarnessToolPolicy,
      supports: context => {
        const catalog = readCatalog(state);
        return context.modelId && catalog?.models.has(context.modelId)
          ? managedHarnessSupport(context, state.runtimeId, enabled(state), qualification(state, catalog))
          : {
              supported: false,
              reason: 'Choose a model from the verified native runtime catalog.',
            };
      },
      loadModelCatalog: async params => {
        const catalog = readCatalog(state, params.config);
        return {
          outcomes: [{ provider: state.runtimeId, status: catalog ? 'ready' : 'unavailable' }],
          entries: [...(catalog?.models.values() ?? [])].map(model => ({
            provider: state.runtimeId,
            id: model.id,
            name: model.name,
            nativeRuntime: state.runtimeId,
          })),
        };
      },
      runAttempt: async input => (await load()).runAttempt(input),
      dispose: async () => {
        state.disposed = true;
        state.toolProgressSource.active = false;
        retractCatalog(state);
        for (const run of localRuns.values())
          if (run.runtimeId === state.runtimeId) run.retire();
        const settled = await Promise.allSettled(
          [...(catalogOwners.get(state.target) ?? [])].map(stop => stop()),
        );
        await loaded?.dispose?.();
        const failure = settled.find(value => value.status === 'rejected');
        if (failure) throw failure.reason;
      },
    };
    api.registerAgentHarness(harness);
  }
  const describe = (state: RuntimeState): ManagedAgentRuntimeDescriptor => {
    const catalog = readCatalog(state);
    const policy = qualification(state, catalog);
    const targetEnabled = enabled(state);
    const ready = targetEnabled && policy.supported;
    const needsVerification = targetEnabled && policy.reason === 'runtime-policy-check-required';
    const availableDiscussionModels = ready && catalog ? verifiedDiscussionModels(state.target, catalog.policy)
      .filter(id => catalog.models.has(id)) : [];
    const discussion = state.definition.discussion;
    const discussionDefault = discussion?.defaultModelId;
    return {
      runtimeId: state.runtimeId,
      target: state.target,
      registered: true,
      verifiedUseCases: ready ? ['conversation', 'collaboration',
        ...(availableDiscussionModels.length ? ['discussion' as const] : [])] : [],
      permissionModes: ready ? ['full'] : [],
      ...(availableDiscussionModels.length ? { verifiedDiscussionModelIds: availableDiscussionModels } : {}),
      ...(needsVerification ? {
        potentialUseCases: ['conversation', 'collaboration', ...(discussion ? ['discussion' as const] : [])],
        potentialPermissionModes: ['full'],
      } : {}),
      ...(discussionDefault && (needsVerification || availableDiscussionModels.includes(discussionDefault))
        ? { discussionDefaultModelId: discussionDefault } : {}),
      ...(ready ? {} : { reason: targetEnabled ? policy.reason : 'target-disabled' }),
    };
  };
  return {
    list: () => states.map(describe),
    isProgressEnabled(runtimeId: string): boolean {
      const state = states.find(candidate => candidate.runtimeId === runtimeId);
      return Boolean(state && enabled(state) && qualification(state).supported);
    },
    *findRunToolProgress(request: RunToolProgressRequest): Generator<ActiveHarnessRun, void> {
      const owner = backendOwner();
      const runs = owner && runsByOwner.get(owner);
      if (!runs) return;
      for (const { run } of runs.values()) {
        if (matchesRunToolProgressRequest(run, request) && run.isToolProgressCurrent()) yield run;
      }
    },
    describeRun(request: {
      runtimeId: string;
      sessionKey: string;
      sessionId: string;
      runId: string;
    }) {
      const owner = backendOwner();
      const proof = owner && runsByOwner.get(owner)?.get(runKey(request));
      if (!proof?.isCurrent())
        return { ...request, lifecycleRevision: null, active: false, proven: false };
      const found = proof.run;
      return {
        runtimeId: found.runtimeId,
        sessionKey: found.sessionKey,
        sessionId: found.sessionId,
        runId: found.runId,
        lifecycleRevision: found.lifecycleRevision,
        modelRef: found.modelRef,
        verifiedUseCases: [...found.verifiedUseCases],
        ownerGeneration: found.generation,
        active: true,
        proven: true,
      };
    },
    async listModels(runtimeId: string) {
      const context = getCatalogContext(runtimeId);
      const { state, owner, settings, assertCurrent, previous } = context;
      if (previous) return [...previous.observation.models.values()];
      let pending = state.pickerDiscovery;
      if (pending?.owner !== owner || pending.settings !== settings) {
        pending = { owner, settings, result: discoverCatalog(context) };
        state.pickerDiscovery = pending;
      }
      try {
        const { observation } = await pending.result;
        assertCurrent();
        return [...observation.models.values()];
      } finally {
        if (state.pickerDiscovery === pending) state.pickerDiscovery = undefined;
      }
    },
    async resolve(request: {
      runtimeId: string;
      model: { kind: 'native'; id: string } | { kind: 'runtime-default' };
      reuseVerifiedModelFor?: ManagedUseCase;
    }) {
      const context = getCatalogContext(request.runtimeId);
      const { state, owner, assertCurrent, previous } = context;
      const describeModel = (observation: CatalogObservation, id: string) => ({
        runtimeId: state.runtimeId,
        target: state.target,
        registered: true,
        verifiedUseCases: ['conversation' as const, 'collaboration' as const,
          ...(verifiedDiscussionModels(state.target, observation.policy).includes(id) ? ['discussion' as const] : [])],
        permissionModes: ['full'] as const,
        modelRef: `${request.runtimeId}/${id}`,
      });
      if (request.reuseVerifiedModelFor && request.model.kind === 'native' &&
        previous?.observation.models.has(request.model.id)) {
        const cached = describeModel(previous.observation, request.model.id);
        if (cached.verifiedUseCases.some(useCase => useCase === request.reuseVerifiedModelFor))
          return { ...cached, reused: true as const };
      }
      const invalidatePrevious = () => {
        const fixedModel = previous?.observation.policy?.modelId;
        if (previous && (!fixedModel || request.model.kind === 'runtime-default' || request.model.id === fixedModel))
          retractCatalog(state, previous);
      };
      // Apply the target's catalog restrictions before launch without revoking other verified runs.
      const requestedModelId = request.model.kind === 'native' ? request.model.id : undefined;
      const { catalogModelIds } = state.definition;
      const invalidSelection = 'The native model cannot be resolved to a verified explicit selection.';
      if (requestedModelId !== undefined && catalogModelIds && !catalogModelIds.includes(requestedModelId))
        throw new Error(invalidSelection);
      const { observation, currentModelId } = await discoverCatalog(context, {
        modelId: requestedModelId, invalidatePrevious,
      });
      const id = requestedModelId ?? currentModelId;
      // An unresolved selection preserves other sessions' verified catalog.
      if (!id || !observation.models.has(id)) throw new Error(invalidSelection);
      assertCurrent();
      publishCatalog(state, owner, observation);
      return describeModel(observation, id);
    },
  };
}
