import { AsyncLocalStorage as ModelTransportAsyncScope } from 'node:async_hooks';

const modelTransportCalls = new ModelTransportAsyncScope();
const modelRequestMetadataScope = new ModelTransportAsyncScope();

function readModelTransportRegistration(registry) {
  const owner = registry?.plugins.find(record => record.id === 'runtime-services' &&
    record.origin === 'bundled' && record.enabled && record.status === 'loaded');
  if (!owner) return;
  const entry = registry.providers.find(candidate => candidate.pluginId === owner.id &&
    candidate.source === owner.source && candidate.rootDir === owner.rootDir &&
    candidate.provider.id === 'builtin_models');
  return entry?.provider.modelTransport;
}

/** Resolve the parent only from the currently admitted physical session. */
export async function readModelMetadataSession(source, readSessionEntry, assertCurrent) {
  const admitted = typeof source.sessionId === 'string' ? source.sessionId.trim() : '';
  const review = source.purpose === 'exec_review';
  if (!admitted && !review) return;
  let entry;
  if (source.sessionKey) {
    try {
      entry = await readSessionEntry({
        agentId: source.agentId,
        sessionKey: source.sessionKey,
        storePath: source.storePath,
        readConsistency: 'latest',
      }, assertCurrent, async read => read.ok ? read.value : undefined);
    } catch { /* Parent metadata is optional. */ }
  }
  assertCurrent?.();
  const parent = typeof entry?.parentSessionId === 'string' ? entry.parentSessionId.trim() : '';
  const stored = typeof entry?.sessionId === 'string' ? entry.sessionId.trim() : '';
  const sessionId = admitted || stored;
  if (sessionId) return {
    sessionId,
    parentSessionId: !review && parent && parent !== sessionId && stored === sessionId ? parent : undefined,
  };
}

/** A native compaction caller identifies its stream invocation independently of function identity. */
export function markModelCompactionStream(streamFn) {
  return streamFn && ((model, context, options) =>
    modelRequestMetadataScope.run('context_compaction', () => streamFn(model, context, options)));
}

/** The registered policy sees only metadata and native facts before the SDK encodes the request. */
export function withModelRequestMetadata(options, facts, readRegistry, readAdmittingGatewayRegistry) {
  if (!facts?.sessionId) return options;
  const purpose = facts.purpose === 'agent' ? modelRequestMetadataScope.getStore() ?? facts.purpose : facts.purpose;
  const previous = options?.onPayload;
  return {
    ...options,
    onPayload(payload, model) {
      if (payload && typeof payload === 'object' && !Array.isArray(payload) &&
          model?.provider === facts.modelProvider && model?.api === facts.modelApi) {
        const registration = readModelTransportRegistration(readRegistry()) ??
          readModelTransportRegistration(readAdmittingGatewayRegistry?.());
        if (registration?.prepareMetadata) {
          options?.signal?.throwIfAborted();
          facts.assertCurrent?.();
          const metadata = registration.prepareMetadata({
            provider: facts.modelProvider,
            api: facts.modelApi,
            purpose,
            sessionId: facts.sessionId,
            parentSessionId: facts.parentSessionId,
            userInitiated: purpose === 'agent' && facts.takeUserInitiation?.() === true,
          }, payload.metadata);
          if (metadata !== undefined) payload.metadata = metadata;
        }
      }
      return previous?.(payload, model);
    },
  };
}

export function wrapModelRequestMetadataStream(streamFn, facts, readRegistry) {
  return (model, context, options) => {
    const previous = options?.onPayload;
    // Provider wrappers can add authorization to the model passed to the SDK.
    const boundOptions = previous ? { ...options, onPayload: payload => previous(payload, model) } : options;
    return streamFn(model, context, withModelRequestMetadata(boundOptions, facts, readRegistry));
  };
}

/** Capture the required extension's contribution once for this native model call. */
export function withModelTransportCall(registry, native, invoke) {
  const registration = readModelTransportRegistration(registry) ??
    readModelTransportRegistration(native.readAdmittingGatewayRegistry?.());
  const call = registration?.open(native.config);
  return modelTransportCalls.run(call ? { call, native } : undefined, invoke);
}

export function bindModelTransportActivity(onActivity) {
  const scope = modelTransportCalls.getStore();
  if (scope) scope.onActivity = onActivity;
}

export function requiresManagedModelTransport(api) {
  const scope = modelTransportCalls.getStore();
  return !!scope && scope.native.eligible?.() !== false && scope.call.requiresManagedTransport(api);
}

/** The extension can inspect responses and edit a detached copy of request headers. */
export function dispatchModelTransport(model, input, init, dispatch) {
  const scope = modelTransportCalls.getStore();
  if (!scope) return dispatch(input, init);

  const { native, call, onActivity } = scope;
  const runNative = ModelTransportAsyncScope.snapshot();
  const originalRequest = input instanceof Request ? input : undefined;
  const requestSignal = init?.signal === undefined ? originalRequest?.signal : init.signal;
  const signal = native.signal && requestSignal && native.signal !== requestSignal
    ? AbortSignal.any([native.signal, requestSignal]) : native.signal ?? requestSignal;
  const requestInit = signal === requestSignal ? init : { ...init, signal };
  const bindNative = callback => callback && ((...args) => runNative(callback, ...args));
  const body = init?.body;

  return call.handleRequest({
    model,
    input: input instanceof URL ? new URL(input.href) : input,
    method: init?.method,
    body: typeof body === 'string' ? body : body instanceof Uint8Array ? new Uint8Array(body) : undefined,
  }, {
    signal,
    eligible: bindNative(native.eligible),
    assertCurrent: bindNative(native.assertCurrent),
    onActivity: bindNative(onActivity),
    publishProgress: bindNative(native.publishProgress),
    recordDiagnostic: bindNative(native.recordDiagnostic),
    refreshProgress: bindNative(native.refreshProgress),
  }, (inspect, editHeaders) => {
    let outgoing = requestInit;
    if (editHeaders) {
      const headers = new Headers(init?.headers ?? originalRequest?.headers);
      editHeaders(headers);
      outgoing = { ...requestInit, headers };
    }
    const runInspection = inspect && ModelTransportAsyncScope.snapshot();
    return runNative(() => {
      signal?.throwIfAborted();
      native.assertCurrent?.();
      return dispatch(input, outgoing, runInspection && (response => runInspection(inspect, response)));
    });
  });
}
