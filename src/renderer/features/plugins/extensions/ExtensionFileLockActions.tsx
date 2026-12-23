import type { ExtensionFileLockOffer } from '@shared/plugins/extensions';
import { useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

import { pluginOperationErrorMessage } from '../shared/pluginMutationFeedback';

export default function ExtensionFileLockActions({ offer }: { offer: ExtensionFileLockOffer }) {
  const submitting = useRef(false);
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [attempts, setAttempts] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [error, setError] = useState<string | null>(null);
  const canEnd = offer.processes.some(process => process.token);

  const endProcess = async (token: string) => {
    if (submitting.current || attempts.has(token)) return;
    submitting.current = true;
    setPendingToken(token);
    setError(null);
    try {
      const result = await window.electron.extensions.terminateLockingProcess(token);
      if (result.success || !result.retryable) {
        setAttempts(current => new Map(current).set(token, result.success));
      }
      if (!result.success) {
        setError(
          result.error
            ? pluginOperationErrorMessage(result.error)
            : i18nService.t('extensionFileLockProcessEndFailed'),
        );
      }
    } catch {
      setError(i18nService.t('extensionFileLockProcessEndFailed'));
    } finally {
      submitting.current = false;
      setPendingToken(null);
    }
  };

  if (offer.processes.length === 0) return null;

  const heading = i18nService.t('extensionFileLockProcesses');

  return (
    <section aria-label={heading} className="mt-3 rounded-lg border border-border p-3">
      <p className="text-xs font-semibold text-foreground">{heading}</p>
      {canEnd && (
        <p className="mt-1 text-xs text-secondary">
          {i18nService.t('extensionFileLockEndWarning')}
        </p>
      )}
      <ul className="mt-2 divide-y divide-border">
        {offer.processes.map(({ pid, name, path, token }) => {
          const ended = token ? attempts.get(token) : undefined;
          const status = ended === true
            ? 'extensionFileLockProcessEnded'
            : ended === false ? 'extensionFileLockProcessEndUnconfirmed' : undefined;
          return (
            <li key={pid} className="flex items-start justify-between gap-3 py-2 text-xs">
              <div className="min-w-0">
                <p className="break-words font-medium text-foreground">{name} · PID {pid}</p>
                <p className="mt-1 break-all text-secondary">{path}</p>
              </div>
              {status ? (
                <span className="shrink-0 text-secondary">{i18nService.t(status)}</span>
              ) : token && (
                <button
                  type="button"
                  className="shrink-0 rounded px-2 py-1 font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950"
                  aria-label={i18nService
                    .t('extensionFileLockEndNamedProcess')
                    .replace('{pid}', String(pid))
                    .replace('{name}', () => name)}
                  disabled={pendingToken !== null}
                  onClick={() => void endProcess(token)}
                >
                  {i18nService.t(
                    pendingToken === token ? 'extensionFileLockEndingProcess' : 'extensionFileLockEndProcess',
                  )}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {attempts.size > 0 && (
        <p role="status" className="mt-2 text-xs text-secondary">
          {i18nService.t('extensionFileLockRetry')}
        </p>
      )}
    </section>
  );
}
