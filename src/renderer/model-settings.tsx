import { type FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  type LanguageModelEntry, type LanguageProvider, type LanguageProviderDraft,
  MAX_LANGUAGE_MODELS, MAX_LANGUAGE_PROVIDERS,
} from '../language-models.js';
import type { ExecutionOptions, ProbeResult } from '../model-probe.js';
import type { ModelChange, ModelInfo } from '../protocol.js';
import { i18nService } from './i18n';
import { LanguageModelView, type LanguageModelViewProps } from './language-model-view';
import {
  DeleteLanguageProviderDialog, ModelConnectionDialog, ModelEditorDialog, ProviderHeadersDialog, type ModelConnectionRow,
} from './language-model-dialogs';
import {
  MAX_LANGUAGE_MODEL_TRANSFER_BYTES, importLanguageModelTransfer, serializeLanguageModelTransfer,
} from '../language-model-transfer.js';

const labels = {
  zh: {
    description: '管理供应商、API 连接与不同任务使用的模型。',
    ok: '已收到模型流式回复', found: '已识别模型', invalid: '请检查地址、密钥和模型 ID。',
    network: '连接失败或超时，请检查服务地址和网络。', auth: '鉴权失败，请检查密钥。',
    unsupported: '服务未返回兼容的结果。请核对接口和模型 ID。', limit: '服务请求受限，请稍后再试。',
    ask: '允许助手通过交互问答请求补充信息', current: '正在编辑', setup: '请先配置模型', edit: '编辑模型',
    context: '上下文窗口（Token）', automatic: '使用服务适配器默认值', timeout: '请求超时（秒）',
    instructions: '自定义指令', instructionsNote: '应用于此模型的新请求，随模型配置保存在本机。请勿填写密钥等敏感信息。',
    access: '工作目录工具', read: '仅查看与搜索', files: '允许审批文件修改', command: '允许审批文件修改和命令执行',
    accessNote: '选择目录后，内置工具可以读取文件。写入与命令始终逐次审批。此限制不作用于手动终端或独立插件。',
    reset: '恢复运行默认值', cancel: '取消', save: '保存', saving: '正在保存…',
    failed: '无法保存，请检查地址、模型 ID 和密钥。', draw: '启用 Draw.io 离线绘图',
    browser: '允许助手请求操作可见网页，每次都需确认', busy: '回复结束后才能更改连接。',
    duplicate: '该提供商已包含这个模型 ID。', required: '请输入模型 ID。',
    importInvalid: '无法导入语言模型配置，请检查文件格式和大小。',
    imported: '已导入模型配置，保存后生效。', exportInvalid: '请先填写提供商名称和有效的 API 地址。',
    unavailable: '无法读取当前模型配置的密钥。请重新输入密钥，或选择其他模型。',
    providerLimit: '模型提供商数量已达上限。', modelLimit: '该提供商的模型数量已达上限。',
  },
  en: {
    description: 'Manage providers, API connections and models for different tasks.',
    ok: 'Received a streamed model response', found: 'Models detected', invalid: 'Check the URL, key and model ID.',
    network: 'Connection failed or timed out. Check the endpoint and network.', auth: 'Authentication failed. Check the key.',
    unsupported: 'Incompatible result. Check the endpoint and model ID.', limit: 'Request limited. Try later.',
    ask: 'Allow the assistant to ask interactive questions', current: 'Editing', setup: 'Set up a model first', edit: 'Edit model',
    context: 'Context window (tokens)', automatic: 'Adapter default', timeout: 'Request timeout (seconds)',
    instructions: 'Custom instructions', instructionsNote: 'Applied to new requests and saved locally with the profile. Do not include secrets.',
    access: 'Workspace tools', read: 'Read and search only', files: 'Allow reviewed file edits', command: 'Allow reviewed edits and commands',
    accessNote: 'Built-in tools can read the selected directory. Edits and commands always require approval. This does not restrict your terminal or independent plugins.',
    reset: 'Restore runtime defaults', cancel: 'Cancel', save: 'Save', saving: 'Saving…',
    failed: 'Cannot save. Check the URL, model ID and credentials.', draw: 'Enable Draw.io offline diagrams',
    browser: 'Allow requests to control the visible page with approval for each action', busy: 'Wait for the current reply before changing the connection.',
    duplicate: 'This provider already has that model ID.', required: 'Enter the model ID.',
    importInvalid: 'Cannot import the language model configuration. Check the file format and size.',
    imported: 'Model configuration imported. Save to apply it.', exportInvalid: 'Enter the provider name and a valid API URL first.',
    unavailable: 'The saved key for the current model is unavailable. Enter it again or choose another model.',
    providerLimit: 'The provider limit has been reached.', modelLimit: 'This provider has reached the model limit.',
  },
};

type ProviderDraft = LanguageProvider & Pick<LanguageProviderDraft, 'apiKey' | 'headers'> & { savedURL?: string };
type ModelSettingsDraft = {
  context: string;
  timeout: string;
  instructions: string;
  access?: ExecutionOptions['workspaceAccess'];
  askEnabled: boolean;
  drawEnabled: boolean;
  browserEnabled: boolean;
};
type Overlay = { kind: 'headers' | 'results' } | { kind: 'editor'; model?: LanguageModelEntry } | { kind: 'delete'; id: string };

function newProvider(providers: ProviderDraft[]): ProviderDraft {
  let index = 1;
  while (providers.some(item => item.name === 'custom-' + index)) index++;
  return { id: crypto.randomUUID(), name: 'custom-' + index, baseURL: '', enabled: true, hasKey: false, models: [], headerNames: [] };
}

function providerDrafts(model: ModelInfo): ProviderDraft[] {
  return model.providers.length
    ? model.providers.map(item => ({ ...item, savedURL: item.baseURL }))
    : model.fromEnv ? [] : [newProvider([])];
}

function canonicalURL(raw: string) {
  const url = URL.parse(raw.trim());
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return '';
  return url.href.replace(/\/+$/, '');
}

function hasConfiguration(provider: ProviderDraft) {
  return !!(provider.savedURL || provider.baseURL.trim() || provider.models.length || provider.apiKey || provider.headers);
}

function loopback(canonical: string) {
  return canonical && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(canonical).hostname);
}

function storedCredentials(provider: ProviderDraft) {
  return !!provider.savedURL && provider.savedURL === canonicalURL(provider.baseURL);
}

function canProbe(provider: ProviderDraft, url = canonicalURL(provider.baseURL)) {
  return !!url && (loopback(url) ||
    !!(provider.apiKey === undefined ? storedCredentials(provider) && provider.hasKey : provider.apiKey.trim()));
}

function connectable(provider: ProviderDraft) {
  return provider.enabled && canProbe(provider);
}

function showProvider(provider: ProviderDraft): LanguageProvider {
  const stored = storedCredentials(provider);
  const names = new Set(stored ? provider.headerNames : []);
  for (const [name, value] of Object.entries(provider.headers ?? {})) {
    if (value === null) names.delete(name);
    else names.add(name);
  }
  return {
    id: provider.id, name: provider.name, enabled: provider.enabled, baseURL: provider.baseURL, models: provider.models,
    hasKey: stored && provider.hasKey && provider.apiKey !== '', headerNames: [...names],
  };
}

function firstEnabled(providers: ProviderDraft[]) {
  for (const provider of providers) {
    if (!connectable(provider)) continue;
    const model = provider.models.find(item => item.enabled);
    if (model) return model.id;
  }
}

function initialOptions(model: ModelInfo, id: string): ModelSettingsDraft {
  const profile = model.profiles.find(item => item.id === id);
  const options = model.fromEnv ? model : profile;
  return {
    context: options?.execution?.contextWindow?.toString() ?? '',
    timeout: options?.execution?.timeoutSeconds?.toString() ?? '',
    instructions: options?.execution?.instructions ?? '',
    access: options?.execution?.workspaceAccess,
    askEnabled: options?.askEnabled ?? true,
    drawEnabled: options?.drawEnabled ?? true,
    browserEnabled: options?.browserEnabled ?? true,
  };
}

export function ModelSettings({ page, model, onSave, onSaving, busy, dirty, edit, onModel, onCancel, footer }: {
  page: string; model: ModelInfo; onSave(value: ModelChange): Promise<void>; onSaving(value: boolean): void;
  busy: boolean; dirty: boolean; edit(value: boolean): void; onModel(page: 'model' | 'runtime' | 'security'): void;
  onCancel(): void; footer: HTMLElement | null;
}) {
  const language = i18nService.getLanguage();
  const t = labels[language];
  const form = useRef<HTMLFormElement>(null);
  const testRun = useRef<AbortController>();
  const [providers, setProviders] = useState(() => providerDrafts(model));
  const [providerId, setProviderId] = useState<string | undefined>(() => providers.find(item => item.models.some(row => row.id === model.activeId))?.id
    ?? providers[0]?.id);
  const [preferredId, setPreferredId] = useState(model.activeId);
  const [editingId, setEditingId] = useState(model.activeId);
  const [settings, setSettings] = useState<Record<string, ModelSettingsDraft>>({});
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const [keyVisible, setKeyVisible] = useState(false);
  const [notice, setNotice] = useState<LanguageModelViewProps['result']>();
  const [overlay, setOverlay] = useState<Overlay>();
  const [editorError, setEditorError] = useState<string>();
  const [results, setResults] = useState<Record<string, ModelConnectionRow>>({});
  const [testedId, setTestedId] = useState<string>();
  useEffect(() => () => testRun.current?.abort(), []);

  const provider = providers.find(item => item.id === providerId);
  const providerURL = provider ? canonicalURL(provider.baseURL) : '';
  const credentialsReady = !!provider && canProbe(provider, providerURL);
  const preferred = providers.find(item => connectable(item) && item.models.some(row => row.id === preferredId && row.enabled));
  const activeId = preferred ? preferredId : firstEnabled(providers);
  const activeProvider = providers.find(item => item.models.some(row => row.id === activeId));
  const editingModel = providers.flatMap(item => item.models).find(item => item.id === editingId)
    ?? provider?.models.find(item => item.enabled) ?? provider?.models[0];
  const optionsId = editingModel?.id ?? (model.fromEnv ? 'environment' : '');
  const options = settings[optionsId] ?? initialOptions(model, optionsId);
  const visible = ['model', 'runtime', 'security'].includes(page);
  const locked = busy || model.fromEnv || saving || detecting || testing || transferBusy;

  const canRepair = preferredId === model.activeId && !!model.activeId && !model.model;
  const resultRows = provider?.models.flatMap(item => {
    const row = results[item.id];
    return row ? [{ ...row, id: item.id }] : [];
  }) ?? [];

  function selectProvider(id: string) {
    const next = providers.find(item => item.id === id);
    setProviderId(id);
    setEditingId(next?.models.find(item => item.id === activeId)?.id ?? next?.models.find(item => item.enabled)?.id ?? next?.models[0]?.id);
    setKeyVisible(false);
    setNotice(undefined);
  }

  function updateProvider(id: string, update: (row: ProviderDraft) => ProviderDraft) {
    setProviders(rows => rows.map(row => row.id === id ? update(row) : row));
    edit(true);
    setNotice(undefined);
  }

  function updateModels(update: (rows: LanguageModelEntry[]) => LanguageModelEntry[]) {
    if (provider) updateProvider(provider.id, row => ({ ...row, models: update(row.models) }));
  }

  function updateOptions(update: Partial<ModelSettingsDraft>) {
    if (!optionsId) return;
    setSettings(items => ({ ...items, [optionsId]: { ...options, ...update } }));
    edit(true);
  }

  async function apply(event: FormEvent) {
    event.preventDefault();
    if (locked) return;
    const configured = providers.filter(hasConfiguration);
    const invalidProvider = configured.find(row => !row.name.trim() || !canonicalURL(row.baseURL));
    if (invalidProvider) {
      selectProvider(invalidProvider.id);
      onModel('model');
      setNotice({ kind: 'error', message: t.exportInvalid });
      requestAnimationFrame(() => document.getElementById('model-url')?.focus());
      return;
    }
    const configuredIds = new Set(configured.flatMap(row => row.models.map(item => item.id)));
    const changedOptions = Object.entries(settings).filter(([id]) => configuredIds.has(id));
    const invalidOptions = changedOptions.find(([, value]) =>
      (value.context && (!Number.isInteger(Number(value.context)) || Number(value.context) < 1024 || Number(value.context) > 10_000_000)) ||
      (value.timeout && (!Number.isInteger(Number(value.timeout)) || Number(value.timeout) < 5 || Number(value.timeout) > 3600)));
    if (invalidOptions) {
      const [id] = invalidOptions;
      const row = providers.find(item => item.models.some(entry => entry.id === id));
      if (row) selectProvider(row.id);
      setEditingId(id);
      onModel('runtime');
      requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>(':invalid')?.reportValidity());
      return;
    }
    if (!dirty) {
      onCancel();
      return;
    }
    setSaving(true);
    onSaving(true);
    setNotice(undefined);
    try {
      await onSave({
        type: 'languageCatalog', activeId,
        providers: configured.map(row => ({
          id: row.id, name: row.name.trim(), baseURL: canonicalURL(row.baseURL), enabled: row.enabled,
          apiKey: row.apiKey?.trim(), headers: row.headers, models: row.models,
        })),
        settings: changedOptions.map(([id, value]) => ({
          id, askEnabled: value.askEnabled, drawEnabled: value.drawEnabled, browserEnabled: value.browserEnabled,
          execution: {
            contextWindow: Number(value.context) || undefined, timeoutSeconds: Number(value.timeout) || undefined,
            instructions: value.instructions, workspaceAccess: value.access,
          },
        })),
      });
    } catch {
      setNotice({ kind: 'error', message: t.failed });
    } finally {
      setSaving(false);
      onSaving(false);
    }
  }

  async function probe(action: 'list' | 'test', row: ProviderDraft, modelId: string): Promise<ProbeResult> {
    try {
      return await window.harness.modelProbe({
        action, providerId: row.savedURL ? row.id : undefined, baseURL: canonicalURL(row.baseURL), model: modelId,
        apiKey: row.apiKey?.trim(), headers: row.headers,
      });
    } catch {
      return { error: 'network' };
    }
  }

  async function detect() {
    if (!provider || locked) return;
    setDetecting(true);
    setNotice(undefined);
    try {
      const response = await probe('list', provider, '');
      if ('error' in response) {
        setNotice({ kind: 'error', message: t[response.error] });
        return;
      }
      const ids = new Set(provider.models.map(row => row.model));
      const additions = response.models.filter(id => !ids.has(id));
      const discovered = additions.slice(0, MAX_LANGUAGE_MODELS - ids.size).map(model => ({
        id: crypto.randomUUID(), model, name: model, enabled: true,
      }));
      if (discovered.length) {
        updateModels(rows => [...rows, ...discovered]);
        if (!editingId) setEditingId(discovered[0].id);
      }
      setNotice(discovered.length < additions.length
        ? { kind: 'info', message: t.modelLimit }
        : { kind: 'success', message: t.found + ' · ' + response.models.length });
    } finally {
      setDetecting(false);
    }
  }

  async function test(id?: string) {
    if (!provider || locked) return;
    const entries = provider.models.filter(row => id ? row.id === id : row.enabled);
    if (!entries.length) return;
    const controller = new AbortController();
    testRun.current = controller;
    setTestedId(id);
    setTesting(true);
    setNotice(undefined);
    setResults(Object.fromEntries(entries.map(row => [row.id, { model: row.model, name: row.name, status: 'pending' }])));
    setOverlay({ kind: 'results' });
    try {
      // Groups of three keep a provider's rate limit from being consumed by the whole list at once.
      for (let index = 0; index < entries.length && !controller.signal.aborted; index += 3) {
        const batch = entries.slice(index, index + 3);
        setResults(previous => ({ ...previous, ...Object.fromEntries(batch.map(row => [row.id, { ...previous[row.id], status: 'testing' }])) }));
        await Promise.all(batch.map(async row => {
          const response = await probe('test', provider, row.model);
          if (controller.signal.aborted) return;
          setResults(previous => ({
            ...previous, [row.id]: { model: row.model, name: row.name,
              status: 'error' in response ? 'error' : 'success', detail: 'error' in response ? t[response.error] : t.ok },
          }));
        }));
      }
    } finally {
      if (testRun.current === controller) setTesting(false);
    }
  }

  async function importModels(file: File) {
    if (locked) return;
    setTransferBusy(true);
    setNotice(undefined);
    try {
      const existing = providers.filter(hasConfiguration);
      if (file.size > MAX_LANGUAGE_MODEL_TRANSFER_BYTES) throw new Error('Model catalog too large');
      const imported = importLanguageModelTransfer(await file.text(), existing).map(row => ({ ...row, hasKey: false, headerNames: [] }));
      if (!imported.length) throw new Error('Empty model catalog');
      setProviders([...existing, ...imported]);
      setProviderId(imported[0].id);
      setEditingId(imported[0].models[0]?.id);
      setKeyVisible(false);
      edit(true);
      setNotice({ kind: 'info', message: t.imported });
    } catch {
      setNotice({ kind: 'error', message: t.importInvalid });
    } finally {
      setTransferBusy(false);
    }
  }

  function exportModels() {
    try {
      const configured = providers.filter(row => !!row.baseURL.trim());
      if (!configured.length) throw new Error('Empty model catalog');
      const output = serializeLanguageModelTransfer(configured);
      const url = URL.createObjectURL(new Blob([output], { type: 'application/json' }));
      const link = document.createElement('a');
      link.download = 'language-models.json';
      link.href = url;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setNotice({ kind: 'error', message: t.exportInvalid });
    }
  }

  return <>
    <form id="model-profile-form" ref={form} className={page === 'model' ? 'language-model-form' : 'profile-form'}
      hidden={!visible} noValidate onSubmit={event => void apply(event)}>
      {page === 'model' && <>
        <p className="language-model-description">{t.description}</p>
        <LanguageModelView language={language} providers={providers}
          selectedProvider={provider && showProvider(provider)}
          draft={{ name: provider?.name ?? '', baseURL: provider?.baseURL ?? '', apiKey: provider?.apiKey ?? '' }}
          activeModel={activeProvider && activeId ? { providerId: activeProvider.id, modelId: activeId } : undefined}
          environment={model.fromEnv ? { model: model.model, baseURL: model.baseURL } : undefined}
          result={notice ?? (canRepair ? { kind: 'error', message: t.unavailable } : undefined)}
          rowStatuses={Object.fromEntries(resultRows.flatMap(row => row.status === 'success' || row.status === 'error' ? [[row.id, row.status]] : []))}
          locked={locked} detecting={detecting} testing={testing} transferBusy={transferBusy} keyVisible={keyVisible}
          canDetect={credentialsReady}
          keyRequired={providerURL ? !loopback(providerURL) : undefined}
          canTest={credentialsReady && !!provider?.models.some(row => row.enabled)}
          onSelectProvider={selectProvider}
          onDraftChange={(field, value) => {
            if (!provider) return;
            if (field === 'baseURL' || field === 'apiKey') setResults({});
            updateProvider(provider.id, row => ({
              ...row, [field]: field === 'apiKey' && !value && row.apiKey !== '' ? undefined : value,
              ...(field === 'baseURL' && canonicalURL(value) !== canonicalURL(row.baseURL)
                ? { apiKey: undefined, headers: undefined } : {}),
            }));
          }}
          onToggleProvider={(id, enabled) => updateProvider(id, row => ({ ...row, enabled }))}
          onAddProvider={() => {
            if (providers.length >= MAX_LANGUAGE_PROVIDERS) {
              setNotice({ kind: 'error', message: t.providerLimit });
              return;
            }
            const next = newProvider(providers);
            setProviders(rows => [...rows, next]);
            selectProvider(next.id);
            edit(true);
          }}
          onDeleteProvider={id => setOverlay({ kind: 'delete', id })}
          onImport={file => void importModels(file)} onExport={exportModels}
          onHeaders={() => setOverlay({ kind: 'headers' })}
          onRevealKey={() => setKeyVisible(value => !value)}
          onClearKey={provider && (() => {
            updateProvider(provider.id, row => ({ ...row, apiKey: '' }));
            setResults({});
          })}
          onDetect={() => void detect()}
          onAddModel={() => {
            if (provider && provider.models.length >= MAX_LANGUAGE_MODELS) {
              setNotice({ kind: 'error', message: t.modelLimit });
              return;
            }
            setEditorError(undefined);
            setOverlay({ kind: 'editor' });
          }}
          onEditModel={row => { setEditorError(undefined); setOverlay({ kind: 'editor', model: row }); }}
          onDeleteModel={id => updateModels(rows => rows.filter(row => row.id !== id))}
          onToggleModel={(id, enabled) => updateModels(rows => rows.map(row => row.id === id ? { ...row, enabled } : row))}
          onBulkModels={enabled => updateModels(rows => rows.map(row => ({ ...row, enabled })))}
          onTest={id => void test(id)}
          onSelectModel={id => {
            if (!provider) return;
            if (!connectable(provider)) {
              setNotice({ kind: 'error', message: canonicalURL(provider.baseURL) ? t.auth : t.invalid });
              return;
            }
            setEditingId(id);
            setPreferredId(id);
            edit(true);
          }} />
      </>}
      {(page === 'runtime' || page === 'security') && <div className="settings-row editing-profile">
        <strong>{optionsId ? t.current + ' · ' + (editingModel?.name ?? model.model) : t.setup}</strong>
        <button type="button" onClick={() => onModel('model')}>{t.edit}</button>
      </div>}
      {page === 'runtime' && <fieldset className="settings-card" disabled={locked || !optionsId}>
        <label>{t.context}<input id="context-window" type="number" min="1024" max="10000000"
          value={options.context} onChange={event => updateOptions({ context: event.target.value })} placeholder={t.automatic} /></label>
        <label>{t.timeout}<input id="request-timeout" type="number" min="5" max="3600"
          value={options.timeout} onChange={event => updateOptions({ timeout: event.target.value })} placeholder={t.automatic} /></label>
        <label>{t.instructions}<textarea id="instructions" rows={5} maxLength={4000}
          value={options.instructions} onChange={event => updateOptions({ instructions: event.target.value })} /></label>
        <p>{t.instructionsNote}</p>
        <button type="button" onClick={() => updateOptions({ context: '', timeout: '', instructions: '' })}>{t.reset}</button>
      </fieldset>}
      {page === 'security' && <fieldset className="settings-card" disabled={locked || !optionsId}>
        <label>{t.access}<select id="workspace-access" value={options.access ?? 'command'}
          onChange={event => updateOptions({ access: event.target.value as ExecutionOptions['workspaceAccess'] })}>
          <option value="read">{t.read}</option><option value="edit">{t.files}</option><option value="command">{t.command}</option>
        </select></label>
        <p>{t.accessNote}</p>
        <label className="setting-row"><input id="ask-enabled" type="checkbox" checked={options.askEnabled}
          onChange={event => updateOptions({ askEnabled: event.target.checked })} />{t.ask}</label>
        <label className="setting-row"><input id="draw-enabled" type="checkbox" checked={options.drawEnabled}
          onChange={event => updateOptions({ drawEnabled: event.target.checked })} />{t.draw}</label>
        <label className="setting-row"><input id="browser-enabled" type="checkbox" checked={options.browserEnabled}
          onChange={event => updateOptions({ browserEnabled: event.target.checked })} />{t.browser}</label>
      </fieldset>}
      {visible && busy && <p role="status">{t.busy}</p>}
      {visible && page !== 'model' && notice?.kind === 'error' && <p role="alert">{notice.message}</p>}
    </form>
    {visible && footer && createPortal(<footer className="language-model-footer">
      <button type="button" id="cancel-model-settings" disabled={saving} onClick={onCancel}>{t.cancel}</button>
      {!model.fromEnv && <button id="save-model" type="submit" form="model-profile-form" aria-busy={saving} disabled={locked}>
        {saving ? t.saving : t.save}
      </button>}
    </footer>, footer)}
    {page === 'model' && overlay?.kind === 'editor' && provider &&
      <ModelEditorDialog language={language} model={overlay.model} error={editorError} onClose={() => setOverlay(undefined)}
        onSave={value => {
          const id = overlay.model?.id;
          const model = value.model.trim();
          if (!model) { setEditorError(t.required); return; }
          if (provider.models.some(row => row.id !== id && row.model === model)) { setEditorError(t.duplicate); return; }
          const entry = { model, name: value.name.trim() || model };
          if (id) updateModels(rows => rows.map(row => row.id === id ? { ...row, ...entry } : row));
          else {
            const added = { ...entry, id: crypto.randomUUID(), enabled: true };
            updateModels(rows => [...rows, added]);
            setEditingId(added.id);
          }
          setOverlay(undefined);
        }} />}
    {page === 'model' && overlay?.kind === 'headers' && provider &&
      <ProviderHeadersDialog language={language} providerName={provider.name}
        headerNames={storedCredentials(provider) ? provider.headerNames : []} pending={provider.headers}
        onClose={() => setOverlay(undefined)} onSave={headers => {
          updateProvider(provider.id, row => ({ ...row, headers }));
          setResults({});
          setOverlay(undefined);
        }} />}
    {page === 'model' && overlay?.kind === 'results' && provider &&
      <ModelConnectionDialog language={language} rows={resultRows} providerName={provider.name} baseURL={provider.baseURL}
        onClose={() => {
          testRun.current?.abort();
          setOverlay(undefined);
        }} onRetest={() => void test(testedId)} />}
    {page === 'model' && overlay?.kind === 'delete' &&
      <DeleteLanguageProviderDialog language={language} onClose={() => setOverlay(undefined)} onConfirm={() => {
        const remaining = providers.filter(row => row.id !== overlay.id);
        setProviders(remaining);
        if (providerId === overlay.id && remaining.length) selectProvider(remaining[0].id);
        else if (providerId === overlay.id) setProviderId(undefined);
        edit(true);
        setOverlay(undefined);
      }} />}
  </>;
}
