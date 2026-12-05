import { setTimeout as delay } from 'node:timers/promises';

import defaultPolicy from '../contracts/automatic-error-retry-policy.json' with { type: 'json' };
import { emptyResponsePolicy } from './empty-response.mjs';
import { toolFinishReasonPolicy } from './tool-finish-reason.mjs';

export const modelResponsePolicies = Object.freeze([emptyResponsePolicy, toolFinishReasonPolicy]);

const SSE = /^text\/event-stream(?:\s*;|$)/i;
const objectRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function notify(callback, ...args) {
  try { callback?.(...args); } catch { /* Observers cannot change the model request outcome. */ }
}

function getGenerationProtocol({ model, input, method }) {
  if (method?.toUpperCase() !== 'POST' || input instanceof Request) return;
  const path = URL.parse(input)?.pathname;
  if (!path) return;
  const { api } = model;
  if (api === 'openai-completions' && path.endsWith('/chat/completions')) return 'completions';
  if ((api === 'openai-responses' || api === 'azure-openai-responses') && path.endsWith('/responses')) return 'responses';
  if (api === 'anthropic-messages' && path.endsWith('/messages')) return 'anthropic';
  if ((api === 'google-generative-ai' || api === 'google-vertex') && path.endsWith(':streamGenerateContent')) return 'google';
}

function describeStreamRequest({ body }, protocol) {
  if (typeof body !== 'string' && !(body instanceof Uint8Array)) return;
  let payload;
  try {
    payload = JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body));
  } catch {
    return;
  }
  if (!objectRecord(payload) || (protocol !== 'google' && payload.stream !== true)) return;
  const tools = payload.tools ?? [];
  if (!Array.isArray(tools) || payload.background || payload.conversation || payload.previous_response_id ||
      payload.container || payload.mcp_servers || payload.store === true || payload.web_search_options ||
      payload.context_management || payload.multi_agent?.enabled) return;
  if (protocol === 'responses' && payload.store !== false) return;
  if (!tools.every(tool => objectRecord(tool) && (
    protocol === 'google' ? Object.keys(tool).every(key => key === 'functionDeclarations' || key === 'function_declarations')
      : protocol === 'anthropic' ? tool.type === undefined || tool.type === 'custom'
        : tool.type === 'function'
  ))) return;
  // Response policies do not need the raw request, credentials, messages or tool arguments.
  return {
    protocol,
    n: payload.n,
    tool_choice: payload.tool_choice,
    tools,
  };
}

async function inspectResponse(stages, response, { signal, onActivity, recordDiagnostic }) {
  if (response.status !== 200 || !SSE.test(response.headers.get('content-type') ?? '')) return { response };
  for (const { reason, inspect } of stages) {
    const result = await inspect(response, {
      signal,
      onActivity: onActivity && (progress => notify(onActivity, progress)),
      corrected: () => notify(recordDiagnostic, { phase: 'corrected', reason }),
    });
    response = result.response;
    if (result.evidence !== undefined) return { response, retry: { reason, evidence: result.evidence } };
  }
  return { response };
}

function createCall(providers, responsePolicies, config, policy) {
  const configured = config?.plugins?.entries?.['runtime-services']?.config?.modelRequestMaxRetries;
  const retries = configured === undefined ? policy.defaultMaxContinuations : configured;
  const maxRetries = Number.isSafeInteger(retries) && retries > 0 && retries <= policy.maxContinuations ? retries : 0;
  const { delayScheduleMs } = policy;
  let attempts = 0;
  let observing = false;
  const startedProviders = new Set();

  return {
    requiresManagedTransport: api => responsePolicies.some(entry => entry.requiresManagedTransport?.(api, maxRetries > 0)),
    async handleRequest(request, context, next) {
      const protocol = getGenerationProtocol(request);
      if (!protocol) return next();
      const { model, input } = request;
      const { signal, eligible, assertCurrent, onActivity, publishProgress, refreshProgress, recordDiagnostic } = context;
      const providerPolicy = providers.get(model.provider);
      const readReplayPreparation = providerPolicy?.readReplayPreparation;
      const prepareReplay = readReplayPreparation?.(model);
      const canRetry = maxRetries > 0 && (!readReplayPreparation || Boolean(prepareReplay));
      const observation = observing || eligible?.() === false ? undefined : describeStreamRequest(request, protocol);
      const stages = observation ? responsePolicies.flatMap(entry => {
        const inspect = entry.prepare(observation, canRetry);
        return inspect ? [{ reason: entry.reason, inspect }] : [];
      }) : [];

      const prepareDispatch = async () => {
        if (!readReplayPreparation) return;
        // Claim the one dispatch prepared by the provider wrapper before any async work.
        if (!startedProviders.has(model.provider)) {
          startedProviders.add(model.provider);
          return;
        }
        if (!prepareReplay) throw new Error('Could not prepare the model request for replay.');
        return await prepareReplay(input, signal);
      };
      if (stages.length === 0) {
        signal?.throwIfAborted();
        assertCurrent?.();
        const editHeaders = await prepareDispatch();
        signal?.throwIfAborted();
        assertCurrent?.();
        return next(undefined, editHeaders);
      }

      let pending;
      let resendCalls = 0;
      let outcome = 'failed';
      let status;
      let lastRetryReason;
      observing = true;
      try {
        for (;;) {
          signal?.throwIfAborted();
          assertCurrent?.();
          const editHeaders = await prepareDispatch();
          signal?.throwIfAborted();
          assertCurrent?.();
          if (pending) {
            if (eligible?.() === false) {
              outcome = 'retired';
              const response = pending;
              pending = undefined;
              return response;
            }
            await pending.body?.cancel();
            pending = undefined;
            signal?.throwIfAborted();
            assertCurrent?.();
            notify(onActivity);
            notify(publishProgress, { phase: 'starting_model' });
            resendCalls += 1;
          }
          let retry;
          status = undefined;
          pending = await next(async raw => {
            const observed = await inspectResponse(stages, raw, context);
            retry = observed.retry;
            return observed.response;
          }, editHeaders);
          signal?.throwIfAborted();
          status = pending.status;
          if (!retry || attempts >= maxRetries || eligible?.() === false) {
            outcome = !retry ? 'forwarded' : attempts >= maxRetries ? 'exhausted' : 'retired';
            const response = pending;
            pending = undefined;
            return response;
          }
          notify(onActivity);
          lastRetryReason = retry.reason;
          const retryAttempt = ++attempts;
          const delayMs = delayScheduleMs[Math.min(retryAttempt - 1, delayScheduleMs.length - 1)];
          const progress = { retryAttempt, maxRetries, delayMs };
          notify(recordDiagnostic, { phase: 'waiting', reason: retry.reason, evidence: retry.evidence, ...progress });
          notify(refreshProgress);
          notify(publishProgress, { phase: 'retrying', ...progress });
          await delay(delayMs, undefined, { signal });
          if (eligible?.() === false) {
            outcome = 'retired';
            const response = pending;
            pending = undefined;
            return response;
          }
        }
      } finally {
        observing = false;
        if (pending) await pending.body?.cancel().catch(() => {});
        if (lastRetryReason) notify(recordDiagnostic, {
          phase: 'finished', reason: lastRetryReason, outcome: signal?.aborted ? 'aborted' : outcome,
          resendCalls, maxRetries, status,
        });
      }
    },
  };
}

/** Register trusted JustDo strategies once. Each admitted native model call gets its own policy state. */
export function createModelTransportRegistry({ providerPolicies = [], responsePolicies, policy = defaultPolicy }) {
  const providers = new Map(providerPolicies.map(entry => [entry.provider.id, entry]));
  const responses = [...responsePolicies];
  const transport = {
    open: config => createCall(providers, responses, config, policy),
    prepareMetadata: (facts, metadata) => providers.get(facts.provider)?.prepareMetadata?.(facts, metadata),
  };
  return {
    ...transport,
    providerRegistration(id) {
      const entry = providers.get(id);
      if (!entry) throw new Error(`Unknown model transport provider: ${id}`);
      return { ...entry.provider, modelTransport: transport };
    },
  };
}
