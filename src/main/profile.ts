import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { safeStorage } from 'electron';

import type { ModelChange, ModelInfo, ModelInput } from '../protocol.js';
import type { ExecutionOptions, ProbeInput, ProbeResult } from '../model-probe.js';
import { probeConnection } from './model-probe.js';
import { writeDocument } from './replace-file.js';

import { changeAssistants, readAssistants } from './assistants.js';
import type { Assistant } from '../assistants.js';

type StoredProfile = Omit<ModelInput, 'apiKey' | 'id'> & { id: string; encryptedKey?: string; assistantId?: string };

function unlock(profile: StoredProfile) {
  const apiKey = profile.encryptedKey
    ? safeStorage.decryptString(Buffer.from(profile.encryptedKey, 'base64')) : undefined;
  if (profile.encryptedKey && !apiKey?.trim()) throw new Error('Credential unavailable');
  return parse({ ...profile, apiKey });
}

export function isLoopback(baseURL: string) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname);
}

function executionOptions(options?: ExecutionOptions): ExecutionOptions | undefined {
  if (options === undefined) return;
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Invalid execution settings');
  const { contextWindow, timeoutSeconds, instructions, workspaceAccess } = options;
  if ((contextWindow !== undefined && (!Number.isInteger(contextWindow) || contextWindow < 1024 || contextWindow > 10000000)) ||
      (timeoutSeconds !== undefined && (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 3600)) ||
      (instructions !== undefined && (typeof instructions !== 'string' || instructions.length > 4000 || instructions.includes('\0'))) ||
      (workspaceAccess !== undefined && !['read', 'edit', 'command'].includes(workspaceAccess)))
    throw new Error('Invalid execution settings');
  return { contextWindow, timeoutSeconds, instructions: instructions?.trim() || undefined, workspaceAccess };
}

function parse(value: ModelInput, encrypted = false): ModelInput {
  if ((value?.askEnabled !== undefined && typeof value.askEnabled !== 'boolean') ||
      (value?.browserEnabled !== undefined && typeof value.browserEnabled !== 'boolean') ||
      (value?.drawEnabled !== undefined && typeof value.drawEnabled !== 'boolean') ||
      typeof value?.model !== 'string' || typeof value.baseURL !== 'string' ||
      (value.apiKey !== undefined && typeof value.apiKey !== 'string')) throw new Error('Invalid model');
  const model = value.model.trim();
  const apiKey = value.apiKey?.trim();
  const url = URL.parse(value.baseURL.trim());
  if (!model || !url || /[\p{Cc}]/u.test(model + (apiKey ?? '')) || !['https:', 'http:'].includes(url.protocol) ||
      url.username || url.password || url.search || url.hash ||
      (!encrypted && !apiKey && !isLoopback(url.href))) throw new Error('Invalid model');
  return { model, baseURL: url.href.replace(/\/+$/, ''), apiKey, execution: executionOptions(value.execution), askEnabled: value.askEnabled !== false,
    drawEnabled: value.drawEnabled !== false, browserEnabled: value.browserEnabled === true };
}

export class ModelProfile {
  private assistants: Assistant[] = [];
  private get assistant() {
    const id = this.profiles.find(row => row.id === this.activeId)?.assistantId;
    return this.assistants.find(item => item.id === id && !item.archived);
  }
  private profiles: StoredProfile[] = [];
  private activeId?: string;
  private value?: ModelInput;
  private folder?: string;
  private readonly filename: string;
  readonly fromEnv: boolean;

  constructor(private readonly root: string, env: NodeJS.ProcessEnv) {
    this.filename = resolve(root, 'model.json');
    this.fromEnv = Object.keys(env).length > 0;
    if (this.fromEnv) {
      this.value = parse({ baseURL: env.HARNESS_BASE_URL ?? '', model: env.HARNESS_MODEL ?? '', apiKey: env.HARNESS_API_KEY });
    } else if (existsSync(this.filename)) {
      const saved = JSON.parse(readFileSync(this.filename, 'utf8'));
      const rows: StoredProfile[] = Array.isArray(saved.profiles) ? saved.profiles : [{ ...saved, id: randomUUID() }];
      this.assistants = readAssistants(saved.assistants);
      this.profiles = rows.map(({ id, baseURL, model, encryptedKey, askEnabled, drawEnabled, browserEnabled, execution, assistantId }) => {
        if (assistantId !== undefined && !this.assistants.some(item => item.id === assistantId && !item.archived))
          throw new Error('Invalid assistant selection');
        if (typeof id !== 'string' || !id ||
            (encryptedKey !== undefined && typeof encryptedKey !== 'string')) throw new Error('Invalid profile');
        const connection = parse({ baseURL, model, askEnabled, drawEnabled, browserEnabled, execution }, !!encryptedKey);
        return { id, ...connection, encryptedKey, assistantId };
      });
      if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('Duplicate profile');
      this.activeId = saved.activeId ?? rows[0]?.id;
      const active = this.profiles.find(row => row.id === this.activeId);
      if (active) {
        // A key can become unavailable independently of the other profiles.
        // Leave the current connection offline until the user repairs it or switches.
        try { this.value = unlock(active); } catch { this.value = undefined; }
      } else if (rows.length) throw new Error('Unknown profile');
    }
  }

  info(): ModelInfo {
    return {
      workspace: this.folder,
      assistants: this.assistants, assistantId: this.assistant?.id,
      activeId: this.activeId,
      profiles: this.profiles.map(({ id, baseURL, model, encryptedKey, askEnabled, drawEnabled, browserEnabled, execution }) => ({
        execution,
        browserEnabled: !!browserEnabled,
        id, baseURL, model, hasKey: !!encryptedKey, askEnabled: askEnabled !== false, drawEnabled: drawEnabled !== false,
      })),
      model: this.value?.model ?? '', baseURL: this.value?.baseURL ?? '',
      execution: this.value?.execution,
      hasKey: !!this.value?.apiKey, fromEnv: this.fromEnv,
      askEnabled: this.value?.askEnabled !== false,
      drawEnabled: this.value?.drawEnabled !== false,
      browserEnabled: !!this.value?.browserEnabled,
    };
  }

  async probe(value: unknown): Promise<ProbeResult> {
    const input = value as ProbeInput;
    if (this.fromEnv || !input || !['list', 'test'].includes(input.action)) return { error: 'invalid' };
    try {
      const current = this.profiles.find(row => row.id === input.id);
      if (input.id !== undefined && !current) return { error: 'invalid' };
      const apiKey = current && input.apiKey === undefined && current.baseURL === input.baseURL
        ? unlock(current).apiKey : input.apiKey;
      const connection = parse({ baseURL: input.baseURL, model: input.action === 'list' ? 'list' : input.model, apiKey });
      return await probeConnection(input.action, connection.baseURL, connection.model, connection.apiKey);
    } catch {
      return { error: 'invalid' };
    }
  }

  save(input: ModelChange) {
    if (this.fromEnv) throw new Error('Model is configured by environment');
    if (!input || typeof input !== 'object') throw new Error('Invalid configuration');
    const current = this.profiles.find(row => row.id === input.id);
    if (input.id !== undefined && !current) throw new Error('Unknown profile');
    if ('type' in input) {
      if (input.type === 'assistant') {
        if (!current || current.id !== this.activeId || !this.value) throw new Error('Inactive model');
        const assistants = changeAssistants(this.assistants, input);
        const { action, target } = input;
        const profiles = this.profiles.map(row => {
          if (action === 'select' && row === current) return { ...row, assistantId: target || undefined };
          if (action === 'archive' && row.assistantId === target) return { ...row, assistantId: undefined };
          return row;
        });
        const restart = action === 'select' || current.assistantId === target && !!target;
        return this.commit(profiles, current.id, restart ? this.value : undefined, assistants);
      }
      if (!current || !['activate', 'remove'].includes(input.type)) throw new Error('Invalid action');
      if (input.type === 'activate') return this.commit(this.profiles, current.id);
      const remaining = this.profiles.filter(row => row.id !== current.id);
      return this.commit(remaining, current.id === this.activeId ? remaining[0]?.id : this.activeId);
    }
    if (current && input.apiKey === undefined && current.baseURL === input.baseURL)
      input = { ...input, apiKey: unlock(current).apiKey };
    const next = parse({ ...input, execution: input.execution ?? current?.execution });
    const { apiKey, model, baseURL, askEnabled, drawEnabled, browserEnabled } = next;
    if (apiKey && (!safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))) {
      throw new Error('Credential storage unavailable');
    }
    const encryptedKey = apiKey ? safeStorage.encryptString(apiKey).toString('base64') : undefined;
    const same = current?.baseURL === baseURL && current.model === model;
    const row = { id: current?.id ?? randomUUID(), baseURL, model, encryptedKey, askEnabled, drawEnabled, browserEnabled,
      execution: next.execution, assistantId: same ? current.assistantId : undefined };
    return this.commit(current ? this.profiles.map(p => p.id === current.id ? row : p) : [...this.profiles, row], row.id, next);
  }

  private async commit(profiles: StoredProfile[], activeId?: string, value?: ModelInput, assistants = this.assistants) {
    const active = profiles.find(row => row.id === activeId);
    const next = value ?? (this.activeId === activeId ? this.value : active && unlock(active));
    await writeDocument(this.filename, JSON.stringify({ profiles, activeId, assistants }));
    this.assistants = assistants;
    const reconnect = !!value || this.activeId !== activeId;
    if (this.activeId !== activeId || this.value?.baseURL !== next?.baseURL ||
        this.value?.model !== next?.model || this.value?.apiKey !== next?.apiKey) {
      this.folder = undefined;
    }
    this.activeId = activeId;
    this.profiles = profiles;
    this.value = next;
    return reconnect;
  }

  selectFolder(folder?: string) {
    if (!this.value) throw new Error('Model required');
    this.folder = folder;
  }

  partition() {
    if (!this.value) return;
    const { apiKey, model, baseURL } = this.value;
    const identity: unknown[] = this.folder ? [baseURL, model, this.folder] : [baseURL, model];
    if (this.assistant) identity.push({ assistantId: this.assistant.id });
    return createHmac('sha256', apiKey ?? '').update(JSON.stringify(identity)).digest('hex');
  }

  launch(directory = this.root) {
    const partition = this.partition();
    if (!this.value || !partition) return;
    const { apiKey, model, baseURL } = this.value;
    return {
      directory: resolve(directory, 'profiles', partition),
      env: {
        HARNESS_MODEL: model, HARNESS_BASE_URL: baseURL,
        HARNESS_EXECUTION: JSON.stringify(this.value.execution ?? {}),
        HARNESS_ROLE: this.assistant?.instructions ?? '',
        HARNESS_WORKSPACE: this.folder ?? '',
        HARNESS_ASK: this.value.askEnabled === false ? '0' : '1',
        HARNESS_BROWSER: this.value.browserEnabled ? '1' : '0',
        HARNESS_DRAWIO: this.value.drawEnabled === false ? '0' : '1',
        // The adapter requires a nonempty bearer value even on unauthenticated loopback.
        HARNESS_API_KEY: apiKey || randomUUID(),
      },
    };
  }
}
