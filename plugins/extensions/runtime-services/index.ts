import { createHash } from 'node:crypto';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';
import { redactSensitiveText, redactToolPayloadText } from 'openclaw/plugin-sdk/logging-core';
import {
  getSessionEntryAsync,
  loadTranscriptEvents,
} from 'openclaw/plugin-sdk/session-store-runtime';
import { readVisibleSessionTranscriptMessageEntries } from 'openclaw/plugin-sdk/session-transcript-runtime';
import {
  fetchWithSsrFGuard,
  ssrfPolicyFromHttpBaseUrlAllowedHostname,
} from 'openclaw/plugin-sdk/ssrf-runtime';

import { registerExecutionAdmission } from './admission';
import { formatProviderFailureForDisplay } from './contracts/execution-failure-copy';
import {
  HISTORY_FAILURE_PARTIAL_BATCH_MAX_CHARS,
  type HistoryFailurePartial,
} from './contracts/history-failure';
import { BUILTIN_MODEL_PROVIDER_ID, BUILTIN_SECRET_ID, BUILTIN_SECRET_SOURCE } from './contracts/model-auth';
import { registerCustody } from './custody/service';
import { registerCommandResultPolicy } from './execution/command-result-policy';
import { registerExecutionFailureObservation } from './execution/failure-observation';
import { registerGoalResultPolicy } from './execution/goal-result-policy';
import { readPreparedManagedExecutionDescriptor } from './execution/prepared-profile';
import { registerToolSearchResultPolicy } from './execution/tool-search-result-policy';
import { registerExternalMcp } from './external-mcp';
import { isEmptyFailureSourceContent, projectFailurePartialContent } from './history-failure';
import { registerMcpAppHistory } from './mcp-app-history';
import { captureBuiltinModelRequestAuth, replaceBuiltinAuthHeaders } from './model-auth';
import { registerModelCallObservations } from './model-call-observations';
import { registerModelTransport } from './model-transport/register';
import { registerModelRequestContextPolicy } from './model-transport/request-context-policy';
import { registerProductDocumentation } from './product-documentation';
import { collectProviderFailureReceiptDetails } from './provider-failure-receipt';
import { registerReplayAdmissionObservations } from './replay-admission-observations';
import { registerScheduledTaskHistory } from './scheduled-task-history';
import { registerOwnerProvider } from './sdk/owner-provider';
import { registerRuntimeServicesProvider } from './sdk/provider';
import { registerSessionDisplayName } from './session-display-name';
import { registerSessionGoal } from './session-goal';
import { registerSessionPolicyOwner } from './session-policy-owner';
import { registerSpeechSynthesis } from './speech';

const PLUGIN_ID = 'runtime-services';
const MAX_DETAIL_IDS = 250;
const MAX_DETAIL_ID_CHARS = 256;
const MAX_FAILURE_DETAIL_CHARS = 2000;
const MAX_HISTORY_MESSAGE_CHUNK_CHARS = 1024 * 1024;
const MAX_HISTORY_MESSAGE_TRANSFERS = 8;
const HISTORY_MESSAGE_TRANSFER_TTL_MS = 2 * 60 * 1000;

type UnknownRecord = Record<string, unknown>;
type ToolInputLookup = Record<string, { name?: string; input: unknown }>;
type FailureDetailLookup = Record<
  string,
  {
    errorMessage: string;
    emptyContent: boolean;
    partialContent?: HistoryFailurePartial;
  }
>;
type CompactionDetailLookup = Record<
  string,
  { summary?: string; tokensBefore?: number; tokensAfter?: number }
>;
type HistoryMessageTransfer = {
  createdAt: number;
  messageId: string;
  serialized: string;
  sessionId: string;
  sessionKey: string;
};

const isRecord = (value: unknown): value is UnknownRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const boundedIds = (value: unknown): Set<string> => {
  if (!Array.isArray(value) || value.length > MAX_DETAIL_IDS) return new Set();
  return new Set(
    value.flatMap(item =>
      typeof item === 'string' && item.trim() && item.trim().length <= MAX_DETAIL_ID_CHARS
        ? [item.trim()]
        : [],
    ),
  );
};

const coerceToolInput = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
};

const hasToolInput = (value: unknown): boolean => {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0 && value.trim() !== '{}';
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return true;
};

const serializeVisibleTranscriptMessage = (
  entries: Array<{ entryId: string; message: unknown }>,
  messageId: string,
): string | null => {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.entryId !== messageId || !isRecord(entry.message)) continue;
    return JSON.stringify(entry.message);
  }
  return null;
};

const collectHistoryDetails = (
  value: unknown,
  toolCallIds: Set<string>,
  compactionEntryIds: Set<string>,
  toolInputs: ToolInputLookup,
  compactionDetails: CompactionDetailLookup,
  depth = 0,
): void => {
  if (depth > 10 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) {
      collectHistoryDetails(
        item,
        toolCallIds,
        compactionEntryIds,
        toolInputs,
        compactionDetails,
        depth + 1,
      );
    }
    return;
  }
  const record = value as UnknownRecord;
  const id = [
    record.id,
    record.toolCallId,
    record.tool_call_id,
    record.toolUseId,
    record.tool_use_id,
  ].find(candidate => typeof candidate === 'string') as string | undefined;
  const type = typeof record.type === 'string' ? record.type.toLowerCase() : '';
  if (
    id &&
    toolCallIds.has(id) &&
    !toolInputs[id] &&
    ['toolcall', 'tool_call', 'tooluse', 'tool_use', 'functioncall', 'function_call'].includes(type)
  ) {
    const input = [
      record.arguments,
      record.args,
      record.input,
      record.toolInput,
      record.partialArgs,
    ]
      .map(coerceToolInput)
      .find(hasToolInput);
    if (hasToolInput(input)) {
      toolInputs[id] = {
        ...(typeof record.name === 'string' ? { name: record.name } : {}),
        input,
      };
    }
  }
  if (type === 'compaction' && typeof record.id === 'string') {
    const entryId = record.id;
    if (compactionEntryIds.has(entryId) && !compactionDetails[entryId]) {
      const summary = typeof record.summary === 'string' ? record.summary.trim() : '';
      const tokensBefore =
        typeof record.tokensBefore === 'number' && Number.isFinite(record.tokensBefore)
          ? record.tokensBefore
          : undefined;
      const tokensAfter =
        typeof record.tokensAfter === 'number' && Number.isFinite(record.tokensAfter)
          ? record.tokensAfter
          : undefined;
      if (summary || tokensBefore !== undefined || tokensAfter !== undefined) {
        compactionDetails[entryId] = {
          ...(summary ? { summary } : {}),
          ...(tokensBefore !== undefined ? { tokensBefore } : {}),
          ...(tokensAfter !== undefined ? { tokensAfter } : {}),
        };
      }
    }
  }
  for (const child of Object.values(record)) {
    collectHistoryDetails(
      child,
      toolCallIds,
      compactionEntryIds,
      toolInputs,
      compactionDetails,
      depth + 1,
    );
  }
};

const toEmbeddingText = (input: unknown): string => {
  if (typeof input === 'string') return input;
  if (!isRecord(input) || typeof input.text !== 'string') {
    throw new Error('Runtime embeddings only support text input.');
  }
  if (!Array.isArray(input.parts) || input.parts.length === 0) return input.text;
  return input.parts
    .map(part => {
      if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') {
        throw new Error('Runtime embeddings only support text input.');
      }
      return part.text;
    })
    .join('');
};

const readEmbeddingVectors = (value: unknown, expected: number): number[][] => {
  if (!isRecord(value) || !Array.isArray(value.data) || value.data.length !== expected) {
    throw new Error('Runtime embedding service returned malformed data.');
  }
  // Match OpenClaw's indexed/positional response contract without changing the guarded transport.
  const vectors: number[][] = [];
  let indexed: boolean | undefined;
  for (const [position, entry] of value.data.entries()) {
    if (!isRecord(entry) || !Array.isArray(entry.embedding)) {
      throw new Error(`Runtime embedding result ${position} is malformed.`);
    }
    const usesIndex = entry.index !== undefined;
    const vector = entry.embedding;
    if (
      vector.length === 0 ||
      (indexed !== undefined && indexed !== usesIndex) ||
      !vector.every(item => typeof item === 'number' && Number.isFinite(item))
    ) {
      throw new Error(`Runtime embedding result ${position} is malformed.`);
    }
    indexed = usesIndex;
    const index = usesIndex ? entry.index : position;
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= expected ||
      vectors[index] !== undefined
    ) {
      throw new Error(`Runtime embedding result ${position} is malformed.`);
    }
    vectors[index] = vector;
  }
  return vectors;
};

const plugin = {
  id: PLUGIN_ID,
  name: 'Runtime Services',
  description: 'Provides runtime progress, history detail, and embedding capabilities.',
  reload: {
    // New native calls and runs read their admitted config snapshots.
    noopPrefixes: [
      `plugins.entries.${PLUGIN_ID}.config.modelRequestMaxRetries`,
      `plugins.entries.${PLUGIN_ID}.config.toolCallRecoveryMaxRetries`,
    ],
  },
  register(api: OpenClawPluginApi) {
    registerModelTransport(api);
    registerModelRequestContextPolicy(api);
    registerModelCallObservations(api);
    registerReplayAdmissionObservations(api);
    registerCommandResultPolicy(api);
    registerGoalResultPolicy(api);
    registerToolSearchResultPolicy(api);
    registerProductDocumentation(api);
    const ownerProvider = registerOwnerProvider(api);
    const admission = registerExecutionAdmission(api, ownerProvider);
    registerSessionPolicyOwner(api, ownerProvider);
    registerCustody(api, ownerProvider);
    registerRuntimeServicesProvider(api, {
      readExecutionAdmission: admission.read,
      managedExecution: readPreparedManagedExecutionDescriptor(api),
    });
    registerSessionDisplayName(api);
    registerSessionGoal(api);
    registerExternalMcp(api);
    registerScheduledTaskHistory(api);
    registerSpeechSynthesis(api);
    registerMcpAppHistory(api);
    const historyMessageTransfers = new Map<string, HistoryMessageTransfer>();
    let historyMessageTransferSequence = 0;
    const pruneHistoryMessageTransfers = (): void => {
      const expiredBefore = Date.now() - HISTORY_MESSAGE_TRANSFER_TTL_MS;
      for (const [id, transfer] of historyMessageTransfers) {
        if (transfer.createdAt < expiredBefore) historyMessageTransfers.delete(id);
      }
      while (historyMessageTransfers.size >= MAX_HISTORY_MESSAGE_TRANSFERS) {
        const oldest = historyMessageTransfers.keys().next().value as string | undefined;
        if (!oldest) break;
        historyMessageTransfers.delete(oldest);
      }
    };
    const emitProgress = (
      stage: 'preparing' | 'waiting_model',
      ctx: { runId?: string; sessionKey?: string; modelProviderId?: string; modelId?: string },
    ): void => {
      if (!ctx.runId || !ctx.sessionKey || !/^agent:[^:]+:justdo:/i.test(ctx.sessionKey)) return;
      api.agent.events.emitAgentEvent({
        runId: ctx.runId,
        sessionKey: ctx.sessionKey,
        stream: 'lifecycle',
        data: {
          phase: 'progress',
          stage,
          at: Date.now(),
          ...(ctx.modelProviderId ? { provider: ctx.modelProviderId.slice(0, 128) } : {}),
          ...(ctx.modelId ? { model: ctx.modelId.slice(0, 128) } : {}),
        },
      });
    };
    api.on('before_agent_reply', (_event, ctx) => emitProgress('preparing', ctx));
    // A model call can follow a successful tool round. These hooks do not identify retries.
    api.on('model_call_started', (_event, ctx) => {
      emitProgress('waiting_model', ctx);
    });

    registerExecutionFailureObservation(api);
    api.registerGatewayMethod(
      'runtimeServices.historyDetails',
      async ({ params, respond }) => {
        if (!isRecord(params) || typeof params.sessionKey !== 'string') {
          respond(false, undefined, { code: 'INVALID_REQUEST', message: 'Missing session key' });
          return;
        }
        if (
          params.sessionId !== undefined &&
          (typeof params.sessionId !== 'string' ||
            !params.sessionId.trim() ||
            params.sessionId.length > MAX_DETAIL_ID_CHARS)
        ) {
          respond(false, undefined, { code: 'INVALID_REQUEST', message: 'Invalid session ID' });
          return;
        }
        const sessionKey = params.sessionKey.trim();
        const expectedSessionId = params.sessionId;
        const entry = await getSessionEntryAsync({ sessionKey, readConsistency: 'latest' });
        if (expectedSessionId !== undefined && entry?.sessionId !== expectedSessionId) {
          respond(true, { status: 'changed' });
          return;
        }
        if (!entry?.sessionId) {
          respond(true, { toolInputs: {}, compactionDetails: {}, failureDetails: {} });
          return;
        }
        const toolCallIds = boundedIds(params.toolCallIds);
        const compactionEntryIds = boundedIds(params.compactionEntryIds);
        const failureMessageIds = boundedIds(params.failureMessageIds);
        const failureReceiptIds = expectedSessionId === undefined
          ? new Set<string>()
          : boundedIds(params.failureReceiptIds);
        const toolInputs: ToolInputLookup = {};
        const compactionDetails: CompactionDetailLookup = {};
        const failureDetails: FailureDetailLookup = Object.create(null);
        let partialContentBudget = HISTORY_FAILURE_PARTIAL_BATCH_MAX_CHARS;
        let hasPartialContent = false;
        const needsVisibleMessages = toolCallIds.size > 0 || failureMessageIds.size > 0 || failureReceiptIds.size > 0;
        const target = { sessionKey, sessionId: entry.sessionId };
        const events = compactionEntryIds.size > 0 || failureReceiptIds.size > 0
          ? await loadTranscriptEvents(target)
          : [];
        let failureReceiptDetails: ReturnType<typeof collectProviderFailureReceiptDetails> = {};
        if (needsVisibleMessages) {
          const visibleMessages = await readVisibleSessionTranscriptMessageEntries(target);
          if (failureReceiptIds.size > 0) {
            failureReceiptDetails = collectProviderFailureReceiptDetails(
              events, visibleMessages, failureReceiptIds, redactToolPayloadText,
            );
          }
          const includePartialContent = params.includeFailurePartialContent === true;
          if (toolCallIds.size > 0) {
            collectHistoryDetails(
              visibleMessages.map(item => item.message),
              toolCallIds,
              new Set(),
              toolInputs,
              compactionDetails,
            );
          }
          for (const item of visibleMessages) {
            if (!failureMessageIds.has(item.entryId) || !isRecord(item.message)) continue;
            const message = item.message;
            if (
              message.role !== 'assistant' ||
              message.stopReason !== 'error' ||
              typeof message.errorMessage !== 'string' ||
              !message.errorMessage.trim()
            )
              continue;
            // Restore only bounded display text, never the raw provider body or
            // diagnostics. Force built-in redaction even if logging disables it.
            const safeError = redactSensitiveText(message.errorMessage.trim(), {
              mode: 'tools',
            });
            const errorMessage = formatProviderFailureForDisplay(safeError).slice(0, MAX_FAILURE_DETAIL_CHARS);
            // History replaces empty failures with generated assistant text.
            // Return the source shape so clients can distinguish that copy from
            // a real partial reply without guessing from provider error wording.
            const emptyContent = isEmptyFailureSourceContent(message);
            failureDetails[item.entryId] = { errorMessage, emptyContent };
            if (includePartialContent) {
              const partialContent = projectFailurePartialContent(
                message,
                value => redactSensitiveText(value, { mode: 'tools' }),
                partialContentBudget,
              );
              if (partialContent) {
                hasPartialContent = true;
                partialContentBudget -= partialContent.content.reduce(
                  (sum, block) =>
                    sum + (block.type === 'text' ? block.text.length : block.thinking.length),
                  0,
                );
                failureDetails[item.entryId].partialContent = partialContent;
              }
            }
          }
        }
        if (compactionEntryIds.size > 0) {
          collectHistoryDetails(
            events,
            new Set(),
            compactionEntryIds,
            toolInputs,
            compactionDetails,
          );
        }
        if (expectedSessionId !== undefined) {
          if (Object.keys(failureReceiptDetails).length > 0) {
            // The native description applies session sharing to this exact caller.
            const access = await dispatchGatewayMethod('sessions.describe', { key: sessionKey }).catch(() => undefined);
            const description = isRecord(access?.payload) ? access.payload.session : undefined;
            if (!access?.ok || !isRecord(description) || description.sessionId !== expectedSessionId) {
              failureReceiptDetails = {};
            }
          }
          const current = needsVisibleMessages || compactionEntryIds.size > 0
            ? await getSessionEntryAsync({ sessionKey, readConsistency: 'latest' })
            : entry;
          if (
            current?.sessionId !== expectedSessionId ||
            (failureReceiptIds.size > 0 && current.lifecycleRevision !== entry.lifecycleRevision)
          ) {
            respond(true, { status: 'changed' });
            return;
          }
          // The export path reads batches under a separate deadline. Keep each
          // response bounded even if one tool parameter or summary is oversized.
          const maxBytes = 256 * 1024;
          let bytes = 1024;
          let truncated = false;
          for (const lookup of [toolInputs, compactionDetails, failureDetails, failureReceiptDetails]) {
            for (const id of Object.keys(lookup)) {
              const recordBytes = Buffer.byteLength(JSON.stringify({ [id]: lookup[id] }));
              if (bytes + recordBytes > maxBytes) {
                delete lookup[id];
                truncated = true;
              } else bytes += recordBytes;
            }
          }
          respond(true, {
            sessionId: expectedSessionId,
            toolInputs,
            compactionDetails,
            failureDetails,
            ...(failureReceiptIds.size > 0 ? { failureReceiptDetails } : {}),
            truncated,
          });
          return;
        }
        if (hasPartialContent && (await getSessionEntryAsync({ sessionKey, readConsistency: 'latest' }))?.sessionId !== entry.sessionId) {
          for (const details of Object.values(failureDetails)) delete details.partialContent;
        }
        respond(true, { toolInputs, compactionDetails, failureDetails });
      },
      { scope: 'operator.read' },
    );

    // OpenClaw deliberately bounds chat.history and chat.message.get payloads.
    // Preserve that fast path, while allowing the desktop application to recover an explicitly
    // selected oversized transcript row through bounded chunks when necessary.
    api.registerGatewayMethod(
      'runtimeServices.historyMessage',
      async ({ params, respond }) => {
        if (
          !isRecord(params) ||
          typeof params.sessionKey !== 'string' ||
          typeof params.messageId !== 'string' ||
          (params.sessionId !== undefined &&
            (typeof params.sessionId !== 'string' || !params.sessionId.trim()))
        ) {
          respond(false, undefined, {
            code: 'INVALID_REQUEST',
            message: 'Missing history identity',
          });
          return;
        }
        const sessionKey = params.sessionKey.trim();
        const messageId = params.messageId.trim();
        const cursor =
          typeof params.cursor === 'number' && Number.isSafeInteger(params.cursor)
            ? params.cursor
            : 0;
        const requestedMaxChars =
          typeof params.maxChars === 'number' && Number.isSafeInteger(params.maxChars)
            ? params.maxChars
            : MAX_HISTORY_MESSAGE_CHUNK_CHARS;
        const requestedTransferId =
          typeof params.transferId === 'string' ? params.transferId.trim() : '';
        if (
          !sessionKey ||
          !messageId ||
          messageId.length > MAX_DETAIL_ID_CHARS ||
          cursor < 0 ||
          requestedMaxChars <= 0
        ) {
          respond(false, undefined, { code: 'INVALID_REQUEST', message: 'Invalid history range' });
          return;
        }
        const entry = await getSessionEntryAsync({ sessionKey, readConsistency: 'latest' });
        if (
          !entry?.sessionId ||
          (params.sessionId !== undefined && params.sessionId !== entry.sessionId)
        ) {
          respond(true, { ok: false, unavailableReason: 'not_found' });
          return;
        }
        let transferId = requestedTransferId;
        let transfer = transferId ? historyMessageTransfers.get(transferId) : undefined;
        if (transfer && transfer.createdAt < Date.now() - HISTORY_MESSAGE_TRANSFER_TTL_MS) {
          historyMessageTransfers.delete(transferId);
          transfer = undefined;
        }
        if (
          transfer &&
          (transfer.sessionKey !== sessionKey ||
            transfer.sessionId !== entry.sessionId ||
            transfer.messageId !== messageId)
        ) {
          transfer = undefined;
        }
        if (!transfer && cursor === 0 && !requestedTransferId) {
          const serialized = serializeVisibleTranscriptMessage(
            await readVisibleSessionTranscriptMessageEntries({
              sessionKey,
              sessionId: entry.sessionId,
            }),
            messageId,
          );
          if (serialized !== null) {
            transferId = `${Date.now().toString(36)}-${++historyMessageTransferSequence}`;
            transfer = {
              createdAt: Date.now(),
              messageId,
              serialized,
              sessionId: entry.sessionId,
              sessionKey,
            };
          }
        }
        const serialized = transfer?.serialized ?? null;
        if (serialized === null || cursor > serialized.length) {
          respond(true, { ok: false, unavailableReason: 'not_found' });
          return;
        }
        const end = Math.min(
          serialized.length,
          cursor + Math.min(requestedMaxChars, MAX_HISTORY_MESSAGE_CHUNK_CHARS),
        );
        const complete = end === serialized.length;
        if (!complete && !historyMessageTransfers.has(transferId) && transfer) {
          pruneHistoryMessageTransfers();
          historyMessageTransfers.set(transferId, transfer);
        }
        respond(true, {
          ok: true,
          transferId,
          chunk: serialized.slice(cursor, end),
          complete,
          ...(end < serialized.length ? { nextCursor: end } : {}),
        });
        if (complete) historyMessageTransfers.delete(transferId);
      },
      { scope: 'operator.read' },
    );

    api.registerEmbeddingProvider({
      id: PLUGIN_ID,
      transport: 'remote',
      create: async options => {
        const baseUrl = options.remote?.baseUrl?.trim().replace(/\/+$/, '');
        const model = options.model.trim();
        if (!baseUrl || !model) return { provider: null };
        const key = options.remote?.apiKey;
        const builtin = options.config.models?.providers?.[BUILTIN_MODEL_PROVIDER_ID];
        // The adapter receives either the SecretRef or the value OpenClaw resolved for both providers.
        const usesBuiltinKey = (isRecord(key) && key.source === 'exec' &&
          key.provider === BUILTIN_SECRET_SOURCE && key.id === BUILTIN_SECRET_ID) ||
          (typeof key === 'string' && key.length > 0 && key === builtin?.apiKey);
        const readCredential = usesBuiltinKey
          ? captureBuiltinModelRequestAuth(options.config, builtin?.baseUrl)
          : undefined;
        const headers: Record<string, string> = {
          accept: 'application/json',
          'content-type': 'application/json',
          ...(options.remote?.headers ?? {}),
        };
        const apiKey = !readCredential && !headers.authorization && typeof key === 'string' ? key.trim() : '';
        if (apiKey) headers.authorization = `Bearer ${apiKey}`;
        const endpointUrl = `${baseUrl}/embeddings`;
        const request = async (inputs: unknown[], signal?: AbortSignal): Promise<number[][]> => {
          const requestHeaders = readCredential
            ? replaceBuiltinAuthHeaders(headers, (await readCredential(baseUrl, signal)).token, false)
            : headers;
          const { response, release } = await fetchWithSsrFGuard({
            url: endpointUrl,
            init: {
              method: 'POST',
              headers: requestHeaders,
              body: JSON.stringify({ model, input: inputs.map(toEmbeddingText) }),
              ...(signal ? { signal } : {}),
            },
            ...(signal ? { signal } : {}),
            policy: ssrfPolicyFromHttpBaseUrlAllowedHostname(baseUrl),
            auditContext: 'runtime-services:embeddings',
            useEnvProxyForEligibleUrls: true,
          });
          try {
            if (!response.ok)
              throw new Error(`Runtime embedding service returned HTTP ${response.status}.`);
            return readEmbeddingVectors(await response.json(), inputs.length);
          } finally {
            await release();
          }
        };
        return {
          provider: {
            id: PLUGIN_ID,
            model,
            embed: async (input, callOptions) =>
              (await request([input], callOptions?.signal))[0] ?? [],
            embedBatch: async (inputs, callOptions) => request(inputs, callOptions?.signal),
          },
          runtime: {
            id: PLUGIN_ID,
            cacheKeyData: {
              endpointUrl,
              model,
              // A static key can select a different embedding model behind the
              // same endpoint and alias. Built-in JWT renewals keep their identity.
              ...(apiKey ? { credentialFingerprint: createHash('sha256').update(apiKey).digest('hex') } : {}),
            },
          },
        };
      },
    });

    api.logger.info('[runtime-services] runtime integration enabled.');
  },
};

export default plugin;
