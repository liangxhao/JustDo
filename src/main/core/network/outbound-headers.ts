import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { safeStorage } from 'electron';
import {
  MAX_OUTBOUND_HEADERS, MAX_OUTBOUND_NAME, MAX_OUTBOUND_RULES, normalizeOutboundHeaderName,
  normalizeOutboundHeaderValue, normalizeOutboundTarget,
  type OutboundHeaderRuleInfo, type OutboundHeaderSettings,
} from '../../../shared/network/outbound-headers.js';
import { withJsonFile } from '../../storage/replace-file.js';

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_HEADER_BYTES = 64 * 1024;
const ruleId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

type Header = { name: string; value: string; encrypted: string };
type Rule = Omit<OutboundHeaderRuleInfo, 'headerNames'> & { headers: Header[] };
type Settings = { enabled: boolean; rules: Rule[] };

export class OutboundHeaderLoadError extends Error {
  constructor(readonly file: string) {
    super('Unable to load outbound header rules');
  }
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  throw new Error('Invalid outbound header settings');
}

function parseSettings(raw: unknown) {
  const { enabled, rules } = record(raw);
  if (typeof enabled !== 'boolean' || !Array.isArray(rules) || rules.length > MAX_OUTBOUND_RULES)
    throw new Error('Invalid outbound header settings');
  const ids = new Set<string>();
  return {
    enabled,
    rules: rules.map((item: unknown) => {
      const { id, name, target, enabled, headers } = record(item);
      if (id !== undefined) {
        if (typeof id !== 'string' || !ruleId.test(id) || ids.has(id))
          throw new Error('Invalid outbound header rule identifier');
        ids.add(id);
      }
      const ruleName = typeof name === 'string' && name.trim();
      // eslint-disable-next-line no-control-regex -- Rule labels display on one line.
      if (!ruleName || ruleName.length > MAX_OUTBOUND_NAME || /[\x00-\x1f\x7f]/.test(ruleName) || typeof enabled !== 'boolean')
        throw new Error('Invalid outbound header rule name or state');
      const scope = normalizeOutboundTarget(target);
      if (!scope) throw new Error('Invalid outbound header target');
      if (!Array.isArray(headers) || headers.length === 0 || headers.length > MAX_OUTBOUND_HEADERS)
        throw new Error('Invalid outbound header list');
      const names = new Set<string>();
      return {
        id, name: ruleName, target: scope, enabled,
        headers: headers.map((item: unknown) => {
          const header = record(item);
          const name = normalizeOutboundHeaderName(header.name);
          if (!name || names.has(name)) throw new Error('Invalid or duplicate outbound header name');
          names.add(name);
          return { name, value: header.value, encrypted: header.encrypted };
        }),
      };
    }),
  };
}

function requireSecureStorage() {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw new Error('Secure storage unavailable for outbound header values');
}

function secretPrefix(id: string, target: string, name: string) {
  return JSON.stringify(['outbound-header', id, target, name]);
}

function checkHeaderSize(settings: Settings) {
  let bytes = 0;
  for (const rule of settings.rules) {
    for (const { name, value } of rule.headers) bytes += name.length + value.length;
  }
  if (bytes > MAX_HEADER_BYTES) throw new Error('Outbound header values exceed the storage limit');
}

async function readSettings(file: string) {
  const handle = await open(file, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!handle) return;
  try {
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let end = 0;
    while (end < buffer.length) {
      const { bytesRead } = await handle.read(buffer, end, buffer.length - end);
      if (bytesRead === 0) return parseSettings(JSON.parse(buffer.toString('utf8', 0, end)));
      end += bytesRead;
    }
    throw new Error('Outbound header settings exceed the storage limit');
  } finally {
    await handle.close();
  }
}

function unlock(parsed: ReturnType<typeof parseSettings>): Settings {
  if (parsed.rules.length > 0) requireSecureStorage();
  const rules = parsed.rules.map(({ id, headers, ...rule }) => {
    if (!id) throw new Error('Invalid stored outbound header identifier');
    return {
      id, ...rule, headers: headers.map(({ name, encrypted }) => {
        if (typeof encrypted !== 'string' || !encrypted) throw new Error('Invalid encrypted outbound header');
        const ciphertext = Buffer.from(encrypted, 'base64');
        if (ciphertext.toString('base64') !== encrypted) throw new Error('Invalid encrypted outbound header');
        const plaintext = safeStorage.decryptString(ciphertext);
        const prefix = secretPrefix(id, rule.target, name);
        if (!plaintext.startsWith(prefix)) throw new Error('Invalid stored outbound header binding');
        const value = plaintext.slice(prefix.length);
        if (!value || normalizeOutboundHeaderValue(value) !== value) throw new Error('Invalid stored outbound header value');
        return { name, value, encrypted };
      }),
    };
  });
  const settings = { enabled: parsed.enabled, rules };
  checkHeaderSize(settings);
  return settings;
}

function updateSettings(raw: unknown, previous: Settings): Settings {
  const parsed = parseSettings(raw);
  const existing = new Map(previous.rules.map(rule => [rule.id, rule]));
  const rules = parsed.rules.map(({ id, headers, ...rule }): Rule => {
    const stored = id ? existing.get(id) : undefined;
    if (id && !stored) throw new Error('Unknown outbound header rule');
    const previousHeaders = rule.target === stored?.target ? stored.headers : [];
    return {
      id: id ?? randomUUID(), ...rule,
      headers: headers.map(({ name, value }) => {
        const suggested = value === undefined ? '' : normalizeOutboundHeaderValue(value);
        if (suggested === undefined) throw new Error('Invalid outbound header value');
        const before = previousHeaders.find(header => header.name === name);
        if (before && (!suggested || before.value === suggested)) return before;
        if (!suggested) throw new Error('A new outbound header value is required');
        return { name, value: suggested, encrypted: '' };
      }),
    };
  });
  const settings = { enabled: parsed.enabled, rules };
  checkHeaderSize(settings);
  return settings;
}

function serialize(settings: Settings) {
  return {
    enabled: settings.enabled,
    rules: settings.rules.map(({ headers, ...rule }) => ({
      ...rule, headers: headers.map(({ name, encrypted }) => ({ name, encrypted })),
    })),
  };
}

function encrypt(settings: Settings): Settings {
  if (!settings.rules.some(rule => rule.headers.some(header => !header.encrypted))) return settings;
  requireSecureStorage();
  return {
    enabled: settings.enabled,
    rules: settings.rules.map(rule => ({
      ...rule, headers: rule.headers.map(header => {
        if (header.encrypted) return header;
        try {
          const prefix = secretPrefix(rule.id, rule.target, header.name);
          return { ...header, encrypted: safeStorage.encryptString(prefix + header.value).toString('base64') };
        } catch {
          throw new Error('Unable to secure outbound header values');
        }
      }),
    })),
  };
}

export async function loadOutboundHeaders(workspace: string) {
  const file = resolve(workspace, 'outbound-headers.json');
  let settings: Settings;
  try {
    const parsed = await readSettings(file);
    settings = parsed ? unlock(parsed) : { enabled: true, rules: [] };
  } catch {
    throw new OutboundHeaderLoadError(file);
  }
  return {
    current(): OutboundHeaderSettings {
      return {
        enabled: settings.enabled,
        rules: settings.rules.map(({ headers, ...rule }) => ({ ...rule, headerNames: headers.map(header => header.name) })),
      };
    },
    policy() {
      return {
        enabled: settings.enabled,
        rules: settings.rules.map(({ target, name, enabled, headers }) => ({
          target, name, enabled, headers: headers.map(({ name, value }) => ({ name, value })),
        })),
      };
    },
    save(raw: unknown): Promise<boolean> {
      return withJsonFile(file, async write => {
        const next = encrypt(updateSettings(raw, settings));
        const stored = serialize(next);
        const content = JSON.stringify(stored);
        if (content === JSON.stringify(serialize(settings))) return false;
        if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error('Outbound header settings exceed the storage limit');
        await write(stored);
        settings = next;
        return true;
      });
    },
  };
}
