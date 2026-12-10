import './AgentRuntimeSettingsTab.css';

import { ArrowPathIcon, CpuChipIcon, MinusIcon, PlusIcon } from '@heroicons/react/24/outline';
import {
  AGENT_RUNTIME_LIMITS,
  AgentRuntimeCodeMode,
  AgentRuntimeDelegationMode,
  AgentRuntimeSessionVisibility,
  type AgentRuntimeSettings,
  AgentRuntimeThinkingLevel,
  AUTOMATION_APPROVAL_TIMEOUT_MINUTES,
  TOOL_CALL_RECOVERY_MAX_RETRIES,
} from '@shared/agents/agentRuntimeSettings';
import { AUTOMATIC_ERROR_RETRY_MAX_CONTINUATIONS } from '@shared/cowork/automaticErrorRetry';
import {
  MAX_MAX_RETAINED_DISPLAY_TABS,
  MIN_MAX_RETAINED_DISPLAY_TABS,
} from '@shared/cowork/displayTabRetention';
import {
  MAX_MAX_GOAL_CONTINUATION_TURNS,
  MIN_MAX_GOAL_CONTINUATION_TURNS,
  normalizeMaxGoalContinuationTurns,
} from '@shared/cowork/sessionGoal';
import React, { useId, useMemo } from 'react';

import type { Model } from '@/features/models/modelSlice';
import { toOpenClawModelRef } from '@/features/models/openclawModelRef';
import { i18nService } from '@/services/i18n';
import ThemedSelect from '@/shared/components/ui/ThemedSelect';

type Props = {
  settings: AgentRuntimeSettings;
  models: Model[];
  isLoading: boolean;
  loadError: string | null;
  onChange: (settings: AgentRuntimeSettings) => void;
  onRetry: () => void;
  maxRetainedDisplayTabs: number;
  onMaxRetainedDisplayTabsChange: (value: number) => void;
  maxGoalContinuationTurns: number;
  onMaxGoalContinuationTurnsChange: (value: number) => void;
};

const SettingRow: React.FC<{
  label: string;
  description?: string;
  children: React.ReactNode;
}> = ({ label, description, children }) => (
  <div className="runtime-setting-row border-t border-border-subtle px-5 py-4 first:border-t-0">
    <div className="min-w-0">
      <div className="text-sm font-medium text-foreground">{label}</div>
      {description && <p className="mt-0.5 text-xs leading-4 text-secondary">{description}</p>}
    </div>
    <div className="runtime-setting-control">{children}</div>
  </div>
);

const NumberControl: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}> = ({ label, value, min, max, onChange }) => {
  const setValue = (next: number) => {
    const normalized = Number.isFinite(next) ? Math.round(next) : min;
    onChange(Math.min(max, Math.max(min, normalized)));
  };
  return (
    <div className="flex h-9 w-32 max-w-full min-w-0 items-center overflow-hidden rounded-lg border border-border bg-surface-inset">
      <button
        type="button"
        onClick={() => setValue(value - 1)}
        disabled={value <= min}
        className="flex h-full w-9 shrink-0 items-center justify-center text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-30"
        aria-label={`${label} -`}
      >
        <MinusIcon className="h-3.5 w-3.5" />
      </button>
      <input
        type="number"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={event => setValue(Number(event.target.value) || min)}
        className="h-full min-w-0 flex-1 border-x border-border bg-transparent px-1 text-center text-sm font-medium tabular-nums text-foreground outline-none"
        aria-label={label}
      />
      <button
        type="button"
        onClick={() => setValue(value + 1)}
        disabled={value >= max}
        className="flex h-full w-9 shrink-0 items-center justify-center text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-30"
        aria-label={`${label} +`}
      >
        <PlusIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

const SettingsSection: React.FC<{
  title: string;
  description?: string;
  children: React.ReactNode;
}> = ({ title, description, children }) => {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div>
        <h4 id={id} className="text-sm font-semibold text-foreground">
          {title}
        </h4>
        {description && <p className="mt-1 text-xs leading-5 text-secondary">{description}</p>}
      </div>
      <div className="rounded-2xl border border-border-subtle bg-surface">{children}</div>
    </section>
  );
};

const AgentRuntimeSettingsTab: React.FC<Props> = ({
  settings,
  models,
  isLoading,
  loadError,
  onChange,
  onRetry,
  maxRetainedDisplayTabs,
  onMaxRetainedDisplayTabsChange,
  maxGoalContinuationTurns,
  onMaxGoalContinuationTurnsChange,
}) => {
  const subagents = settings.subagents;
  const updateAgent = (update: Partial<AgentRuntimeSettings['agent']>) =>
    onChange({ ...settings, agent: { ...settings.agent, ...update } });
  const updateAskUserQuestion = (update: Partial<AgentRuntimeSettings['askUserQuestion']>) =>
    onChange({
      ...settings,
      askUserQuestion: { ...settings.askUserQuestion, ...update },
    });
  const updateAutomation = (update: Partial<AgentRuntimeSettings['automation']>) =>
    onChange({ ...settings, automation: { ...settings.automation, ...update } });
  const updateMcp = (update: Partial<AgentRuntimeSettings['mcp']>) =>
    onChange({ ...settings, mcp: { ...settings.mcp, ...update } });
  const updateSessions = (update: Partial<AgentRuntimeSettings['sessions']>) =>
    onChange({ ...settings, sessions: { ...settings.sessions, ...update } });
  const updateSubagents = (update: Partial<AgentRuntimeSettings['subagents']>) =>
    onChange({ ...settings, subagents: { ...subagents, ...update } });

  const modelOptions = useMemo(() => {
    const seen = new Set<string>();
    const options = models.flatMap(model => {
      const value = toOpenClawModelRef(model);
      if (!value || seen.has(value)) return [];
      seen.add(value);
      const provider = model.provider?.trim();
      return [{ value, label: provider ? `${model.name} · ${provider}` : model.name }];
    });
    return [{ value: '', label: i18nService.t('agentRuntimeInheritParentModel') }, ...options];
  }, [models]);
  const selectedModelAvailable =
    !subagents.model || modelOptions.some(option => option.value === subagents.model);
  const displayedModelOptions =
    subagents.model && !selectedModelAvailable
      ? [
          ...modelOptions,
          {
            value: subagents.model,
            label: `${i18nService.t('agentRuntimeUnavailableModel')} · ${subagents.model}`,
          },
        ]
      : modelOptions;

  const thinkingLevelOptions = [
    { value: AgentRuntimeThinkingLevel.Off, label: i18nService.t('agentRuntimeThinkingOff') },
    {
      value: AgentRuntimeThinkingLevel.Minimal,
      label: i18nService.t('agentRuntimeThinkingMinimal'),
    },
    { value: AgentRuntimeThinkingLevel.Low, label: i18nService.t('agentRuntimeThinkingLow') },
    {
      value: AgentRuntimeThinkingLevel.Medium,
      label: i18nService.t('agentRuntimeThinkingMedium'),
    },
    { value: AgentRuntimeThinkingLevel.High, label: i18nService.t('agentRuntimeThinkingHigh') },
    {
      value: AgentRuntimeThinkingLevel.XHigh,
      label: i18nService.t('agentRuntimeThinkingXHigh'),
    },
    {
      value: AgentRuntimeThinkingLevel.Adaptive,
      label: i18nService.t('agentRuntimeThinkingAdaptive'),
    },
    { value: AgentRuntimeThinkingLevel.Max, label: i18nService.t('agentRuntimeThinkingMax') },
    { value: AgentRuntimeThinkingLevel.Ultra, label: i18nService.t('agentRuntimeThinkingUltra') },
  ];
  const automationApprovalTimeoutOptions = AUTOMATION_APPROVAL_TIMEOUT_MINUTES.map(minutes => ({
    value: String(minutes),
    label: i18nService
      .t('agentRuntimeScheduledTaskApprovalTimeoutMinutes')
      .replace('{minutes}', String(minutes)),
  }));
  const agentThinkingOptions = [
    { value: '', label: i18nService.t('agentRuntimeUseModelDefaultThinking') },
    ...thinkingLevelOptions,
  ];
  const subagentThinkingOptions = [
    { value: '', label: i18nService.t('agentRuntimeInheritParentThinking') },
    ...thinkingLevelOptions,
  ];
  const agentConcurrencyOptions = [
    { value: '', label: i18nService.t('agentRuntimeSystemDefault') },
    ...Array.from(
      {
        length:
          AGENT_RUNTIME_LIMITS.agentMaxConcurrent.max -
          AGENT_RUNTIME_LIMITS.agentMaxConcurrent.min +
          1,
      },
      (_, index) => {
        const value = AGENT_RUNTIME_LIMITS.agentMaxConcurrent.min + index;
        return { value: String(value), label: String(value) };
      },
    ),
  ];
  const timeoutOptions = [
    { value: '0', label: i18nService.t('agentRuntimeTimeoutUnlimited') },
    { value: '900', label: i18nService.t('agentRuntimeTimeout15m') },
    { value: '1800', label: i18nService.t('agentRuntimeTimeout30m') },
    { value: '3600', label: i18nService.t('agentRuntimeTimeout1h') },
    { value: '7200', label: i18nService.t('agentRuntimeTimeout2h') },
    { value: 'custom', label: i18nService.t('agentRuntimeTimeoutCustom') },
  ];
  const archiveOptions = [
    { value: '60', label: i18nService.t('agentRuntimeArchive1h') },
    { value: '1440', label: i18nService.t('agentRuntimeArchive1d') },
    { value: '10080', label: i18nService.t('agentRuntimeArchive7d') },
    { value: '0', label: i18nService.t('agentRuntimeArchiveNever') },
  ];
  const nestingOptions = Array.from(
    {
      length: AGENT_RUNTIME_LIMITS.maxSpawnDepth.max - AGENT_RUNTIME_LIMITS.maxSpawnDepth.min + 1,
    },
    (_, index) => {
      const depth = AGENT_RUNTIME_LIMITS.maxSpawnDepth.min + index;
      return {
        value: String(depth),
        label:
          depth === 1
            ? i18nService.t('agentRuntimeNestingOff')
            : i18nService.t('agentRuntimeNestingDepth').replace('{depth}', String(depth)),
      };
    },
  );
  const sessionVisibilityOptions = [
    {
      value: AgentRuntimeSessionVisibility.Self,
      label: i18nService.t('agentRuntimeSessionVisibilitySelf'),
    },
    {
      value: AgentRuntimeSessionVisibility.Tree,
      label: i18nService.t('agentRuntimeSessionVisibilityTree'),
    },
    {
      value: AgentRuntimeSessionVisibility.Agent,
      label: i18nService.t('agentRuntimeSessionVisibilityAgent'),
    },
    {
      value: AgentRuntimeSessionVisibility.All,
      label: i18nService.t('agentRuntimeSessionVisibilityAll'),
    },
  ];
  const sessionVisibilityHint = {
    [AgentRuntimeSessionVisibility.Self]: i18nService.t(
      'agentRuntimeSessionVisibilitySelfDescription',
    ),
    [AgentRuntimeSessionVisibility.Tree]: i18nService.t(
      'agentRuntimeSessionVisibilityTreeDescription',
    ),
    [AgentRuntimeSessionVisibility.Agent]: i18nService.t(
      'agentRuntimeSessionVisibilityAgentDescription',
    ),
    [AgentRuntimeSessionVisibility.All]: i18nService.t(
      'agentRuntimeSessionVisibilityAllDescription',
    ),
  }[settings.sessions.visibility];
  const usesCustomTimeout = !timeoutOptions
    .filter(option => option.value !== 'custom')
    .some(option => Number(option.value) === subagents.runTimeoutSeconds);
  const customTimeoutMinutes = Math.max(1, Math.round(subagents.runTimeoutSeconds / 60));
  const usesCustomAgentTimeout = !timeoutOptions
    .filter(option => option.value !== 'custom')
    .some(option => Number(option.value) === settings.agent.runTimeoutSeconds);
  const customAgentTimeoutMinutes = Math.max(1, Math.round(settings.agent.runTimeoutSeconds / 60));

  if (isLoading) {
    return (
      <div
        className="overflow-hidden rounded-xl border border-border"
        aria-label={i18nService.t('agentRuntimeLoading')}
      >
        {[0, 1, 2, 3, 4].map(index => (
          <div
            key={index}
            className="h-16 animate-pulse border-t border-border bg-surface-raised first:border-t-0"
          />
        ))}
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="flex min-h-[300px] flex-col items-center justify-center rounded-xl border border-border bg-surface px-8 text-center">
        <CpuChipIcon className="h-9 w-9 text-secondary" />
        <h4 className="mt-3 text-sm font-semibold text-foreground">
          {i18nService.t('agentRuntimeLoadFailed')}
        </h4>
        <p className="mt-1.5 max-w-md text-xs leading-5 text-secondary">{loadError}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-white hover:bg-primary-hover"
        >
          <ArrowPathIcon className="h-4 w-4" />
          {i18nService.t('agentRuntimeRetry')}
        </button>
      </div>
    );
  }

  return (
    <div className="runtime-settings min-w-0 space-y-9 pb-1">
      <SettingsSection
        title={i18nService.t('automaticErrorRetrySettingsSectionTitle')}
        description={i18nService.t('automaticErrorRetrySettingsSectionDescription')}
      >
        <SettingRow
          label={i18nService.t('automaticErrorRetryMaxContinuationsTitle')}
          description={i18nService.t('automaticErrorRetryMaxContinuationsDescription')
            .replace('{max}', String(AUTOMATIC_ERROR_RETRY_MAX_CONTINUATIONS))}
        >
          <NumberControl
            label={i18nService.t('automaticErrorRetryMaxContinuationsTitle')}
            value={settings.automaticErrorRetry.maxContinuations}
            min={0}
            max={AUTOMATIC_ERROR_RETRY_MAX_CONTINUATIONS}
            onChange={value =>
              onChange({ ...settings, automaticErrorRetry: { maxContinuations: value } })
            }
          />
        </SettingRow>
        <SettingRow
          label={i18nService.t('toolCallRecoveryMaxRetriesTitle')}
          description={i18nService.t('toolCallRecoveryMaxRetriesDescription')
            .replace('{max}', String(TOOL_CALL_RECOVERY_MAX_RETRIES))}
        >
          <NumberControl
            label={i18nService.t('toolCallRecoveryMaxRetriesTitle')}
            value={settings.toolCallRecovery.maxRetries}
            min={0}
            max={TOOL_CALL_RECOVERY_MAX_RETRIES}
            onChange={value => onChange({ ...settings, toolCallRecovery: { maxRetries: value } })}
          />
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title={i18nService.t('agentRuntimeAgentSectionTitle')}
        description={i18nService.t('agentRuntimeAgentSectionDescription')}
      >
        <SettingRow
          label={i18nService.t('agentRuntimeDefaultThinking')}
          description={i18nService.t('agentRuntimeAgentThinkingHint')}
        >
          <ThemedSelect
            menuMinWidth={320}
            id="agent-runtime-agent-thinking"
            value={settings.agent.thinking ?? ''}
            onChange={value =>
              updateAgent({
                thinking: (value || null) as AgentRuntimeSettings['agent']['thinking'],
              })
            }
            options={agentThinkingOptions}
            ariaLabel={i18nService.t('agentRuntimeDefaultThinking')}
            className="h-9 py-2 text-xs"
          />
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeAgentTimeoutTitle')}
          description={i18nService.t('agentRuntimeAgentTimeoutDescription')}
        >
          <div className="runtime-timeout-control">
            <div className="min-w-0 flex-1">
              <ThemedSelect
                menuMinWidth={320}
                id="agent-runtime-agent-timeout"
                value={usesCustomAgentTimeout ? 'custom' : String(settings.agent.runTimeoutSeconds)}
                onChange={value =>
                  updateAgent({
                    runTimeoutSeconds: value === 'custom' ? 90 * 60 : Number(value),
                  })
                }
                options={timeoutOptions}
                ariaLabel={i18nService.t('agentRuntimeAgentTimeoutTitle')}
                className="h-9 py-2 text-xs"
              />
            </div>
            {usesCustomAgentTimeout && (
              <label className="flex h-9 shrink-0 items-center overflow-hidden rounded-lg border border-border bg-surface-inset">
                <input
                  type="number"
                  min={AGENT_RUNTIME_LIMITS.agentRunTimeoutSeconds.min / 60}
                  max={AGENT_RUNTIME_LIMITS.agentRunTimeoutSeconds.max / 60}
                  value={customAgentTimeoutMinutes}
                  onChange={event => {
                    const minutes = Math.min(
                      AGENT_RUNTIME_LIMITS.agentRunTimeoutSeconds.max / 60,
                      Math.max(
                        AGENT_RUNTIME_LIMITS.agentRunTimeoutSeconds.min / 60,
                        Number(event.target.value) || 1,
                      ),
                    );
                    updateAgent({ runTimeoutSeconds: Math.round(minutes * 60) });
                  }}
                  className="h-full w-16 bg-transparent px-2 text-right text-xs tabular-nums text-foreground outline-none"
                  aria-label={i18nService.t('agentRuntimeTimeoutCustomMinutes')}
                />
                <span className="border-l border-border px-2 text-[11px] text-secondary">
                  {i18nService.t('agentRuntimeMinutes')}
                </span>
              </label>
            )}
          </div>
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeAgentMaxConcurrent')}
          description={i18nService.t('agentRuntimeAgentMaxConcurrentDescription')}
        >
          <ThemedSelect
            menuMinWidth={320}
            id="agent-runtime-agent-max-concurrent"
            value={
              settings.agent.maxConcurrent === null ? '' : String(settings.agent.maxConcurrent)
            }
            onChange={value => updateAgent({ maxConcurrent: value ? Number(value) : null })}
            options={agentConcurrencyOptions}
            ariaLabel={i18nService.t('agentRuntimeAgentMaxConcurrent')}
            className="h-9 py-2 text-xs"
          />
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeDelegationTitle')}
          description={i18nService.t('agentRuntimeDelegationDescription')}
        >
          <div
            className="grid grid-cols-3 items-stretch rounded-lg bg-surface-raised p-1"
            role="group"
            aria-label={i18nService.t('agentRuntimeDelegationTitle')}
          >
            {[
              [null, i18nService.t('agentRuntimeDelegationDefault')],
              [AgentRuntimeDelegationMode.Suggest, i18nService.t('agentRuntimeDelegationSuggest')],
              [AgentRuntimeDelegationMode.Prefer, i18nService.t('agentRuntimeDelegationPrefer')],
            ].map(([value, label]) => (
              <button
                key={value ?? 'default'}
                type="button"
                aria-pressed={subagents.delegationMode === value}
                onClick={() =>
                  updateSubagents({
                    delegationMode: value as AgentRuntimeSettings['subagents']['delegationMode'],
                  })
                }
                className={`min-w-0 rounded-md px-2 py-1.5 text-xs font-medium ${subagents.delegationMode === value ? 'bg-surface text-primary shadow-sm' : 'text-secondary hover:text-foreground'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeSessionVisibilityTitle')}
          description={i18nService.t('agentRuntimeSessionVisibilityDescription')}
        >
          <div className="w-full">
            <ThemedSelect
              menuMinWidth={320}
              id="agent-runtime-session-visibility"
              value={settings.sessions.visibility}
              onChange={value =>
                updateSessions({
                  visibility: value as AgentRuntimeSettings['sessions']['visibility'],
                })
              }
              options={sessionVisibilityOptions}
              ariaLabel={i18nService.t('agentRuntimeSessionVisibilityTitle')}
              className="h-9 py-2 text-xs"
            />
            <p className="mt-1.5 text-[11px] leading-4 text-secondary">{sessionVisibilityHint}</p>
          </div>
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeAskUserTimeoutTitle')}
          description={i18nService.t('agentRuntimeAskUserTimeoutDescription')}
        >
          <label className="flex h-9 w-32 max-w-full min-w-0 items-center overflow-hidden rounded-lg border border-border bg-surface-inset">
            <input
              id="agent-runtime-ask-user-timeout"
              type="number"
              min={AGENT_RUNTIME_LIMITS.askUserQuestionTimeoutMinutes.min}
              max={AGENT_RUNTIME_LIMITS.askUserQuestionTimeoutMinutes.max}
              step={1}
              value={settings.askUserQuestion.timeoutMinutes}
              onChange={event => {
                const minutes = Math.min(
                  AGENT_RUNTIME_LIMITS.askUserQuestionTimeoutMinutes.max,
                  Math.max(
                    AGENT_RUNTIME_LIMITS.askUserQuestionTimeoutMinutes.min,
                    Number(event.target.value) ||
                      AGENT_RUNTIME_LIMITS.askUserQuestionTimeoutMinutes.min,
                  ),
                );
                updateAskUserQuestion({ timeoutMinutes: Math.round(minutes) });
              }}
              className="h-full min-w-0 flex-1 bg-transparent px-2 text-right text-sm font-medium tabular-nums text-foreground outline-none"
              aria-label={i18nService.t('agentRuntimeAskUserTimeoutTitle')}
            />
            <span className="border-l border-border px-2 text-[11px] text-secondary">
              {i18nService.t('agentRuntimeMinutes')}
            </span>
          </label>
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeScheduledTaskApprovalTimeoutTitle')}
          description={i18nService.t('agentRuntimeScheduledTaskApprovalTimeoutDescription')}
        >
          <ThemedSelect
            menuMinWidth={320}
            id="agent-runtime-scheduled-task-approval-timeout"
            value={String(settings.automation.approvalTimeoutMinutes)}
            onChange={value =>
              updateAutomation({
                approvalTimeoutMinutes: Number(
                  value,
                ) as AgentRuntimeSettings['automation']['approvalTimeoutMinutes'],
              })
            }
            options={automationApprovalTimeoutOptions}
            ariaLabel={i18nService.t('agentRuntimeScheduledTaskApprovalTimeoutTitle')}
            className="h-9 py-2 text-xs"
          />
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title={i18nService.t('displayTabRetentionSectionTitle')}
        description={i18nService.t('displayTabRetentionSectionDescription')}
      >
        <SettingRow
          label={i18nService.t('displayTabRetentionTitle')}
          description={i18nService.t('displayTabRetentionDescription')}
        >
          <NumberControl
            label={i18nService.t('displayTabRetentionTitle')}
            value={maxRetainedDisplayTabs}
            min={MIN_MAX_RETAINED_DISPLAY_TABS}
            max={MAX_MAX_RETAINED_DISPLAY_TABS}
            onChange={onMaxRetainedDisplayTabsChange}
          />
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title={i18nService.t('goalContinuationSettingsSectionTitle')}
        description={i18nService.t('goalContinuationSettingsSectionDescription')}
      >
        <SettingRow
          label={i18nService.t('goalContinuationMaxTurnsTitle')}
          description={i18nService.t('goalContinuationMaxTurnsDescription')}
        >
          <NumberControl
            label={i18nService.t('goalContinuationMaxTurnsTitle')}
            value={maxGoalContinuationTurns}
            min={MIN_MAX_GOAL_CONTINUATION_TURNS}
            max={MAX_MAX_GOAL_CONTINUATION_TURNS}
            onChange={value =>
              onMaxGoalContinuationTurnsChange(normalizeMaxGoalContinuationTurns(value))
            }
          />
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title={i18nService.t('agentRuntimeCodeModeTitle')}
        description={i18nService.t('agentRuntimeCodeModeDescription')}
      >
        <SettingRow
          label={i18nService.t('agentRuntimeCodeModeActivation')}
          description={i18nService.t('agentRuntimeCodeModeHint')}
        >
          <ThemedSelect
            menuMinWidth={320}
            id="agent-runtime-code-mode"
            value={settings.codeMode.mode}
            onChange={value =>
              onChange({
                ...settings,
                codeMode: { mode: value as AgentRuntimeSettings['codeMode']['mode'] },
              })
            }
            options={[
              {
                value: AgentRuntimeCodeMode.Off,
                label: i18nService.t('agentRuntimeCodeModeOff'),
              },
              {
                value: AgentRuntimeCodeMode.Auto,
                label: i18nService.t('agentRuntimeCodeModeAuto'),
                disabled: true,
              },
              {
                value: AgentRuntimeCodeMode.On,
                label: i18nService.t('agentRuntimeCodeModeOn'),
              },
            ]}
            ariaLabel={i18nService.t('agentRuntimeCodeModeActivation')}
            className="h-9 py-2 text-xs"
          />
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title={i18nService.t('agentRuntimeMcpSectionTitle')}
        description={i18nService.t('agentRuntimeMcpSectionDescription')}
      >
        <SettingRow
          label={i18nService.t('mcpAppsEnabledTitle')}
          description={i18nService.t('mcpAppsEnabledDescription')}
        >
          <ThemedSelect
            id="mcp-apps-enabled"
            value={String(settings.mcp.appsEnabled)}
            options={[
              { value: 'true', label: i18nService.t('mcpAppsEnable') },
              { value: 'false', label: i18nService.t('mcpAppsDisable') },
            ]}
            onChange={value => updateMcp({ appsEnabled: value === 'true' })}
            ariaLabel={i18nService.t('mcpAppsEnabledTitle')}
            className="h-9 py-2 text-xs"
          />
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeMcpRequestTimeoutTitle')}
          description={i18nService.t('agentRuntimeMcpRequestTimeoutDescription')}
        >
          <label className="flex h-9 w-32 max-w-full min-w-0 items-center overflow-hidden rounded-lg border border-border bg-surface-inset">
            <input
              id="agent-runtime-mcp-request-timeout"
              type="number"
              min={AGENT_RUNTIME_LIMITS.mcpRequestTimeoutSeconds.min}
              max={AGENT_RUNTIME_LIMITS.mcpRequestTimeoutSeconds.max}
              step={1}
              value={settings.mcp.requestTimeoutSeconds}
              onChange={event => {
                const seconds = Math.min(
                  AGENT_RUNTIME_LIMITS.mcpRequestTimeoutSeconds.max,
                  Math.max(
                    AGENT_RUNTIME_LIMITS.mcpRequestTimeoutSeconds.min,
                    Number(event.target.value) || AGENT_RUNTIME_LIMITS.mcpRequestTimeoutSeconds.min,
                  ),
                );
                updateMcp({ requestTimeoutSeconds: Math.round(seconds) });
              }}
              className="h-full min-w-0 flex-1 bg-transparent px-2 text-right text-sm font-medium tabular-nums text-foreground outline-none"
              aria-label={i18nService.t('agentRuntimeMcpRequestTimeoutTitle')}
            />
            <span className="border-l border-border px-2 text-[11px] text-secondary">
              {i18nService.t('agentRuntimeSeconds')}
            </span>
          </label>
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title={i18nService.t('agentRuntimeSubagentSectionTitle')}
        description={i18nService.t('agentRuntimeSubagentSectionDescription')}
      >
        <SettingRow
          label={i18nService.t('agentRuntimeDefaultModel')}
          description={
            selectedModelAvailable
              ? i18nService.t('agentRuntimeModelDescription')
              : i18nService.t('agentRuntimeUnavailableModelDescription')
          }
        >
          <ThemedSelect
            menuMinWidth={320}
            id="agent-runtime-model"
            value={subagents.model ?? ''}
            onChange={value => updateSubagents({ model: value || null })}
            options={displayedModelOptions}
            ariaLabel={i18nService.t('agentRuntimeDefaultModel')}
            className="h-9 py-2 text-xs"
          />
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeDefaultThinking')}
          description={i18nService.t('agentRuntimeThinkingHint')}
        >
          <ThemedSelect
            menuMinWidth={320}
            id="agent-runtime-thinking"
            value={subagents.thinking ?? ''}
            onChange={value =>
              updateSubagents({
                thinking: (value || null) as AgentRuntimeSettings['subagents']['thinking'],
              })
            }
            options={subagentThinkingOptions}
            ariaLabel={i18nService.t('agentRuntimeDefaultThinking')}
            className="h-9 py-2 text-xs"
          />
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeMaxConcurrent')}
          description={i18nService.t('agentRuntimeMaxConcurrentDescription')}
        >
          <NumberControl
            label={i18nService.t('agentRuntimeMaxConcurrent')}
            value={subagents.maxConcurrent}
            min={AGENT_RUNTIME_LIMITS.maxConcurrent.min}
            max={AGENT_RUNTIME_LIMITS.maxConcurrent.max}
            onChange={maxConcurrent => updateSubagents({ maxConcurrent })}
          />
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeTimeoutTitle')}
          description={i18nService.t('agentRuntimeTimeoutDescription')}
        >
          <div className="runtime-timeout-control">
            <div className="min-w-0 flex-1">
              <ThemedSelect
                menuMinWidth={320}
                id="agent-runtime-timeout"
                value={usesCustomTimeout ? 'custom' : String(subagents.runTimeoutSeconds)}
                onChange={value =>
                  updateSubagents({
                    runTimeoutSeconds: value === 'custom' ? 90 * 60 : Number(value),
                  })
                }
                options={timeoutOptions}
                ariaLabel={i18nService.t('agentRuntimeTimeoutTitle')}
                className="h-9 py-2 text-xs"
              />
            </div>
            {usesCustomTimeout && (
              <label className="flex h-9 shrink-0 items-center overflow-hidden rounded-lg border border-border bg-surface-inset">
                <input
                  type="number"
                  min={AGENT_RUNTIME_LIMITS.runTimeoutSeconds.min / 60}
                  max={AGENT_RUNTIME_LIMITS.runTimeoutSeconds.max / 60}
                  value={customTimeoutMinutes}
                  onChange={event => {
                    const minutes = Math.min(
                      AGENT_RUNTIME_LIMITS.runTimeoutSeconds.max / 60,
                      Math.max(
                        AGENT_RUNTIME_LIMITS.runTimeoutSeconds.min / 60,
                        Number(event.target.value) || 1,
                      ),
                    );
                    updateSubagents({ runTimeoutSeconds: Math.round(minutes * 60) });
                  }}
                  className="h-full w-16 bg-transparent px-2 text-right text-xs tabular-nums text-foreground outline-none"
                  aria-label={i18nService.t('agentRuntimeTimeoutCustomMinutes')}
                />
                <span className="border-l border-border px-2 text-[11px] text-secondary">
                  {i18nService.t('agentRuntimeMinutes')}
                </span>
              </label>
            )}
          </div>
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeMaxChildren')}
          description={i18nService.t('agentRuntimeMaxChildrenDescription')}
        >
          <NumberControl
            label={i18nService.t('agentRuntimeMaxChildren')}
            value={subagents.maxChildrenPerAgent}
            min={AGENT_RUNTIME_LIMITS.maxChildrenPerAgent.min}
            max={AGENT_RUNTIME_LIMITS.maxChildrenPerAgent.max}
            onChange={maxChildrenPerAgent => updateSubagents({ maxChildrenPerAgent })}
          />
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeArchiveTitle')}
          description={i18nService.t('agentRuntimeArchiveDescription')}
        >
          <ThemedSelect
            menuMinWidth={320}
            id="agent-runtime-archive"
            value={String(subagents.archiveAfterMinutes)}
            onChange={value => updateSubagents({ archiveAfterMinutes: Number(value) })}
            options={archiveOptions}
            ariaLabel={i18nService.t('agentRuntimeArchiveTitle')}
            className="h-9 py-2 text-xs"
          />
        </SettingRow>
        <SettingRow
          label={i18nService.t('agentRuntimeNestingTitle')}
          description={i18nService.t('agentRuntimeNestingDescription')}
        >
          <ThemedSelect
            menuMinWidth={320}
            id="agent-runtime-nesting-depth"
            value={String(subagents.maxSpawnDepth)}
            onChange={value => updateSubagents({ maxSpawnDepth: Number(value) })}
            options={nestingOptions}
            ariaLabel={i18nService.t('agentRuntimeNestingTitle')}
            className="h-9 py-2 text-xs"
          />
          {subagents.maxSpawnDepth > 1 && (
            <p className="mt-1.5 text-[11px] leading-4 text-amber-700 dark:text-amber-300">
              {i18nService.t('agentRuntimeNestingWarning')}
            </p>
          )}
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title={i18nService.t('agentRuntimeSwarmTitle')}
        description={i18nService.t('agentRuntimeSwarmDescription')}
      >
        <SettingRow label={i18nService.t('agentRuntimeSwarmEnabled')}>
          <button
            type="button"
            role="switch"
            aria-label={i18nService.t('agentRuntimeSwarmEnabled')}
            aria-checked={settings.swarm.enabled}
            onClick={() =>
              onChange({
                ...settings,
                swarm: { ...settings.swarm, enabled: !settings.swarm.enabled },
              })
            }
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${settings.swarm.enabled ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'}`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${settings.swarm.enabled ? 'translate-x-6' : 'translate-x-1'}`}
            />
          </button>
        </SettingRow>
        {(
          [
            [
              'maxConcurrent',
              'agentRuntimeSwarmConcurrent',
              AGENT_RUNTIME_LIMITS.swarmMaxConcurrent,
            ],
            [
              'maxChildrenPerGroup',
              'agentRuntimeSwarmChildren',
              AGENT_RUNTIME_LIMITS.swarmMaxChildrenPerGroup,
            ],
            [
              'maxTotalPerGroup',
              'agentRuntimeSwarmTotal',
              AGENT_RUNTIME_LIMITS.swarmMaxTotalPerGroup,
            ],
          ] as const
        ).map(([key, label, limits]) => (
          <SettingRow key={key} label={i18nService.t(label)}>
            <NumberControl
              label={i18nService.t(label)}
              value={settings.swarm[key]}
              min={limits.min}
              max={limits.max}
              onChange={value =>
                onChange({ ...settings, swarm: { ...settings.swarm, [key]: value } })
              }
            />
          </SettingRow>
        ))}
      </SettingsSection>
    </div>
  );
};

export default AgentRuntimeSettingsTab;
