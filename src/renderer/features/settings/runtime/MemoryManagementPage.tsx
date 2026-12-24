import './MemoryManagementPage.css';

import { ArrowPathIcon, BoltIcon, ChevronRightIcon, CpuChipIcon, RectangleGroupIcon } from '@heroicons/react/24/outline';
import {
  type ChildProcessMemory,
  EngineChildProcessKind,
  type MemorySnapshot,
  type ProcessMemoryGroup,
  WorkingSetCleanupScope,
} from '@shared/app/memoryManagement';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';

import {
  type SidebarTabCleanupAccess,
  SidebarTabCleanupScope,
} from '@/features/cowork/components/display/tabs/sidebarTabCleanup';
import { clearMarkdownRenderCache } from '@/libs/openclaw-chat/components/markdown/markdown';
import { i18nService } from '@/services/i18n';
import { useOwnerDocument } from '@/shared/dom/ownerDocument';

import {
  type CleanupFeedback,
  type CleanupStep,
  CleanupTarget,
  createMemoryManagementCleanup,
  type MemoryManagementCleanup,
} from './memoryManagementCleanup';

const t = (key: string) => i18nService.t(key);

function formatMemory(bytes: number): string {
  const numbers = new Intl.NumberFormat(i18nService.getLanguage(), { maximumFractionDigits: 1 });
  const mib = bytes / 1024 ** 2;
  return mib >= 1024 ? numbers.format(mib / 1024) + ' GiB' : numbers.format(mib) + ' MiB';
}

function countMessage(key: string, count: number): string {
  return t(key).replace('{count}', String(count));
}

const childRows = [
  {
    kind: EngineChildProcessKind.Node,
    label: 'memoryManagementNodeChildren',
    button: 'memoryManagementTrimNode',
  },
  {
    kind: EngineChildProcessKind.BundledPython,
    label: 'memoryManagementBundledPython',
    button: 'memoryManagementStopBundledPython',
    hint: 'memoryManagementStopBundledPythonHint',
  },
  {
    kind: EngineChildProcessKind.Other,
    label: 'memoryManagementOtherChildren',
    button: 'memoryManagementTrimOther',
  },
] as const;

const sidebarRows = [
  {
    scope: SidebarTabCleanupScope.Browser,
    label: 'memoryManagementBrowser',
    button: 'memoryManagementCloseBrowser',
  },
  {
    scope: SidebarTabCleanupScope.Files,
    label: 'memoryManagementPreview',
    button: 'memoryManagementClosePreviews',
  },
  {
    scope: SidebarTabCleanupScope.McpApps,
    label: 'memoryManagementMcpApps',
    button: 'memoryManagementCloseMcpApps',
  },
  {
    scope: SidebarTabCleanupScope.All,
    label: 'memoryManagementSidebar',
    button: 'memoryManagementSidebarAction',
    hint: 'memoryManagementSidebarHint',
  },
] as const;

function ProcessReading({ group, unavailable }: { group?: ProcessMemoryGroup; unavailable?: string }) {
  return (
    <span className="memory-process-reading">
      {group ? (
        <>
          <strong>{formatMemory(group.workingSetBytes)}</strong>
          <span>{group.count === 1
            ? t('memoryManagementSingleProcess')
            : countMessage('memoryManagementProcessCount', group.count)}</span>
        </>
      ) : <span>{unavailable || '—'}</span>}
    </span>
  );
}

function CleanupFeedbackMessage({ feedback }: { feedback?: CleanupFeedback }) {
  if (!feedback) return null;
  return (
    <p
      className={feedback.failed ? 'memory-action-feedback text-danger' : 'memory-action-feedback text-secondary'}
      role={feedback.failed ? 'alert' : 'status'}
    >
      {feedback.text}
    </p>
  );
}

function ProcessDetails({ label, processes }: { label: string; processes: readonly ChildProcessMemory[] }) {
  if (!processes.length) return <p className="memory-process-empty">{t('memoryManagementNoRunningProcesses')}</p>;

  return (
    <table aria-label={label}>
      <thead>
        <tr>
          <th scope="col">{t('memoryManagementProcessName')}</th>
          <th scope="col">{t('memoryManagementProcessId')}</th>
          <th scope="col">{t('memoryManagementProcessMemory')}</th>
        </tr>
      </thead>
      <tbody>
        {processes.map(({ pid, name, workingSetBytes }) => (
          <tr key={pid}>
            <td>{name || '—'}</td>
            <td>{pid}</td>
            <td>{formatMemory(workingSetBytes)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MemoryRow({
  label,
  reading,
  action,
  feedback,
  details,
}: {
  label: string;
  reading?: ReactNode;
  action: ReactNode;
  feedback?: CleanupFeedback;
  details?: {
    processes: readonly ChildProcessMemory[];
    expanded: boolean;
    onToggle: () => void;
  };
}) {
  const detailsId = useId();

  return (
    <li className="memory-row">
      {details ? (
        <button
          type="button"
          className="memory-process-toggle"
          aria-expanded={details.expanded}
          aria-controls={detailsId}
          onClick={details.onToggle}
        >
          <ChevronRightIcon aria-hidden="true" />
          <span>{label}</span>
        </button>
      ) : (
        <span className="memory-row-label">{label}</span>
      )}
      {reading}
      {action}
      {details && (
        <div id={detailsId} className="memory-process-details" hidden={!details.expanded}>
          {details.expanded && <ProcessDetails label={label} processes={details.processes} />}
        </div>
      )}
      <CleanupFeedbackMessage feedback={feedback} />
    </li>
  );
}

async function releaseInterfaceCache(): Promise<CleanupFeedback> {
  // Drop the Markdown results before Electron requests renderer memory pressure.
  const [markdown, desktop] = await Promise.allSettled([
    Promise.resolve().then(clearMarkdownRenderCache),
    Promise.resolve().then(() => window.electron.memoryManagement.releaseDesktopCache()),
  ]);
  if (desktop.status === 'fulfilled') {
    return { text: markdown.status === 'fulfilled'
      ? countMessage('memoryManagementCacheReleaseRequested', markdown.value)
      : t('memoryManagementCacheReleaseInterfaceOnly') };
  }
  if (markdown.status === 'fulfilled') {
    return { text: countMessage('memoryManagementCacheReleaseMarkdownOnly', markdown.value) };
  }
  return { text: t('memoryManagementCacheReleaseFailed'), failed: true };
}

async function stopPython(): Promise<CleanupFeedback> {
  try {
    const { stopped, remaining } = await window.electron.memoryManagement.stopBundledPython();
    const messages = [
      stopped && countMessage('memoryManagementPythonStopped', stopped),
      remaining && countMessage('memoryManagementPythonUnconfirmed', remaining),
    ].filter(Boolean);
    return { text: messages.join(' ') || t('memoryManagementNoBundledPython'), failed: Boolean(remaining) };
  } catch {
    return { text: t('memoryManagementPythonStopFailed'), failed: true };
  }
}

async function trim(scope: WorkingSetCleanupScope): Promise<CleanupFeedback> {
  try {
    const { accepted, failed } = await window.electron.memoryManagement.trimWorkingSets(scope);
    const messages = [
      accepted && countMessage('memoryManagementTrimRequested', accepted),
      failed && countMessage('memoryManagementTrimUnconfirmed', failed),
    ].filter(Boolean);
    return { text: messages.join(' ') || t('memoryManagementNoChildren'), failed: Boolean(failed) };
  } catch {
    return { text: t('memoryManagementTrimFailed'), failed: true };
  }
}

export default function MemoryManagementPage({
  cleanupController,
  sidebarTabCleanup,
  visible = true,
}: {
  cleanupController?: MemoryManagementCleanup;
  sidebarTabCleanup?: SidebarTabCleanupAccess;
  visible?: boolean;
}) {
  const overviewId = useId();
  const processesId = useId();
  const interfaceId = useId();
  const ownerDocument = useOwnerDocument();
  const [cleanup] = useState(() => cleanupController ?? createMemoryManagementCleanup());
  const { active: activeCleanup, feedback, completed } = useSyncExternalStore(
    cleanup.subscribe,
    cleanup.getSnapshot,
  );
  const [snapshot, setSnapshot] = useState<MemorySnapshot>();
  const [loading, setLoading] = useState(false);
  const [sampleFailed, setSampleFailed] = useState(false);
  const [expandedProcesses, setExpandedProcesses] = useState<Partial<Record<EngineChildProcessKind, boolean>>>({});
  const sampleRevision = useRef(0);

  const refresh = useCallback(() => {
    const id = ++sampleRevision.current;
    setLoading(true);
    setSampleFailed(false);
    void (async () => {
      try {
        const value = await cleanup.sample();
        if (sampleRevision.current === id) setSnapshot(value);
      } catch {
        if (sampleRevision.current === id) setSampleFailed(true);
      } finally {
        if (sampleRevision.current === id) setLoading(false);
      }
    })();
  }, [cleanup]);

  useEffect(() => {
    if (visible && activeCleanup === undefined) refresh();
  }, [activeCleanup, completed, refresh, visible]);

  useEffect(() => () => {
    sampleRevision.current += 1;
  }, []);

  if (!visible) return null;

  const supportsProcessCleanup = window.electron?.platform === 'win32';

  const closeSidebar = async (scope: SidebarTabCleanupScope): Promise<CleanupFeedback> => {
    const unavailable = { text: t('memoryManagementSidebarUnavailable'), failed: true };
    try {
      const result = await sidebarTabCleanup?.(scope, ownerDocument);
      if (!result) return unavailable;
      if (result.closed === 0 && result.remaining === 0) {
        return { text: t('memoryManagementSidebarNoTabs') };
      }
      const closed = countMessage('memoryManagementSidebarClosed', result.closed);
      const remaining = countMessage('memoryManagementSidebarRemaining', result.remaining);
      return { text: result.remaining ? closed + ' ' + remaining : closed };
    } catch {
      return unavailable;
    }
  };

  const cleanAll = () => {
    const steps: CleanupStep[] = [[CleanupTarget.Cache, releaseInterfaceCache]];
    if (supportsProcessCleanup) {
      steps.push([WorkingSetCleanupScope.Children, () => trim(WorkingSetCleanupScope.Children)]);
    }
    if (sidebarTabCleanup) steps.push([SidebarTabCleanupScope.All, () => closeSidebar(SidebarTabCleanupScope.All)]);
    void cleanup.run(CleanupTarget.All, ...steps);
  };

  const cleanupButton = (label: string, step: CleanupStep, disabled = false, title?: string) => {
    const [target] = step;
    const busy = activeCleanup === target;
    return (
      <button
        type="button"
        className="memory-row-button"
        aria-label={t(label)}
        aria-busy={busy}
        disabled={disabled || activeCleanup !== undefined}
        title={title}
        onClick={() => void cleanup.run(target, step)}
      >
        {t(busy ? 'memoryManagementCleaning' : 'memoryManagementClean')}
      </button>
    );
  };

  const engine = supportsProcessCleanup ? snapshot?.engine : null;
  const engineBytes = engine
    ? engine.workingSetBytes + Object.values(engine.children).reduce((sum, group) => sum + group.workingSetBytes, 0)
    : 0;
  const total = snapshot && snapshot.desktop.workingSetBytes + engineBytes;
  const partial = snapshot?.engineProcessPresent && !engine;
  const engineUnavailable = snapshot && !engine && t(
    !supportsProcessCleanup
      ? 'memoryManagementEngineWindowsOnly'
      : partial ? 'memoryManagementReadingUnavailable' : 'memoryManagementEngineUnavailable',
  );
  const coreProcess = <span className="memory-core-process">{t('memoryManagementCoreProcess')}</span>;
  const cleaningAll = activeCleanup === CleanupTarget.All;

  return (
    <section className="memory-management" aria-labelledby={overviewId}>
      <header className="memory-toolbar">
        <div className="memory-toolbar-reading">
          <h4 id={overviewId}>{t(partial ? 'memoryManagementMeasured' : 'memoryManagementAppUsage')}</h4>
          <strong title={t('memoryManagementWorkingSet')}>
            {total === undefined ? '—' : formatMemory(total)}
          </strong>
        </div>
        <div className="memory-toolbar-actions">
          <button
            type="button"
            className="memory-refresh"
            aria-busy={loading}
            disabled={loading || activeCleanup !== undefined}
            onClick={refresh}
          >
            <ArrowPathIcon aria-hidden="true" />
            {t(snapshot && loading ? 'memoryManagementRefreshing' : 'memoryManagementRefresh')}
          </button>
          <button
            type="button"
            className="memory-clean-all"
            aria-busy={cleaningAll}
            disabled={activeCleanup !== undefined}
            title={t(supportsProcessCleanup ? 'memoryManagementCleanAllHint' : 'memoryManagementCleanAllInterfaceHint')}
            onClick={cleanAll}
          >
            <BoltIcon aria-hidden="true" />
            {t(cleaningAll ? 'memoryManagementCleaning' : 'memoryManagementCleanAll')}
          </button>
        </div>
      </header>
      {(!snapshot || sampleFailed) && (
        <p className={sampleFailed ? 'memory-sample-feedback text-danger' : 'memory-sample-feedback text-secondary'}
          role={sampleFailed ? 'alert' : 'status'}
        >
          {t(sampleFailed
            ? snapshot ? 'memoryManagementRefreshFailed' : 'memoryManagementSampleFailed'
            : activeCleanup === undefined ? 'memoryManagementSampling' : 'memoryManagementCleaning')}
        </p>
      )}

      <div className="memory-groups">
        <section className="memory-group memory-group-processes" aria-labelledby={processesId}>
          <h5 id={processesId}><CpuChipIcon aria-hidden="true" />{t('memoryManagementProcesses')}</h5>
          <ul>
            <MemoryRow
              label={t('memoryManagementDesktop')}
              reading={<ProcessReading group={snapshot?.desktop} />}
              action={coreProcess}
            />
            <MemoryRow
              label={t('memoryManagementGateway')}
              reading={<ProcessReading
                group={engine ? { count: 1, workingSetBytes: engine.workingSetBytes } : undefined}
                unavailable={engineUnavailable || undefined}
              />}
              action={snapshot?.engineProcessPresent ? coreProcess : <span className="memory-core-process">—</span>}
            />
            {engine && childRows.map(row => {
              const { kind, label, button } = row;
              const group = engine.children[kind];
              const action = kind === EngineChildProcessKind.BundledPython ? stopPython : () => trim(kind);
              return (
                <MemoryRow
                  key={kind}
                  label={t(label)}
                  reading={<ProcessReading group={group} />}
                  action={cleanupButton(button, [kind, action], !group.count, 'hint' in row ? t(row.hint) : undefined)}
                  feedback={feedback[kind]}
                  details={{
                    processes: group.processes,
                    expanded: expandedProcesses[kind] ?? false,
                    onToggle: () => setExpandedProcesses(previous => ({ ...previous, [kind]: !previous[kind] })),
                  }}
                />
              );
            })}
          </ul>
          {feedback[WorkingSetCleanupScope.Children] && (
            <div className="memory-group-feedback">
              <CleanupFeedbackMessage feedback={feedback[WorkingSetCleanupScope.Children]} />
            </div>
          )}
        </section>

        <section className="memory-group" aria-labelledby={interfaceId}>
          <h5 id={interfaceId}><RectangleGroupIcon aria-hidden="true" />{t('memoryManagementInterface')}</h5>
          <ul>
            <MemoryRow
              label={t('memoryManagementUiCache')}
              action={cleanupButton('memoryManagementRelease', [CleanupTarget.Cache, releaseInterfaceCache])}
              feedback={feedback[CleanupTarget.Cache]}
            />
            {sidebarTabCleanup && sidebarRows.map(row => (
              <MemoryRow
                key={row.scope}
                label={t(row.label)}
                action={cleanupButton(
                  row.button,
                  [row.scope, () => closeSidebar(row.scope)],
                  false,
                  'hint' in row ? t(row.hint) : undefined,
                )}
                feedback={feedback[row.scope]}
              />
            ))}
          </ul>
        </section>
      </div>
    </section>
  );
}
