import {
  ArrowPathIcon, CheckIcon, CubeIcon, EyeIcon, EyeSlashIcon, MagnifyingGlassIcon,
  PencilIcon, PlusCircleIcon, PlusIcon, SignalIcon, Squares2X2Icon, TrashIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { useRef } from 'react';

import { MAX_LANGUAGE_PROVIDER_NAME, type LanguageModelEntry, type LanguageProvider } from '../language-models.js';
import './language-model-view.css';

const labels = {
  zh: {
    language: '语言模型', import: '导入', export: '导出', providers: '模型提供商', custom: '自定义',
    addProvider: '添加自定义', deleteProvider: '删除', providerName: '供应商名称', enable: '启用供应商',
    credentials: '访问凭证', credentialsHint: '接口需兼容 OpenAI Chat Completions API', headers: '自定义请求头',
    baseURL: 'API Base URL', baseURLPlaceholder: '输入 API 基础 URL', apiKey: 'API Key',
    keyPlaceholder: '输入你的 API Key', keyOptional: '本机服务可留空', keySaved: '已加密保存，留空保持不变', showKey: '显示 API Key', hideKey: '隐藏 API Key', clearKey: '清除已保存的密钥',
    models: '可用模型列表', selectAll: '全选', deselectAll: '取消全选', detect: '自动识别', detecting: '识别中...',
    add: '手动添加', test: '测试连接', testing: '测试中...', testModel: '仅测试此模型', editModel: '编辑模型',
    deleteModel: '删除模型', includeModel: '将此模型加入可用模型', noModels: '暂无可用模型',
    noModelsHint: '使用上方按钮自动探测或手动添加模型。', missingURL: '请先填写 API Base URL', missingKey: '请先填写 API Base URL 和 API Key',
    testRequiresModel: '请先探测或手动添加至少一个模型', testSuccess: '连接成功', testError: '连接失败',
    activeModel: '当前模型', activateModel: '切换到此模型', environment: '当前使用启动环境指定的模型。',
  },
  en: {
    language: 'Language models', import: 'Import', export: 'Export', providers: 'Model Providers', custom: 'Custom',
    addProvider: 'Add Custom', deleteProvider: 'Delete', providerName: 'Provider Name', enable: 'Enable provider',
    credentials: 'Credentials', credentialsHint: 'Requires an OpenAI Chat Completions-compatible API', headers: 'Custom headers',
    baseURL: 'API Base URL', baseURLPlaceholder: 'Enter API Base URL', apiKey: 'API Key',
    keyPlaceholder: 'Enter your API Key', keyOptional: 'Optional on loopback', keySaved: 'Encrypted on this device. Leave blank to keep.', showKey: 'Show API Key', hideKey: 'Hide API Key', clearKey: 'Remove saved key',
    models: 'Available Models', selectAll: 'Select all', deselectAll: 'Deselect all', detect: 'Auto-detect', detecting: 'Detecting...',
    add: 'Add', test: 'Test Connection', testing: 'Testing...', testModel: 'Test this model', editModel: 'Edit Model',
    deleteModel: 'Delete Model', includeModel: 'Include this model in available models', noModels: 'No models available',
    noModelsHint: 'Detect models above or add one manually.', missingURL: 'Enter the API Base URL first', missingKey: 'Enter the API Base URL and API Key first',
    testRequiresModel: 'Detect or manually add at least one model first', testSuccess: 'Connection successful', testError: 'Connection failed',
    activeModel: 'Current model', activateModel: 'Switch to this model', environment: 'Model configured by launch environment.',
  },
} as const;

export interface LanguageModelViewProps {
  language: 'zh' | 'en';
  providers: LanguageProvider[];
  selectedProvider?: LanguageProvider;
  draft: { name: string; baseURL: string; apiKey: string };
  activeModel?: { providerId: string; modelId: string };
  environment?: { model: string; baseURL: string };
  result?: { kind: 'success' | 'error' | 'info'; message: string };
  rowStatuses?: Record<string, 'success' | 'error'>;
  locked?: boolean;
  detecting?: boolean;
  testing?: boolean;
  transferBusy?: boolean;
  canDetect?: boolean;
  canTest?: boolean;
  keyRequired?: boolean;
  keyVisible?: boolean;
  onSelectProvider(id: string): void;
  onDraftChange(field: 'name' | 'baseURL' | 'apiKey', value: string): void;
  onToggleProvider(id: string, enabled: boolean): void;
  onAddProvider(): void;
  onDeleteProvider(id: string): void;
  onImport(file: File): void;
  onExport(): void;
  onHeaders(): void;
  onRevealKey(): void;
  onClearKey?(): void;
  onDetect(): void;
  onAddModel(): void;
  onEditModel(model: LanguageModelEntry): void;
  onDeleteModel(id: string): void;
  onToggleModel(id: string, enabled: boolean): void;
  onBulkModels(enabled: boolean): void;
  onTest(id?: string): void;
  onSelectModel(id: string): void;
}

export function LanguageModelView({
  language, providers, selectedProvider, draft, activeModel, environment, result, rowStatuses,
  locked, detecting, testing, transferBusy, canDetect, canTest, keyRequired, keyVisible,
  onSelectProvider, onDraftChange, onToggleProvider, onAddProvider, onDeleteProvider, onImport,
  onExport, onHeaders, onRevealKey, onClearKey, onDetect, onAddModel, onEditModel, onDeleteModel, onToggleModel,
  onBulkModels, onTest, onSelectModel,
}: LanguageModelViewProps) {
  const t = labels[language];
  const importInput = useRef<HTMLInputElement>(null);
  const editingLocked = locked || detecting || testing || transferBusy;
  const models = selectedProvider?.models ?? [];
  const allEnabled = models.every(model => model.enabled);
  const noneEnabled = models.every(model => !model.enabled);
  const baseURL = draft.baseURL.trim();
  const endpoint = baseURL ? baseURL.replace(/\/+$/, '') + '/chat/completions' : '';
  const showClearKey = !!selectedProvider?.hasKey && !!onClearKey;
  const testDisabled = !selectedProvider || editingLocked || !(canTest ?? Boolean(baseURL && models.length));
  const detectDisabled = !selectedProvider || editingLocked || !(canDetect ?? Boolean(baseURL));
  const missingCredentials = !baseURL ? t.missingURL
    : keyRequired && !selectedProvider?.hasKey && !draft.apiKey.trim() ? t.missingKey : undefined;
  return (
    <div className="language-model-view">
      <div className="language-model-bar">
        <input ref={importInput} type="file" accept="application/json,.json" hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) onImport(file);
        }} />
        <div className="language-model-tabs" role="tablist" aria-label={t.language}>
          <button type="button" id="language-model-tab" role="tab" aria-selected="true" aria-controls="language-model-panel">
            {t.language}
          </button>
        </div>
        <button type="button" className="language-model-action language-model-transfer" disabled={editingLocked}
          onClick={() => importInput.current?.click()}>{t.import}</button>
        <button type="button" className="language-model-action language-model-transfer" disabled={editingLocked}
          onClick={onExport}>{t.export}</button>
      </div>

      <div className="language-model-editor" id="language-model-panel" role="tabpanel" aria-labelledby="language-model-tab">
        <div className="language-provider-list">
          <h3>{t.providers}</h3>
          {providers.map(provider => (
            <div className="language-provider-row" key={provider.id} data-selected={selectedProvider?.id === provider.id}>
              <button type="button" className="language-provider-select" data-provider-id={provider.id} aria-pressed={selectedProvider?.id === provider.id}
                disabled={editingLocked} onClick={() => onSelectProvider(provider.id)}>
                <span className="language-provider-glyph">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M14.078 7.061l2.861 2.862-10.799 10.798-3.18.319a.534.534 0 01-.588-.588l.322-3.186L14.078 7.061zm7.028-1.51l-1.457 1.457-2.862-2.862 1.458-1.457a1.071 1.071 0 011.515 0l1.346 1.346a1.071 1.071 0 010 1.516z" />
                  </svg>
                </span>
                <span className="language-provider-title">
                  <span title={provider.name}>{provider.name}</span>
                  <span>{t.custom}</span>
                </span>
              </button>
              <div className="language-provider-tools">
                <button type="button" className="language-provider-delete" id={selectedProvider?.id === provider.id ? 'remove-model' : undefined}
                  aria-label={`${t.deleteProvider} · ${provider.name}`}
                  title={t.deleteProvider} disabled={editingLocked} onClick={() => onDeleteProvider(provider.id)}>
                  <XMarkIcon aria-hidden="true" />
                </button>
                <button type="button" className="language-provider-switch" role="switch" aria-checked={provider.enabled}
                  aria-label={`${t.enable} · ${provider.name}`} disabled={editingLocked}
                  onClick={() => onToggleProvider(provider.id, !provider.enabled)}><span /></button>
              </div>
            </div>
          ))}
          <button type="button" id="new-model" className="language-provider-add" disabled={editingLocked} onClick={onAddProvider}>
            <PlusIcon aria-hidden="true" />{t.addProvider}
          </button>
        </div>

        <div className="language-provider-details">
          {selectedProvider && <>
            <div className="language-provider-name">
              <label htmlFor="model-provider-name">{t.providerName}</label>
              <input className="language-provider-input" type="text" id="model-provider-name"
                value={draft.name} placeholder={selectedProvider.name} maxLength={MAX_LANGUAGE_PROVIDER_NAME}
                autoComplete="off" disabled={editingLocked} onChange={event => onDraftChange('name', event.target.value)} />
            </div>
            <div className="language-provider-card">
              <div className="language-credentials-title">
                <h3>{t.credentials}</h3>
                <span>{t.credentialsHint}</span>
                <button type="button" className="language-headers-button" disabled={editingLocked} onClick={onHeaders}>
                  <Squares2X2Icon aria-hidden="true" />
                  {t.headers}
                  {selectedProvider.headerNames.length > 0 && <small>{selectedProvider.headerNames.length}</small>}
                </button>
              </div>
              <div className="language-credentials-grid">
                <div>
                  <label htmlFor="model-url">{t.baseURL}<span aria-hidden="true"> *</span></label>
                  <input className="language-provider-input" type="url" id="model-url" value={draft.baseURL}
                    placeholder={t.baseURLPlaceholder} autoComplete="off" disabled={editingLocked} aria-required="true"
                    onChange={event => onDraftChange('baseURL', event.target.value)} />
                  <div className="language-endpoint" aria-hidden={!endpoint} title={endpoint || undefined}>{endpoint}</div>
                </div>
                <div>
                  <label htmlFor="model-key">{t.apiKey}{keyRequired && <span aria-hidden="true"> *</span>}</label>
                  <div className="language-key-field" data-clear={showClearKey}>
                    <input className="language-provider-input" id="model-key" type={keyVisible ? 'text' : 'password'}
                      value={draft.apiKey} disabled={editingLocked} autoComplete="new-password" aria-required={keyRequired}
                      placeholder={selectedProvider.hasKey ? t.keySaved : keyRequired === false ? t.keyOptional : t.keyPlaceholder}
                      onChange={event => onDraftChange('apiKey', event.target.value)} />
                    <button type="button" aria-label={keyVisible ? t.hideKey : t.showKey} title={keyVisible ? t.hideKey : t.showKey}
                      aria-pressed={Boolean(keyVisible)} aria-controls="model-key" disabled={editingLocked} onClick={onRevealKey}>
                      {keyVisible ? <EyeSlashIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                    </button>
                    {showClearKey && <button type="button" className="language-key-clear" aria-label={t.clearKey} title={t.clearKey}
                      disabled={editingLocked} onClick={onClearKey}><XMarkIcon aria-hidden="true" /></button>}
                  </div>
                </div>
              </div>
            </div>
          </>}

          {!selectedProvider && environment && (
            <div className="language-provider-card language-environment" role="status">
              <span>{t.environment}</span><strong>{environment.model}</strong><code>{environment.baseURL}</code>
            </div>
          )}

          <div className="language-provider-card language-catalog">
            <div className="language-catalog-toolbar">
              <div className="language-toolbar-group">
                <h3>{t.models}</h3>
                {models.length > 0 && <div className="language-catalog-bulk">
                  <button type="button" disabled={editingLocked || allEnabled} onClick={() => onBulkModels(true)}>
                    <CheckIcon aria-hidden="true" />{t.selectAll}
                  </button>
                  <button type="button" disabled={editingLocked || noneEnabled} onClick={() => onBulkModels(false)}>
                    <XMarkIcon aria-hidden="true" />{t.deselectAll}
                  </button>
                </div>}
              </div>
              <div className="language-toolbar-group">
                <button type="button" id="fetch-models" className="language-model-action" disabled={detectDisabled}
                  title={detectDisabled ? missingCredentials : undefined} onClick={onDetect}>
                  {detecting ? <ArrowPathIcon className="language-model-spin" aria-hidden="true" /> : <MagnifyingGlassIcon aria-hidden="true" />}
                  {detecting ? t.detecting : t.detect}
                </button>
                <button type="button" id="manual-add-model" className="language-model-action" disabled={!selectedProvider || editingLocked} onClick={onAddModel}>
                  <PlusCircleIcon strokeWidth={2} aria-hidden="true" />{t.add}
                </button>
                <button type="button" id="test-model" className="language-model-action" disabled={testDisabled}
                  title={models.length ? (testDisabled ? missingCredentials : undefined) : t.testRequiresModel} onClick={() => onTest()}>
                  <SignalIcon aria-hidden="true" />{testing ? t.testing : t.test}
                </button>
              </div>
            </div>

            {result && <p className="language-catalog-result" id="probe-result" data-kind={result.kind}
              role={result.kind === 'error' ? 'alert' : 'status'}>{result.message}</p>}

            <div className="language-catalog-list">
              {models.map(model => {
                const active = activeModel?.providerId === selectedProvider?.id && activeModel?.modelId === model.id;
                const status = rowStatuses?.[model.id];
                return (
                  <div className="language-catalog-row" key={model.id}>
                    <div className="language-catalog-name">
                      <span className="language-model-status-slot">
                        {status && <span className="language-model-status" data-kind={status}
                          title={status === 'success' ? t.testSuccess : t.testError} />}
                      </span>
                      <button type="button" data-model-id={model.id} title={`${active ? t.activeModel : t.activateModel} · ${model.model}`}
                        aria-pressed={active} disabled={editingLocked || !model.enabled || !selectedProvider?.enabled}
                        onClick={() => onSelectModel(model.id)}>{model.name}</button>
                    </div>
                    <div className="language-catalog-tools">
                      <button type="button" className="language-row-action" title={t.testModel} aria-label={`${t.testModel} · ${model.name}`}
                        disabled={testDisabled || !model.enabled} onClick={() => onTest(model.id)}><SignalIcon aria-hidden="true" /></button>
                      <button type="button" className="language-row-action" title={t.editModel} aria-label={`${t.editModel} · ${model.name}`}
                        disabled={editingLocked} onClick={() => onEditModel(model)}><PencilIcon strokeWidth={2} aria-hidden="true" /></button>
                      <button type="button" className="language-row-action language-row-delete" title={t.deleteModel} aria-label={`${t.deleteModel} · ${model.name}`}
                        disabled={editingLocked} onClick={() => onDeleteModel(model.id)}><TrashIcon strokeWidth={2} aria-hidden="true" /></button>
                      <button type="button" className="language-model-include" role="checkbox" aria-checked={model.enabled}
                        title={t.includeModel} aria-label={`${t.includeModel} · ${model.name}`} disabled={editingLocked}
                        onClick={() => onToggleModel(model.id, !model.enabled)}><CheckIcon strokeWidth={2.5} aria-hidden="true" /></button>
                    </div>
                  </div>
                );
              })}
              {models.length === 0 && !environment && <div className="language-catalog-empty">
                <CubeIcon aria-hidden="true" />
                <p>{t.noModels}</p>
                <p>{missingCredentials ?? t.noModelsHint}</p>
              </div>}
              {models.length === 0 && environment && <div className="language-catalog-row">
                <div className="language-catalog-name"><span className="language-model-status-slot" /><strong>{environment.model}</strong></div>
              </div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
