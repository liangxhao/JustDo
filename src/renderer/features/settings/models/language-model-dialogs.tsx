import {
  ArrowPathIcon, CheckCircleIcon, ChevronRightIcon, EyeIcon, EyeSlashIcon, PlusIcon,
  TrashIcon, XCircleIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import {
  type LanguageModelEntry,
  MAX_LANGUAGE_HEADERS, MAX_LANGUAGE_HEADER_VALUE, MAX_LANGUAGE_MODEL_ID, MAX_LANGUAGE_MODEL_NAME,
  normalizeLanguageHeaderName, normalizeLanguageHeaderValue,
} from '@shared/providers/language-models.js';
import { modelExecutionLimits, parseModelRequestBody } from '@shared/providers/model-execution.js';
import './language-model-dialogs.css';

const labels = {
  zh: {
    close: '关闭', cancel: '取消', save: '保存', addModel: '添加新模型', editModel: '编辑模型',
    modelName: '模型名称', modelId: '模型 ID', modelRequired: '请输入模型 ID。', imageInput: '支持图片输入',
    capabilities: '模型参数', contextWindow: '上下文长度', maxOutput: '最大输出长度', tokenDefault: '使用默认值',
    tokenHint: '填写模型服务支持的 Token 数，留空使用默认值。',
    tokenRange: '请输入 {min} 到 {max} 之间的整数。', tokenOrder: '最大输出长度必须小于上下文长度。',
    requestBody: '自定义请求体', requestBodyHint: '按模型接口文档填写额外的 JSON 字段。',
    requestBodyInvalid: '请输入有效的 JSON 对象。', requestBodyManaged: '「{field}」由应用设置，请从自定义请求体中移除。',
    headersTitle: '自定义请求头', showValues: '显示值', hideValues: '隐藏值',
    headersEmpty: '尚未配置自定义请求头', headerAdd: '添加请求头', headerDelete: '删除请求头',
    headerName: '请求头名称', headerValue: '请求头值', headerNamePlaceholder: '例如 X-Tenant-ID',
    headerValuePlaceholder: '输入请求头值', headerSaved: '已保存，输入新值以替换',
    nameInvalid: '请输入有效的 HTTP 请求头名称。',
    nameDuplicate: '请求头名称不能重复（不区分大小写）。',
    valueInvalid: '请输入有效的请求头值，最多 4096 个字符。',
    testResult: '连接测试结果', retest: '重新测试', passed: '{count} 成功', failed: '{count} 失败',
    success: '连接成功', error: '连接失败', pending: '等待测试', testing: '测试中', details: '详情',
    failureDetails: '连接测试错误详情', deleteProvider: '确定删除此自定义模型配置？', delete: '删除',
  },
  en: {
    close: 'Close', cancel: 'Cancel', save: 'Save', addModel: 'Add New Model', editModel: 'Edit Model',
    modelName: 'Model Name', modelId: 'Model ID', modelRequired: 'Enter a model ID.', imageInput: 'Supports image input',
    capabilities: 'Model parameters', contextWindow: 'Context length', maxOutput: 'Maximum output length', tokenDefault: 'Use default',
    tokenHint: 'Use the model service’s limits in tokens. Leave blank to use defaults.',
    tokenRange: 'Enter a whole number from {min} to {max}.', tokenOrder: 'Maximum output length must be smaller than context length.',
    requestBody: 'Custom request body', requestBodyHint: 'Enter extra JSON fields supported by this model’s API.',
    requestBodyInvalid: 'Enter a valid JSON object.', requestBodyManaged: 'The app controls “{field}”. Remove it from the custom request body.',
    headersTitle: 'Custom request headers', showValues: 'Show values', hideValues: 'Hide values',
    headersEmpty: 'No custom request headers configured', headerAdd: 'Add header', headerDelete: 'Delete header',
    headerName: 'Header name', headerValue: 'Header value', headerNamePlaceholder: 'For example, X-Tenant-ID',
    headerValuePlaceholder: 'Enter header value', headerSaved: 'Saved. Enter a new value to replace it.',
    nameInvalid: 'Enter a valid HTTP header name.',
    nameDuplicate: 'Header names must be unique (case-insensitive).',
    valueInvalid: 'Enter a valid header value of up to 4096 characters.',
    testResult: 'Connection Test Result', retest: 'Retest', passed: '{count} passed', failed: '{count} failed',
    success: 'Connection successful', error: 'Connection failed', pending: 'Pending', testing: 'Testing', details: 'Details',
    failureDetails: 'Connection Test Error Details', deleteProvider: 'Delete this custom model configuration?', delete: 'Delete',
  },
};

const localized = (language: string) => labels[language === 'zh' ? 'zh' : 'en'];

export function LanguageModelDialog({ className, title, onClose, children }: {
  className: string; title: string; onClose(): void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-dialog-focus]')?.focus();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={`language-model-modal ${className}`} aria-label={title}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    }}>
    {children}
  </dialog>;
}

type ModelFields = Pick<LanguageModelEntry, 'name' | 'model' | 'execution'>;
type ModelExecutionDraft = {
  contextWindow?: string;
  maxOutputTokens?: string;
  imageInput?: boolean;
  requestBody?: string;
};

export function ModelEditorDialog({ language, model, error, focusContext, onClose, onSave }: {
  language: string; model?: ModelFields; error?: string; focusContext?: boolean; onClose(): void; onSave(fields: ModelFields): void;
}) {
  const t = localized(language);
  const title = model ? t.editModel : t.addModel;
  const [name, setName] = useState(model?.name ?? '');
  const [modelId, setModelId] = useState(model?.model ?? '');
  const [draft, setDraft] = useState<ModelExecutionDraft>({});
  const [issue, setIssue] = useState<{ field: string; message: string }>();
  const requestDetails = useRef<HTMLDetailsElement>(null);
  const initial = modelId.trim() === model?.model ? model?.execution : undefined;
  const contextWindow = draft.contextWindow ?? initial?.contextWindow?.toString() ?? '';
  const maxOutputTokens = draft.maxOutputTokens ?? initial?.maxOutputTokens?.toString() ?? '';
  const imageInput = draft.imageInput ?? initial?.imageInput;
  const requestBody = draft.requestBody ?? (initial?.requestBody ? JSON.stringify(initial.requestBody, null, 2) : '');
  function updateExecution(fields: ModelExecutionDraft) {
    setDraft(current => ({ ...current, ...fields }));
    setIssue(undefined);
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const model = modelId.trim();
    const reject = (field: string, message: string) => {
      setIssue({ field, message });
      event.currentTarget.querySelector<HTMLElement>('#' + field)?.focus();
    };
    if (!model) return reject('model-name', t.modelRequired);
    const execution: NonNullable<LanguageModelEntry['execution']> = {};
    const tokens = [
      ['contextWindow', 'model-context-window', contextWindow],
      ['maxOutputTokens', 'model-max-output', maxOutputTokens],
    ] as const;
    for (const [key, field, input] of tokens) {
      const raw = input.trim();
      if (!raw) continue;
      const { min, max } = modelExecutionLimits[key];
      const value = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
        const format = new Intl.NumberFormat(language);
        return reject(field, t.tokenRange.replace('{min}', format.format(min)).replace('{max}', format.format(max)));
      }
      execution[key] = value;
    }
    if (execution.contextWindow !== undefined && execution.maxOutputTokens !== undefined &&
        execution.maxOutputTokens >= execution.contextWindow) return reject('model-max-output', t.tokenOrder);
    const body = parseModelRequestBody(requestBody);
    if (!body.ok) {
      if (requestDetails.current) requestDetails.current.open = true;
      return reject('model-request-body', body.field ? t.requestBodyManaged.replace('{field}', body.field) : t.requestBodyInvalid);
    }
    if (body.value !== undefined) execution.requestBody = body.value;
    if (imageInput !== undefined) execution.imageInput = imageInput;
    onSave({ name: name.trim() || model, model, execution: Object.keys(execution).length ? execution : undefined });
  }

  return <LanguageModelDialog className="language-model-capability-modal" title={title} onClose={onClose}>
    <form onSubmit={save}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="language-model-modal-close" aria-label={t.close} onClick={onClose}>
          <XMarkIcon aria-hidden="true" />
        </button>
      </header>
      <div className="language-model-capability-body">
        {error && <p className="language-model-field-error" role="alert">{error}</p>}
        <div className="language-model-capability-grid">
          <label className="language-model-field">
            <span>{t.modelName}</span>
            <input id="model-display-name" data-dialog-focus={focusContext ? undefined : ''} value={name}
              maxLength={MAX_LANGUAGE_MODEL_NAME} onChange={event => setName(event.target.value)} autoComplete="off" />
          </label>
          <label className="language-model-field">
            <span>{t.modelId}</span>
            <input id="model-name" value={modelId} maxLength={MAX_LANGUAGE_MODEL_ID}
              aria-invalid={issue?.field === 'model-name' || undefined}
              aria-describedby={issue?.field === 'model-name' ? 'model-editor-issue' : undefined}
              onChange={event => { setModelId(event.target.value); setIssue(undefined); }} autoComplete="off" spellCheck={false} />
          </label>
        </div>
        <section className="language-model-capability-section" aria-labelledby="model-capability-heading">
          <h3 id="model-capability-heading">{t.capabilities}</h3>
          <p id="model-token-hint">{t.tokenHint}</p>
          <div className="language-model-capability-grid">
            <label className="language-model-field">
              <span>{t.contextWindow}</span>
              <span className="language-model-token-field">
                <input id="model-context-window" data-dialog-focus={focusContext ? '' : undefined} value={contextWindow}
                  inputMode="numeric" placeholder={t.tokenDefault} autoComplete="off"
                  aria-invalid={issue?.field === 'model-context-window' || undefined}
                  aria-describedby={issue?.field === 'model-context-window' ? 'model-editor-issue' : 'model-token-hint'}
                  onChange={event => updateExecution({ contextWindow: event.target.value })} />
                <span aria-hidden="true">tokens</span>
              </span>
            </label>
            <label className="language-model-field">
              <span>{t.maxOutput}</span>
              <span className="language-model-token-field">
                <input id="model-max-output" value={maxOutputTokens} inputMode="numeric" placeholder={t.tokenDefault} autoComplete="off"
                  aria-invalid={issue?.field === 'model-max-output' || undefined}
                  aria-describedby={issue?.field === 'model-max-output' ? 'model-editor-issue' : 'model-token-hint'}
                  onChange={event => updateExecution({ maxOutputTokens: event.target.value })} />
                <span aria-hidden="true">tokens</span>
              </span>
            </label>
          </div>
          <label className="language-model-image-control">
            <span>{t.imageInput}</span>
            <input id="model-image-input" type="checkbox" role="switch" checked={imageInput === true}
              onChange={event => updateExecution({ imageInput: event.target.checked })} />
          </label>
        </section>
        {issue && issue.field !== 'model-request-body' && <p id="model-editor-issue" className="language-model-field-error" role="alert">{issue.message}</p>}
        <details ref={requestDetails} className="language-model-request-body">
          <summary>{t.requestBody}<ChevronRightIcon aria-hidden="true" /></summary>
          <div>
            <p id="model-request-body-hint">{t.requestBodyHint}</p>
            <textarea id="model-request-body" aria-label={t.requestBody} rows={4} value={requestBody}
              aria-invalid={issue?.field === 'model-request-body' || undefined}
              aria-describedby={'model-request-body-hint' + (issue?.field === 'model-request-body' ? ' model-editor-issue' : '')}
              onChange={event => updateExecution({ requestBody: event.target.value })} placeholder="{}" autoComplete="off" spellCheck={false} />
            {issue?.field === 'model-request-body' && <p id="model-editor-issue" className="language-model-field-error" role="alert">{issue.message}</p>}
          </div>
        </details>
      </div>
      <footer>
        <button type="button" onClick={onClose}>{t.cancel}</button>
        <button id="confirm-model-entry" className="language-model-modal-primary">{t.save}</button>
      </footer>
    </form>
  </LanguageModelDialog>;
}

type HeaderPatch = Record<string, string | null>;
type HeaderRow = { id: string; name: string; value: string; saved: boolean };

function headerRows(headerNames: string[], pending: HeaderPatch = {}): HeaderRow[] {
  const rows = new Map(headerNames.map(name => [name.toLowerCase(), { id: crypto.randomUUID(), name, value: '', saved: true }]));
  for (const [name, value] of Object.entries(pending)) {
    const key = name.toLowerCase();
    if (value === null) rows.delete(key);
    else rows.set(key, { id: crypto.randomUUID(), name, value, saved: rows.has(key) });
  }
  return [...rows.values()];
}

export function ProviderHeadersDialog({ language, providerName, headerNames, pending, onClose, onSave }: {
  language: string; providerName?: string; headerNames: string[]; pending?: HeaderPatch;
  onClose(): void; onSave(headers: HeaderPatch): void;
}) {
  const t = localized(language);
  const [rows, setRows] = useState(() => headerRows(headerNames, pending));
  const [showValues, setShowValues] = useState(false);
  const [error, setError] = useState('');
  const updateRow = (id: string, change: Partial<Pick<HeaderRow, 'name' | 'value'>>) => {
    setRows(current => current.map(row => row.id === id ? { ...row, ...change } : row));
    setError('');
  };
  function save() {
    const entries: Array<[string, string | null]> = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const name = row.name.trim();
      if (!name && !row.value) continue;
      const identity = normalizeLanguageHeaderName(name);
      if (!identity) return setError(t.nameInvalid);
      if (seen.has(identity)) return setError(t.nameDuplicate);
      seen.add(identity);
      if (!row.value && row.saved) continue;
      const value = normalizeLanguageHeaderValue(row.value);
      if (value === undefined) {
        return setError(t.valueInvalid);
      }
      entries.push([identity, value]);
    }
    for (const name of headerNames) {
      if (!seen.has(name.toLowerCase())) entries.push([name, null]);
    }
    onSave(Object.fromEntries(entries));
  }
  return <LanguageModelDialog className="language-model-headers-modal" title={t.headersTitle} onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); save(); }}>
      <header>
        <div>
          <h2>{t.headersTitle}</h2>
          {providerName && <p title={providerName}>{providerName}</p>}
        </div>
        <button type="button" aria-pressed={showValues} onClick={() => setShowValues(value => !value)}>
          {showValues ? <EyeSlashIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
          {showValues ? t.hideValues : t.showValues}
        </button>
      </header>
      <div className="language-model-header-rows">
        {rows.map(row => <div className="language-model-header-row" key={row.id}>
          <input aria-label={t.headerName} value={row.name} readOnly={row.saved} autoComplete="off" spellCheck={false}
            onChange={event => updateRow(row.id, { name: event.target.value })} placeholder={t.headerNamePlaceholder} />
          <input aria-label={t.headerValue} type={showValues ? 'text' : 'password'} value={row.value} maxLength={MAX_LANGUAGE_HEADER_VALUE}
            onChange={event => updateRow(row.id, { value: event.target.value })}
            placeholder={row.saved ? t.headerSaved : t.headerValuePlaceholder} autoComplete="off" spellCheck={false} />
          <button type="button" aria-label={t.headerDelete} onClick={() => {
            setRows(current => current.filter(candidate => candidate.id !== row.id));
            setError('');
          }}><TrashIcon aria-hidden="true" /></button>
        </div>)}
        {!rows.length && <div className="language-model-headers-empty">{t.headersEmpty}</div>}
      </div>
      <button type="button" className="language-model-header-add" disabled={rows.length >= MAX_LANGUAGE_HEADERS} onClick={() => {
        setRows(current => [...current, { id: crypto.randomUUID(), name: '', value: '', saved: false }]);
      }}><PlusIcon aria-hidden="true" />{t.headerAdd}</button>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" onClick={onClose}>{t.cancel}</button>
        <button className="language-model-modal-primary">{t.save}</button>
      </footer>
    </form>
  </LanguageModelDialog>;
}

export type ModelConnectionRow = {
  model: string; name?: string; status: 'pending' | 'testing' | 'success' | 'error'; detail?: string;
};

export function ModelConnectionDialog({ language, providerName, baseURL, rows, onClose, onRetest }: {
  language: string; providerName?: string; baseURL?: string; rows: readonly ModelConnectionRow[];
  onClose(): void; onRetest?(): void;
}) {
  const t = localized(language);
  const [failure, setFailure] = useState<ModelConnectionRow>();
  const close = () => failure ? setFailure(undefined) : onClose();
  const backButton = useRef<HTMLButtonElement>(null);
  const detailLauncher = useRef<HTMLButtonElement | null>(null);
  const previousFailure = useRef(false);
  useEffect(() => {
    if (failure) backButton.current?.focus();
    else if (previousFailure.current) detailLauncher.current?.focus();
    previousFailure.current = Boolean(failure);
  }, [failure]);
  const passed = rows.filter(row => row.status === 'success').length;
  const failed = rows.filter(row => row.status === 'error').length;
  const inProgress = passed + failed < rows.length;
  const title = failure ? t.failureDetails : t.testResult;
  return <LanguageModelDialog className="language-model-test-modal" title={title} onClose={close}>
    <section hidden={Boolean(failure)}>
      <header>
        <h2>{t.testResult}</h2>
        <div>
          {onRetest && <button type="button" className="language-model-retest" disabled={inProgress} onClick={onRetest}>
            <ArrowPathIcon aria-hidden="true" />{t.retest}
          </button>}
          <button type="button" className="language-model-modal-close" aria-label={t.close} onClick={onClose}>
            <XMarkIcon aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="language-model-test-body">
        {(providerName || baseURL) && <p className="language-model-test-provider">
          {providerName && <strong title={providerName}>{providerName}</strong>}
          {baseURL && <span title={baseURL}>{baseURL}</span>}
        </p>}
        <div className="language-model-test-summary" role="status">
          {inProgress && <span>{t.testing}</span>}
          {passed + failed > 0 && <>
            <span className="language-model-test-success">{t.passed.replace('{count}', String(passed))}</span>
            <span className="language-model-test-error">{t.failed.replace('{count}', String(failed))}</span>
          </>}
        </div>
        <ul>
          {rows.map(row => <li key={row.model} className={`language-model-test-${row.status}`}>
            {row.status === 'testing' ? <ArrowPathIcon className="language-model-test-spin" aria-hidden="true" />
              : row.status === 'success' ? <CheckCircleIcon aria-hidden="true" />
                : row.status === 'error' ? <XCircleIcon aria-hidden="true" /> : <i aria-hidden="true" />}
            <div>
              <p title={row.model}>
                <strong>{row.name || row.model}</strong>
                {row.name && row.name !== row.model && <small>{row.model}</small>}
              </p>
              {row.status === 'error' && row.detail && <p className="language-model-test-description" title={row.detail}>{row.detail}</p>}
            </div>
            {row.status === 'error' && row.detail ? <button type="button"
              aria-label={`${t.details} (${row.name || row.model})`} onClick={event => {
                detailLauncher.current = event.currentTarget;
                setFailure(row);
              }}>{t.details}<ChevronRightIcon aria-hidden="true" /></button> : <span>{t[row.status]}</span>}
          </li>)}
        </ul>
      </div>
    </section>
    {failure && <section>
      <header>
        <h2>{t.failureDetails}</h2>
        <button ref={backButton} type="button" className="language-model-modal-close" aria-label={t.close} onClick={close}>
          <XMarkIcon aria-hidden="true" />
        </button>
      </header>
      <div className="language-model-test-body language-model-test-failure">
        <strong>{failure.name || failure.model}</strong>
        <p>{failure.detail}</p>
      </div>
    </section>}
  </LanguageModelDialog>;
}

export function DeleteLanguageProviderDialog({ language, onClose, onConfirm }: {
  language: string; onClose(): void; onConfirm(): void;
}) {
  const t = localized(language);
  const prompt = useId();
  return <LanguageModelDialog className="language-model-delete-modal" title={t.deleteProvider} onClose={onClose}>
    <p id={prompt}>{t.deleteProvider}</p>
    <footer>
      <button type="button" data-dialog-focus onClick={onClose}>{t.cancel}</button>
      <button type="button" id="confirm-remove-model" aria-describedby={prompt}
        className="language-model-modal-destructive" onClick={onConfirm}>{t.delete}</button>
    </footer>
  </LanguageModelDialog>;
}
