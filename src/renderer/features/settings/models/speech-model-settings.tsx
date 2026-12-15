import {
  CubeIcon, EyeIcon, EyeSlashIcon, PencilIcon, PlusCircleIcon, PlusIcon, TrashIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { type SpeechKind, type SpeechModel, type SpeechProvider } from '@shared/speech/speech.js';
import { normalizeSpeechBaseURL, speechEndpointPath } from '@shared/speech/speech-url.js';
import { useLanguage } from '@/services/i18n';
import { LanguageModelDialog } from './language-model-dialogs';
import { updateSpeechCatalog, useSpeechCatalog, useSpeechCatalogLoadStatus } from '@/features/speech/speech-store';
import './language-model-view.css';
import './speech-model-settings.css';

const labels = {
  zh: {
    providers: '模型提供商', custom: '自定义', addProvider: '添加自定义', name: '供应商名称',
    providerName: '自定义提供商', credentials: '访问凭证', baseURL: 'API Base URL', apiKey: 'API Key',
    baseURLPlaceholder: '输入 API 基础 URL',
    inputProtocol: '兼容 OpenAI Transcriptions API', outputProtocol: '兼容 OpenAI Speech API',
    optionalKey: '选填', storedKey: '已加密保存，留空保持不变', clearKey: '清除已保存的密钥',
    clearedKey: '保存后清除已保存的密钥', changedURL: '更换地址后需要重新填写密钥',
    showKey: '显示 API Key', hideKey: '隐藏 API Key',
    models: '可用模型列表', emptyProviders: '暂无提供商', addProviderHint: '添加自定义提供商以配置在线语音模型。',
    emptyModels: '暂无可用模型', addModelHint: '填写语音服务提供的模型 ID。', add: '手动添加',
    addModel: '手动添加模型', editModel: '编辑模型', deleteModel: '删除模型', modelName: '显示名称', modelID: '模型 ID',
    voiceList: '音色', addVoice: '添加音色', voiceID: '音色 ID', voiceName: '音色名称', deleteVoice: '删除音色',
    noVoices: '请添加至少一个音色，以便在语音设置中选择。', voices: (count: number) => `${count} 个音色`,
    loading: '正在加载语音模型…', loadFailed: '无法读取语音模型。', retry: '重试',
    close: '关闭', cancel: '取消', save: '保存', saving: '保存中…',
    delete: '删除', deleteProvider: '删除提供商', deletePrompt: (name: string) => `要删除「${name}」及其模型吗？`,
    requiredName: '请填写供应商名称。', invalidURL: '请输入有效的 HTTP(S) API 基址。',
    invalidKey: 'API Key 只能包含可打印的 ASCII 字符。',
    requiredModel: '请填写模型 ID。', duplicateModel: '此提供商已有相同的模型 ID。',
    requiredVoice: '请为每个音色填写音色 ID。', duplicateVoice: '音色 ID 不能重复。',
    saveError: '无法保存语音模型设置。', deleteError: '无法删除提供商。',
  },
  en: {
    providers: 'Model Providers', custom: 'Custom', addProvider: 'Add Custom', name: 'Provider Name',
    providerName: 'Custom Provider', credentials: 'Credentials', baseURL: 'API Base URL', apiKey: 'API Key',
    baseURLPlaceholder: 'Enter API Base URL',
    inputProtocol: 'OpenAI Transcriptions-compatible API', outputProtocol: 'OpenAI Speech-compatible API',
    optionalKey: 'Optional', storedKey: 'Encrypted on this device. Leave blank to keep.', clearKey: 'Remove saved key',
    clearedKey: 'The saved key will be removed when you save', changedURL: 'Enter a key for the new address',
    showKey: 'Show API Key', hideKey: 'Hide API Key',
    models: 'Available Models', emptyProviders: 'No providers', addProviderHint: 'Add a custom provider for online speech models.',
    emptyModels: 'No models available', addModelHint: 'Enter the model ID supplied by your speech provider.', add: 'Add',
    addModel: 'Add Model', editModel: 'Edit Model', deleteModel: 'Delete Model', modelName: 'Display Name', modelID: 'Model ID',
    voiceList: 'Voices', addVoice: 'Add Voice', voiceID: 'Voice ID', voiceName: 'Voice Name', deleteVoice: 'Delete Voice',
    noVoices: 'Add a voice to select this model in Speech settings.', voices: (count: number) => `${count} ${count === 1 ? 'voice' : 'voices'}`,
    loading: 'Loading speech models…', loadFailed: 'Unable to read speech models.', retry: 'Retry',
    close: 'Close', cancel: 'Cancel', save: 'Save', saving: 'Saving…',
    delete: 'Delete', deleteProvider: 'Delete Provider', deletePrompt: (name: string) => `Delete “${name}” and its models?`,
    requiredName: 'Enter a provider name.', invalidURL: 'Enter a valid HTTP(S) API base URL.',
    invalidKey: 'The API key must contain only printable ASCII characters.',
    requiredModel: 'Enter a model ID.', duplicateModel: 'This provider already has that model ID.',
    requiredVoice: 'Enter a voice ID for each voice.', duplicateVoice: 'Voice IDs must be unique.',
    saveError: 'Could not save speech model settings.', deleteError: 'Could not delete the provider.',
  },
} as const;

type Labels = (typeof labels)[keyof typeof labels];
type SettingsLock = (saving: boolean) => void;
type ProviderDraft = SpeechProvider & { apiKey?: string };
type EditModel = { model?: SpeechModel };
const fieldLimit = 256;
const credentialLimit = 4096;

interface SpeechModelSettingsProps {
  kind: SpeechKind;
  targetProviderId?: string;
  lock: SettingsLock;
  editing?: (dirty: boolean) => void;
  footer?: HTMLElement | null;
}

export function SpeechModelSettings(props: SpeechModelSettingsProps) {
  return <SpeechProviderEditor key={`${props.kind}/${props.targetProviderId ?? ''}`} {...props} />;
}

function SpeechProviderEditor({ kind, targetProviderId, lock, editing, footer }: SpeechModelSettingsProps) {
  const t = labels[useLanguage()];
  const catalog = useSpeechCatalog();
  const loadStatus = useSpeechCatalogLoadStatus();
  const providers = catalog?.providers[kind] ?? [];
  const [selectedId, select] = useState<string>();
  const [draft, setDraft] = useState<ProviderDraft>();
  const [entry, setEntry] = useState<EditModel>();
  const [removing, setRemoving] = useState<SpeechProvider>();
  const [keyVisible, showKey] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      editing?.(false);
    };
  }, [editing]);

  const stored = providers.find(provider => provider.id === (draft?.id ?? selectedId ?? targetProviderId ?? catalog?.routing[kind].providerId))
    ?? (draft ? undefined : providers[0]);
  const current: ProviderDraft | undefined = draft ?? stored;
  const rows = draft && !stored ? [...providers, draft] : providers;
  const address = current ? normalizeSpeechBaseURL(kind, current.baseURL) : undefined;
  const endpoint = address ? address + speechEndpointPath[kind] : undefined;
  const endpointChanged = Boolean(stored && address !== stored.baseURL);
  const canClearKey = Boolean(stored?.hasKey && !endpointChanged && current?.apiKey !== '');
  const keyPlaceholder = canClearKey ? t.storedKey
    : stored?.hasKey ? endpointChanged ? t.changedURL : t.clearedKey
      : t.optionalKey;

  function changeDraft(next: ProviderDraft | undefined) {
    setDraft(next);
    editing?.(Boolean(next));
    setError('');
  }

  function updateDraft(update: Partial<ProviderDraft>) {
    if (current) changeDraft({ ...current, ...update });
  }

  async function run(action: Parameters<typeof updateSpeechCatalog>[0], message: string, onSuccess: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError('');
    lock(true);
    try {
      await updateSpeechCatalog(action);
      if (mounted.current) onSuccess();
    } catch {
      if (mounted.current) setError(message);
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
      lock(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    const { id, models } = draft;
    const name = draft.name.trim();
    if (!name) return setError(t.requiredName);
    if (!address) return setError(t.invalidURL);
    const entered = draft.apiKey?.trim();
    if (entered && !/^[ -~]+$/.test(entered)) return setError(t.invalidKey);
    const apiKey = entered || (draft.apiKey === '' || endpointChanged ? '' : undefined);
    void run({ type: 'save-provider', kind, provider: { id, name, baseURL: address, models, apiKey } }, t.saveError, () => {
      select(id);
      showKey(false);
      changeDraft(undefined);
    });
  }

  function cancel() {
    showKey(false);
    changeDraft(undefined);
  }

  function closeRemoval() {
    if (inFlight.current) return;
    setRemoving(undefined);
    setError('');
  }

  if (!catalog) {
    return loadStatus === 'failed' ? <div className="language-model-view">
      <p className="language-catalog-result" data-kind="error" role="alert">{t.loadFailed}</p>
      <button type="button" id="retry-speech-models" className="language-model-action"
        onClick={() => void updateSpeechCatalog().catch(() => {})}>{t.retry}</button>
    </div> : <p role="status">{t.loading}</p>;
  }

  const actions = current && <footer className="language-model-footer">
    <button type="button" id="cancel-speech-provider" disabled={saving || !draft} onClick={cancel}>{t.cancel}</button>
    <button type="submit" id="save-speech-provider" form="speech-provider-form" aria-busy={saving} disabled={saving || !draft}>
      {saving ? t.saving : t.save}
    </button>
  </footer>;

  return <>
    <form className="language-model-view speech-model-settings" id="speech-provider-form" noValidate onSubmit={save}>
      <div className="language-model-editor">
        <div className="language-provider-list">
          <h3>{t.providers}</h3>
          {rows.map(provider => {
            const selected = current?.id === provider.id;
            const name = selected ? current.name : provider.name;
            return <div className="language-provider-row" key={provider.id} data-selected={selected}>
              <button type="button" className="language-provider-select" data-speech-provider-id={provider.id}
                aria-pressed={selected} disabled={saving || Boolean(draft && !selected)} onClick={() => {
                  if (selected) return;
                  select(provider.id);
                  showKey(false);
                  setError('');
                }}>
                <span className="language-provider-glyph"><PencilIcon aria-hidden="true" /></span>
                <span className="language-provider-title"><span title={name}>{name || t.providerName}</span><span>{t.custom}</span></span>
              </button>
              <div className="language-provider-tools">
                <button type="button" className="language-provider-delete" id={selected ? 'remove-speech-provider' : undefined}
                  aria-label={`${t.deleteProvider} · ${name}`} title={t.deleteProvider} disabled={saving || Boolean(draft)}
                  onClick={() => { setError(''); setRemoving(provider); }}>
                  <XMarkIcon aria-hidden="true" />
                </button>
              </div>
            </div>;
          })}
          <button type="button" className="language-provider-add" id="add-speech-provider" disabled={saving || Boolean(draft)}
            onClick={() => {
              showKey(false);
              changeDraft({ id: crypto.randomUUID(), name: t.providerName, baseURL: '', models: [], hasKey: false });
            }}>
            <PlusIcon aria-hidden="true" />{t.addProvider}
          </button>
        </div>
        <div className="language-provider-details">
          {current && <>
            <div className="language-provider-name">
              <label htmlFor="speech-provider-name">{t.name}</label>
              <input className="language-provider-input" type="text" id="speech-provider-name" value={current.name}
                maxLength={fieldLimit} autoComplete="off" disabled={saving} required
                onChange={event => updateDraft({ name: event.currentTarget.value })} />
            </div>
            <div className="language-provider-card">
              <div className="language-credentials-title">
                <h3>{t.credentials}</h3>
                <span>{kind === 'input' ? t.inputProtocol : t.outputProtocol}</span>
              </div>
              <div className="language-credentials-grid">
                <div>
                  <label htmlFor="speech-provider-url">{t.baseURL}<span aria-hidden="true"> *</span></label>
                  <input className="language-provider-input" type="url" id="speech-provider-url" value={current.baseURL}
                    maxLength={credentialLimit} placeholder={t.baseURLPlaceholder} autoComplete="off" spellCheck={false}
                    disabled={saving} required
                    onChange={event => {
                      const baseURL = event.currentTarget.value;
                      const nextAddress = normalizeSpeechBaseURL(kind, baseURL);
                      if (!nextAddress || nextAddress !== address) {
                        showKey(false);
                        updateDraft({ baseURL, apiKey: undefined });
                      } else {
                        updateDraft({ baseURL });
                      }
                    }} />
                  <div className="language-endpoint" aria-hidden={!endpoint} title={endpoint}>{endpoint}</div>
                </div>
                <div>
                  <label htmlFor="speech-provider-key">{t.apiKey}</label>
                  <div className="language-key-field" data-clear={canClearKey}>
                    <input className="language-provider-input" id="speech-provider-key" type={keyVisible ? 'text' : 'password'}
                      value={current.apiKey ?? ''} maxLength={credentialLimit} autoComplete="new-password" disabled={saving}
                      placeholder={keyPlaceholder} onChange={event => updateDraft({ apiKey: event.currentTarget.value || undefined })} />
                    <button type="button" aria-label={keyVisible ? t.hideKey : t.showKey} title={keyVisible ? t.hideKey : t.showKey}
                      aria-pressed={keyVisible} aria-controls="speech-provider-key" disabled={saving}
                      onClick={() => showKey(value => !value)}>
                      {keyVisible ? <EyeSlashIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                    </button>
                    {canClearKey && <button type="button" id="clear-speech-provider-key" className="language-key-clear"
                      aria-label={t.clearKey} title={t.clearKey} disabled={saving} onClick={() => updateDraft({ apiKey: '' })}>
                      <XMarkIcon aria-hidden="true" />
                    </button>}
                  </div>
                </div>
              </div>
            </div>
          </>}
          <div className="language-provider-card language-catalog">
            <div className="language-catalog-toolbar">
              <h3>{t.models}</h3>
              <button type="button" className="language-model-action" id="add-speech-model" disabled={saving || !current}
                onClick={() => setEntry({})}><PlusCircleIcon strokeWidth={2} aria-hidden="true" />{t.add}</button>
            </div>
            {error && !removing && <p className="language-catalog-result" data-kind="error" role="alert">{error}</p>}
            <div className="language-catalog-list">
              {current?.models.map(model => <div key={model.id} className="language-catalog-row" data-speech-model-id={model.id}>
                <div className="language-catalog-name speech-model-catalog-name">
                  <strong title={model.name}>{model.name}</strong>
                  {model.model !== model.name && <small title={model.model}>{model.model}</small>}
                </div>
                <div className="language-catalog-tools">
                  {kind === 'output' && <small className="speech-model-voice-count">{t.voices(model.voices.length)}</small>}
                  <button type="button" className="language-row-action" title={t.editModel} aria-label={`${t.editModel} · ${model.name}`}
                    disabled={saving} onClick={() => setEntry({ model })}><PencilIcon strokeWidth={2} aria-hidden="true" /></button>
                  <button type="button" className="language-row-action language-row-delete" title={t.deleteModel}
                    aria-label={`${t.deleteModel} · ${model.name}`} disabled={saving}
                    onClick={() => updateDraft({ models: current.models.filter(row => row.id !== model.id) })}>
                    <TrashIcon strokeWidth={2} aria-hidden="true" />
                  </button>
                </div>
              </div>)}
              {!current?.models.length && <div className="language-catalog-empty">
                <CubeIcon aria-hidden="true" />
                <p>{current ? t.emptyModels : t.emptyProviders}</p>
                <p>{current ? t.addModelHint : t.addProviderHint}</p>
              </div>}
            </div>
          </div>
        </div>
      </div>
    </form>
    {footer ? createPortal(actions, footer) : actions}
    {current && entry && <SpeechModelEditor kind={kind} t={t} model={entry.model}
      models={current.models} onClose={() => setEntry(undefined)} onSave={model => {
        const models = entry.model
          ? current.models.map(row => row.id === model.id ? model : row)
          : [...current.models, model];
        updateDraft({ models });
        setEntry(undefined);
      }} />}
    {removing && <LanguageModelDialog className="language-model-delete-modal speech-model-delete-modal"
      title={t.deleteProvider} onClose={closeRemoval}>
      <p>{t.deletePrompt(removing.name)}</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" data-dialog-focus disabled={saving} onClick={closeRemoval}>{t.cancel}</button>
        <button type="button" id="confirm-remove-speech-provider" className="language-model-modal-destructive" disabled={saving}
          onClick={() => void run({ type: 'remove-provider', kind, id: removing.id }, t.deleteError, () => {
            if (current?.id === removing.id) {
              select(undefined);
              showKey(false);
            }
            setRemoving(undefined);
          })}>{t.delete}</button>
      </footer>
    </LanguageModelDialog>}
  </>;
}

function SpeechModelEditor({ kind, t, model, models, onClose, onSave }: {
  kind: SpeechKind; t: Labels; model?: SpeechModel; models: SpeechModel[];
  onClose(): void; onSave(model: SpeechModel): void;
}) {
  const title = model ? t.editModel : t.addModel;
  const [modelID, setModelID] = useState(model?.model ?? '');
  const [name, setName] = useState(model?.name ?? '');
  const [voiceRows, setVoices] = useState(() => model?.voices.map(voice => ({ ...voice, key: crypto.randomUUID() })) ?? []);
  const [error, setError] = useState('');

  function updateVoice(key: string, value: { id: string } | { name: string }) {
    setVoices(rows => rows.map(row => row.key === key ? { ...row, ...value } : row));
    setError('');
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const modelId = modelID.trim();
    if (!modelId) return setError(t.requiredModel);
    if (models.some(row => row.id !== model?.id && row.model === modelId)) return setError(t.duplicateModel);
    const voices = voiceRows.map(voice => ({ id: voice.id.trim(), name: voice.name.trim() || voice.id.trim() }))
      .filter(voice => voice.id || voice.name);
    if (voices.some(voice => !voice.id)) return setError(t.requiredVoice);
    if (new Set(voices.map(voice => voice.id)).size !== voices.length) return setError(t.duplicateVoice);
    onSave({ id: model?.id ?? crypto.randomUUID(), model: modelId, name: name.trim() || modelId, voices });
  }

  return <LanguageModelDialog className="language-model-editor-modal speech-model-entry-modal" title={title} onClose={onClose}>
    <form noValidate onSubmit={save}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="language-model-modal-close" aria-label={t.close} onClick={onClose}>
          <XMarkIcon aria-hidden="true" />
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      <label htmlFor="speech-model-name">{t.modelName}</label>
      <input id="speech-model-name" data-dialog-focus value={name} maxLength={fieldLimit} onChange={event => {
        setName(event.currentTarget.value);
        setError('');
      }} autoComplete="off" />
      <label htmlFor="speech-model-id">{t.modelID}</label>
      <input id="speech-model-id" value={modelID} maxLength={fieldLimit} onChange={event => {
        setModelID(event.currentTarget.value);
        setError('');
      }} autoComplete="off" spellCheck={false} required />
      {kind === 'output' && <fieldset className="speech-model-voices">
        <legend>{t.voiceList}</legend>
        {voiceRows.length === 0 && <p>{t.noVoices}</p>}
        {voiceRows.map((voice, index) => <div className="language-model-header-row" data-speech-voice-row key={voice.key}>
          <input data-speech-voice-id aria-label={`${t.voiceID} ${index + 1}`} placeholder={t.voiceID}
            value={voice.id} maxLength={fieldLimit} autoComplete="off" spellCheck={false}
            onChange={event => updateVoice(voice.key, { id: event.currentTarget.value })} />
          <input data-speech-voice-name aria-label={`${t.voiceName} ${index + 1}`} placeholder={t.voiceName}
            value={voice.name} maxLength={fieldLimit} autoComplete="off"
            onChange={event => updateVoice(voice.key, { name: event.currentTarget.value })} />
          <button type="button" aria-label={`${t.deleteVoice} ${index + 1}`} title={t.deleteVoice} onClick={() => {
            setVoices(rows => rows.filter(row => row.key !== voice.key));
            setError('');
          }}><TrashIcon aria-hidden="true" /></button>
        </div>)}
        <button type="button" id="add-speech-voice" className="language-model-header-add" onClick={() => {
          setVoices(rows => [...rows, { id: '', name: '', key: crypto.randomUUID() }]);
        }}><PlusIcon aria-hidden="true" />{t.addVoice}</button>
      </fieldset>}
      <footer>
        <button type="button" onClick={onClose}>{t.cancel}</button>
        <button type="submit" id="save-speech-model" className="language-model-modal-primary">{t.save}</button>
      </footer>
    </form>
  </LanguageModelDialog>;
}
