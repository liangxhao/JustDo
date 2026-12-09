import {
  measureTranscriptDeltaBytes,
  type RealtimeTranscriptionProviderConfig,
  type RealtimeTranscriptionProviderPlugin,
  type RealtimeTranscriptionWebSocketTransport,
} from 'openclaw/plugin-sdk/realtime-transcription-provider';
import { normalizeResolvedSecretInputString } from 'openclaw/plugin-sdk/secret-input';
import {
  asFiniteNumberInRange,
  asOptionalRecord,
  asSafeIntegerInRange,
  normalizeOptionalString,
} from 'openclaw/plugin-sdk/string-coerce-runtime';

import { resolveSpeechProtocolSelection, SPEECH_PROTOCOL_IDS } from '../../sdk/speech-protocols/index.js';
import { hasTranscriptionBaseUrl, requireSpeechIdentifier, resolveTranscriptionUrl } from './intranet-config.js';
import type { OpenAIRealtimeHost } from './realtime-host.js';
import {
  readRealtimeErrorDetail,
  resolveOpenAIProviderConfigRecord,
} from './realtime-provider-shared.js';

type RealtimeEvent = {
  type: string;
  delta?: string;
  transcript?: string;
  item_id?: string;
  previous_item_id?: string | null;
  audio_end_ms?: number;
  error?: unknown;
};

const OPENAI_REALTIME_TRANSCRIPTION_AUDIO_BYTES_PER_MS = 8;
const OPENAI_REALTIME_TRANSCRIPTION_MIN_COMMIT_DURATION_MS = 100;
const OPENAI_REALTIME_TRANSCRIPTION_MAX_UNRESOLVED_ITEMS = 64;
const OPENAI_REALTIME_TRANSCRIPTION_MAX_ITEM_ID_BYTES = 1024;
const OPENAI_REALTIME_TRANSCRIPTION_MAX_RETAINED_TRANSCRIPT_BYTES = 256 * 1024;
const OPENAI_REALTIME_TRANSCRIPTION_MAX_SETTLED_ITEMS = 4096;
const OPENAI_REALTIME_TRANSCRIPTION_MAX_SETTLED_ID_BYTES = 256 * 1024;
const OPENAI_REALTIME_TRANSCRIPTION_ITEM_OVERFLOW_MESSAGE =
  'OpenAI realtime transcription exceeded the 64 unresolved item limit';
const OPENAI_REALTIME_TRANSCRIPTION_IDENTITY_OVERFLOW_MESSAGE =
  'OpenAI realtime transcription exceeded the 1024-byte item identity limit';
const OPENAI_REALTIME_TRANSCRIPTION_TEXT_OVERFLOW_MESSAGE =
  'OpenAI realtime transcription exceeded the 256 KiB retained transcript limit';
const OPENAI_REALTIME_TRANSCRIPTION_SETTLED_OVERFLOW_MESSAGE =
  'OpenAI realtime transcription exceeded the terminal item history limit';

function normalizeProviderConfig(config: RealtimeTranscriptionProviderConfig) {
  const raw = resolveOpenAIProviderConfigRecord(config, SPEECH_PROTOCOL_IDS.TRANSCRIPTION_REALTIME);
  resolveSpeechProtocolSelection(raw, 'realtime-transcription', SPEECH_PROTOCOL_IDS.TRANSCRIPTION_REALTIME);
  if (Object.keys(raw ?? {}).some(key => !['protocolId', 'baseUrl', 'model', 'apiKey', 'configurationId',
    'language', 'prompt', 'silenceDurationMs', 'vadThreshold'].includes(key)))
    throw new Error('Unsupported transcription configuration field.');
  return {
    baseUrl: normalizeOptionalString(raw?.baseUrl),
    apiKey: normalizeResolvedSecretInputString({
      value: raw?.apiKey,
      path: 'plugins.entries.openai.config.transcription.apiKey',
    }),
    language: normalizeOptionalString(raw?.language),
    model: raw?.model === undefined ? undefined : requireSpeechIdentifier(raw.model, 'transcription model'),
    prompt: normalizeOptionalString(raw?.prompt),
    silenceDurationMs: asSafeIntegerInRange(raw?.silenceDurationMs, { min: 0 }),
    vadThreshold: asFiniteNumberInRange(raw?.vadThreshold, { min: 0, max: 1 }),
  };
}

export function buildOpenAIRealtimeTranscriptionProvider(
  runtime: OpenAIRealtimeHost,
): RealtimeTranscriptionProviderPlugin {
  const isConfigured: NonNullable<RealtimeTranscriptionProviderPlugin['isConfigured']> = ({
    providerConfig,
  }) => {
    try {
      const configured = normalizeProviderConfig(providerConfig);
      requireSpeechIdentifier(configured.model, 'transcription model');
      return hasTranscriptionBaseUrl(configured.baseUrl);
    } catch {
      return false;
    }
  };
  return {
    id: 'openai',
    label: 'OpenAI Realtime Transcription',
    aliases: ['openai-realtime'],
    autoSelectOrder: 10,
    resolveConfig: ({ cfg, rawConfig }) => {
      const pluginConfig = cfg.plugins?.entries?.openai?.config;
      if (!pluginConfig || !Object.hasOwn(pluginConfig, 'transcription')) {
        return normalizeProviderConfig(rawConfig);
      }
      // An authored profile owns the endpoint and credentials together. A withdrawn
      // or invalid profile must not borrow another service.
      const profile = asOptionalRecord(pluginConfig.transcription);
      if (!profile || !normalizeOptionalString(profile.model)) return normalizeProviderConfig({});
      try {
        resolveSpeechProtocolSelection(profile, 'realtime-transcription', SPEECH_PROTOCOL_IDS.TRANSCRIPTION_REALTIME);
      } catch {
        return normalizeProviderConfig({});
      }
      return normalizeProviderConfig(profile);
    },
    isConfigured,
    isConfiguredAsync: async context => isConfigured(context),
    createSession: req => {
      const normalized = normalizeProviderConfig(req.providerConfig);
      const url = resolveTranscriptionUrl(normalized.baseUrl);
      const config = {
        ...req,
        ...normalized,
        model: requireSpeechIdentifier(normalized.model, 'transcription model'),
        silenceDurationMs: normalized.silenceDurationMs ?? 800,
        vadThreshold: normalized.vadThreshold ?? 0.5,
      };
      const buildSessionPayload = () => {
        return {
          type: 'transcription',
          audio: {
            input: {
              format: { type: 'audio/pcmu' },
              transcription: {
                model: config.model,
                ...(config.language ? { language: config.language } : {}),
                ...(config.prompt ? { prompt: config.prompt } : {}),
              },
              turn_detection: {
                type: 'server_vad',
                threshold: config.vadThreshold,
                prefix_padding_ms: 300,
                silence_duration_ms: config.silenceDurationMs,
              },
            },
          },
        };
      };
      const pendingTranscripts = new Map<string, { bytes: number; text: string }>();
      const committedItems = new Map<string, string | null | undefined>();
      const completedTranscripts = new Map<string, string | undefined>();
      const trackedItemIds = new Set<string>();
      const settledItemIds = new Set<string>();
      const unkeyedTranscript = '__openclaw_unkeyed_transcript__';
      let retainedTranscriptBytes = 0;
      let settledItemIdBytes = 0;
      let appendedAudioBytes = 0;
      let committedAudioBytes = 0;
      let lastVadBoundary: { itemId: string; audioEndBytes: number } | undefined;
      let closing = false;
      let finalCommit: { earlyTranscriptItemId?: string } | undefined;

      const resetTranscriptionState = () => {
        pendingTranscripts.clear();
        committedItems.clear();
        completedTranscripts.clear();
        trackedItemIds.clear();
        settledItemIds.clear();
        retainedTranscriptBytes = 0;
        settledItemIdBytes = 0;
        appendedAudioBytes = 0;
        committedAudioBytes = 0;
        lastVadBoundary = undefined;
        closing = false;
        finalCommit = undefined;
      };

      const closeIfDrained = (transport: RealtimeTranscriptionWebSocketTransport) => {
        if (closing && !finalCommit && !lastVadBoundary && trackedItemIds.size === 0) {
          transport.closeNow();
        }
      };

      const failTerminal = (error: Error, transport: RealtimeTranscriptionWebSocketTransport) => {
        resetTranscriptionState();
        try {
          config.onError?.(error);
        } catch {
          // The provider terminal owns this outcome; observer failures must not
          // re-enter shared error dispatch or duplicate the terminal callback.
        } finally {
          transport.closeNow();
        }
      };

      const trackItem = (
        itemId: string,
        transport: RealtimeTranscriptionWebSocketTransport,
      ): boolean => {
        if (settledItemIds.has(itemId) || completedTranscripts.has(itemId)) {
          return false;
        }
        if (trackedItemIds.has(itemId)) {
          return true;
        }
        if (trackedItemIds.size >= OPENAI_REALTIME_TRANSCRIPTION_MAX_UNRESOLVED_ITEMS) {
          failTerminal(new Error(OPENAI_REALTIME_TRANSCRIPTION_ITEM_OVERFLOW_MESSAGE), transport);
          return false;
        }
        if (Buffer.byteLength(itemId, 'utf8') > OPENAI_REALTIME_TRANSCRIPTION_MAX_ITEM_ID_BYTES) {
          failTerminal(
            new Error(OPENAI_REALTIME_TRANSCRIPTION_IDENTITY_OVERFLOW_MESSAGE),
            transport,
          );
          return false;
        }
        trackedItemIds.add(itemId);
        return true;
      };

      const settleItem = (
        itemId: string,
        transport: RealtimeTranscriptionWebSocketTransport,
      ): boolean => {
        const itemIdBytes = Buffer.byteLength(itemId, 'utf8');
        if (
          settledItemIds.size >= OPENAI_REALTIME_TRANSCRIPTION_MAX_SETTLED_ITEMS ||
          itemIdBytes > OPENAI_REALTIME_TRANSCRIPTION_MAX_SETTLED_ID_BYTES - settledItemIdBytes
        ) {
          failTerminal(
            new Error(OPENAI_REALTIME_TRANSCRIPTION_SETTLED_OVERFLOW_MESSAGE),
            transport,
          );
          return false;
        }
        trackedItemIds.delete(itemId);
        // Predecessor satisfaction belongs to each active item. Recording it here
        // prevents terminal-history saturation from invalidating admitted state.
        for (const [candidateId, previousItemId] of committedItems) {
          if (previousItemId === itemId) {
            committedItems.set(candidateId, null);
          }
        }
        // Never evict terminal identities within a connection generation. Closing
        // at the bound preserves first-terminal precedence without unbounded state.
        settledItemIds.add(itemId);
        settledItemIdBytes += itemIdBytes;
        return true;
      };

      const commitItem = (
        itemId: string,
        previousItemId: string | null | undefined,
        transport: RealtimeTranscriptionWebSocketTransport,
      ) => {
        if (committedItems.has(itemId) || !trackItem(itemId, transport)) {
          return;
        }
        if (
          previousItemId &&
          Buffer.byteLength(previousItemId, 'utf8') >
            OPENAI_REALTIME_TRANSCRIPTION_MAX_ITEM_ID_BYTES
        ) {
          failTerminal(
            new Error(OPENAI_REALTIME_TRANSCRIPTION_IDENTITY_OVERFLOW_MESSAGE),
            transport,
          );
          return;
        }
        committedItems.set(
          itemId,
          previousItemId && settledItemIds.has(previousItemId) ? null : previousItemId,
        );
        const arrivalOrder = new Map(committedItems);
        committedItems.clear();
        const successors = new Map<string, string>();
        for (const [candidateId, previousId] of arrivalOrder) {
          if (previousId) {
            successors.set(previousId, candidateId);
          }
        }
        const appendChain = (startId: string) => {
          let candidateId: string | undefined = startId;
          while (candidateId && !committedItems.has(candidateId)) {
            committedItems.set(candidateId, arrivalOrder.get(candidateId));
            candidateId = successors.get(candidateId);
          }
        };
        for (const [candidateId, previousId] of arrivalOrder) {
          if (previousId == null || settledItemIds.has(previousId)) {
            appendChain(candidateId);
          }
        }
        for (const candidateId of arrivalOrder.keys()) {
          appendChain(candidateId);
        }
      };

      const flushCompletedTranscripts = (
        transport: RealtimeTranscriptionWebSocketTransport,
      ): boolean => {
        while (committedItems.size > 0) {
          const itemId = committedItems.keys().next().value;
          if (!itemId || !completedTranscripts.has(itemId)) {
            return true;
          }
          const previousItemId = committedItems.get(itemId);
          if (
            previousItemId &&
            !settledItemIds.has(previousItemId) &&
            !committedItems.has(previousItemId)
          ) {
            return true;
          }
          committedItems.delete(itemId);
          if (!settleItem(itemId, transport)) {
            return false;
          }
          const transcript = completedTranscripts.get(itemId);
          completedTranscripts.delete(itemId);
          if (transcript) {
            retainedTranscriptBytes -= Buffer.byteLength(transcript, 'utf8');
            config.onTranscript?.(transcript);
          }
        }
        return true;
      };

      const completeItem = (
        itemId: string | undefined,
        transcript: string | undefined,
        transport: RealtimeTranscriptionWebSocketTransport,
      ): boolean => {
        const key = itemId ?? unkeyedTranscript;
        if (itemId && !trackItem(itemId, transport)) {
          return false;
        }
        const partialBytes = pendingTranscripts.get(key)?.bytes ?? 0;
        pendingTranscripts.delete(key);
        retainedTranscriptBytes -= partialBytes;
        const transcriptBytes = transcript ? Buffer.byteLength(transcript, 'utf8') : 0;
        if (
          transcriptBytes >
          OPENAI_REALTIME_TRANSCRIPTION_MAX_RETAINED_TRANSCRIPT_BYTES - retainedTranscriptBytes
        ) {
          failTerminal(new Error(OPENAI_REALTIME_TRANSCRIPTION_TEXT_OVERFLOW_MESSAGE), transport);
          return false;
        }
        if (!itemId || !committedItems.has(itemId)) {
          if (itemId) {
            if (!settleItem(itemId, transport)) {
              return false;
            }
            // A final transcript can precede the acknowledgement of the stop commit.
            if (finalCommit && itemId !== lastVadBoundary?.itemId) {
              finalCommit.earlyTranscriptItemId = itemId;
            }
          } else {
            trackedItemIds.delete(key);
          }
          if (transcript) {
            config.onTranscript?.(transcript);
          }
          return true;
        }
        completedTranscripts.set(itemId, transcript);
        retainedTranscriptBytes += transcriptBytes;
        return flushCompletedTranscripts(transport);
      };

      return runtime.createRealtimeTranscriptionWebSocketSession<RealtimeEvent>({
        providerId: 'openai',
        callbacks: config,
        url: url,
        headers: async () => {
          const bearer = config.apiKey;
          return (
            runtime.resolveProviderRequestHeaders({
              provider: 'openai',
              baseUrl: url,
              capability: 'audio',
              transport: 'websocket',
              defaultHeaders: bearer ? { Authorization: `Bearer ${bearer}` } : {},
            }) ?? (bearer ? { Authorization: `Bearer ${bearer}` } : {})
          );
        },
        connectTimeoutMs: 10_000,
        maxReconnectAttempts: 5,
        reconnectDelayMs: 1000,
        connectTimeoutMessage: 'OpenAI realtime transcription connection timeout',
        connectClosedBeforeReadyMessage:
          'OpenAI realtime transcription connection closed before ready',
        reconnectLimitMessage: 'OpenAI realtime transcription reconnect limit reached',
        sendAudio: (audio, transport) => {
          const sent = transport.sendJson({
            type: 'input_audio_buffer.append',
            audio: audio.toString('base64'),
          });
          if (sent) {
            appendedAudioBytes += audio.byteLength;
          }
        },
        onClose: transport => {
          closing = true;
          // Server VAD owns stopped audio before its ack; shorter manual commits are rejected.
          const ownedAudioBytes = Math.max(
            committedAudioBytes,
            lastVadBoundary?.audioEndBytes ?? 0,
          );
          if (
            appendedAudioBytes - ownedAudioBytes >=
            OPENAI_REALTIME_TRANSCRIPTION_MIN_COMMIT_DURATION_MS *
              OPENAI_REALTIME_TRANSCRIPTION_AUDIO_BYTES_PER_MS
          ) {
            if (!transport.sendJson({ type: 'input_audio_buffer.commit' })) {
              failTerminal(
                new Error(
                  'OpenAI realtime transcription could not send its final audio commit; check the provider connection',
                ),
                transport,
              );
              return;
            }
            committedAudioBytes = appendedAudioBytes;
            finalCommit = {};
          }
          closeIfDrained(transport);
        },
        onOpen: (transport: RealtimeTranscriptionWebSocketTransport) => {
          // A reconnect starts a new provider session. Retaining outstanding item
          // state would splice pre-disconnect deltas into the first new turn.
          resetTranscriptionState();
          transport.sendJson({
            type: 'session.update',
            session: buildSessionPayload(),
          });
        },
        onMessage: (event, transport) => {
          switch (event.type) {
            case 'session.updated':
            case 'transcription_session.updated':
              transport.markReady();
              return;

            case 'input_audio_buffer.committed':
              if (
                event.item_id &&
                (committedItems.has(event.item_id) || settledItemIds.has(event.item_id)) &&
                finalCommit?.earlyTranscriptItemId !== event.item_id &&
                lastVadBoundary?.itemId !== event.item_id
              ) {
                return;
              }
              committedAudioBytes =
                event.item_id && lastVadBoundary?.itemId === event.item_id
                  ? Math.max(
                      committedAudioBytes,
                      Math.min(appendedAudioBytes, lastVadBoundary.audioEndBytes),
                    )
                  : appendedAudioBytes;
              if (event.item_id) {
                if (event.item_id === lastVadBoundary?.itemId) {
                  lastVadBoundary = undefined;
                } else {
                  finalCommit = undefined;
                }
                commitItem(event.item_id, event.previous_item_id, transport);
                closeIfDrained(transport);
              }
              return;

            case 'input_audio_buffer.speech_stopped':
              if (
                event.item_id &&
                typeof event.audio_end_ms === 'number' &&
                Number.isFinite(event.audio_end_ms) &&
                event.audio_end_ms >= 0
              ) {
                lastVadBoundary = {
                  itemId: event.item_id,
                  audioEndBytes:
                    event.audio_end_ms * OPENAI_REALTIME_TRANSCRIPTION_AUDIO_BYTES_PER_MS,
                };
              }
              return;

            case 'conversation.item.input_audio_transcription.delta':
              if (event.delta) {
                const key = event.item_id ?? unkeyedTranscript;
                if (!trackItem(key, transport)) {
                  return;
                }
                const pendingTranscript = pendingTranscripts.get(key);
                const previousPartial = pendingTranscript?.text ?? '';
                const deltaBytes = measureTranscriptDeltaBytes(previousPartial, event.delta);
                if (
                  deltaBytes >
                  OPENAI_REALTIME_TRANSCRIPTION_MAX_RETAINED_TRANSCRIPT_BYTES -
                    retainedTranscriptBytes
                ) {
                  failTerminal(
                    new Error(OPENAI_REALTIME_TRANSCRIPTION_TEXT_OVERFLOW_MESSAGE),
                    transport,
                  );
                  return;
                }
                const partial = `${previousPartial}${event.delta}`;
                pendingTranscripts.set(key, {
                  bytes: (pendingTranscript?.bytes ?? 0) + deltaBytes,
                  text: partial,
                });
                retainedTranscriptBytes += deltaBytes;
                config.onPartial?.(partial);
              }
              return;

            case 'conversation.item.input_audio_transcription.completed':
              if (completeItem(event.item_id, event.transcript, transport)) {
                closeIfDrained(transport);
              }
              return;

            case 'conversation.item.input_audio_transcription.failed':
              if (completeItem(event.item_id, undefined, transport)) {
                try {
                  config.onError?.(new Error(readRealtimeErrorDetail(event.error)));
                } finally {
                  closeIfDrained(transport);
                }
              }
              return;

            case 'input_audio_buffer.speech_started': {
              const key = event.item_id ?? unkeyedTranscript;
              const partialBytes = pendingTranscripts.get(key)?.bytes ?? 0;
              pendingTranscripts.delete(key);
              retainedTranscriptBytes -= partialBytes;
              if (!committedItems.has(key)) {
                trackedItemIds.delete(key);
              }
              config.onSpeechStart?.();
              return;
            }

            case 'error': {
              const detail = readRealtimeErrorDetail(event.error);
              const error = new Error(detail);
              if (!transport.isReady()) {
                transport.failConnect(error);
              } else {
                config.onError?.(error);
              }
              return;
            }

            default:
          }
        },
      });
    },
  };
}
