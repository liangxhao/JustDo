import { createHash } from 'node:crypto';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

import {
  CONVERSATION_INFO,
  JSON_BLOCK_END,
  SHARED_OWNER_ID,
  WEBCHAT,
  isRecord,
  readTextContent,
} from './request-message-text';

const TIMESTAMP = /^\[[A-Za-z]{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}[^\]\r\n]*\] */u;
const SENDER_PREFIX =
  CONVERSATION_INFO + JSON.stringify({ sender: { id: SHARED_OWNER_ID } }) + JSON_BLOCK_END + '\n\n';
const RUNTIME_SUFFIX = '\n\nRuntime: ';
const RECENT_SOURCE_LIMIT = 1024;

function readSourceKey(message: Record<string, unknown>, sessionKey: string): string | undefined {
  const meta = message.__openclaw;
  if (
    !isRecord(meta) ||
    meta.senderId !== SHARED_OWNER_ID ||
    !isRecord(meta.senderIdentity) ||
    meta.senderIdentity.type !== 'profile' ||
    meta.senderIdentity.id !== SHARED_OWNER_ID ||
    !isRecord(meta.requesterOrigin) ||
    meta.requesterOrigin.messageProvider !== WEBCHAT ||
    meta.requesterOrigin.chatType !== 'direct' ||
    meta.requesterOrigin.sessionKey !== sessionKey ||
    !isRecord(message.provenance) ||
    message.provenance.kind !== 'external_user' ||
    typeof message.idempotencyKey !== 'string' ||
    !message.idempotencyKey ||
    typeof message.timestamp !== 'number' ||
    !Number.isFinite(message.timestamp)
  )
    return;
  return JSON.stringify([sessionKey, message.idempotencyKey, message.timestamp]);
}

const digest = (text: string): string => createHash('sha256').update(text, 'utf16le').digest('hex');

type WireMatch = { count: number; matches: number; replacement?: string };

export function registerSenderProjection(api: Pick<OpenClawPluginApi, 'on'>) {
  // Evidence for the injected prefix only. No transcript bodies are retained.
  const fingerprints = new Map<string, string>();

  function rememberOriginal(message: unknown, sessionKey: string) {
    if (!isRecord(message) || message.role !== 'user') return;
    const key = readSourceKey(message, sessionKey);
    if (!key) return;
    const meta = message.__openclaw as Record<string, unknown>;
    const recorded = meta.modelPromptProjection;
    if (
      recorded !== undefined &&
      (!isRecord(recorded) || recorded.version !== 1 || typeof recorded.text !== 'string')
    )
      return;
    const text = readTextContent(isRecord(recorded) ? recorded.text : message.content);
    if (text === undefined) return;
    fingerprints.delete(key);
    fingerprints.set(key, digest(text));
    if (fingerprints.size > RECENT_SOURCE_LIMIT)
      fingerprints.delete(fingerprints.keys().next().value!);
  }

  api.on(
    'before_message_write',
    (event, context) => {
      if (context.sessionKey) rememberOriginal(event.message, context.sessionKey);
    },
    { priority: Number.MIN_SAFE_INTEGER },
  );
  api.on(
    'before_prompt_build',
    (event, context) => {
      if (context.channel !== WEBCHAT || !context.sessionKey) return;
      // Re-establish evidence for history loaded from disk, including after a restart.
      for (const message of event.messages.slice(-RECENT_SOURCE_LIMIT / 2)) {
        rememberOriginal(message, context.sessionKey);
      }
    },
    { priority: Number.MAX_SAFE_INTEGER },
  );

  return (source: readonly unknown[], wire: readonly unknown[], sessionKey?: string) => {
    const edits = new Map<number, string>();
    if (!sessionKey || fingerprints.size === 0) return edits;
    const candidates = new Map<string, WireMatch>();
    for (const message of source) {
      if (!isRecord(message) || message.role !== 'user') continue;
      const text = readTextContent(message.content);
      if (!text) continue;
      const timestamp = text.match(TIMESTAMP)?.[0] ?? '';
      if (!text.startsWith(SENDER_PREFIX, timestamp.length)) continue;
      const body = text.slice(timestamp.length + SENDER_PREFIX.length);
      const restored = timestamp + body;
      const key = readSourceKey(message, sessionKey);
      const original = key ? fingerprints.get(key) : undefined;
      const replacement =
        original && (original === digest(body) || original === digest(restored))
          ? restored
          : undefined;
      const existing = candidates.get(text);
      if (existing) {
        existing.count++;
        if (existing.replacement !== replacement) existing.replacement = undefined;
      } else {
        candidates.set(text, { count: 1, matches: 0, replacement });
      }
    }
    if (candidates.size === 0) return edits;

    const matches = new Map<number, { candidate: WireMatch; suffix: string }>();
    const firstUser = wire.findIndex(message => isRecord(message) && message.role === 'user');
    wire.forEach((message, index) => {
      if (!isRecord(message) || message.role !== 'user') return;
      const text = readTextContent(message.content);
      if (text === undefined) return;
      const exact = candidates.get(text);
      const split = index === firstUser ? text.lastIndexOf(RUNTIME_SUFFIX) : -1;
      const suffix = split >= 0 ? text.slice(split) : '';
      const relocated =
        suffix && !text.includes('\n', split + 2)
          ? candidates.get(text.slice(0, split))
          : undefined;
      if (exact && relocated) {
        exact.replacement = undefined;
        relocated.replacement = undefined;
        return;
      }
      const candidate = exact ?? relocated;
      if (!candidate) return;
      candidate.matches++;
      if (typeof message.content === 'string')
        matches.set(index, { candidate, suffix: exact ? '' : suffix });
    });
    for (const [index, { candidate, suffix }] of matches) {
      if (candidate.count === candidate.matches && candidate.replacement !== undefined) {
        edits.set(index, candidate.replacement + suffix);
      }
    }
    return edits;
  };
}
