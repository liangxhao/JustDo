import {
  ArchiveBoxIcon,
  ArrowPathIcon,
  ArrowUturnLeftIcon,
  CheckCircleIcon,
  CheckIcon,
  ClockIcon,
  DocumentPlusIcon,
  DocumentTextIcon,
  EyeIcon,
  InboxIcon,
  PencilSquareIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
  UserIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { MAIN_USER_AGENT_ID } from '@shared/agents/agents';
import type {
  SkillWorkshopApplyDraftInput,
  SkillWorkshopChange,
  SkillWorkshopDraftPreview,
  SkillWorkshopDraftPreviewContext,
  SkillWorkshopFile,
  SkillWorkshopInventory,
  SkillWorkshopResult,
} from '@shared/plugins/skillWorkshop';
import {
  SkillWorkshopAction,
  SkillWorkshopActor,
  SkillWorkshopMode,
} from '@shared/plugins/skillWorkshop';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';
import Modal from '@/shared/components/ui/Modal';

import SkillWorkshopDraftFiles, { isDraftPreviewUnavailable } from './SkillWorkshopDraftFiles';

const t = (key: string) => i18nService.t(key);
class WorkshopRequestError extends Error {
  constructor(key: string, readonly detail?: string) {
    super(key);
  }
}
const unwrap = <T,>(result: SkillWorkshopResult<T>): T => {
  if (!result.success) throw new WorkshopRequestError(result.error, result.detail);
  return result.value;
};
const errorText = (error: unknown) => {
  const key = error instanceof Error ? error.message : '';
  const message = t(key.startsWith('skillWorkshop') ? key : 'skillWorkshopUnavailable');
  return error instanceof WorkshopRequestError && error.detail
    ? message + '\n' + error.detail : message;
};
const button =
  'rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50 disabled:cursor-not-allowed';
const iconButton =
  'flex h-8 w-8 items-center justify-center rounded-md text-secondary hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50 disabled:cursor-not-allowed';
const listButton =
  'block w-full rounded-md px-3 py-2.5 text-left text-sm hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50 disabled:cursor-not-allowed';

const actionAppearance = {
  [SkillWorkshopAction.Create]: {
    Icon: PlusIcon,
    color: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  },
  [SkillWorkshopAction.Patch]: {
    Icon: PencilSquareIcon,
    color: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  },
  [SkillWorkshopAction.WriteFile]: {
    Icon: DocumentPlusIcon,
    color: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  },
  [SkillWorkshopAction.RemoveFile]: {
    Icon: TrashIcon,
    color: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
  },
  [SkillWorkshopAction.Archive]: {
    Icon: ArchiveBoxIcon,
    color: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  },
  [SkillWorkshopAction.Restore]: {
    Icon: ArrowUturnLeftIcon,
    color: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400',
  },
};

function ActionIcon({ action }: { action: SkillWorkshopChange['action'] }) {
  const { Icon, color } = actionAppearance[action];
  const label = t('skillWorkshopAction.' + action);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ' + color}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

const shortDateFormat = new Intl.DateTimeFormat(undefined, {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const shortDate = (timestamp: number) => {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? date.toLocaleString() : shortDateFormat.format(date);
};
const primaryDraftPath = 'SKILL.md';
type SkillSelection = { name: string; versionId?: string; draftId?: never };
type DraftSelection = { name: string; draftId: string; versionId?: never };
type Selection = SkillSelection | DraftSelection;
type DraftObservation = SkillWorkshopApplyDraftInput['files'][number] & { unavailable: boolean };
type DisplayedSelection =
  | { selection: SkillSelection; file: SkillWorkshopFile }
  | { selection: DraftSelection; draft: SkillWorkshopDraftPreview; reviewedFiles: DraftObservation[] }
  | { selection: DraftSelection; draft: null; reviewedFiles?: never };
type ReadOptions = {
  filePath?: string;
  preserveFeedback?: boolean;
  reviewedFiles?: DraftObservation[];
  context?: SkillWorkshopDraftPreviewContext;
};
const DraftDecision = {
  Apply: 'applyDraft',
  Discard: 'discardDraft',
} as const;
type DraftDecision = (typeof DraftDecision)[keyof typeof DraftDecision];
type Confirmation = typeof SkillWorkshopAction.Archive | typeof SkillWorkshopAction.Restore | DraftDecision;
interface Props {
  onSkillsChanged: () => Promise<boolean>;
}

/** Reads only while open; native files and history remain authoritative. */
export default function SkillWorkshopPanel(props: Props) {
  const [open, setOpen] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const close = () => {
    setOpen(false);
    launcher.current?.focus();
  };
  return (
    <>
      <button
        ref={launcher}
        type="button"
        className="inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <SparklesIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
        {t('skillWorkshopTitle')}
      </button>
      {open &&
        createPortal(
          <Modal
            onClose={close}
            closeOnBackdrop={false}
            className="w-[min(1040px,94vw)] max-h-[88vh] overflow-y-auto rounded-xl border border-border bg-surface shadow-2xl"
          >
            <WorkshopDialog {...props} onClose={close} titleId={titleId} />
          </Modal>,
          document.body,
        )}
    </>
  );
}

function WorkshopDialog({
  onSkillsChanged,
  onClose,
  titleId,
}: Props & { onClose: () => void; titleId: string }) {
  const dialog = useRef<HTMLDivElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const discardButton = useRef<HTMLButtonElement>(null);
  const cancelReviewButton = useRef<HTMLButtonElement>(null);
  const returnToReviewAction = useRef<DraftDecision | null>(null);
  const mounted = useRef(false);
  const mutation = useRef(false);
  const initialSelection = useRef(true);
  const generation = useRef(0);
  const refreshing = useRef<number | null>(null);
  const readGeneration = useRef(0);
  const pendingDraftRead = useRef<{ token: number; draftId: string; filePath: string } | null>(null);
  const historyGeneration = useRef(0);
  const [inventory, setInventory] = useState<SkillWorkshopInventory | null>(null);
  const [changes, setChanges] = useState<SkillWorkshopChange[] | null>(null);
  const [displayed, setDisplayed] = useState<DisplayedSelection | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [inventoryReadFailed, setInventoryReadFailed] = useState(false);
  const [historyReadFailed, setHistoryReadFailed] = useState(false);
  const [notice, setNotice] = useState('');
  const selection = displayed?.selection;
  const file = displayed && 'file' in displayed ? displayed.file : null;
  const selectedDraft = displayed && 'draft' in displayed ? displayed : null;
  const draft = selectedDraft?.draft;
  const reviewedFiles = selectedDraft?.reviewedFiles;
  const drafts = inventory?.drafts ?? [];
  const invalidateReads = useCallback(() => {
    generation.current++;
    readGeneration.current++;
    historyGeneration.current++;
  }, []);

  const read = useCallback(async (
    next: Selection,
    { filePath = primaryDraftPath, preserveFeedback = false, reviewedFiles: previouslyReviewed, context }: ReadOptions = {},
  ) => {
    const pending = pendingDraftRead.current;
    if (pending?.token === readGeneration.current && pending.draftId === next.draftId &&
      pending.filePath === filePath) return;
    const token = ++readGeneration.current;
    if (next.draftId !== undefined) pendingDraftRead.current = { token, draftId: next.draftId, filePath };
    // Keep the committed identity and document together until the replacement is ready.
    // Removing the document here collapses the centered dialog during every read.
    setConfirm(null);
    setReason('');
    if (!preserveFeedback) {
      setError('');
      setNotice('');
    }
    setReading(true);
    try {
      const api = window.electron.skillWorkshop;
      if (next.draftId === undefined) {
        const selectedFile = unwrap(await api.read({ agentId: MAIN_USER_AGENT_ID, ...next, filePath }));
        if (mounted.current && token === readGeneration.current) setDisplayed({ selection: next, file: selectedFile });
      } else {
        const preview = unwrap(await api.previewDraft({
          agentId: MAIN_USER_AGENT_ID, ...next, filePath, ...(context ? { context } : {}),
        }));
        if (!mounted.current || token !== readGeneration.current) return;
        const observed = previouslyReviewed?.filter(item => item.filePath !== filePath) ?? [];
        observed.push({
          filePath: preview.filePath,
          fingerprint: preview.fingerprint,
          unavailable: isDraftPreviewUnavailable(preview),
        });
        setDisplayed({ selection: next, draft: preview, reviewedFiles: observed });
      }
    } catch (failure) {
      if (mounted.current && token === readGeneration.current) {
        // Discard is bound to the pending draft identity and does not need readable files.
        if (next.draftId !== undefined && (!context || (failure instanceof WorkshopRequestError &&
          failure.message === 'skillWorkshopDraftStale'))) {
          setDisplayed({ selection: next, draft: null });
        }
        setError(previous => [previous, errorText(failure)].filter(Boolean).join('\n'));
      }
    } finally {
      if (pendingDraftRead.current?.token === token) pendingDraftRead.current = null;
      if (mounted.current && token === readGeneration.current) setReading(false);
    }
  }, []);

  const refresh = useCallback(async (previousRoot?: string) => {
    const token = ++generation.current;
    refreshing.current = token;
    readGeneration.current++;
    setDisplayed(null);
    setReading(false);
    setConfirm(null);
    setLoading(true);
    setError('');
    setInventoryReadFailed(false);
    const isCurrent = () => mounted.current && token === generation.current;
    const refreshHistory = () => {
      const historyToken = ++historyGeneration.current;
      setHistoryReadFailed(false);
      setChanges(null);
      const currentHistory = () => mounted.current && historyToken === historyGeneration.current;
      void Promise.resolve()
        .then(() => window.electron.skillWorkshop.changes({ agentId: MAIN_USER_AGENT_ID, limit: 200 }))
        .then(unwrap)
        .then(
          recent => { if (currentHistory()) setChanges(recent); },
          () => { if (currentHistory()) setHistoryReadFailed(true); },
        );
    };
    if (previousRoot === undefined) refreshHistory();
    const next = await Promise.resolve()
      .then(() => window.electron.skillWorkshop.list(MAIN_USER_AGENT_ID))
      .then(unwrap)
      .catch(() => null);
    if (refreshing.current === token) refreshing.current = null;
    if (!isCurrent()) return null;
    if (previousRoot !== undefined && next?.root !== previousRoot) {
      if (next) refreshHistory();
      else {
        historyGeneration.current++;
        setChanges(null);
        setHistoryReadFailed(false);
      }
    }
    setInventory(next);
    setInventoryReadFailed(next === null);
    setLoading(false);
    if (next && initialSelection.current) {
      initialSelection.current = false;
      if (next.skills[0]) void read({ name: next.skills[0].name });
    }
    return next;
  }, [read]);

  useEffect(() => {
    mounted.current = true;
    dialog.current?.focus();
    void refresh();
    const onFocus = () => {
      if (!mutation.current && refreshing.current === null) void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      mounted.current = false;
      invalidateReads();
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh, invalidateReads]);

  useEffect(() => {
    if (confirm === DraftDecision.Apply || confirm === DraftDecision.Discard) {
      cancelReviewButton.current?.focus();
      return;
    }
    if (returnToReviewAction.current) {
      const button = returnToReviewAction.current === DraftDecision.Apply ? applyButton : discardButton;
      returnToReviewAction.current = null;
      button.current?.focus();
    }
    if (document.activeElement === document.body) dialog.current?.focus();
  }, [selection, confirm, busy]);

  const cancelDraftDecision = () => {
    if (confirm !== DraftDecision.Apply && confirm !== DraftDecision.Discard) return;
    returnToReviewAction.current = confirm;
    setConfirm(null);
  };

  const mutate = async () => {
    if (mutation.current || reading || loading || !selection || !confirm) return;
    const selected = { ...selection };
    const kind = confirm;
    const isDraftDecision = kind === DraftDecision.Apply || kind === DraftDecision.Discard;
    if (isDraftDecision ? !selected.draftId : !file || selected.draftId !== undefined) return;
    if (kind === DraftDecision.Apply && !reviewedFiles) return;
    if (kind === SkillWorkshopAction.Restore && !selected.versionId) return;
    const previouslyLive = inventory?.skills.some(skill => skill.name === selected.name);
    mutation.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    readGeneration.current++;
    if (!isDraftDecision) setDisplayed(null);
    setConfirm(null);
    try {
      let confirmed = false;
      let applied: SkillWorkshopChange | undefined;
      let failure: unknown;
      try {
        const api = window.electron.skillWorkshop;
        const target = { agentId: MAIN_USER_AGENT_ID, name: selected.name };
        if (kind === DraftDecision.Apply && reviewedFiles && selected.draftId !== undefined) {
          [applied] = unwrap(await api.applyDraft({
            ...target,
            draftId: selected.draftId,
            files: reviewedFiles.map(({ filePath, fingerprint }) => ({ filePath, fingerprint })),
          }));
        } else if (kind === DraftDecision.Discard && selected.draftId !== undefined) {
          unwrap(await api.discardDraft({ ...target, draftId: selected.draftId }));
        } else if (kind === SkillWorkshopAction.Archive) {
          unwrap(await api.archive({
            ...target,
            ...(reason.trim() ? { reason: reason.trim() } : {}),
          }));
        } else if (selected.versionId !== undefined) {
          unwrap(await api.restore({ ...target, versionId: selected.versionId }));
        } else {
          return;
        }
        confirmed = true;
      } catch (error) {
        failure = error;
      }
      if (!mounted.current) return;
      if (confirmed && (kind === DraftDecision.Discard || (kind === DraftDecision.Apply && !applied && draft?.context.live))) {
        // The native receipt consumed this draft without changing a skill or its history.
        setInventory(current => current?.drafts
          ? { ...current, drafts: current.drafts.filter(item => item.id !== selected.draftId) }
          : current);
        setDisplayed(null);
        setNotice(t(kind === DraftDecision.Discard ? 'skillWorkshopDraftDiscarded' : 'skillWorkshopDraftUnchanged'));
        return;
      }
      const code = failure instanceof WorkshopRequestError ? failure.message : undefined;
      const refusal = code !== undefined && [
        'skillWorkshopChangeRejected', 'skillWorkshopChangeNotSent', 'skillWorkshopDraftStale',
        'skillWorkshopDraftReviewNotSent', 'skillWorkshopBusy', 'skillWorkshopInvalidInput', 'skillWorkshopMainOnly',
      ].includes(code);
      const draftResultUnknown = isDraftDecision && !confirmed && !refusal;
      const refreshProductSkills = isDraftDecision && kind === DraftDecision.Apply && (confirmed || draftResultUnknown);
      const draftSkillsRefresh = refreshProductSkills ? onSkillsChanged().catch(() => false) : undefined;
      const shouldRefresh = !isDraftDecision || refreshProductSkills || draftResultUnknown || code === 'skillWorkshopDraftStale';
      const refreshed = shouldRefresh
        ? await refresh(!isDraftDecision || refreshProductSkills ? undefined : inventory?.root)
        : undefined;
      if (!mounted.current) return;
      const liveNow = refreshed?.skills.some(skill => skill.name === selected.name);
      const archivedNow = !liveNow && refreshed?.archived.some(
        skill => skill.name === selected.name && !skill.live && skill.versions.length > 0,
      );
      const observedArchive = kind === SkillWorkshopAction.Archive && archivedNow && !refusal;
      const liveStateChanged = liveNow !== undefined && previouslyLive !== undefined && liveNow !== previouslyLive;
      const warnings: string[] = [];
      if (confirmed) {
        if (draft && applied && applied.action !== (draft.context.live ? SkillWorkshopAction.WriteFile : SkillWorkshopAction.Create)) {
          warnings.push(t('skillWorkshopDraftAppliedAfterChange'));
        }
        setNotice(t(kind === DraftDecision.Apply ? applied ? 'skillWorkshopDraftApplied' : 'skillWorkshopDraftUnchanged'
          : kind === SkillWorkshopAction.Archive ? 'skillWorkshopArchiveDone' : 'skillWorkshopRestoreDone'));
      } else if (observedArchive) {
        setNotice(t('skillWorkshopObservedArchive'));
        if (failure instanceof WorkshopRequestError && failure.detail) {
          warnings.push(errorText(failure));
        }
      } else if (draftResultUnknown) {
        warnings.push(t('skillWorkshopDraftResultUnknown'));
        if (failure instanceof WorkshopRequestError) {
          if (failure.message !== 'skillWorkshopChangeFailed') warnings.push(errorText(failure));
          else if (failure.detail) warnings.push(failure.detail);
        }
      } else {
        warnings.push(errorText(failure));
        if (!isDraftDecision) {
          const currentState = liveNow ? t('skillWorkshopObservedLive')
            : archivedNow ? t('skillWorkshopObservedArchive') : undefined;
          if (currentState) warnings.push(currentState);
        }
      }
      const refreshLibrarySkills = !isDraftDecision && (confirmed || observedArchive || liveStateChanged);
      const skillsUpdated = draftSkillsRefresh ?? (refreshLibrarySkills ? onSkillsChanged().catch(() => false) : true);
      if (!await skillsUpdated) {
        warnings.push(t('skillWorkshopRefreshAfterChangeFailed'));
      }
      if (!mounted.current) return;
      setError(warnings.join('\n'));
      if (confirmed && kind === DraftDecision.Apply && liveNow) {
        void read({ name: selected.name }, { preserveFeedback: true });
      }
    } finally {
      mutation.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const live =
    !!selection &&
    !selection.versionId &&
    !selection.draftId &&
    inventory?.skills.some(skill => skill.name === selection.name);
  const errors = [
    error,
    inventoryReadFailed && t('skillWorkshopInventoryReadFailed'),
    historyReadFailed && t('skillWorkshopChangesReadFailed'),
  ].filter(Boolean).join('\n');
  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="text-foreground outline-none"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (confirm === DraftDecision.Apply || confirm === DraftDecision.Discard) {
            cancelDraftDecision();
            return;
          }
          if (!mutation.current) onClose();
        }
        if (event.key !== 'Tab') return;
        const items = dialog.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
        );
        if (!items?.length) {
          event.preventDefault();
          return;
        }
        const first = items[0],
          last = items[items.length - 1];
        if (
          event.shiftKey &&
          (document.activeElement === first || document.activeElement === dialog.current)
        ) {
          event.preventDefault();
          last.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last || document.activeElement === dialog.current)
        ) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <header className="sticky top-0 z-10 flex items-center justify-between gap-6 border-b border-border bg-surface px-6 py-3">
        <h2 id={titleId} className="text-lg font-semibold tracking-tight">
          {t('skillWorkshopTitle')}
        </h2>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            className={iconButton}
            aria-label={t('skillWorkshopRefresh')}
            title={t('skillWorkshopRefresh')}
            disabled={busy || loading}
            onClick={() => void refresh()}
          >
            <ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={iconButton}
            aria-label={t('skillWorkshopClose')}
            title={t('skillWorkshopClose')}
            disabled={busy}
            onClick={onClose}
          >
            <XMarkIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="space-y-5 px-6 pb-5 pt-5">
        {loading && <p role="status">{t('skillWorkshopLoading')}</p>}
        {notice && (
          <p role="status" className="text-sm text-primary">
            {notice}
          </p>
        )}
        {errors && (
          <p
            role="alert"
            className="whitespace-pre-wrap rounded-lg border border-red-500/30 p-3 text-sm text-red-500"
          >
            {errors}
          </p>
        )}
        <div className="grid items-start gap-6 md:grid-cols-[224px_minmax(0,1fr)]">
          <aside className="max-h-[52vh] space-y-6 overflow-y-auto md:border-r md:border-border md:pr-5 max-md:border-b max-md:border-border max-md:pb-4">
            {inventory?.drafts && (drafts.length > 0 || inventory.mode === SkillWorkshopMode.Propose) && (
              <section className="space-y-2">
                <h3 className="flex items-center gap-2 px-3 text-xs font-medium text-secondary">
                  <InboxIcon className="h-4 w-4 text-blue-500" aria-hidden="true" />
                  {t('skillWorkshopPendingDrafts')}
                  <span className="ml-auto rounded bg-blue-500/10 px-1.5 tabular-nums text-primary">
                    {drafts.length}
                  </span>
                </h3>
                {drafts.map(item => {
                  const isUpdate = inventory?.skills.some(skill => skill.name === item.skillName);
                  const selected = selection?.draftId === item.id;
                  const Icon = isUpdate ? PencilSquareIcon : PlusIcon;
                  const action = t(isUpdate ? 'skillWorkshopUpdateDraft' : 'skillWorkshopNewDraft');
                  const date = shortDate(item.createdAtMs);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={listButton + ' flex items-start gap-2 ' + (selected ? 'bg-blue-500/10' : '')}
                      aria-label={item.skillName + ' · ' + action + ' · ' + date}
                      aria-pressed={selected}
                      disabled={busy || loading}
                      title={action}
                      onClick={() => {
                        if (!reading && selected && draft?.filePath === primaryDraftPath) return;
                        void read({ name: item.skillName, draftId: item.id }, selected && draft
                          ? { reviewedFiles, context: draft.context }
                          : undefined);
                      }}
                    >
                      <Icon
                        className={'mt-0.5 h-4 w-4 shrink-0 ' + (isUpdate ? 'text-blue-500' : 'text-emerald-500')}
                        aria-hidden="true"
                      />
                      <span className="min-w-0">
                        <span className="block break-words font-medium">{item.skillName}</span>
                        <span className="block text-xs tabular-nums text-secondary">{date}</span>
                      </span>
                    </button>
                  );
                })}
              </section>
            )}
            <section className="space-y-2">
              <h3 className="flex items-center gap-2 px-3 text-xs font-medium text-secondary">
                <SparklesIcon className="h-4 w-4 text-blue-500" aria-hidden="true" />
                {t('skillWorkshopCurrent')}
              </h3>
              {inventory?.skills.length === 0 && (
                <p className="text-sm text-secondary">{t('skillWorkshopNoSkills')}</p>
              )}
              {inventory?.skills.map(skill => (
                <button
                  key={skill.name}
                  type="button"
                  className={
                    listButton +
                    ' ' +
                    (selection?.name === skill.name && !selection.versionId && !selection.draftId
                      ? 'bg-blue-500/10 text-foreground'
                      : 'text-secondary')
                  }
                  aria-pressed={selection?.name === skill.name && !selection.versionId && !selection.draftId}
                  disabled={busy || loading}
                  onClick={() => void read({ name: skill.name })}
                >
                  <span className="block break-words font-medium text-foreground">
                    {skill.name}
                  </span>
                  <span
                    className="mt-1 line-clamp-2 text-xs leading-5 text-secondary"
                    title={skill.description}
                  >
                    {skill.description}
                  </span>
                  {skill.useCount !== undefined && (
                    <span className="block text-xs text-secondary">
                      {t('skillWorkshopUseCount')} {skill.useCount}
                    </span>
                  )}
                </button>
              ))}
            </section>
            <section className="space-y-2">
              <h3 className="flex items-center gap-2 px-3 text-xs font-medium text-secondary">
                <ClockIcon className="h-4 w-4 text-violet-500" aria-hidden="true" />
                {t('skillWorkshopVersions')}
              </h3>
              {inventory?.archived.map(skill => (
                <details key={skill.name} className="px-3 py-1">
                  <summary className="cursor-pointer break-words text-xs leading-6 text-secondary focus-visible:outline-primary">
                    {skill.name}
                    <span
                      role="img"
                      aria-label={t(
                        skill.live ? 'skillWorkshopStillLive' : 'skillWorkshopArchived',
                      )}
                      title={t(skill.live ? 'skillWorkshopStillLive' : 'skillWorkshopArchived')}
                      className={
                        'ml-2 inline-flex align-middle ' +
                        (skill.live
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400')
                      }
                    >
                      {skill.live ? (
                        <CheckCircleIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ArchiveBoxIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </span>
                  </summary>
                  <ul className="mt-2 space-y-2">
                    {skill.versions.map(version => (
                      <li key={version.id}>
                        <button
                          type="button"
                          disabled={busy || loading}
                          className={
                            listButton +
                            ' flex items-center gap-2 !px-2 ' +
                            (selection?.name === skill.name && selection.versionId === version.id
                              ? 'bg-violet-500/10'
                              : '')
                          }
                          aria-pressed={
                            selection?.name === skill.name && selection.versionId === version.id
                          }
                          aria-label={
                            new Date(version.createdAtMs).toLocaleString() +
                            ' · ' +
                            t('skillWorkshopAction.' + version.action) +
                            ' · ' +
                            version.id
                          }
                          title={
                            new Date(version.createdAtMs).toLocaleString() +
                            '\n' +
                            t('skillWorkshopAction.' + version.action) +
                            '\n' +
                            version.id
                          }
                          onClick={() => void read({ name: skill.name, versionId: version.id })}
                        >
                          <ActionIcon action={version.action} />
                          <span className="text-xs tabular-nums">
                            {shortDate(version.createdAtMs)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </section>
          </aside>
          <article className="relative min-w-0 overflow-hidden" aria-busy={reading}>
            {reading && (
              <p
                role="status"
                className={'pointer-events-none absolute rounded bg-surface px-2 py-1 text-xs text-secondary ' +
                  (selection?.draftId ? 'bottom-2 right-2' : 'right-0 top-0')}
              >
                {t('skillWorkshopFileLoading')}
              </p>
            )}
            {!selection && (
              <div className="flex min-h-52 flex-col items-center justify-center gap-3 px-6 py-8 text-center">
                <DocumentTextIcon className="h-7 w-7 text-secondary" aria-hidden="true" />
                <p className="max-w-xs text-xs leading-6 text-secondary">
                  {t(drafts.length > 0 ? 'skillWorkshopSelectDraftHint' : 'skillWorkshopSelectHint')}
                </p>
              </div>
            )}
            {selection?.draftId && (
              <>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="min-w-0 break-all text-lg font-semibold">{selection.name}</h3>
                  {!confirm && (
                    <div className="flex shrink-0 gap-1" role="group" aria-label={t('skillWorkshopDraftActions')}>
                      <button
                        ref={discardButton}
                        type="button"
                        className={iconButton + ' hover:!text-red-500'}
                        aria-label={t('skillWorkshopDiscardDraft')}
                        title={t('skillWorkshopDiscardDraft')}
                        disabled={busy || loading || reading}
                        onClick={() => setConfirm(DraftDecision.Discard)}
                      >
                        <TrashIcon className="h-4 w-4" aria-hidden="true" />
                      </button>
                      {reviewedFiles && (
                        <button
                          ref={applyButton}
                          type="button"
                          className={iconButton + ' bg-primary/10 !text-primary'}
                          aria-label={t('skillWorkshopApplyDraft')}
                          title={t('skillWorkshopApplyDraft')}
                          disabled={busy || loading || reading}
                          onClick={() => setConfirm(DraftDecision.Apply)}
                        >
                          <CheckIcon className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {draft?.context.summary && (
                  <p className="mt-1 break-words text-xs text-secondary">{draft.context.summary}</p>
                )}
                {(confirm === DraftDecision.Apply || confirm === DraftDecision.Discard) && (
                  <section
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1.5"
                    aria-label={t('skillWorkshopConfirmTitle')}
                  >
                    <p className="text-xs text-secondary">
                      {t(confirm === DraftDecision.Apply
                        ? draft?.context.live ? 'skillWorkshopApplyUpdateConfirm' : 'skillWorkshopApplyNewConfirm'
                        : 'skillWorkshopDiscardConfirm')}
                      {confirm === DraftDecision.Apply && draft && reviewedFiles &&
                        (reviewedFiles.length !== draft.context.files.length || reviewedFiles.some(item => item.unavailable)) && (
                        <> {t('skillWorkshopDraftPartialPreview')}</>
                      )}
                    </p>
                    <div className="ml-auto flex flex-wrap gap-2">
                      <button
                        ref={cancelReviewButton}
                        type="button"
                        className={button + ' !px-2 !py-1 !text-xs'}
                        disabled={busy || loading || reading}
                        onClick={cancelDraftDecision}
                      >
                        {t('skillWorkshopCancel')}
                      </button>
                      <button
                        type="button"
                        className={button + ' border-primary/40 bg-primary/10 !px-2 !py-1 !text-xs ' +
                          (confirm === DraftDecision.Apply ? 'text-primary' : 'text-red-500')}
                        disabled={busy || loading || reading}
                        onClick={() => void mutate()}
                      >
                        {t(confirm === DraftDecision.Apply ? 'skillWorkshopConfirmApply' : 'skillWorkshopConfirmDiscard')}
                      </button>
                    </div>
                  </section>
                )}
                {draft && (
                  <SkillWorkshopDraftFiles
                    key={selection.draftId}
                    draft={draft}
                    disabled={busy || loading || reading}
                    onFileChange={filePath => void read(selection, { filePath, reviewedFiles, context: draft.context })}
                  />
                )}
              </>
            )}
            {selection && !selection.draftId && (
              <>
                <div className="min-h-16 space-y-1 pb-4 pr-28">
                  <h3 className="break-all text-lg font-semibold">{selection.name}</h3>
                  <p className="break-all text-xs text-secondary">
                    {selection.versionId
                      ? t('skillWorkshopSavedVersion') + ' ' + selection.versionId
                      : t('skillWorkshopLiveVersion')}
                  </p>
                </div>
                {file && (
                  <div className="space-y-4">
                    <label className="flex flex-wrap items-center gap-2 text-sm text-secondary">
                      {t('skillWorkshopFile')}
                      <select
                        aria-label={t('skillWorkshopFile')}
                        className="min-w-0 max-w-full rounded-md border border-border bg-surface px-2 py-1.5 font-mono text-xs text-foreground focus-visible:outline-primary"
                        value={file.filePath}
                        disabled={busy || reading}
                        onChange={event => void read(selection, { filePath: event.target.value })}
                      >
                        {file.files.map(path => (
                          <option key={path} value={path}>
                            {path}
                          </option>
                        ))}
                      </select>
                    </label>
                    <pre className="h-[min(42vh,24rem)] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-background p-4 font-mono text-[13px] leading-6 select-text">
                      {file.content || t('skillWorkshopNoContent')}
                    </pre>
                    {!confirm && (
                      <div className="flex flex-wrap gap-2">
                        {live && (
                          <button
                            type="button"
                            className={button}
                            disabled={busy || loading || reading}
                            onClick={() => setConfirm(SkillWorkshopAction.Archive)}
                          >
                            {t('skillWorkshopArchive')}
                          </button>
                        )}
                        {selection.versionId && (
                          <button
                            type="button"
                            className={button}
                            disabled={busy || loading || reading}
                            onClick={() => setConfirm(SkillWorkshopAction.Restore)}
                          >
                            {t('skillWorkshopRestore')}
                          </button>
                        )}
                      </div>
                    )}
                    {confirm && (
                      <section
                        className="space-y-3 rounded-lg border border-primary/40 p-3"
                        aria-label={t('skillWorkshopConfirmTitle')}
                      >
                        <p className="text-sm">
                          {t(
                            confirm === 'archive'
                              ? 'skillWorkshopArchiveConfirm'
                              : 'skillWorkshopRestoreConfirm',
                          )}
                        </p>
                        <p className="text-xs leading-5 text-secondary">
                          {t('skillWorkshopConcurrencyHint')}
                        </p>
                        <p className="break-all text-xs">
                          {selection.name}
                          {selection.versionId ? ' · ' + selection.versionId : ''}
                        </p>
                        {confirm === 'archive' && (
                          <label className="block text-sm">
                            {t('skillWorkshopReason')}
                            <textarea
                              maxLength={1000}
                              value={reason}
                              onChange={event => setReason(event.target.value)}
                              className="mt-1 block w-full rounded border border-border bg-surface p-2"
                            />
                          </label>
                        )}
                        <button
                          type="button"
                          className={button + ' border-primary/40 bg-primary/10 text-primary'}
                          disabled={busy || loading || reading}
                          onClick={() => void mutate()}
                        >
                          {t('skillWorkshopConfirm')}
                        </button>
                        <button
                          type="button"
                          className={button + ' ml-2'}
                          disabled={busy}
                          onClick={() => setConfirm(null)}
                        >
                          {t('skillWorkshopCancel')}
                        </button>
                      </section>
                    )}
                  </div>
                )}
              </>
            )}
          </article>
        </div>
        <section className="space-y-2 border-t border-border pt-4" aria-busy={changes === null && !historyReadFailed}>
          <h3 className="flex items-center gap-2 text-xs font-medium text-secondary">
            <ClockIcon className="h-4 w-4 text-blue-500" aria-hidden="true" />
            {t('skillWorkshopChanges')}
            <span
              className="ml-auto rounded-full bg-blue-500/10 px-2 py-0.5 text-[11px] text-blue-600 dark:text-blue-400"
              title={t('skillWorkshopChangesHint')}
              tabIndex={0}
              aria-label={t('skillWorkshopChangesHint')}
            >
              {t('skillWorkshopChangesLimit')}
            </span>
          </h3>
          {changes?.length === 0 && (
            <p className="text-sm text-secondary">{t('skillWorkshopNoChanges')}</p>
          )}
          <ul className="max-h-44 divide-y divide-border overflow-y-auto">
            {changes?.map(change => (
              <li key={change.id} className="space-y-1.5 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <ActionIcon action={change.action} />
                  <span className="break-all font-medium">{change.skillName}</span>
                  <span
                    role="img"
                    aria-label={t('skillWorkshopActor.' + change.actor)}
                    title={t('skillWorkshopActor.' + change.actor)}
                    className="text-secondary"
                  >
                    {change.actor === SkillWorkshopActor.User ? (
                      <UserIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <SparklesIcon className="h-3.5 w-3.5 text-violet-500" aria-hidden="true" />
                    )}
                  </span>
                  {change.versionId && (
                    <button
                      type="button"
                      className="inline-flex shrink-0 items-center gap-1 rounded text-xs text-blue-600 hover:underline focus-visible:outline-primary disabled:opacity-50 disabled:cursor-not-allowed dark:text-blue-400"
                      aria-label={t('skillWorkshopBeforeChange')}
                      title={t('skillWorkshopBeforeChange')}
                      disabled={busy || loading}
                      onClick={() =>
                        void read({ name: change.skillName, versionId: change.versionId })
                      }
                    >
                      <EyeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      {t('skillWorkshopBeforeChangeShort')}
                    </button>
                  )}
                  <time
                    className="text-xs text-secondary sm:ml-auto"
                    dateTime={new Date(change.createdAtMs).toISOString()}
                    title={new Date(change.createdAtMs).toLocaleString()}
                  >
                    {shortDate(change.createdAtMs)}
                  </time>
                </div>
                <p className="break-words pl-10 text-xs leading-5 text-secondary">
                  {change.summary}
                </p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
