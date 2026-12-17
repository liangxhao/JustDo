import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { runtimeSettingsDefaults, runtimeSettingsLimits, type RuntimeSettings as Settings,
  type RuntimeSettingsFocus } from '@shared/agents/runtime-settings.js';
import { isPresetId, Preset, requiresDeveloperTools } from '@shared/cowork/presets';
import type { ModelInfo } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import './runtime-settings.css';

const copy = {
  zh: {
    model: '模型请求', modelHelp: '适用于主对话和临时侧聊的新请求。',
    streamIdleSeconds: ['流式空闲超时', '模型一直未发送数据时结束这次请求。计时从开始等待首包或下一段数据时算起。'],
    maxOutputTokens: ['单次请求最大输出', '限制每次模型请求的输出 token 数。留空时使用模型与适配器的默认值。'],
    tools: '工具执行',
    developerTools: '显示代码工作视图',
    developerToolsHint: '在会话预设菜单中显示 PTC 和精简模式。关闭后，隐藏的新会话默认预设会恢复为标准。',
    preset: '新会话默认预设', presetHint: '新建主会话时使用。', standard: '标准', chat: '聊天', ptc: 'PTC', minimal: '精简', cordis: '创造',
    maxParallelToolCalls: ['并行工具数上限', '限制每一步同时运行的工具中，声明支持并行的调用数量。填 1 时串行执行。'],
    workspaceCommandTimeoutSeconds: ['工作目录命令时限', '限制助手通过 PowerShell 或 Bash 执行单次命令的时间。'],
    workspaceCommandOutputBytes: ['每个输出流的内存上限', '限制前台命令的标准输出与标准错误各自保留在内存中的字节数，超出时由运行时保留有界的临时输出。'],
    maxActiveSubagents: ['子智能体并行上限', '限制每个主会话的所有委派层级中同时运行的只读子智能体数量。'],
    subagentMaxDepth: ['最大委派深度', '填 1 时只有主会话可以委派。填 2 或 3 时，只读子智能体可以向下再委派。'],
    subagentModel: '子智能体默认模型', subagentModelHint: '可选择主会话提供方下已启用的模型。',
    inherit: '与主会话相同', modelUnavailable: '已保存的模型当前不可用',
    mcpToolTimeoutSeconds: ['MCP 工具调用超时', '发出工具请求后，超过此时限会停止等待。服务端操作可能仍在执行。'],
    mcpApps: 'MCP 应用界面', mcpAppsHint: '在对话消息、侧边栏和文件预览中显示 MCP Apps 交互界面。',
    enabled: '启用', disabled: '关闭',
    seconds: '秒', tokens: 'token', calls: '个', bytes: '字节', agents: '个', levels: '层', automatic: '自动', cancel: '取消', save: '保存', saving: '正在保存…',
    defaults: '恢复默认值', loading: '正在加载运行设置…', loadFailed: '无法加载运行设置。', retry: '重试',
    reconnect: '保存时会重连，并关闭临时侧聊和终端。',
    busy: '当前对话结束后可以保存运行设置。', saved: '运行设置已保存。',
    failed: '无法保存运行设置。请等待正在处理的请求结束后重试。',
  },
  en: {
    model: 'Model requests', modelHelp: 'Applies to new requests in main and temporary chats.',
    streamIdleSeconds: ['Stream idle timeout', 'End a request when the model sends no data. The timer runs while waiting for the first or next chunk.'],
    maxOutputTokens: ['Maximum output per request', 'Limit output tokens per model request. Leave blank to use the model and adapter defaults.'],
    tools: 'Tool execution',
    developerTools: 'Show coding view',
    developerToolsHint: 'Show PTC and Minimal in the preset menus. Turning it off resets a hidden default to Standard.',
    preset: 'Default session preset', presetHint: 'Applied when creating a main conversation.',
    standard: 'Standard', chat: 'Chat', ptc: 'PTC', minimal: 'Minimal', cordis: 'Creator',
    maxParallelToolCalls: ['Parallel tool limit', 'Limit the number of tools that declare parallel support and can run together per step. Set to 1 for serial execution.'],
    workspaceCommandTimeoutSeconds: ['Workspace command time limit', 'Limit the time the assistant can spend executing one PowerShell or Bash command.'],
    workspaceCommandOutputBytes: ['Memory limit per output stream', 'Set how many bytes of standard output and standard error a foreground command retains in memory. Excess output may be kept in a bounded temporary file.'],
    maxActiveSubagents: ['Parallel subagent limit', 'Limit the read-only subagents that can run at once across all delegation levels of a main conversation.'],
    subagentMaxDepth: ['Maximum delegation depth', 'Set to 1 to allow delegation from the main conversation. Set to 2 or 3 to let read-only subagents delegate further.'],
    subagentModel: 'Default subagent model', subagentModelHint: 'Choose an enabled model from the main conversation’s provider.',
    inherit: 'Same as the main conversation', modelUnavailable: 'The saved model is currently unavailable',
    mcpToolTimeoutSeconds: ['MCP tool call timeout', 'Stop waiting when a tool request exceeds this limit. The server may still be working.'],
    mcpApps: 'MCP Apps interface', mcpAppsHint: 'Show interactive MCP Apps in chat messages, the sidebar, and file previews.',
    enabled: 'Enabled', disabled: 'Off',
    seconds: 'sec', tokens: 'tokens', calls: 'tools', bytes: 'bytes', agents: 'agents', levels: 'levels', automatic: 'Auto', cancel: 'Cancel', save: 'Save', saving: 'Saving…',
    defaults: 'Restore defaults', loading: 'Loading runtime settings…', loadFailed: 'Could not load runtime settings.', retry: 'Retry',
    reconnect: 'Saving reconnects the runtime and closes temporary chats and terminals.',
    busy: 'Wait for the conversation to finish before saving.', saved: 'Runtime settings saved.',
    failed: 'Could not save runtime settings. Wait for active requests to finish and try again.',
  },
};

const fields = {
  streamIdleSeconds: { id: 'stream-idle-timeout', unit: 'seconds' },
  maxOutputTokens: { id: 'max-output-tokens', unit: 'tokens' },
  maxParallelToolCalls: { id: 'max-parallel-tools', unit: 'calls' },
  maxActiveSubagents: { id: 'max-active-subagents', unit: 'agents' },
  subagentMaxDepth: { id: 'subagent-max-depth', unit: 'levels' },
  workspaceCommandTimeoutSeconds: { id: 'workspace-command-timeout', unit: 'seconds' },
  workspaceCommandOutputBytes: { id: 'workspace-command-output', unit: 'bytes' },
  mcpToolTimeoutSeconds: { id: 'mcp-tool-timeout', unit: 'seconds' },
} as const;
type Field = keyof typeof fields;
type Draft = Record<Field, string> & Pick<Settings, 'defaultSessionPreset' | 'developerTools' | 'mcpAppsEnabled' | 'subagentModelId'>;

const scopeFields = {
  global: ['streamIdleSeconds', 'maxOutputTokens', 'mcpToolTimeoutSeconds', 'mcpAppsEnabled', 'developerTools', 'defaultSessionPreset'],
  'agent-loop': ['maxParallelToolCalls'],
  terminal: ['workspaceCommandTimeoutSeconds', 'workspaceCommandOutputBytes'],
  subagent: ['maxActiveSubagents', 'subagentMaxDepth', 'subagentModelId'],
} as const satisfies Record<'global' | RuntimeSettingsFocus, readonly (keyof Draft)[]>;

function asDraft(settings: Readonly<Settings>): Draft {
  return {
    streamIdleSeconds: String(settings.streamIdleSeconds),
    maxOutputTokens: settings.maxOutputTokens === null ? '' : String(settings.maxOutputTokens),
    maxParallelToolCalls: String(settings.maxParallelToolCalls),
    maxActiveSubagents: String(settings.maxActiveSubagents),
    subagentMaxDepth: String(settings.subagentMaxDepth),
    subagentModelId: settings.subagentModelId,
    mcpToolTimeoutSeconds: String(settings.mcpToolTimeoutSeconds),
    mcpAppsEnabled: settings.mcpAppsEnabled,
    workspaceCommandTimeoutSeconds: String(settings.workspaceCommandTimeoutSeconds),
    workspaceCommandOutputBytes: String(settings.workspaceCommandOutputBytes),
    defaultSessionPreset: settings.defaultSessionPreset,
    developerTools: settings.developerTools,
  };
}

function asSettings(draft: Draft): Settings {
  return {
    streamIdleSeconds: Number(draft.streamIdleSeconds),
    maxOutputTokens: draft.maxOutputTokens === '' ? null : Number(draft.maxOutputTokens),
    maxParallelToolCalls: Number(draft.maxParallelToolCalls),
    maxActiveSubagents: Number(draft.maxActiveSubagents),
    subagentMaxDepth: Number(draft.subagentMaxDepth),
    subagentModelId: draft.subagentModelId,
    mcpToolTimeoutSeconds: Number(draft.mcpToolTimeoutSeconds),
    mcpAppsEnabled: draft.mcpAppsEnabled,
    workspaceCommandTimeoutSeconds: Number(draft.workspaceCommandTimeoutSeconds),
    workspaceCommandOutputBytes: Number(draft.workspaceCommandOutputBytes),
    defaultSessionPreset: draft.defaultSessionPreset,
    developerTools: draft.developerTools,
  };
}

function pick<T, Key extends keyof T>(source: T, keys: readonly Key[]): Pick<T, Key> {
  return Object.fromEntries(keys.map(key => [key, source[key]])) as Pick<T, Key>;
}

export function RuntimeSettings({ busy, footer, editing, lock, scope = 'global', model }: {
  busy: boolean; footer: HTMLElement | null; editing(value: boolean): void; lock(value: boolean): void;
  scope?: keyof typeof scopeFields; model?: ModelInfo;
}) {
  const t = copy[useLanguage()];
  const [saved, setSaved] = useState<Settings>();
  const [draft, setDraft] = useState<Draft>();
  const [attempt, retry] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<'saved' | 'failed'>();
  const form = useRef<HTMLFormElement>(null);
  const loaded = draft !== undefined;
  const visibleFields = scopeFields[scope];
  const settings = draft && asSettings(draft);
  const changed = settings && saved ? visibleFields.filter(key => settings[key] !== saved[key]) : [];
  const dirty = changed.length > 0;

  useEffect(() => {
    let current = true;
    setLoadError(false);
    void window.harness.runtimeSettings().then(value => {
      if (current) {
        setDraft(asDraft(value));
        setSaved(value);
      }
    }, () => { if (current) setLoadError(true); });
    return () => { current = false; };
  }, [attempt]);
  useEffect(() => { editing(dirty); }, [dirty, editing]);
  useEffect(() => {
    if (!loaded || scope === 'global') return;
    const input = form.current?.querySelector<HTMLInputElement>('#' + fields[scopeFields[scope][0]].id);
    input?.focus({ preventScroll: true });
  }, [scope, loaded]);

  async function save() {
    if (!settings || !dirty || busy || saving) return;
    lock(true);
    setSaving(true);
    setStatus(undefined);
    try {
      const result = await window.harness.runtimeSettings(pick(settings, changed));
      setSaved(result);
      setDraft(asDraft(result));
      setStatus('saved');
    } catch {
      setStatus('failed');
    } finally {
      setSaving(false);
      lock(false);
    }
  }

  if (loadError) return <div className="settings-card runtime-settings-state">
    <p role="alert">{t.loadFailed}</p><button className="secondary-action" onClick={() => retry(value => value + 1)}>{t.retry}</button>
  </div>;
  if (!draft) return <p role="status">{t.loading}</p>;

  const disabled = busy || saving;
  const activeProvider = model?.providers.find(provider => provider.enabled && provider.models.some(row => row.id === model.activeId));
  const subagentModels = activeProvider?.models.filter(row => row.enabled) ?? [];
  const unavailableModel = draft.subagentModelId && !subagentModels.some(row => row.id === draft.subagentModelId);
  function change(next: Draft | undefined) {
    setDraft(next);
    setStatus(undefined);
  }
  function row(key: Field) {
    const { id, unit } = fields[key];
    const [label, description] = t[key];
    const optional = key === 'maxOutputTokens';
    return <div className="settings-row">
      <div><label htmlFor={id}>{label}</label><p id={id + '-hint'}>{description}</p></div>
      <div className="runtime-number">
        <input id={id} type="number" inputMode="numeric" step={1} {...runtimeSettingsLimits[key]} required={!optional}
          aria-describedby={id + '-hint'} placeholder={optional ? t.automatic : undefined}
          disabled={disabled} value={draft?.[key] ?? ''}
          onChange={event => { if (draft) change({ ...draft, [key]: event.target.value }); }} />
        <span aria-hidden="true">{t[unit]}</span>
      </div>
    </div>;
  }

  return <>
    <form ref={form} id="runtime-settings" onSubmit={event => { event.preventDefault(); void save(); }}>
      {scope === 'global' && <>
        <section aria-labelledby="runtime-model-title">
          <h2 id="runtime-model-title">{t.model}</h2><p>{t.modelHelp}</p>
          <div className="settings-card">{row('streamIdleSeconds')}{row('maxOutputTokens')}</div>
        </section>
        <section aria-labelledby="runtime-tools-title">
          <h2 id="runtime-tools-title">{t.tools}</h2>
          <div className="settings-card">{row('mcpToolTimeoutSeconds')}
            <div className="settings-row">
              <div><label htmlFor="runtime-mcp-apps">{t.mcpApps}</label><p id="runtime-mcp-apps-hint">{t.mcpAppsHint}</p></div>
              <select id="runtime-mcp-apps" aria-describedby="runtime-mcp-apps-hint" disabled={disabled}
                value={draft.mcpAppsEnabled ? 'enabled' : 'disabled'}
                onChange={event => change({ ...draft, mcpAppsEnabled: event.currentTarget.value === 'enabled' })}>
                <option value="enabled">{t.enabled}</option><option value="disabled">{t.disabled}</option>
              </select>
            </div>
            <div className="settings-row">
              <div><label htmlFor="runtime-developer-tools">{t.developerTools}</label>
                <p id="runtime-developer-tools-hint">{t.developerToolsHint}</p></div>
              <input id="runtime-developer-tools" type="checkbox" role="switch" className="pref-switch"
                aria-describedby="runtime-developer-tools-hint" checked={draft.developerTools} disabled={disabled}
                onChange={event => {
                  const developerTools = event.currentTarget.checked;
                  const defaultSessionPreset = !developerTools && requiresDeveloperTools(draft.defaultSessionPreset)
                    ? Preset.Standard : draft.defaultSessionPreset;
                  change({ ...draft, developerTools, defaultSessionPreset });
                }} />
            </div>
            <div className="settings-row">
              <div><label htmlFor="runtime-default-preset">{t.preset}</label><p>{t.presetHint}</p></div>
              <select id="runtime-default-preset" value={draft.defaultSessionPreset} disabled={disabled}
                onChange={event => {
                  const value = event.currentTarget.value;
                  if (isPresetId(value)) change({ ...draft, defaultSessionPreset: value });
                }}>
                {Object.values(Preset).filter(id => draft.developerTools || !requiresDeveloperTools(id))
                  .map(id => <option key={id} value={id}>{t[id]}</option>)}
              </select>
            </div>
          </div>
        </section>
      </>}
      {scope === 'agent-loop' && <div className="settings-card">{row('maxParallelToolCalls')}</div>}
      {scope === 'terminal' && <div className="settings-card">
        {row('workspaceCommandTimeoutSeconds')}{row('workspaceCommandOutputBytes')}
      </div>}
      {scope === 'subagent' && <div className="settings-card">{row('maxActiveSubagents')}{row('subagentMaxDepth')}
        <div className="settings-row">
          <div><label htmlFor="subagent-model">{t.subagentModel}</label><p id="subagent-model-hint">{t.subagentModelHint}</p></div>
          <select id="subagent-model" aria-describedby="subagent-model-hint" disabled={disabled}
            value={draft.subagentModelId ?? ''} onChange={event => change({ ...draft, subagentModelId: event.currentTarget.value || null })}>
            <option value="">{t.inherit}</option>
            {unavailableModel && <option value={draft.subagentModelId ?? ''}>{t.modelUnavailable}</option>}
            {subagentModels.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </div>
      </div>}
      {busy && <p role="status">{t.busy}</p>}
      {dirty && !busy && <p>{t.reconnect}</p>}
      {status === 'saved' && <p role="status">{t.saved}</p>}
      {status === 'failed' && <p role="alert">{t.failed}</p>}
    </form>
    {footer && createPortal(<div className="language-model-footer runtime-settings-footer">
      <button type="button" className="runtime-defaults" disabled={disabled}
        onClick={() => change({ ...draft, ...pick(asDraft(runtimeSettingsDefaults), visibleFields) })}>{t.defaults}</button>
      <button id="cancel-runtime-settings" type="button" disabled={!dirty || saving} onClick={() => change(saved && asDraft(saved))}>{t.cancel}</button>
      <button id="save-runtime-settings" type="submit" form="runtime-settings" disabled={!dirty || disabled} aria-busy={saving}>
        {saving ? t.saving : t.save}
      </button>
    </div>, footer)}
  </>;
}
