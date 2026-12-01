import { ArrowPathIcon, PencilSquareIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import {
  APP_SHORTCUT_ACTIONS,
  type AppShortcutAction,
  DEFAULT_GLOBAL_SHORTCUTS,
  DEFAULT_SHORTCUTS,
  formatShortcutInput,
  GLOBAL_SHORTCUT_ACTIONS,
  type GlobalShortcutAction,
  isSendShortcut,
  isWindowsAltGraphShortcut,
  resolveSendShortcut,
  SEND_SHORTCUTS,
  type SendShortcut,
  type ShortcutSettingsDraft,
  type ShortcutSettingsSnapshot,
  type ShortcutValidationError,
  supportsGlobalShortcuts,
  toGlobalAccelerator,
  validateShortcutSettings,
} from '@shared/app/shortcuts';
import {
  type KeyboardEvent,
  type MutableRefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import type { SettingsLeaveGuard } from '@/features/settings/Settings';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';
import Modal from '@/shared/components/ui/Modal';
import Tooltip from '@/shared/components/ui/Tooltip';
import { useDialogFocusTrap } from '@/shared/hooks/useDialogFocusTrap';

type ShortcutTarget =
  { scope: 'local'; action: AppShortcutAction } | { scope: 'global'; action: GlobalShortcutAction };

const shortcutLabelMap = {
  showApp: 'shortcutShowApp',
  newChat: 'newChat',
  search: 'search',
  settings: 'openSettings',
  sendMessage: 'sendMessageShortcut',
  terminal: 'shortcutTerminal',
  browser: 'shortcutBrowser',
  sideChat: 'shortcutSideChat',
  files: 'shortcutFiles',
  review: 'reviewTitle',
} as const;

const scopeLabelMap = {
  local: 'shortcutsInApp',
  global: 'shortcutsSystemWide',
} as const;

const formatKeyCap = (key: string, platform: string): string => {
  if (key === 'Plus') return '+';
  if (key === 'Cmd') return platform === 'darwin' ? '⌘' : platform === 'win32' ? 'Win' : 'Super';
  if (key === 'Alt' && platform === 'darwin') return 'Option';
  return key;
};

const formatSendShortcut = (shortcut: SendShortcut, platform: string): string => {
  const binding = resolveSendShortcut(shortcut, platform);
  return binding
    .split('+')
    .map(key => formatKeyCap(key, platform))
    .join(' + ');
};

const formatIssue = (issue: ShortcutValidationError): string => {
  if (issue.code === 'duplicate') {
    return i18nService
      .t('shortcutBindingConflict')
      .replace('{action}', i18nService.t(shortcutLabelMap[issue.conflictingAction]))
      .replace('{scope}', i18nService.t(scopeLabelMap[issue.conflictingScope]));
  }

  const messages = {
    invalid: 'shortcutInvalidBinding',
    altGraph: 'shortcutGlobalAltGraphUnsupported',
    unavailable: 'shortcutUnavailableBinding',
    unsupported: 'shortcutsSystemUnavailable',
    io: 'shortcutsSaveFailed',
  } as const;
  return i18nService.t(messages[issue.code]);
};

const secondaryButton =
  'rounded-lg border border-border px-3 py-1.5 text-sm text-foreground hover:bg-surface-raised disabled:opacity-50';
const shortcutIconButton =
  'inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:pointer-events-none disabled:opacity-40';
const primaryButton =
  'rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50';

function ShortcutLeaveDialog({
  onCancel,
  onDiscard,
  onSave,
  saving,
  saveDisabled,
}: {
  onCancel: () => void;
  onDiscard: () => void;
  onSave: () => void;
  saving: boolean;
  saveDisabled: boolean;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useDialogFocusTrap(dialog, cancel, titleId);

  return (
    <Modal
      onClose={onCancel}
      closeOnBackdrop={false}
      className="w-full max-w-md rounded-2xl border border-border bg-background p-5 shadow-modal"
    >
      <div
        ref={dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape' && !saving) {
            event.preventDefault();
            onCancel();
          }
        }}
      >
        <h3 id={titleId} className="text-base font-semibold text-foreground">
          {i18nService.t('shortcutsUnsaved')}
        </h3>
        <p id={descriptionId} className="mt-2 text-sm leading-6 text-secondary">
          {i18nService.t('shortcutsLeaveDescription')}
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            ref={cancel}
            type="button"
            className={secondaryButton}
            onClick={onCancel}
            disabled={saving}
          >
            {i18nService.t('cancel')}
          </button>
          <button type="button" className={secondaryButton} onClick={onDiscard} disabled={saving}>
            {i18nService.t('shortcutsDiscard')}
          </button>
          <button
            type="button"
            className={primaryButton}
            onClick={onSave}
            disabled={saveDisabled || saving}
          >
            {i18nService.t(saving ? 'saving' : 'shortcutsSaveAndContinue')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const getDraft = (settings: ShortcutSettingsSnapshot): ShortcutSettingsDraft => ({
  local: settings.local,
  global: settings.global,
});

const isSameTarget = (left: ShortcutTarget | null, right: ShortcutTarget): boolean =>
  left?.scope === right.scope && left.action === right.action;

type ActiveCapture = {
  target: ShortcutTarget;
  ready: boolean;
  candidate?: { key: string; binding: string };
};

type ShortcutLeaveRequest = {
  proceed: () => void;
  onCancel?: () => void;
};

export default function ShortcutsSettings({
  leaveGuardRef,
  visible = true,
}: {
  leaveGuardRef?: MutableRefObject<SettingsLeaveGuard | null>;
  visible?: boolean;
}) {
  const platform = window.electron.platform;
  const [saved, setSaved] = useState<ShortcutSettingsSnapshot | null>(null);
  const [draft, setDraft] = useState<ShortcutSettingsDraft | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saveIssue, setSaveIssue] = useState<ShortcutValidationError | null>(null);
  const [captureIssue, setCaptureIssue] = useState<{
    target: ShortcutTarget;
    message: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [savedFeedback, setSavedFeedback] = useState(false);
  const [capturing, setCapturing] = useState<{ target: ShortcutTarget; preview?: string } | null>(
    null,
  );
  const [pendingLeave, setPendingLeave] = useState<ShortcutLeaveRequest | null>(null);
  const activeCapture = useRef<ActiveCapture | null>(null);
  const captureQueue = useRef(Promise.resolve());
  const labelsId = useId();

  useEffect(() => {
    let cancelled = false;
    void window.electron.shortcuts.getSettings().then(
      settings => {
        if (cancelled) return;
        setSaved(settings);
        setDraft(getDraft(settings));
      },
      () => {
        if (!cancelled) setLoadError(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  const finishCapture = useCallback((updateView = true) => {
    if (!activeCapture.current) return;
    activeCapture.current = null;
    if (updateView) setCapturing(null);
    captureQueue.current = captureQueue.current.then(async () => {
      try {
        await window.electron.shortcuts.endCapture();
        if (!updateView) return;
        const { globalStatus } = await window.electron.shortcuts.getSettings();
        setSaved(current => current && { ...current, globalStatus });
      } catch {
        // Main also ends capture on window blur, navigation and destruction.
      }
    });
  }, []);

  useEffect(() => {
    const onBlur = () => finishCapture();
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      finishCapture(false);
    };
  }, [finishCapture]);

  useEffect(() => {
    if (!visible) finishCapture();
  }, [finishCapture, visible]);

  const beginCapture = (target: ShortcutTarget) => {
    if (isSameTarget(activeCapture.current?.target ?? null, target)) {
      finishCapture();
      return;
    }
    finishCapture();
    const capture = { target, ready: false };
    activeCapture.current = capture;
    setCapturing({ target });
    setCaptureIssue(null);
    captureQueue.current = captureQueue.current.then(async () => {
      if (activeCapture.current !== capture) return;
      try {
        capture.ready = await window.electron.shortcuts.beginCapture();
      } catch {
        capture.ready = false;
      }
      if (activeCapture.current === capture && !capture.ready) {
        finishCapture();
        setCaptureIssue({ target, message: 'shortcutCaptureUnavailable' });
      }
    });
  };

  const updateBinding = (target: ShortcutTarget, value: string) => {
    setDraft(current => {
      if (!current) return current;
      if (target.scope === 'global') {
        return { ...current, global: { ...current.global, [target.action]: value || null } };
      }
      return { ...current, local: { ...current.local, [target.action]: value } };
    });
    setSavedFeedback(false);
    setCaptureIssue(null);
    setSaveIssue(null);
  };

  const captureKey = (event: KeyboardEvent<HTMLButtonElement>, target: ShortcutTarget) => {
    const capture = activeCapture.current;
    if (!capture || !isSameTarget(capture.target, target)) return;
    if (
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      event.getModifierState('AltGraph')
    )
      return;

    const unmodified = !event.metaKey && !event.ctrlKey && !event.altKey;
    if (unmodified && event.key === 'Tab') {
      finishCapture();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (unmodified && event.key === 'Escape') {
      finishCapture();
      return;
    }
    if (
      !capture.ready ||
      capture.candidate ||
      event.repeat ||
      ['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)
    )
      return;

    if (
      target.scope === 'global' &&
      event.location === window.KeyboardEvent.DOM_KEY_LOCATION_NUMPAD
    ) {
      setCaptureIssue({ target, message: 'shortcutGlobalKeypadUnsupported' });
      return;
    }
    const binding = formatShortcutInput(event);
    if (binding && target.scope === 'global' && isWindowsAltGraphShortcut(binding)) {
      setCaptureIssue({ target, message: 'shortcutGlobalAltGraphUnsupported' });
      return;
    }
    if (!binding || (target.scope === 'global' && !toGlobalAccelerator(binding))) {
      setCaptureIssue({ target, message: 'shortcutInvalidBinding' });
      return;
    }
    capture.candidate = { key: event.code || event.key, binding };
    setCapturing({ target, preview: binding });
    setCaptureIssue(null);
  };

  const dirty =
    !!draft &&
    !!saved &&
    (JSON.stringify(draft.local) !== JSON.stringify(saved.local) ||
      JSON.stringify(draft.global) !== JSON.stringify(saved.global));
  const draftIssue =
    dirty && draft ? validateShortcutSettings(draft, platform) : null;

  const save = async (leave?: ShortcutLeaveRequest) => {
    if (!draft || !dirty || draftIssue || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveIssue(null);
    finishCapture();
    try {
      await captureQueue.current;
      const result = await configService.saveShortcutSettings(draft);
      if (!result.success) {
        setSaveIssue(result);
        setPendingLeave(null);
        leave?.onCancel?.();
        return;
      }

      setSaved(result.settings);
      setDraft(getDraft(result.settings));
      setSavedFeedback(true);
      setPendingLeave(null);
      leave?.proceed();
    } catch {
      setSaveIssue({ code: 'io' });
      setPendingLeave(null);
      leave?.onCancel?.();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!leaveGuardRef || !visible) return;
    leaveGuardRef.current = (proceed, onCancel) => {
      if (savingRef.current || pendingLeave) {
        onCancel?.();
        return;
      }
      finishCapture();
      if (dirty) setPendingLeave({ proceed, onCancel });
      else proceed();
    };
    return () => {
      leaveGuardRef.current = null;
    };
  }, [dirty, finishCapture, leaveGuardRef, pendingLeave, visible]);

  if (loadError) {
    return (
      <div className="flex flex-wrap items-center gap-3" role="status">
        <span className="text-sm text-secondary">{i18nService.t('shortcutsLoadFailed')}</span>
        <button
          type="button"
          className={secondaryButton}
          onClick={() => {
            setLoadError(false);
            setLoadAttempt(attempt => attempt + 1);
          }}
        >
          {i18nService.t('shortcutsRetry')}
        </button>
      </div>
    );
  }
  if (!saved || !draft) {
    return (
      <p role="status" className="text-sm text-secondary">
        {i18nService.t('loading')}
      </p>
    );
  }

  const supportsGlobal = supportsGlobalShortcuts(platform);
  const issue = draftIssue ?? saveIssue;
  const renderShortcut = (target: ShortcutTarget) => {
    const { scope, action } = target;
    const value =
      target.scope === 'global' ? draft.global[target.action] : draft.local[target.action];
    const recorded = isSameTarget(capturing?.target ?? null, target);
    const preview = (recorded && capturing?.preview) || value;
    const label = i18nService.t(shortcutLabelMap[action]);
    const name = i18nService.t(scopeLabelMap[scope]) + ' ' + label;
    const status =
      target.scope === 'global' && !recorded && value === saved.global[target.action]
        ? saved.globalStatus[target.action]
        : undefined;
    const rowIssue = issue?.scope === scope && issue.action === action ? formatIssue(issue) : null;
    const captureMessage =
      captureIssue && isSameTarget(captureIssue.target, target)
        ? i18nService.t(captureIssue.message)
        : null;
    const statusId = labelsId + '-' + scope + '-' + action;
    const keyId = statusId + '-keys';
    return (
      <div
        key={action}
        className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
      >
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">{label}</div>
          <div id={statusId} aria-live="polite" className="space-y-1 text-xs leading-5">
            {status === 'registered' && (
              <p className="text-secondary">{i18nService.t('shortcutRegistered')}</p>
            )}
            {status === 'unavailable' && (
              <p className="text-danger">{i18nService.t('shortcutUnavailableBinding')}</p>
            )}
            {recorded && <p className="text-secondary">{i18nService.t('shortcutCaptureHint')}</p>}
            {(captureMessage || rowIssue) && (
              <p className="text-danger">{captureMessage ?? rowIssue}</p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          <span id={keyId} className="inline-flex items-center gap-1">
            {preview ? (
              preview.split('+').map((key, index) => (
                <kbd
                  key={index + '-' + key}
                  className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-xs text-foreground"
                >
                  {formatKeyCap(key, platform)}
                </kbd>
              ))
            ) : (
              <span className="text-xs text-secondary">{i18nService.t('shortcutNotSet')}</span>
            )}
          </span>
          <Tooltip
            content={i18nService.t(recorded ? 'shortcutCancelCapture' : 'shortcutChange')}
            dismissOnClick
          >
            <button
              type="button"
              aria-label={i18nService.t('shortcutChangeBinding').replace('{action}', name)}
              aria-describedby={keyId + ' ' + statusId}
              aria-pressed={recorded}
              data-shortcut-input={recorded ? 'true' : undefined}
              className={
                shortcutIconButton +
                (recorded
                  ? ' border-primary text-primary ring-1 ring-primary'
                  : ' border-border text-secondary hover:text-foreground')
              }
              onClick={() => beginCapture(target)}
              onBlur={() => {
                if (isSameTarget(activeCapture.current?.target ?? null, target)) finishCapture();
              }}
              onKeyDown={event => captureKey(event, target)}
              onKeyUp={event => {
                const candidate = activeCapture.current?.candidate;
                if (!candidate || candidate.key !== (event.code || event.key)) return;
                updateBinding(target, candidate.binding);
                finishCapture();
              }}
              disabled={saving || (scope === 'global' && !supportsGlobal)}
            >
              {recorded ? (
                <XMarkIcon className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PencilSquareIcon className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </Tooltip>
          <Tooltip content={i18nService.t('shortcutClear')} dismissOnClick>
            <button
              type="button"
              aria-label={i18nService.t('shortcutClearBinding').replace('{action}', name)}
              className={shortcutIconButton + ' border-border text-secondary hover:text-danger'}
              onClick={() => updateBinding(target, '')}
              disabled={!value || saving}
            >
              <TrashIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <section aria-labelledby={labelsId + '-local'} className="space-y-2">
        <h4 id={labelsId + '-local'} className="text-sm font-semibold text-foreground">
          {i18nService.t('shortcutsInApp')}
        </h4>
        <p className="text-sm text-secondary">{i18nService.t('shortcutsInAppDescription')}</p>
        <div className="divide-y divide-border-subtle rounded-2xl border border-border-subtle bg-surface-raised/50 px-4">
          {APP_SHORTCUT_ACTIONS.map(action => renderShortcut({ scope: 'local', action }))}
        </div>
      </section>
      <section aria-labelledby={labelsId + '-global'} className="space-y-2">
        <h4 id={labelsId + '-global'} className="text-sm font-semibold text-foreground">
          {i18nService.t('shortcutsSystemWide')}
        </h4>
        <p className="text-sm text-secondary">
          {i18nService.t(
            supportsGlobal ? 'shortcutsSystemDescription' : 'shortcutsSystemUnavailable',
          )}
        </p>
        <div className="divide-y divide-border-subtle rounded-2xl border border-border-subtle bg-surface-raised/50 px-4">
          {GLOBAL_SHORTCUT_ACTIONS.map(action => renderShortcut({ scope: 'global', action }))}
        </div>
      </section>
      <section aria-labelledby={labelsId + '-composer'} className="space-y-2">
        <h4 id={labelsId + '-composer'} className="text-sm font-semibold text-foreground">
          {i18nService.t('shortcutsComposer')}
        </h4>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border-subtle bg-surface-raised/50 px-4 py-3">
          <label className="text-sm font-medium text-foreground" htmlFor={labelsId + '-send'}>
            {i18nService.t('sendMessageShortcut')}
          </label>
          <select
            id={labelsId + '-send'}
            className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground"
            value={draft.local.sendMessage}
            onChange={event => {
              const sendMessage = event.currentTarget.value;
              if (!isSendShortcut(sendMessage)) return;
              setDraft({ ...draft, local: { ...draft.local, sendMessage } });
              setSavedFeedback(false);
              setSaveIssue(null);
            }}
            disabled={saving}
          >
            {SEND_SHORTCUTS.map(option => (
              <option key={option} value={option}>
                {formatSendShortcut(option, platform)}
              </option>
            ))}
          </select>
          {issue?.action === 'sendMessage' && (
            <span className="w-full text-xs text-danger" role="alert">
              {formatIssue(issue)}
            </span>
          )}
        </div>
      </section>
      <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
        <button
          type="button"
          className={secondaryButton + ' inline-flex items-center gap-1.5'}
          onClick={() => {
            finishCapture();
            setDraft({ local: { ...DEFAULT_SHORTCUTS }, global: { ...DEFAULT_GLOBAL_SHORTCUTS } });
            setSavedFeedback(false);
            setCaptureIssue(null);
            setSaveIssue(null);
          }}
          disabled={saving}
        >
          <ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
          {i18nService.t('shortcutsRestoreDefaults')}
        </button>
        <p role="status" className="flex-1 text-sm text-secondary">
          {dirty
            ? i18nService.t('shortcutsUnsaved')
            : savedFeedback
              ? i18nService.t('settingsSaved')
              : null}
        </p>
        <button
          type="button"
          className={primaryButton}
          onClick={() => void save()}
          disabled={!dirty || Boolean(draftIssue) || saving}
        >
          {i18nService.t(saving ? 'saving' : 'save')}
        </button>
        {issue && !issue.action && (
          <p role="alert" className="w-full text-sm text-danger">
            {formatIssue(issue)}
          </p>
        )}
      </div>
      {pendingLeave && visible && (
        <ShortcutLeaveDialog
          saving={saving}
          saveDisabled={Boolean(draftIssue)}
          onCancel={() => {
            setPendingLeave(null);
            pendingLeave.onCancel?.();
          }}
          onSave={() => void save(pendingLeave)}
          onDiscard={() => {
            setDraft(getDraft(saved));
            setSaveIssue(null);
            setCaptureIssue(null);
            setPendingLeave(null);
            pendingLeave.proceed();
          }}
        />
      )}
    </div>
  );
}
