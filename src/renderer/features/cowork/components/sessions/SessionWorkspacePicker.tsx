import { SessionWorkspaceFailure } from '@shared/cowork/sessionWorkspace';
import { useRef, useState } from 'react';

import { coworkService } from '@/features/cowork/coworkService';
import { i18nService } from '@/services/i18n';
import FolderSwitchIcon from '@/shared/components/icons/FolderSwitchIcon';

import FolderSelectorPopover from '../composer/selection/FolderSelectorPopover';

const failureKeys = {
  [SessionWorkspaceFailure.Invalid]: 'sessionWorkspaceInvalid',
  [SessionWorkspaceFailure.Unsupported]: 'sessionWorkspaceUnsupported',
  [SessionWorkspaceFailure.Busy]: 'sessionWorkspaceBusy',
  [SessionWorkspaceFailure.Unknown]: 'sessionWorkspaceUnknown',
  [SessionWorkspaceFailure.PreparationUnknown]: 'sessionWorkspacePreparationUnknown',
  [SessionWorkspaceFailure.Changed]: 'sessionWorkspaceChanged',
  [SessionWorkspaceFailure.Unavailable]: 'sessionWorkspaceUnavailable',
} as const;

export default function SessionWorkspacePicker({
  sessionId,
  cwd,
  disabled,
  recovery,
}: {
  sessionId: string;
  cwd: string;
  disabled: boolean;
  recovery?: {
    noticeId: string;
    notice: string;
    onWorkspaceChanged: () => Promise<unknown>;
  };
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const titleKey = saving ? 'workspacePickerApplying' : 'sessionWorkspaceChange';
  const title = i18nService.t(disabled ? 'sessionWorkspaceBusy' : titleKey);
  const popoverOpen = !recovery && open && !disabled && !saving;
  const applyWorkspaceChange = async (change: () => Promise<void>) => {
    if (disabled || pendingRef.current) return;
    pendingRef.current = true;
    setSaving(true);
    setOpen(false);
    try {
      await change();
    } finally {
      pendingRef.current = false;
      setSaving(false);
    }
  };

  const openPicker = () => {
    if (!recovery) {
      setOpen(value => !value);
      return;
    }
    void applyWorkspaceChange(async () => {
      try {
        const result = await window.electron.initialization.selectHistoryWorkspace({ sessionId });
        if (result.success) {
          await recovery.onWorkspaceChanged();
          return;
        }
        if (result.cancelled) return;
      } catch {
        // Use the same feedback for IPC and session refresh failures.
      }
      window.dispatchEvent(
        new CustomEvent('app:showToast', {
          detail: { message: i18nService.t('startupHistoryWorkspaceFailed'), tone: 'error' },
        }),
      );
    });
  };

  const selectFolder = (nextCwd: string) => {
    if (nextCwd === cwd) return;
    void applyWorkspaceChange(async () => {
      const result = await coworkService.setSessionWorkspace({
        sessionId,
        cwd: nextCwd,
        expectedCwd: cwd,
      });
      window.dispatchEvent(
        new CustomEvent('app:showToast', {
          detail: i18nService.t(
            result.success ? 'sessionWorkspaceSaved' : failureKeys[result.reason],
          ),
        }),
      );
    });
  };
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        disabled={disabled || saving}
        onClick={openPicker}
        aria-label={i18nService.t('sessionWorkspaceChange')}
        aria-describedby={recovery?.noticeId}
        title={recovery ? `${title}\n${recovery.notice}` : title}
        aria-haspopup={recovery ? undefined : 'dialog'}
        aria-busy={saving}
        aria-expanded={recovery ? undefined : popoverOpen}
        className={`inline-flex h-7 w-8 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-40 ${
          recovery
            ? 'bg-surface-raised text-foreground ring-1 ring-inset ring-warning hover:bg-surface'
            : 'text-secondary hover:bg-surface-raised hover:text-primary'
        }`}
      >
        <FolderSwitchIcon className="h-4 w-4" />
      </button>
      <FolderSelectorPopover
        isOpen={popoverOpen}
        onClose={() => setOpen(false)}
        onSelectFolder={selectFolder}
        anchorRef={anchorRef}
        currentFolder={cwd}
        description={i18nService.t('sessionWorkspaceDescription')}
      />
    </>
  );
}
