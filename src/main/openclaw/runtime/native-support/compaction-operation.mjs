// Keeps a Gateway operation receipt until native ownership and cleanup settle.
// Only the native handler can report a physical compaction commit.
const invocationOperations = new WeakMap();
const operationPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const skippedReasons = new Set([
  'already compacted',
  'already_compacted',
  'below threshold',
  'already under target',
  'nothing to compact',
  'nothing to compact (session too small)',
  'no real conversation messages',
  'no transcript',
]);

export function readManualCompactionOperation(options) {
  return invocationOperations.get(options);
}

function tokenFields(source) {
  const fields = {};
  for (const field of ['tokensBefore', 'tokensAfter']) {
    const value = source?.[field];
    if (Number.isSafeInteger(value) && value >= 0) fields[field] = value;
  }
  return fields;
}

function outcomeOf(ok, compacted, reason, aborted, committed) {
  const normalized = typeof reason === 'string' ? reason.trim().toLowerCase() : '';
  const cancelled = aborted || normalized === 'compaction aborted' || normalized === 'compaction cancelled' || normalized === 'error: compaction cancelled';
  if ((ok && compacted) || (cancelled && committed)) return 'completed';
  if (cancelled) return 'aborted';
  return ok || skippedReasons.has(normalized) ? 'skipped' : 'failed';
}

export function recoveryCompactionObservation(result, signal) {
  const outcome = outcomeOf(result?.ok === true, result?.compacted === true, result?.reason, signal?.aborted, false);
  return {
    outcome,
    completed: outcome === 'completed',
    willRetry: false,
    markerExpected: outcome === 'completed' && result?.result?.markerExpected === true,
    ...tokenFields(result?.result),
    ...(outcome === 'failed' ? { reason: 'recovery-error' } : {}),
    ...(outcome === 'aborted' ? { reason: 'aborted' } : {}),
  };
}

export function createCompactionOperationHandlers(nativeHandlers, native) {
  const ledgers = new WeakMap();
  function operationLedger(context) {
    const gateway = context.resolveGatewayContext?.() ?? context;
    const owner = gateway.deps ?? gateway;
    let operations = ledgers.get(owner);
    if (!operations) {
      operations = new Map();
      ledgers.set(owner, operations);
    }
    return operations;
  }

  function validate(options, operationOnly) {
    if (!native.assertValidParams(options.params, native.validateSessionsCompactParams, options.req.method, options.respond)) return;
    const key = options.params.key.trim();
    const id = options.params.operationId;
    if (!key || typeof id !== 'string' || !operationPattern.test(id) ||
        (operationOnly && Object.keys(options.params).some(field => field !== 'key' && field !== 'operationId'))) {
      options.respond(false, undefined, native.errorShape(native.ErrorCodes.INVALID_REQUEST, 'A session key and UUID operationId are required'));
      return;
    }
    const authority = native.readGatewayRequestMutationAuthority(options);
    if (options.req.method === 'sessions.compaction.abort') authority.assertCurrent();
    else authority.assertPreparationCurrent();
    return { key, operationId: id.toLowerCase() };
  }

  function snapshot(record) {
    const { operationId, key, admitted, receipt } = record;
    return receipt ? { operationId, key, admitted, phase: 'settled', ...receipt } :
      { operationId, key, admitted, phase: 'in-progress' };
  }

  function reserve(options, operations, identity, admitted) {
    // Never evict completed receipts or pre-admission cancellation fences.
    if (operations.size >= 4096) {
      options.respond(false, undefined, native.errorShape(native.ErrorCodes.UNAVAILABLE, 'Compaction operation capacity reached'));
      return;
    }
    const record = { ...identity, admitted, controller: new AbortController() };
    operations.set(record.operationId, record);
    return record;
  }

  function emit(context, record, phase) {
    try {
      native.emitSessionOperation(context, {
        operationId: record.operationId,
        operation: 'compact',
        phase,
        sessionKey: record.key,
        ...(record.owner?.agentId ? { agentId: record.owner.agentId } : {}),
        ...(phase === 'end' ? { ...record.receipt, completed: record.receipt.outcome === 'completed' } : {}),
      });
    } catch {
      // Observation is best effort and cannot change the native result.
    }
  }

  return {
    ...nativeHandlers,
    'sessions.compact': async options => {
      if (options.params?.operationId === undefined) return nativeHandlers['sessions.compact'](options);
      const identity = validate(options, false);
      if (!identity) return;
      const operations = operationLedger(options.context);
      const fingerprint = [options.params.agentId, options.params.maxLines];
      const existing = operations.get(identity.operationId);
      if (existing) {
        if (existing.key !== identity.key || (existing.fingerprint &&
            existing.fingerprint.some((value, index) => value !== fingerprint[index]))) {
          options.respond(false, undefined, native.errorShape(native.ErrorCodes.INVALID_REQUEST, 'operationId was already admitted'));
        } else if (!existing.receipt) {
          options.respond(false, undefined, native.errorShape(native.ErrorCodes.INVALID_REQUEST, 'operationId is already in progress'));
        } else options.respond(true, snapshot(existing));
        return;
      }
      const record = reserve(options, operations, identity, true);
      if (!record) return;
      record.fingerprint = fingerprint;
      let response;
      const signal = options.signal ? AbortSignal.any([options.signal, record.controller.signal]) : record.controller.signal;
      const adapted = { ...options, signal, respond: (...args) => { response = args; } };
      invocationOperations.set(adapted, {
        operationId: record.operationId,
        bindOwner(owner) {
          record.owner = owner;
        },
        commit(entry, details = {}) {
          if (!record.owner || entry?.sessionId !== record.owner.sessionId || entry.lifecycleRevision !== record.owner.lifecycleRevision) return;
          record.commit = { ...record.commit, ...tokenFields(details), markerExpected: details?.markerExpected === true || record.commit?.markerExpected === true };
        },
        adopt(accepted) {
          const owner = record.owner;
          const target = accepted.sessionTarget;
          const transition = accepted.admissionTransition;
          if (!owner || !target || !transition || target.agentId !== owner.agentId || target.sessionKey !== owner.sessionKey ||
              !native.sameSessionTranscriptStorePath(target.storePath, owner.storePath) ||
              accepted.previousSessionId !== owner.sessionId || transition.previous.sessionId !== owner.sessionId ||
              transition.previous.lifecycleRevision !== owner.lifecycleRevision || !accepted.sessionId ||
              target.sessionId !== accepted.sessionId || transition.current.sessionId !== accepted.sessionId ||
              accepted.entry?.sessionId !== accepted.sessionId ||
              accepted.entry.lifecycleRevision !== transition.current.lifecycleRevision) return;
          // Only the native accepted-successor callback reports a replacement.
          record.owner = { ...owner, ...transition.current };
          record.commit ??= {};
        },
      });
      emit(options.context, record, 'start');
      try {
        native.bindGatewayRequestHandlerMutationAuthority(options, adapted, undefined);
        await nativeHandlers['sessions.compact'](adapted);
      } catch {
        response = [false, undefined, native.errorShape(native.ErrorCodes.UNAVAILABLE, 'Native compaction failed')];
      } finally {
        invocationOperations.delete(adapted);
      }
      const [success, payload, error] = response ?? [false, undefined, native.errorShape(native.ErrorCodes.UNAVAILABLE, 'Native compaction produced no result')];
      const ok = success === true && payload?.ok !== false;
      const outcome = outcomeOf(ok, payload?.compacted === true, payload?.reason, signal.aborted, record.commit);
      record.receipt = {
        outcome,
        ok: outcome === 'completed' || ok,
        compacted: outcome === 'completed',
        markerExpected: outcome === 'completed' && (record.commit?.markerExpected === true || payload?.result?.markerExpected === true),
        ...tokenFields(record.commit),
        ...tokenFields(payload?.result),
        ...(outcome === 'aborted' ? { reason: 'aborted' } : {}),
        ...(outcome === 'failed' ? { reason: error?.code === native.ErrorCodes.INVALID_REQUEST ? 'invalid-request' : 'native-error' } : {}),
        ...(outcome === 'skipped' ? { reason: 'not-compacted' } : {}),
      };
      emit(options.context, record, 'end');
      options.respond(success, success ? {
        ...payload, operationId: record.operationId, ...record.receipt,
        ...(typeof payload?.reason === 'string' && outcome !== 'completed' ? { reason: payload.reason } : {}),
      } : payload, error);
    },
    'sessions.compaction.status': async options => {
      const identity = validate(options, true);
      if (!identity) return;
      const record = operationLedger(options.context).get(identity.operationId);
      options.respond(true, record?.key === identity.key ? snapshot(record) : { ...identity, phase: 'unknown' });
    },
    'sessions.compaction.abort': async options => {
      const identity = validate(options, true);
      if (!identity) return;
      const operations = operationLedger(options.context);
      let record = operations.get(identity.operationId);
      if (record && record.key !== identity.key) {
        options.respond(true, { ...identity, phase: 'unknown' });
        return;
      }
      if (!record) {
        record = reserve(options, operations, identity, false);
        if (!record) return;
        record.controller.abort();
        record.receipt = { outcome: 'aborted', ok: false, compacted: false, markerExpected: false, reason: 'aborted' };
      } else if (!record.receipt) record.controller.abort();
      options.respond(true, snapshot(record));
    },
  };
}
