// Native chat admission owns the input. These entries carry only request
// attribution, bounded by the native run, session, and Gateway generation.
function allowsPrivateTurnProjection(client) {
  return client?.internal?.isLocalClient === true &&
    client.connect?.client?.id === 'gateway-client' &&
    client.connect?.client?.mode === 'backend' &&
    client.connect.scopes?.includes('operator.admin');
}

export function projectPrivateTurnTranscript(transcript, requested, client) {
  return requested === true && allowsPrivateTurnProjection(client)
    ? { ...transcript, display: false }
    : transcript;
}

export function readPrivateTurnContext(context, client) {
  return typeof context === 'string' && allowsPrivateTurnProjection(client) ? context.trim() : '';
}

function pendingInputs() {
  return (globalThis[Symbol.for('agent-request.pending-human-inputs')] ??= new Map());
}

function inputKey(runId, sessionKey, generation) {
  if ([runId, sessionKey, generation].some(value => typeof value !== 'string' || !value.trim())) {
    return undefined;
  }
  return JSON.stringify([generation, sessionKey, runId]);
}

export function recordAcceptedHumanInput(ref, readIdentity, runId, sessionKey, generation) {
  const key = inputKey(runId, sessionKey, generation);
  if (!key || !ref || ref.input?.protocolRunId !== runId || ref.input.abortSignal.aborted) return;
  const identity = readIdentity(ref);
  if (identity.sessionKey !== sessionKey) return;
  const pending = pendingInputs();
  if (pending.has(key)) return;
  // Admission may still carry a provisional physical ID. The exact native
  // source can bind the durable physical ID before starting the model.
  pending.set(key, { source: new WeakRef(ref), readIdentity });
  if (pending.size > 4096) pending.delete(pending.keys().next().value);
}

function currentInput(runId, sessionKey, sessionId, generation) {
  const key = inputKey(runId, sessionKey, generation);
  const entry = key && pendingInputs().get(key);
  if (!entry || typeof sessionId !== 'string' || !sessionId.trim()) return undefined;
  const source = entry.source.deref();
  if (!source || source.input.abortSignal.aborted) {
    pendingInputs().delete(key);
    return undefined;
  }
  const current = entry.readIdentity(source);
  if (current.sessionKey !== sessionKey || current.sessionId !== sessionId ||
      (entry.sessionId && entry.sessionId !== sessionId)) return undefined;
  return { key, entry };
}

export function transferAcceptedHumanInput(sourceRunId, nextRunId, sessionKey, sessionId, generation) {
  const current = currentInput(sourceRunId, sessionKey, sessionId, generation);
  const next = inputKey(nextRunId, sessionKey, generation);
  const pending = pendingInputs();
  if (!current || !next || pending.has(next)) return;
  pending.delete(current.key);
  pending.set(next, { ...current.entry, sessionId });
}

function takeAcceptedHumanInput(runId, sessionKey, sessionId, generation) {
  const current = currentInput(runId, sessionKey, sessionId, generation);
  return Boolean(current && pendingInputs().delete(current.key));
}

export async function wrapAgentRequestMetadata(streamFn, options, native) {
  const { model, runId, sessionKey, sessionId, agentId, storePath, generation, assertCurrent } = options;
  if (model.provider !== 'builtin_models' || model.api !== 'openai-completions') {
    // A route that fails before it constructs an outgoing payload has made no request.
    return (selectedModel, context, request) =>
      native.streamWithPayloadPatch(streamFn, selectedModel, context, request, () => {
        takeAcceptedHumanInput(runId, sessionKey, sessionId, generation);
      });
  }
  const session = await native.readSession({ sessionId, sessionKey, agentId, storePath },
    native.readEntry, assertCurrent);
  if (!session) return streamFn;
  return native.wrapStream(streamFn, {
    ...session,
    purpose: 'agent',
    modelProvider: model.provider,
    modelApi: model.api,
    assertCurrent,
    takeUserInitiation: () => takeAcceptedHumanInput(runId, sessionKey, sessionId, generation),
  }, native.readRegistry);
}
