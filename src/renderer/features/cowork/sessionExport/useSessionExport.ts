import type { SessionDirectoryEntry } from '@shared/cowork/sessionDirectory';
import {
  CoworkSessionExportFailure,
  CoworkSessionExportFormat,
  type CoworkSessionExportOptions,
  type CoworkSessionExportProgress,
} from '@shared/cowork/sessionExport';
import type { SessionExportMcpAppBranding } from '@shared/cowork/sessionExportMcpAppBranding';
import { useState } from 'react';

import { useAutomaticErrorRetryActivity } from '@/features/cowork/components/chat/useAutomaticErrorRetryActivity';
import type { CoworkSessionSummary } from '@/features/cowork/coworkTypes';
import { appBrowserRegistry } from '@/features/plugins/app/runtime';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';

import { isSessionExportRuntimeActive } from './exportEligibility';

const exportFailureTranslation = {
  [CoworkSessionExportFailure.Running]: 'coworkExportWaitForCompletion',
  [CoworkSessionExportFailure.Unavailable]: 'coworkExportHistoryUnavailable',
  [CoworkSessionExportFailure.Changed]: 'coworkExportHistoryChanged',
  [CoworkSessionExportFailure.Failed]: 'coworkExportFailed',
};

type ExportTarget = Pick<CoworkSessionSummary, 'id' | 'title'>;

function showExportToast(key: string) {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t(key) }));
}

export function useSessionExport(
  visibleSessions: readonly ExportTarget[],
  visibleDirectory: readonly SessionDirectoryEntry[],
  readSessionExportBranding?: (sessionId: string) => SessionExportMcpAppBranding | undefined,
) {
  const [target, setTarget] = useState<ExportTarget | null>(null);
  const targetRetrying = useAutomaticErrorRetryActivity(target?.id);

  const canExport = (sessionId: string): boolean => {
    const source = visibleDirectory.find(session => session.id === sessionId);
    if (!source) {
      showExportToast('coworkExportHistoryUnavailable');
      return false;
    }
    const presentation = appBrowserRegistry.sessionPresentation(sessionId);
    const running =
      isSessionExportRuntimeActive(store.getState().cowork.sessionRuntimeActivity?.[sessionId], source) ||
      (target?.id === sessionId && targetRetrying) ||
      presentation.status === 'running';
    if (running) {
      showExportToast('coworkExportWaitForCompletion');
      return false;
    }
    if (presentation.exportAllowed === false) {
      showExportToast('coworkExportFailed');
      return false;
    }
    return true;
  };

  const openExport = (sessionId: string) => {
    if (target) return;
    const source = visibleSessions.find(session => session.id === sessionId);
    if (source && canExport(sessionId)) setTarget({ id: sessionId, title: source.title });
  };

  const exportSession = async (
    options: CoworkSessionExportOptions,
    onProgress: (progress: CoworkSessionExportProgress) => void,
  ): Promise<boolean> => {
    if (!target || !canExport(target.id)) return false;
    try {
      const mcpAppBranding = options.format === CoworkSessionExportFormat.Html
        ? readSessionExportBranding?.(target.id)
        : undefined;
      const result = await window.electron.cowork.exportSession({
        sessionId: target.id, ...options, ...(mcpAppBranding ? { mcpAppBranding } : {}),
      }, onProgress);
      if (result.success && result.canceled) return false;
      showExportToast(result.success ? 'coworkExportSuccess' : exportFailureTranslation[result.reason]);
      return result.success;
    } catch {
      showExportToast('coworkExportFailed');
      return false;
    }
  };

  return {
    openExport,
    modalProps: {
      isOpen: target !== null,
      sessionTitle: target?.title ?? '',
      onClose: () => setTarget(null),
      onExport: exportSession,
    },
  };
}
