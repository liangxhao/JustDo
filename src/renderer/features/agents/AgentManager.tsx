import './AgentManager.css';

import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  CheckIcon,
  DocumentDuplicateIcon,
  DocumentTextIcon,
  FolderOpenIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import {
  type AgentExecutionAvailability,
  AgentExecutionAvailabilityReason,
} from '@shared/agents/agentExecutionAvailability';
import {
  AGENT_EXECUTION_RUNTIME_CATALOG,
  AgentExecutionRuntimeId,
  createDefaultAgentExecutionSelection,
  getAgentExecutionRuntimeDefinition,
  RuntimeModelKind,
} from '@shared/agents/agentExecutionSelection';
import {
  type AgentFileName,
  AgentFiles,
  type AgentFileSnapshot,
  type AgentProfileInput,
} from '@shared/agents/agents';
import {
  getExternalAgentDefinition,
  getExternalAgentRuntimeDisplayName,
} from '@shared/integrations/externalAgentCatalog';
import type { ExternalAgentSettings } from '@shared/integrations/externalAgents';
import { type MutableRefObject, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';

import { APP_NAME } from '@/app/constants';
import { coworkService } from '@/features/cowork/coworkService';
import { toOpenClawModelRef } from '@/features/models/openclawModelRef';
import { i18nService } from '@/services/i18n';
import Modal from '@/shared/components/ui/Modal';
import { useDialogFocusTrap } from '@/shared/hooks/useDialogFocusTrap';
import type { RootState } from '@/store';

import { agentService } from './agentService';

const emptyProfile = (): AgentProfileInput => ({
  name: '',
  description: '',
  icon: '',
  model: '',
  enabled: true,
  isDefault: false,
});
const inputClass =
  'mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/10 disabled:opacity-50';

function executionRuntimeLabel(runtimeId: string) {
  if (runtimeId === AgentExecutionRuntimeId.OpenClaw) {
    return i18nService.t('agentExecutionBuiltInOption').replace('{name}', APP_NAME);
  }
  const runtime = getAgentExecutionRuntimeDefinition(runtimeId);
  const target = runtime?.targetId ? getExternalAgentDefinition(runtime.targetId) : undefined;
  const name = target ? getExternalAgentRuntimeDisplayName(target) : (runtime?.name ?? runtimeId);
  return i18nService.t('agentExecutionExternalOption').replace('{name}', () => name);
}

function showSavedToast() {
  window.dispatchEvent(
    new CustomEvent('app:showToast', {
      detail: { message: i18nService.t('settingsSaved'), tone: 'success' },
    }),
  );
}

export type AgentLeaveGuard = (proceed: () => void, onCancel?: () => void) => void;

export default function AgentManager({
  leaveGuard,
  savedExternalAgents,
}: {
  leaveGuard: MutableRefObject<AgentLeaveGuard | null>;
  savedExternalAgents: ExternalAgentSettings['agents'] | undefined;
}) {
  const allowMainAgentSwitch = useSelector(
    (state: RootState) => state.cowork.config.allowMainAgentSwitch === true,
  );
  const [savingSwitch, setSavingSwitch] = useState(false);
  const [showSwitchHelp, setShowSwitchHelp] = useState(false);
  const roster = useSelector((state: RootState) => state.agent.agents);
  const agents = roster.filter(agent => !agent.deletedAt);
  const models = useSelector((state: RootState) => state.model.availableModels);
  const [profile, setProfile] = useState<AgentProfileInput>(emptyProfile);
  const [runtimeAvailability, setRuntimeAvailability] = useState<AgentExecutionAvailability[]>([]);
  const [original, setOriginal] = useState(() => JSON.stringify(emptyProfile()));
  const [fileName, setFileName] = useState<AgentFileName>('AGENTS.md');
  const [snapshot, setSnapshot] = useState<AgentFileSnapshot | null>(null);
  const [content, setContent] = useState('');
  const [roleDraft, setRoleDraft] = useState<string | null>(null);
  const roleDraftRef = useRef<string | null>(null);
  roleDraftRef.current = roleDraft;
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteDialogRef = useRef<HTMLDivElement>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  useDialogFocusTrap(deleteDialogRef, cancelDeleteRef, 'delete-agent', true, confirmDelete);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discardActionRef = useRef<{ proceed: () => void; onCancel?: () => void } | null>(null);
  const discardDialogRef = useRef<HTMLDivElement>(null);
  const cancelDiscardRef = useRef<HTMLButtonElement>(null);
  useDialogFocusTrap(discardDialogRef, cancelDiscardRef, 'discard-agent', true, confirmDiscard);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState('');
  const [showDeletedNotice, setShowDeletedNotice] = useState(false);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const initialized = useRef(false);
  const executionRuntimeInputId = useId();
  const executionRuntimeHelpId = `${executionRuntimeInputId}-help`;
  const t = (key: string) => i18nService.t(key);
  const profileDirty = JSON.stringify(profile) !== original;
  const fileDirty = snapshot !== null && snapshot.content !== content;
  const dirty = profileDirty || fileDirty || roleDraft !== null;
  const requestDiscard = (proceed: () => void, needsConfirmation: boolean, onCancel?: () => void) => {
    if (busy || confirmDelete || discardActionRef.current) {
      onCancel?.();
      return;
    }
    if (!needsConfirmation) {
      proceed();
      return;
    }
    // Keep the first navigation intent until this dialog is resolved.
    discardActionRef.current = { proceed, onCancel };
    setConfirmDiscard(true);
  };
  const canLeave: AgentLeaveGuard = (proceed, onCancel) => requestDiscard(proceed, dirty, onCancel);
  const resolveDiscard = (discard: boolean) => {
    const action = discardActionRef.current;
    discardActionRef.current = null;
    setConfirmDiscard(false);
    if (discard) action?.proceed();
    else action?.onCancel?.();
  };
  useEffect(() => {
    leaveGuard.current = canLeave;
    return () => {
      leaveGuard.current = null;
    };
  });
  useEffect(() => {
    void agentService.loadAgents();
  }, []);
  const executionSelection = profile.executionSelection ?? createDefaultAgentExecutionSelection(profile.model);
  const externalExecution = executionSelection.runtimeId !== AgentExecutionRuntimeId.OpenClaw;
  const selectableRuntimes = AGENT_EXECUTION_RUNTIME_CATALOG.filter(
    runtime =>
      runtime.kind === 'openclaw' ||
      (runtime.targetId !== undefined && savedExternalAgents?.[runtime.targetId]?.enabled),
  );
  const showSavedRuntime = !selectableRuntimes.some(runtime => runtime.runtimeId === executionSelection.runtimeId);
  const inspectRuntimeAvailability = externalExecution && !showSavedRuntime;
  useEffect(() => {
    if (!inspectRuntimeAvailability) return;
    let current = true;
    void window.electron.agents.runtimes?.().then(result => {
      if (current && result.success) setRuntimeAvailability(result.value);
    }).catch(() => {});
    return () => { current = false; };
  }, [inspectRuntimeAvailability]);
  const executionAvailability = inspectRuntimeAvailability
    ? runtimeAvailability.find(runtime => runtime.runtimeId === executionSelection.runtimeId)
    : undefined;
  const awaitsRuntimeModelCheck = executionAvailability?.registered === true &&
    executionAvailability.reason === AgentExecutionAvailabilityReason.PolicyCheckRequired;
  const selectRuntime = (runtimeId: string) => setProfile({ ...profile,
    ...(runtimeId === AgentExecutionRuntimeId.OpenClaw ? { model: '' } : {}),
    executionSelection: { runtimeId, model: { kind: RuntimeModelKind.RuntimeDefault } },
    executionRevision: profile.executionRevision ?? 0,
  });
  const selectProfile = (id?: string) =>
    canLeave(() => {
      initialized.current = true;
      const source = agents.find(agent => agent.id === id);
      const next = source
        ? {
            id: source.id,
            name: source.name,
            description: source.description,
            icon: source.icon,
            model: source.id === 'main' ? '' : source.model,
            enabled: source.enabled,
            isDefault: source.isDefault,
            executionSelection: source.executionSelection,
            executionRevision: source.executionRevision,
          }
        : emptyProfile();
      setRoleDraft(null);
      setFileName('AGENTS.md');
      setReload(value => value + 1);
      setProfile(next);
      setOriginal(JSON.stringify(next));
      setSnapshot(null);
      setContent('');
      setError('');
      setShowDeletedNotice(false);
    });
  useEffect(() => {
    if (initialized.current || !agents.length) return;
    initialized.current = true;
    if (!dirty) selectProfile(agents.find(agent => agent.id === 'main')?.id ?? agents[0].id);
    // Initial roster arrival selects once; refreshes must never overwrite an editor draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents]);
  const visibleAgents = agents.filter(
    agent =>
      (filter === 'all' || (filter === 'enabled' ? agent.enabled : !agent.enabled)) &&
      `${agent.name} ${agent.description}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  const beginDraft = (next: AgentProfileInput, rules: string | null = null) =>
    canLeave(() => {
      initialized.current = true;
      setProfile(next);
      setRoleDraft(rules);
      setOriginal(JSON.stringify(emptyProfile()));
      setSnapshot(null);
      setContent('');
      setFileName('AGENTS.md');
      setError('');
      setShowDeletedNotice(false);
    });
  const duplicate = () => {
    const source = agents.find(agent => agent.id === profile.id);
    if (!source) return;
    beginDraft({
      ...emptyProfile(),
      name: t('agentCopyName').replace('{name}', source.name).slice(0, 80),
      description: source.description,
      model: source.id === 'main' ? '' : source.model,
      ...(source.executionSelection ? {
        executionSelection: source.executionSelection, executionRevision: 0,
      } : {}),
    });
  };
  const changeFile = (next: AgentFileName) => {
    if (next === fileName) return;
    requestDiscard(
      () => {
        setRoleDraft(null);
        setError('');
        setShowDeletedNotice(false);
        setFileName(next);
      },
      fileDirty || roleDraft !== null,
    );
  };
  const reloadFile = () => {
    requestDiscard(
      () => {
        setRoleDraft(null);
        setError('');
        setShowDeletedNotice(false);
        setReload(value => value + 1);
      },
      fileDirty || roleDraft !== null,
    );
  };
  useEffect(() => {
    let cancelled = false;
    setSnapshot(null);
    setContent('');
    if (!profile.id) {
      setLoadingFile(false);
      return;
    }
    setLoadingFile(true);
    void window.electron.agents
      .readFile(profile.id, fileName)
      .then(result => {
        if (cancelled) return;
        if (result.success) {
          setSnapshot(result.value);
          setContent(
            fileName === 'AGENTS.md'
              ? (roleDraftRef.current ?? result.value.content)
              : result.value.content,
          );
        } else setError(result.error);
      })
      .catch(() => {
        if (!cancelled) setError('agentSaveFailed');
      })
      .finally(() => {
        if (!cancelled) setLoadingFile(false);
      });
    return () => {
      cancelled = true;
    };
  }, [profile.id, fileName, reload]);
  const save = async () => {
    setBusy(true);
    setError('');
    setShowDeletedNotice(false);
    try {
      const result = await window.electron.agents.save(profile);
      if (!result.success) {
        if (result.executionRevision !== undefined) setProfile(current => current.id === profile.id
          ? { ...current, executionRevision: result.executionRevision } : current);
        setError(result.error);
        return;
      }
      const saved = result.value;
      const next: AgentProfileInput = {
        id: saved.id,
        name: saved.name,
        description: saved.description,
        icon: saved.icon,
        model: saved.id === 'main' ? '' : saved.model,
        enabled: saved.enabled,
        isDefault: saved.isDefault,
        executionSelection: saved.executionSelection,
        executionRevision: saved.executionRevision,
      };
      let roleSaved = true;
      if (!profile.id && roleDraft !== null) {
        try {
          const current = await window.electron.agents.readFile(saved.id, 'AGENTS.md');
          if (!current.success) throw new Error(current.error);
          const written = await window.electron.agents.writeFile(
            saved.id,
            'AGENTS.md',
            roleDraft,
            current.value,
          );
          if (!written.success) throw new Error(written.error);
          setRoleDraft(null);
        } catch {
          roleSaved = false;
          setError('agentTemplateSaveFailed');
        }
      }
      setProfile(next);
      setOriginal(JSON.stringify(next));
      await agentService.loadAgents();
      if (roleSaved) showSavedToast();
    } catch {
      setError('agentSaveFailed');
    } finally {
      setBusy(false);
    }
  };
  const deleteProfile = async () => {
    if (!confirmDelete || !profile.id || profile.id === 'main' || profile.isDefault || busy) return;
    setBusy(true);
    setError('');
    setShowDeletedNotice(false);
    try {
      const result = await window.electron.agents.delete(profile.id);
      if (!result.success) {
        setError(result.error);
        return;
      }
      setRoleDraft(null);
      setProfile(emptyProfile());
      setOriginal(JSON.stringify(emptyProfile()));
      setSnapshot(null);
      setContent('');
      setFileName('AGENTS.md');
      await agentService.loadAgents();
      setShowDeletedNotice(true);
    } catch {
      setError('agentDeleteFailed');
    } finally {
      setConfirmDelete(false);
      setBusy(false);
    }
  };
  const saveFile = async () => {
    if (!profile.id || !snapshot) return;
    setBusy(true);
    setError('');
    setShowDeletedNotice(false);
    try {
      const result = await window.electron.agents.writeFile(
        profile.id,
        fileName,
        content,
        snapshot,
      );
      if (result.success) {
        setSnapshot(result.value);
        setContent(result.value.content);
        setRoleDraft(null);
        showSavedToast();
      } else setError(result.error);
    } catch {
      setError('agentSaveFailed');
    } finally {
      setBusy(false);
    }
  };
  const openWorkspace = async () => {
    if (!snapshot) return;
    try {
      const result = await window.electron.shell.openPath(snapshot.workspace);
      if (!result.success) setError('agentOpenWorkspaceFailed');
    } catch {
      setError('agentOpenWorkspaceFailed');
    }
  };
  return (
    <section aria-label={t('agentManager')} className="agent-manager space-y-4">
      <header className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <SparklesIcon className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-lg font-semibold text-foreground">{t('agentManager')}</h2>
              <p className="mt-1 text-xs text-secondary">
                {t('agentRosterSummary')
                  .replace('{total}', String(agents.length))
                  .replace('{enabled}', String(agents.filter(agent => agent.enabled).length))}
              </p>
            </div>
          </div>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-secondary">
            {t('agentManagerIntro')}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => selectProfile()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-50"
        >
          <PlusIcon className="h-4 w-4" />
          {t('agentCreate')}
        </button>
      </header>
      <div className="rounded-xl border border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <label className="flex cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={allowMainAgentSwitch}
              disabled={savingSwitch}
              onChange={async event => {
                const enabled = event.target.checked;
                setSavingSwitch(true);
                try {
                  if (!(await coworkService.updateConfig({ allowMainAgentSwitch: enabled })))
                    setError(t('agentSwitchSaveFailed'));
                } catch {
                  setError(t('agentSwitchSaveFailed'));
                } finally {
                  setSavingSwitch(false);
                }
              }}
            />
            <span className="text-sm font-medium">{t('agentAllowMainSwitch')}</span>
          </label>
          <button
            type="button"
            aria-label={t('agentSwitchHelp')}
            aria-expanded={showSwitchHelp}
            aria-controls="agent-switch-help"
            onClick={() => setShowSwitchHelp(value => !value)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-secondary hover:bg-surface-raised hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            <QuestionMarkCircleIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {showSwitchHelp && (
          <ul
            id="agent-switch-help"
            className="mt-2 list-disc space-y-1.5 border-t border-border pb-1 pl-5 pt-3 text-xs leading-relaxed text-secondary"
          >
            {(['Enabled', 'Existing', 'Roles', 'Project', 'Disabled'] as const).map(item => (
              <li key={item}>{t(`agentSwitchHelp${item}`)}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="agent-manager-layout grid min-w-0 gap-5">
        <nav aria-label={t('agentManager')} className="min-w-0 space-y-3">
          <div className="relative">
            <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-secondary" />
            <input
              type="search"
              aria-label={t('agentSearch')}
              placeholder={t('agentSearch')}
              value={query}
              onChange={e => setQuery(e.target.value)}
              className="w-full rounded-xl border border-border bg-background py-2.5 pl-9 pr-3 text-sm outline-none focus:border-primary"
            />
          </div>
          <div
            className="flex rounded-lg bg-surface-raised p-1"
            aria-label={t('agentStatusFilter')}
          >
            {(['all', 'enabled', 'disabled'] as const).map(value => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
                className={`flex-1 rounded-md px-2 py-1.5 text-xs transition ${filter === value ? 'bg-background font-medium text-foreground shadow-sm' : 'text-secondary hover:text-foreground'}`}
              >
                {t(
                  value === 'all'
                    ? 'agentFilterAll'
                    : value === 'enabled'
                      ? 'agentEnabled'
                      : 'agentDisabled',
                )}
              </button>
            ))}
          </div>
          <div className="agent-manager-roster grid max-h-[240px] gap-1.5 overflow-y-auto sm:grid-cols-2">
            {visibleAgents.map(agent => (
              <button
                key={agent.id}
                type="button"
                disabled={busy}
                aria-pressed={profile.id === agent.id}
                onClick={() => selectProfile(agent.id)}
                className={`flex min-w-0 items-start gap-3 rounded-xl border p-3 text-left transition disabled:opacity-50 ${profile.id === agent.id ? 'border-primary/25 bg-primary/5 ring-1 ring-primary/10' : 'border-transparent hover:border-border hover:bg-surface-raised'}`}
              >
                <AgentAvatar name={agent.name} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">
                      {agent.name}
                    </span>
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${agent.enabled ? 'bg-emerald-500' : 'bg-slate-400'}`}
                    />
                  </span>
                  <span className="mt-1 block truncate text-xs text-secondary">
                    {agent.id === 'main'
                      ? t('agentMainLabel')
                      : agent.description || t(agent.enabled ? 'agentEnabled' : 'agentDisabled')}
                  </span>
                </span>
              </button>
            ))}
            {!visibleAgents.length && (
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-secondary">
                {t('agentNoMatches')}
              </p>
            )}
          </div>
        </nav>
        <div className="min-w-0 space-y-4">
          {error && (
            <p
              role="alert"
              className="rounded-xl border border-red-500/20 bg-red-500/5 px-4 py-3 text-sm text-red-600 dark:text-red-400"
            >
              {t(error)}
            </p>
          )}
          {showDeletedNotice && (
            <p
              role="status"
              className="flex items-center gap-2 rounded-xl bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300"
            >
              <CheckIcon className="h-4 w-4" />
              {t('agentDeleted')}
            </p>
          )}
          {!profile.id && (
            <div className="rounded-2xl border border-dashed border-primary/25 bg-primary/5 p-4">
              <p className="mb-3 text-xs font-medium text-secondary">{t('agentTemplates')}</p>
              <div className="flex flex-wrap gap-2">
                {PRESETS.map(preset => (
                  <button
                    key={preset.key}
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      beginDraft(
                        {
                          ...emptyProfile(),
                          name: t(`agentTemplate${preset.key}`),
                          description: t(`agentTemplate${preset.key}Description`),
                        },
                        `${t('agentTemplateBaseRules')}\n\n${t(`agentTemplate${preset.key}Rules`)}\n\n${t('agentTemplatePeerRules')}`,
                      )
                    }
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground transition hover:border-primary/40"
                  >
                    {preset.icon} {t(`agentTemplate${preset.key}`)}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="agent-profile-card overflow-hidden rounded-2xl border border-border bg-background">
            <div className="flex items-center gap-3 border-b border-border bg-surface-raised/40 px-4 py-3">
              <AgentAvatar name={profile.name} />
              <div className="min-w-0 flex-1">
                <h3 className="truncate font-semibold text-foreground">
                  {profile.name || t('agentCreate')}
                </h3>
                <p className="mt-1 text-xs text-secondary">
                  {t(
                    profile.id === 'main'
                      ? 'agentMainLabel'
                      : profile.id
                        ? 'agentProfileSettings'
                        : 'agentNewProfile',
                  )}
                </p>
              </div>
              {profile.id && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={duplicate}
                  title={t('agentDuplicateHelp')}
                  aria-label={t('agentDuplicate')}
                  className="rounded-lg p-2 text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-50"
                >
                  <DocumentDuplicateIcon className="h-4 w-4" />
                </button>
              )}
              {profile.id && profile.id !== 'main' && !profile.isDefault && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                  aria-label={t('agentDelete')}
                  title={t('agentDelete')}
                  className="rounded-lg p-2 text-secondary hover:bg-red-500/10 hover:text-red-600 disabled:opacity-50"
                >
                  <TrashIcon className="h-4 w-4" />
                </button>
              )}
            </div>
            <fieldset disabled={busy} className="agent-profile-form">
              <label className="agent-profile-field text-xs font-medium text-secondary">
                {t('agentName')}
                <input
                  className={inputClass}
                  maxLength={80}
                  value={profile.name}
                  placeholder={t('agentNamePlaceholder')}
                  onChange={e => setProfile({ ...profile, name: e.target.value })}
                />
              </label>
              <label className="agent-profile-field text-xs font-medium text-secondary">
                {t('agentDescription')}
                <textarea
                  className={inputClass + ' resize-y leading-relaxed'}
                  maxLength={2000}
                  rows={2}
                  value={profile.description}
                  placeholder={t('agentDescriptionPlaceholder')}
                  onChange={e => setProfile({ ...profile, description: e.target.value })}
                />
              </label>
              <div className="agent-profile-field text-xs text-secondary">
                <div>
                  <label htmlFor={executionRuntimeInputId} className="block font-medium leading-tight">
                    {t('agentExecutionRuntime')}
                  </label>
                  <small className="block leading-tight">
                    {t('agentExecutionRuntimeExperimental')}
                  </small>
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <select
                    id={executionRuntimeInputId}
                    aria-describedby={executionRuntimeHelpId}
                    className={inputClass}
                    value={executionSelection.runtimeId}
                    onChange={e => selectRuntime(e.target.value)}
                  >
                    {showSavedRuntime && (
                      <option value={executionSelection.runtimeId} disabled hidden>
                        {executionRuntimeLabel(executionSelection.runtimeId)}
                      </option>
                    )}
                    {selectableRuntimes.map(runtime => (
                      <option key={runtime.runtimeId} value={runtime.runtimeId}>
                        {executionRuntimeLabel(runtime.runtimeId)}
                      </option>
                    ))}
                  </select>
                  <p id={executionRuntimeHelpId} className="leading-relaxed">
                    {t(externalExecution ? 'agentExecutionExternalHelp' : 'agentExecutionBuiltInHelp')}
                    {' '}{t('agentExecutionNewSessionsOnly')}
                  </p>
                  {externalExecution && (showSavedRuntime || (executionAvailability &&
                    !executionAvailability.verifiedUseCases.includes('conversation') && !awaitsRuntimeModelCheck)) && (
                    <span role="status" className="leading-relaxed text-amber-600 dark:text-amber-400">
                      {t(
                        executionAvailability?.reason === AgentExecutionAvailabilityReason.TargetPermissionRestriction
                          ? 'agentExecutionTargetPermissionRequired'
                          : executionAvailability?.reason === AgentExecutionAvailabilityReason.NotVerified
                            ? 'agentExecutionNotVerified'
                            : 'agentExecutionUnavailable',
                      )}
                    </span>
                  )}
                </div>
              </div>
              {externalExecution && <label className="agent-profile-field text-xs font-medium text-secondary">
                {t('agentExecutionNativeModel')}
                <input className={inputClass} maxLength={768}
                  value={executionSelection.model.kind === RuntimeModelKind.Native ? executionSelection.model.id : ''}
                  placeholder={t('agentExecutionDefaultModel')}
                  onChange={e => setProfile({ ...profile, executionRevision: profile.executionRevision ?? 0,
                    executionSelection: { ...executionSelection, model: e.target.value
                      ? { kind: RuntimeModelKind.Native, id: e.target.value }
                      : { kind: RuntimeModelKind.RuntimeDefault } },
                  })} />
              </label>}
              {!externalExecution && profile.id !== 'main' && (
                <label className="agent-profile-field text-xs font-medium text-secondary">
                  {t('agentModel')}
                  <select
                    className={inputClass}
                    value={profile.model}
                    onChange={e => setProfile({ ...profile, model: e.target.value,
                      ...(profile.executionSelection ? {
                        executionRevision: profile.executionRevision ?? 0,
                        executionSelection: createDefaultAgentExecutionSelection(e.target.value),
                      } : {}),
                    })}
                  >
                    <option value="">{t('agentInheritModel')}</option>
                    {profile.model &&
                      !models.some(model => toOpenClawModelRef(model) === profile.model) && (
                        <option value={profile.model}>{profile.model}</option>
                      )}
                    {models.map(model => (
                      <option key={toOpenClawModelRef(model)} value={toOpenClawModelRef(model)}>
                        {model.name} · {model.provider}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="agent-profile-footer">
                <label
                  className="agent-profile-enabled text-xs text-secondary"
                  title={t(profile.id === 'main' ? 'agentMainAlwaysOn' : 'agentEnabledHelp')}
                >
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 accent-primary"
                    aria-label={t('agentEnabled')}
                    checked={profile.enabled}
                    disabled={profile.id === 'main' || profile.isDefault}
                    onChange={e => setProfile({ ...profile, enabled: e.target.checked })}
                  />
                  <span>{t(profile.id === 'main' ? 'agentMainAlwaysOn' : 'agentEnabled')}</span>
                </label>
                <span className="agent-profile-save-hint text-xs text-secondary">
                  {t(profileDirty ? 'agentUnsaved' : 'agentSaveWhenIdle')}
                </span>
                <div className="flex gap-2">
                  {profileDirty && (
                    <button
                      type="button"
                      onClick={() => selectProfile(profile.id)}
                      className="rounded-lg px-3 py-2 text-sm text-secondary hover:bg-surface-raised"
                    >
                      {t('agentDiscard')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
                    disabled={!profile.name.trim() || (!!profile.id && !profileDirty)}
                    onClick={() => void save()}
                  >
                    {t(busy ? 'saving' : 'save')}
                  </button>
                </div>
              </div>
            </fieldset>
          </div>
          {profile.id ? (
            <div className="agent-file-panel overflow-hidden rounded-xl border border-border bg-background">
              <div className="border-b border-border px-4 py-3">
                <h3 className="text-sm font-semibold text-foreground">{t('agentFiles')}</h3>
                <details className="agent-help mt-1 text-xs text-secondary">
                  <summary>{t('agentRulesIntro')}</summary>
                  <p className="mt-2 leading-relaxed">{t('agentFilesIntro')}</p>
                </details>
              </div>
              <div className="agent-file-layout">
                <div
                  className="agent-file-navigation"
                  role="tablist"
                  aria-label={t('agentFiles')}
                  aria-orientation="vertical"
                  onKeyDown={event => {
                    const tabs = Array.from(
                      event.currentTarget.querySelectorAll<HTMLButtonElement>(
                        '[role="tab"]:not(:disabled)',
                      ),
                    );
                    const current = tabs.indexOf(event.target as HTMLButtonElement);
                    if (current < 0) return;
                    const nextKey = 'ArrowDown';
                    const previousKey = 'ArrowUp';
                    const next =
                      event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? tabs.length - 1
                          : event.key === nextKey
                            ? (current + 1) % tabs.length
                            : event.key === previousKey
                              ? (current - 1 + tabs.length) % tabs.length
                              : -1;
                    if (next < 0) return;
                    event.preventDefault();
                    tabs[next].focus();
                  }}
                >
                  {AgentFiles.map(name => (
                    <button
                      key={name}
                      type="button"
                      role="tab"
                      id={`agent-file-tab-${name}`}
                      aria-controls="agent-file-editor"
                      aria-label={name}
                      aria-selected={fileName === name}
                      tabIndex={fileName === name ? 0 : -1}
                      disabled={busy || loadingFile}
                      onClick={() => changeFile(name)}
                      className={`agent-file-tab ${name === 'AGENTS.md' ? 'agent-file-tab-primary' : ''}`}
                    >
                      <DocumentTextIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 flex-1 font-mono text-xs">{name}</span>
                      <span className="agent-file-badge">
                        {t(name === 'AGENTS.md' ? 'agentPrimaryFile' : 'agentOptionalFile')}
                      </span>
                    </button>
                  ))}
                </div>
                <div
                  id="agent-file-editor"
                  role="tabpanel"
                  aria-labelledby={`agent-file-tab-${fileName}`}
                  aria-busy={loadingFile}
                  className="min-w-0"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-mono text-xs font-semibold text-foreground">
                        {fileName}
                      </span>
                      {fileDirty && (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                          title={t('agentUnsaved')}
                        />
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        className="agent-file-action"
                        title={t('agentOpenWorkspace')}
                        aria-label={t('agentOpenWorkspace')}
                        disabled={!snapshot || busy || loadingFile}
                        onClick={() => void openWorkspace()}
                      >
                        <FolderOpenIcon className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="agent-file-action"
                        title={t('agentReloadFile')}
                        aria-label={t('agentReloadFile')}
                        disabled={busy || loadingFile}
                        onClick={reloadFile}
                      >
                        <ArrowPathIcon
                          className={`h-4 w-4 ${loadingFile ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                      </button>
                      <button
                        type="button"
                        className="agent-file-action agent-file-save"
                        title={t('agentSaveFile')}
                        aria-label={t('agentSaveFile')}
                        disabled={busy || loadingFile || !snapshot || !fileDirty}
                        onClick={() => void saveFile()}
                      >
                        <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
                        <span>{t('save')}</span>
                      </button>
                    </div>
                  </div>
                  <div className="px-4 pb-2 pt-3 text-xs leading-relaxed text-secondary">
                    <p>{t(FILE_HINTS[fileName])}</p>
                    <p className="mt-1 opacity-75">
                      {t(
                        fileName === 'AGENTS.md' ? 'agentPrimaryFileHelp' : 'agentOptionalFileHelp',
                      )}
                    </p>
                  </div>
                  {loadingFile && (
                    <p role="status" className="px-4 py-2 text-xs text-secondary">
                      {t('loading')}
                    </p>
                  )}
                  {snapshot?.missing && (
                    <p role="status" className="px-4 py-2 text-xs leading-relaxed text-secondary">
                      {t('agentFileMissing')}
                    </p>
                  )}
                  <textarea
                    aria-label={fileName}
                    className="agent-file-textarea"
                    rows={14}
                    disabled={busy || loadingFile || !snapshot}
                    value={content}
                    maxLength={100000}
                    spellCheck={false}
                    onChange={e => setContent(e.target.value)}
                  />
                  <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-2 text-[11px] text-secondary">
                    <span>{fileDirty ? t('agentUnsaved') : ''}</span>
                    <span className="shrink-0 tabular-nums">
                      {content.length.toLocaleString()} / 100,000
                    </span>
                  </div>
                </div>
              </div>
              {snapshot && (
                <details className="border-t border-border px-4 py-2.5 text-xs text-secondary">
                  <summary className="cursor-pointer">{t('agentWorkspaceDetails')}</summary>
                  <p className="mt-2 break-all font-mono">{snapshot.workspace}</p>
                  <p className="mt-2 leading-relaxed">{t('agentFilesHelp')}</p>
                </details>
              )}
            </div>
          ) : roleDraft !== null ? (
            <label className="block text-xs font-medium text-secondary">
              {t('agentTemplateRules')}
              <textarea
                aria-label="AGENTS.md"
                className={inputClass + ' min-h-[240px] font-mono text-xs'}
                value={roleDraft}
                maxLength={100000}
                disabled={busy}
                onChange={event => setRoleDraft(event.target.value)}
              />
              <span className="mt-2 block">{t('agentTemplateRulesHelp')}</span>
            </label>
          ) : (
            <p className="px-1 text-xs text-secondary">{t('agentCreateFirst')}</p>
          )}
        </div>
      </div>
      {confirmDiscard &&
        createPortal(
          <Modal
            onClose={() => resolveDiscard(false)}
            className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <div
              ref={discardDialogRef}
              role="dialog"
              aria-modal="true"
              aria-label={t('agentDiscardChanges')}
              tabIndex={-1}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  resolveDiscard(false);
                }
              }}
            >
              <p className="text-sm leading-relaxed text-foreground">{t('agentDiscardChanges')}</p>
              <div className="mt-5 flex justify-end gap-2">
                <button
                  ref={cancelDiscardRef}
                  type="button"
                  onClick={() => resolveDiscard(false)}
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground hover:bg-surface-raised"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => resolveDiscard(true)}
                  className="rounded-lg bg-primary px-3 py-2 text-sm text-white hover:opacity-90"
                >
                  {t('agentDiscard')}
                </button>
              </div>
            </div>
          </Modal>,
          document.body,
        )}
      {confirmDelete &&
        createPortal(
          <Modal
            onClose={() => {
              if (!busy) setConfirmDelete(false);
            }}
            className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <div
              ref={deleteDialogRef}
              role="dialog"
              aria-modal="true"
              aria-label={t('agentDelete')}
              aria-busy={busy}
              tabIndex={-1}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  if (!busy) setConfirmDelete(false);
                }
              }}
            >
              <p className="text-sm leading-relaxed text-foreground">
                {t('agentDeleteConfirm').replace(
                  '{name}',
                  agents.find(agent => agent.id === profile.id)?.name ?? profile.name,
                )}
              </p>
              <div className="mt-5 flex justify-end gap-2">
                <button
                  ref={cancelDeleteRef}
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground hover:bg-surface-raised disabled:opacity-50"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void deleteProfile()}
                  className="rounded-lg bg-red-500 px-3 py-2 text-sm text-white hover:bg-red-600 disabled:opacity-50"
                >
                  {t('agentDelete')}
                </button>
              </div>
            </div>
          </Modal>,
          document.body,
        )}
    </section>
  );
}

const PRESETS = [
  { key: 'Build', icon: '🛠️' },
  { key: 'Review', icon: '🧪' },
  { key: 'Research', icon: '🔎' },
  { key: 'Product', icon: '🧭' },
  { key: 'Data', icon: '📊' },
  { key: 'Write', icon: '✍️' },
];
const FILE_HINTS: Record<AgentFileName, string> = {
  'AGENTS.md': 'agentRulesHint',
  'SOUL.md': 'agentSoulHint',
  'IDENTITY.md': 'agentIdentityHint',
  'USER.md': 'agentUserHint',
  'BOOTSTRAP.md': 'agentBootstrapHint',
  'MEMORY.md': 'agentMemoryHint',
};
function AgentAvatar({ name, large = false }: { name: string; large?: boolean }) {
  const colors = [
    'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300',
    'bg-teal-500/10 text-teal-600 dark:text-teal-300',
    'bg-amber-500/10 text-amber-700 dark:text-amber-300',
    'bg-rose-500/10 text-rose-600 dark:text-rose-300',
  ];
  const color =
    colors[Array.from(name).reduce((sum, char) => sum + char.codePointAt(0)!, 0) % colors.length];
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl ${large ? 'h-12 w-12 text-xl' : 'h-10 w-10 text-base'} ${color}`}
    >
      <span className="max-w-full truncate px-1">
        {Array.from(name.trim())[0]?.toLocaleUpperCase() || '✦'}
      </span>
    </span>
  );
}
