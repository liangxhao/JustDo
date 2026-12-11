import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ClipboardDocumentIcon,
  ExclamationTriangleIcon,
  FolderOpenIcon,
  GlobeAltIcon,
  PuzzlePieceIcon,
  WindowIcon,
} from '@heroicons/react/24/outline';
import {
  type BrowserConnectionStatus,
  BrowserSearchEngine,
  type BrowserSearchEngine as BrowserSearchEngineValue,
  normalizeBrowserSearchEngine,
} from '@shared/browser/browser';
import {
  BrowserLinkTarget,
  type BrowserLinkTarget as BrowserLinkTargetValue,
  normalizeBrowserLinkTarget,
} from '@shared/browser/browserLinkOpening';
import {
  MAX_BROWSER_TAB_LIMIT,
  MIN_BROWSER_TAB_LIMIT,
  normalizeBrowserTabLimit,
} from '@shared/browser/browserTabLimit';
import { ProxyMode, type ProxySettings } from '@shared/network/proxy';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import BrowserDownloadsPage from '@/features/settings/browser/BrowserDownloadsPage';
import BrowserHistoryPage from '@/features/settings/browser/BrowserHistoryPage';
import WebpageEmbedSettingsRow from '@/features/settings/browser/WebpageEmbedSettingsRow';
import { CustomProxyFields } from '@/features/settings/preferences/CustomProxyFields';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';

const actionButtonClassName =
  'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border/70 bg-surface px-3 text-[11px] font-semibold text-secondary shadow-sm transition-all duration-200 hover:-translate-y-px hover:border-primary/35 hover:bg-primary/[0.06] hover:text-primary hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0 disabled:hover:border-border/70 disabled:hover:bg-surface disabled:hover:text-secondary disabled:hover:shadow-sm';

const BrowserSelect: React.FC<React.SelectHTMLAttributes<HTMLSelectElement>> = ({
  className = '',
  ...props
}) => (
  <div className={`relative w-fit min-w-0 max-w-[min(20rem,50vw)] shrink-0 ${className}`}>
    <select
      {...props}
      className="h-9 max-w-full cursor-pointer appearance-none rounded-lg border border-border bg-surface py-1.5 pl-3 pr-9 text-sm font-medium text-foreground shadow-sm outline-none transition hover:border-primary/40 hover:bg-surface-raised focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-60"
    />
    <ChevronDownIcon
      aria-hidden="true"
      className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-secondary"
    />
  </div>
);

type StepProps = {
  number: number;
  complete: boolean;
  title: string;
  description: React.ReactNode;
  action?: React.ReactNode;
};

const SetupStep: React.FC<StepProps> = ({
  number,
  complete,
  title,
  description,
  action,
}) => (
  <div className="flex items-start gap-3 py-3">
    <span
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-raised text-xs text-secondary"
      aria-hidden="true"
    >
      {complete ? <CheckCircleIcon className="h-4 w-4 text-primary" /> : number}
    </span>
    <div className="min-w-0 flex-1">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <h4 className="text-[13px] font-bold leading-5 text-foreground">{title}</h4>
          <p className="mt-0.5 whitespace-pre-line text-left text-[12px] leading-[18px] text-secondary">
            {description}
          </p>
        </div>
        {action ? (
          <div className="min-w-0 shrink-0 sm:max-w-[58%] sm:self-center">{action}</div>
        ) : null}
      </div>
    </div>
  </div>
);

type ChromeConnectionRowProps = React.PropsWithChildren<{
  title: string;
  recommended?: boolean;
  testLabel: string;
  onTest: () => Promise<void>;
  disabled?: boolean;
  testing: boolean;
  waiting?: string;
  verified: string | false;
  error: string | null;
}>;

const ChromeConnectionRow: React.FC<ChromeConnectionRowProps> = ({
  title,
  recommended,
  testLabel,
  onTest,
  disabled,
  testing,
  waiting,
  verified,
  error,
  children,
}) => {
  const [expanded, setExpanded] = useState(false);
  const detailsId = React.useId();
  return (
    <div role="group" aria-label={title}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2.5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-auto items-center gap-2 rounded-md py-1.5 text-left text-[13px] font-semibold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
        >
          <ChevronDownIcon
            className={`h-4 w-4 shrink-0 text-secondary transition-transform ${expanded ? '' : '-rotate-90'}`}
            aria-hidden="true"
          />
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{title}</span>
            {recommended && (
              <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                {i18nService.t('chromeExtensionRecommended')}
              </span>
            )}
          </span>
        </button>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <span role="status" className="inline-flex items-center gap-1 text-xs text-primary empty:hidden">
            {verified && (
              <>
                <CheckCircleIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                {verified}
              </>
            )}
          </span>
          <button
            type="button"
            aria-label={testLabel}
            title={testLabel}
            aria-busy={testing}
            disabled={disabled || testing}
            onClick={() => void onTest()}
            className={actionButtonClassName}
          >
            <ArrowPathIcon className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} aria-hidden="true" />
            {i18nService.t('testConnection')}
          </button>
        </div>
      </div>
      {testing && waiting && <p className="pb-3 text-xs leading-5 text-secondary" role="status">{waiting}</p>}
      {error && (
        <p className="flex items-start gap-1.5 pb-3 text-xs leading-5 text-destructive" role="alert">
          <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
      <div id={detailsId} hidden={!expanded} className="space-y-3 pb-3 sm:pl-6">
        {children}
      </div>
    </div>
  );
};

const chromeCopyErrors = {
  openExtensionManagement: 'chromeExtensionOpenPageFailed',
  openRemoteDebugging: 'browserOpenSetupFailed',
  copyExtensionPairing: 'chromeExtensionPairingFailed',
} as const;

type ChromeCopyAction = keyof typeof chromeCopyErrors;

const EXTENSIONS_BUTTON_PLACEHOLDER = '{extensionsButton}';

const ExtensionInstallDescription: React.FC = () => {
  const description = i18nService.t('chromeExtensionStepInstallDescription');
  const placeholderIndex = description.indexOf(EXTENSIONS_BUTTON_PLACEHOLDER);
  if (placeholderIndex < 0) return description;

  const before = description.slice(0, placeholderIndex);
  const after = description.slice(placeholderIndex + EXTENSIONS_BUTTON_PLACEHOLDER.length);
  const label = i18nService.t('chromeExtensionToolbarExtensions');
  return (
    <>
      {before}
      <span
        role="img"
        aria-label={label}
        title={label}
        className="mx-0.5 inline-flex h-5 w-5 items-center justify-center rounded-md border border-border bg-surface align-text-bottom text-secondary"
      >
        <PuzzlePieceIcon aria-hidden="true" className="h-3.5 w-3.5" />
      </span>
      {after}
    </>
  );
};

interface BrowserSettingsTabProps {
  initialPage?: 'history' | 'downloads';
  browserProxy: ProxySettings;
  onBrowserProxyChange: (settings: ProxySettings) => void;
  isSaving: boolean;
  saveSucceeded?: boolean;
}

const BrowserSettingsTab: React.FC<BrowserSettingsTabProps> = ({
  initialPage,
  browserProxy,
  onBrowserProxyChange,
  isSaving,
  saveSucceeded = false,
}) => {
  const [page, setPage] = useState<'main' | 'history' | 'downloads'>(initialPage ?? 'main');
  const [embeddedBrowserEnabled, setEmbeddedBrowserEnabled] = useState(
    () => configService.getConfig().browserDefaultTarget !== BrowserLinkTarget.Chrome,
  );
  const [savingEmbeddedBrowser, setSavingEmbeddedBrowser] = useState(false);
  const [searchEngine, setSearchEngine] = useState<BrowserSearchEngineValue>(() =>
    normalizeBrowserSearchEngine(configService.getConfig().browserSearchEngine),
  );
  const [linkTargets, setLinkTargets] = useState(() => ({
    browserWebLinkTarget: normalizeBrowserLinkTarget(
      configService.getConfig().browserWebLinkTarget,
      BrowserLinkTarget.Embedded,
    ),
    browserHtmlLinkTarget: normalizeBrowserLinkTarget(
      configService.getConfig().browserHtmlLinkTarget,
      BrowserLinkTarget.Embedded,
    ),
  }));
  const [savingLinkTarget, setSavingLinkTarget] = useState(false);
  const [tabLimit, setTabLimit] = useState(() =>
    String(normalizeBrowserTabLimit(configService.getConfig().browserTabLimit)),
  );
  const [savingTabLimit, setSavingTabLimit] = useState(false);
  const [downloadDirectory, setDownloadDirectory] = useState(
    () => configService.getConfig().browserDownloadDirectory ?? '',
  );
  const [askDownloadLocation, setAskDownloadLocation] = useState(
    () => configService.getConfig().browserAskDownloadLocation ?? true,
  );
  const [status, setStatus] = useState<BrowserConnectionStatus | null>(null);
  const [bundledExtensionVersion, setBundledExtensionVersion] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [chromeClipboard, setChromeClipboard] = useState<ChromeCopyAction | 'copying' | null>(null);
  const [openingExtensionFolder, setOpeningExtensionFolder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testingCdp, setTestingCdp] = useState(false);
  const [cdpConnectionVerified, setCdpConnectionVerified] = useState(false);
  const [extensionConnectionVerified, setExtensionConnectionVerified] = useState(false);
  const [cdpConnectionTestError, setCdpConnectionTestError] = useState<string | null>(null);
  const [extensionConnectionTestError, setExtensionConnectionTestError] = useState<string | null>(
    null,
  );
  const [testingExtension, setTestingExtension] = useState(false);
  const refreshRequestIdRef = useRef(0);
  const statusRef = useRef<BrowserConnectionStatus | null>(null);
  const refresh = useCallback(async () => {
    const requestId = ++refreshRequestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await window.electron.browser.getStatus();
      if (requestId !== refreshRequestIdRef.current) return;
      setBundledExtensionVersion(result.bundledExtensionVersion ?? null);
      if (!result.success || !result.status) {
        throw new Error(i18nService.t('browserStatusFailed'));
      }
      const previousStatus = statusRef.current;
      statusRef.current = result.status;
      setStatus(result.status);
      if (
        !result.status.endpointReachable ||
        (typeof previousStatus?.activePort === 'number' &&
          previousStatus.activePort !== result.status.activePort)
      ) {
        setCdpConnectionVerified(false);
      }
    } catch (refreshError) {
      if (requestId !== refreshRequestIdRef.current) return;
      statusRef.current = null;
      setStatus(null);
      setCdpConnectionVerified(false);
      setCdpConnectionTestError(null);
      setError(
        refreshError instanceof Error ? refreshError.message : i18nService.t('browserStatusFailed'),
      );
    } finally {
      if (requestId === refreshRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      refreshRequestIdRef.current += 1;
    };
  }, [refresh]);

  const toggleEmbeddedBrowser = async () => {
    if (savingEmbeddedBrowser) return;
    const enabled = !embeddedBrowserEnabled;
    setSavingEmbeddedBrowser(true);
    setError(null);
    try {
      await configService.updateConfig({
        browserDefaultTarget: enabled ? BrowserLinkTarget.Embedded : BrowserLinkTarget.Chrome,
      });
      setEmbeddedBrowserEnabled(enabled);
    } catch {
      setError(i18nService.t('browserEmbeddedControlSaveFailed'));
    } finally {
      setSavingEmbeddedBrowser(false);
    }
  };

  const saveTabLimit = async () => {
    if (savingTabLimit) return;
    const previous = normalizeBrowserTabLimit(configService.getConfig().browserTabLimit);
    const next = tabLimit.trim() ? normalizeBrowserTabLimit(Number(tabLimit)) : previous;
    setTabLimit(String(next));
    if (next === previous) return;
    setSavingTabLimit(true);
    setError(null);
    try {
      await configService.updateConfig({ browserTabLimit: next });
    } catch {
      setTabLimit(String(previous));
      setError(i18nService.t('browserTabLimitSaveFailed'));
    } finally {
      setSavingTabLimit(false);
    }
  };

  const selectSearchEngine = async (engine: BrowserSearchEngineValue) => {
    if (engine === searchEngine) return;
    const previous = searchEngine;
    setSearchEngine(engine);
    try {
      await configService.updateConfig({ browserSearchEngine: engine });
    } catch {
      setSearchEngine(previous);
      setError(i18nService.t('browserSearchEngineSaveFailed'));
    }
  };

  const selectLinkTarget = async (
    key: keyof typeof linkTargets,
    target: BrowserLinkTargetValue,
  ) => {
    const previous = linkTargets[key];
    if (previous === target || savingLinkTarget) return;
    setSavingLinkTarget(true);
    setError(null);
    setLinkTargets(current => ({ ...current, [key]: target }));
    try {
      await configService.updateConfig({ [key]: target });
    } catch {
      setLinkTargets(current => ({ ...current, [key]: previous }));
      setError(i18nService.t('browserLinkSettingsSaveFailed'));
    } finally {
      setSavingLinkTarget(false);
    }
  };

  const chooseDownloadDirectory = async () => {
    setError(null);
    try {
      const result = await window.electron.dialog.selectDirectory();
      if (!result.success) {
        throw new Error(i18nService.t('browserDownloadSettingsSaveFailed'));
      }
      if (!result.path) return;
      const previous = downloadDirectory;
      setDownloadDirectory(result.path);
      try {
        await configService.updateConfig({ browserDownloadDirectory: result.path });
      } catch {
        setDownloadDirectory(previous);
        throw new Error(i18nService.t('browserDownloadSettingsSaveFailed'));
      }
    } catch (directoryError) {
      setError(
        directoryError instanceof Error
          ? directoryError.message
          : i18nService.t('browserDownloadSettingsSaveFailed'),
      );
    }
  };

  const toggleAskDownloadLocation = async () => {
    const previous = askDownloadLocation;
    const next = !previous;
    setAskDownloadLocation(next);
    setError(null);
    try {
      await configService.updateConfig({ browserAskDownloadLocation: next });
    } catch {
      setAskDownloadLocation(previous);
      setError(i18nService.t('browserDownloadSettingsSaveFailed'));
    }
  };

  const copyChromeSetup = async (action: ChromeCopyAction) => {
    setChromeClipboard('copying');
    setError(null);
    if (action === 'openRemoteDebugging') setCdpConnectionTestError(null);
    try {
      const result = await window.electron.chrome[action]();
      if (!result.success) throw new Error(result.error);
      setChromeClipboard(action);
    } catch {
      setChromeClipboard(null);
      setError(i18nService.t(chromeCopyErrors[action]));
    }
  };

  const testCdpConnection = async () => {
    setTestingCdp(true);
    setError(null);
    setCdpConnectionTestError(null);
    setCdpConnectionVerified(false);
    try {
      const result = await window.electron.browser.testConnection();
      if (result.success) {
        setCdpConnectionVerified(true);
      } else if (result.errorCode === 'permission-timeout') {
        setCdpConnectionTestError(i18nService.t('browserPermissionTimeout'));
      } else {
        setCdpConnectionTestError(i18nService.t('browserConnectionFailed'));
      }
    } catch {
      setCdpConnectionTestError(i18nService.t('browserConnectionFailed'));
    } finally {
      setTestingCdp(false);
    }
  };

  const revealExtension = async () => {
    setOpeningExtensionFolder(true);
    setError(null);
    try {
      const result = await window.electron.chrome.revealExtension();
      if (!result.success) throw new Error(result.error);
    } catch {
      setError(i18nService.t('chromeExtensionRevealFailed'));
    } finally {
      setOpeningExtensionFolder(false);
    }
  };

  const testExtensionConnection = async () => {
    setTestingExtension(true);
    setExtensionConnectionTestError(null);
    setExtensionConnectionVerified(false);
    try {
      const result = await window.electron.chrome.testExtensionConnection();
      if (result.success) {
        setExtensionConnectionVerified(true);
      } else {
        setExtensionConnectionTestError(i18nService.t(
          result.errorCode === 'extension-not-connected'
            ? 'chromeExtensionNotConnected'
            : 'browserConnectionFailed',
        ));
      }
    } catch {
      setExtensionConnectionTestError(i18nService.t('chromeExtensionRelayUnavailable'));
    } finally {
      setTestingExtension(false);
    }
  };

  const statusLabel = status?.endpointReachable
    ? i18nService.t('browserStatusReady')
    : status?.issue === 'port-occupied-by-other-process'
      ? i18nService.t('browserStatusPortOccupied')
      : status?.issue === 'chrome-restart-required'
        ? i18nService.t('browserStatusRestartRequired')
        : i18nService.t('browserStatusNotReady');

  const portOwnerLabel = status?.activePort
    ? status.activePortOwner
      ? i18nService
          .t('browserPortOwner')
          .replace(
            '{process}',
            status.activePortOwner.processName || i18nService.t('browserUnknownProcess'),
          )
          .replace('{pid}', String(status.activePortOwner.pid))
      : status.activePortOwnerResolved
        ? i18nService.t('browserPortUnoccupied')
        : i18nService.t('browserPortOwnerUnknown')
    : null;

  if (page === 'history') return <BrowserHistoryPage onBack={() => setPage('main')} />;
  if (page === 'downloads') return <BrowserDownloadsPage onBack={() => setPage('main')} />;

  return (
    <div className="w-full min-w-0 space-y-4 pb-8">
      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      ) : null}

      <section className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex items-center justify-between gap-3 bg-surface-raised px-4 py-3">
          <div className="min-w-0 flex-1">
            <h3
              id="browser-embedded-control-title"
              className="flex items-center gap-2 text-sm font-semibold text-foreground"
            >
              <GlobeAltIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
              {i18nService.t('browserEmbeddedControlTitle')}
            </h3>
            <p
              id="browser-embedded-control-description"
              className="mt-0.5 text-xs leading-5 text-secondary"
            >
              {i18nService.t('browserEmbeddedControlDescription')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-labelledby="browser-embedded-control-title"
            aria-describedby="browser-embedded-control-description"
            aria-checked={embeddedBrowserEnabled}
            aria-busy={savingEmbeddedBrowser}
            disabled={savingEmbeddedBrowser}
            onClick={() => void toggleEmbeddedBrowser()}
            className={`flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 ${
              embeddedBrowserEnabled ? 'bg-primary' : 'bg-border'
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                embeddedBrowserEnabled ? 'translate-x-4' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      </section>

      <section
        aria-labelledby="chrome-extension-install-title"
        className="overflow-hidden rounded-xl border border-border bg-surface"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface-raised px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              id="chrome-extension-install-title"
              className="flex items-center gap-2 text-sm font-semibold text-foreground"
            >
              <PuzzlePieceIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
              {i18nService.t('chromeExtensionInstallTitle')}
            </h3>
            <span
              title={i18nService.t('chromeExtensionVersionHint')}
              className="rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-secondary"
            >
              {i18nService.t('chromeExtensionBundledVersion')}{' '}
              {bundledExtensionVersion ?? i18nService.t('chromeExtensionVersionUnavailable')}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void copyChromeSetup('openExtensionManagement')}
              disabled={chromeClipboard === 'copying'}
              className={actionButtonClassName}
            >
              <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" aria-hidden="true" />
              {i18nService.t('chromeExtensionOpenPage')}
            </button>
            <button
              type="button"
              onClick={() => void revealExtension()}
              disabled={openingExtensionFolder}
              className={actionButtonClassName}
            >
              <FolderOpenIcon className="h-3.5 w-3.5" aria-hidden="true" />
              {i18nService.t('chromeExtensionRevealFolder')}
            </button>
          </div>
        </div>
        <div className="space-y-1.5 px-4 py-3 text-xs leading-5 text-secondary">
          {chromeClipboard === 'openExtensionManagement' ? (
            <p role="status" className="text-primary">
              {i18nService.t('chromeExtensionPageCopied')}{' '}
              <code className="select-all rounded bg-surface-raised px-1.5 py-0.5">
                chrome://extensions
              </code>
            </p>
          ) : null}
          <p>{i18nService.t('chromeExtensionChatDescription')}</p>
          <p>{i18nService.t('chromeExtensionUpdateHint')}</p>
          <details className="group/install">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded py-1 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 [&::-webkit-details-marker]:hidden">
              <ChevronDownIcon
                className="h-3.5 w-3.5 -rotate-90 transition-transform group-open/install:rotate-0"
                aria-hidden="true"
              />
              {i18nService.t('chromeExtensionStepInstallTitle')}
            </summary>
            <p className="mt-2 whitespace-pre-line pl-5 text-xs leading-5">
              <ExtensionInstallDescription />
            </p>
          </details>
        </div>
      </section>

      <section
        aria-labelledby="chrome-connections-title"
        className="overflow-hidden rounded-xl border border-border bg-surface"
      >
        <div className="border-b border-border bg-surface-raised px-4 py-3">
          <h3
            id="chrome-connections-title"
            className="flex items-center gap-2 text-sm font-semibold text-foreground"
          >
            <WindowIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
            {i18nService.t('browserChromeConnectionsTitle')}
          </h3>
          <p className="mt-0.5 text-xs leading-5 text-secondary">
            {i18nService.t('browserChromeConnectionsDescription')}
          </p>
        </div>
        <div className="divide-y divide-border/60 px-4">
          <ChromeConnectionRow
            title={i18nService.t('chromeExtensionSectionTitle')}
            recommended
            testLabel={i18nService.t('chromeExtensionTestConnection')}
            onTest={testExtensionConnection}
            testing={testingExtension}
            verified={extensionConnectionVerified && i18nService.t('chromeExtensionConnected')}
            error={extensionConnectionTestError}
          >
            <p className="text-xs leading-5 text-secondary">
              {i18nService.t('chromeExtensionSectionDescription')}
            </p>
            <p className="text-xs leading-5 text-secondary">
              {i18nService.t('browserSidebarUsesChrome')}
            </p>
            <div className="border-t border-border/60 pt-3">
              <h4 className="text-[13px] font-semibold text-foreground">
                {i18nService.t('chromeExtensionStepPairTitle')}
              </h4>
              <p className="mt-1 whitespace-pre-line text-xs leading-5 text-secondary">
                {i18nService.t('chromeExtensionStepPairDescription')}
              </p>
            </div>
            <details className="group/manual border-t border-border/60 pt-2">
              <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded py-1 text-xs text-secondary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 [&::-webkit-details-marker]:hidden">
                <ChevronDownIcon
                  className="h-3.5 w-3.5 -rotate-90 transition-transform group-open/manual:rotate-0"
                  aria-hidden="true"
                />
                {i18nService.t('chromeExtensionManualPairTitle')}
              </summary>
              <div className="mt-2 flex flex-col gap-3 pl-5 sm:flex-row sm:items-center sm:justify-between">
                <p className="whitespace-pre-line text-xs leading-5 text-secondary">
                  {i18nService.t('chromeExtensionManualPairDescription')}
                </p>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void copyChromeSetup('copyExtensionPairing')}
                    disabled={chromeClipboard === 'copying'}
                    className={actionButtonClassName}
                  >
                    <ClipboardDocumentIcon className="h-3.5 w-3.5" />
                    {i18nService.t('chromeExtensionCopyPairing')}
                  </button>
                  {chromeClipboard === 'copyExtensionPairing' ? (
                    <span className="inline-flex items-center gap-1.5 text-xs text-primary">
                      <CheckCircleIcon className="h-4 w-4" aria-hidden="true" />
                      {i18nService.t('chromeExtensionPairingCopied')}
                    </span>
                  ) : null}
                </div>
              </div>
            </details>
          </ChromeConnectionRow>

          <ChromeConnectionRow
            title={i18nService.t('browserCdpTitle')}
            testLabel={i18nService.t('browserTestCdpConnection')}
            onTest={testCdpConnection}
            disabled={loading || status?.endpointReachable !== true}
            testing={testingCdp}
            waiting={i18nService.t('browserAuthorizationWaiting')}
            verified={cdpConnectionVerified && i18nService.t('browserCdpConnectionVerified')}
            error={cdpConnectionTestError}
          >
            <p className="text-xs leading-5 text-secondary">{i18nService.t('browserCdpDescription')}</p>
            <div
              role="status"
              aria-live="polite"
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${
                status?.endpointReachable
                  ? 'border-primary/30 bg-primary/5'
                  : 'border-warning/30 bg-warning/5'
              }`}
            >
              {status?.endpointReachable ? (
                <CheckCircleIcon className="h-4 w-4 shrink-0 text-primary" />
              ) : (
                <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-warning" />
              )}
              <div>
                <div className="text-sm font-medium text-foreground">{statusLabel}</div>
                {status?.activePort ? (
                  <div className="mt-0.5 space-y-0.5 text-xs text-secondary">
                    <div>
                      {i18nService.t('browserDetectedPort')}: {status.activePort}
                    </div>
                    {portOwnerLabel ? <div>{portOwnerLabel}</div> : null}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="divide-y divide-border/60">
              <SetupStep
                number={1}
                complete={status?.chromeFound === true}
                title={i18nService.t('browserStepChromeTitle')}
                description={i18nService.t('browserStepChromeDescription')}
              />
              <SetupStep
                number={2}
                complete={status?.remoteDebuggingEnabled === true}
                title={i18nService.t('browserStepDebuggingTitle')}
                description={i18nService.t('browserStepDebuggingDescription')}
                action={
                  <button
                    type="button"
                    onClick={() => void copyChromeSetup('openRemoteDebugging')}
                    disabled={testingCdp || chromeClipboard === 'copying' || status?.chromeFound !== true}
                    className={actionButtonClassName}
                  >
                    <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
                    {i18nService.t('browserCopyDebuggingAddress')}
                  </button>
                }
              />
              {chromeClipboard === 'openRemoteDebugging' ? (
                <div className="rounded-xl border border-primary/20 bg-primary/[0.05] px-4 py-3 text-[13px] leading-5 text-foreground shadow-sm">
                  {i18nService.t('browserDebuggingAddressCopied')}
                  <code className="ml-1 select-all rounded bg-surface-raised px-1.5 py-0.5 text-xs">
                    chrome://inspect/#remote-debugging
                  </code>
                </div>
              ) : null}
              <SetupStep
                number={3}
                complete={status?.endpointReachable === true}
                title={i18nService.t('browserStepRestartChromeTitle')}
                description={
                  status?.issue === 'port-occupied-by-other-process'
                    ? i18nService.t('browserStepRestartChromeOccupiedDescription')
                    : status?.issue === 'chrome-restart-required'
                      ? i18nService.t('browserStepRestartChromeStaleDescription')
                      : i18nService.t('browserStepRestartChromeDescription')
                }
                action={
                  <button
                    type="button"
                    onClick={() => void refresh()}
                    disabled={loading || testingCdp}
                    className={actionButtonClassName}
                  >
                    <ArrowPathIcon className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                    {i18nService.t('browserRefreshStatus')}
                  </button>
                }
              />
              <SetupStep
                number={4}
                complete={cdpConnectionVerified}
                title={i18nService.t('browserStepAuthorizeTitle')}
                description={i18nService.t('browserStepAuthorizeDescription')}
              />
            </div>
          </ChromeConnectionRow>
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-border bg-surface">
        <h3 className="flex items-center gap-2 border-b border-border bg-surface-raised px-4 py-3 text-sm font-semibold text-foreground">
          <ArrowTopRightOnSquareIcon className="h-4 w-4 text-secondary" aria-hidden="true" />
          {i18nService.t('browserLinkTargetsTitle')}
        </h3>
        <div className="divide-y divide-border/50 px-4">
          {[
            {
              key: 'browserWebLinkTarget' as const,
              title: 'browserWebLinkTargetTitle',
              description: 'browserWebLinkTargetDescription',
            },
            {
              key: 'browserHtmlLinkTarget' as const,
              title: 'browserHtmlLinkTargetTitle',
              description: 'browserHtmlLinkTargetDescription',
            },
          ].map(setting => (
            <div
              key={setting.key}
              className="flex min-h-12 items-center justify-between gap-3 py-2"
            >
              <div className="min-w-0">
                <label htmlFor={setting.key} className="text-sm text-foreground">
                  {i18nService.t(setting.title)}
                </label>
                <span id={setting.key + '-description'} className="sr-only">
                  {i18nService.t(setting.description)}
                </span>
              </div>
              <BrowserSelect
                id={setting.key}
                aria-describedby={setting.key + '-description'}
                value={linkTargets[setting.key]}
                disabled={savingLinkTarget}
                onChange={event =>
                  void selectLinkTarget(
                    setting.key,
                    normalizeBrowserLinkTarget(event.target.value, linkTargets[setting.key]),
                  )
                }
              >
                <option value={BrowserLinkTarget.Embedded}>
                  {i18nService.t('browserModeEmbeddedGroupTitle')}
                </option>
                <option value={BrowserLinkTarget.Chrome}>
                  {i18nService.t('browserModeChromeGroupTitle')}
                </option>
              </BrowserSelect>
            </div>
          ))}
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-border bg-surface">
        <h3 className="flex items-center gap-2 border-b border-border bg-surface-raised px-4 py-3 text-sm font-semibold text-foreground">
          <WindowIcon className="h-4 w-4 text-secondary" aria-hidden="true" />
          {i18nService.t('browserEmbeddedSettingsTitle')}
        </h3>
        <div className="divide-y divide-border/50 px-4">
          <WebpageEmbedSettingsRow disabled={isSaving} />
          <div className="flex min-h-12 items-center justify-between gap-3 py-2">
            <label
              htmlFor="browser-search-engine"
              className="text-sm text-foreground"
              title={i18nService.t('browserSearchEngineDescription')}
            >
              {i18nService.t('browserSearchEngineTitle')}
            </label>
            <span id="browser-search-engine-description" className="sr-only">
              {i18nService.t('browserSearchEngineDescription')}
            </span>
            <BrowserSelect
              id="browser-search-engine"
              aria-describedby="browser-search-engine-description"
              value={searchEngine}
              onChange={event =>
                void selectSearchEngine(normalizeBrowserSearchEngine(event.target.value))
              }
            >
              <option value={BrowserSearchEngine.Baidu}>
                {i18nService.t('browserSearchEngineBaidu')}
              </option>
              <option value={BrowserSearchEngine.Google}>
                {i18nService.t('browserSearchEngineGoogle')}
              </option>
            </BrowserSelect>
          </div>
          <div className="flex min-h-12 items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <label htmlFor="browser-tab-limit" className="text-sm text-foreground">
                {i18nService.t('browserTabLimitTitle')}
              </label>
              <p id="browser-tab-limit-description" className="mt-0.5 text-xs text-secondary">
                {i18nService.t('browserTabLimitDescription')}
              </p>
            </div>
            <input
              id="browser-tab-limit"
              type="number"
              min={MIN_BROWSER_TAB_LIMIT}
              max={MAX_BROWSER_TAB_LIMIT}
              step={1}
              value={tabLimit}
              disabled={savingTabLimit}
              aria-describedby="browser-tab-limit-description"
              onChange={event => setTabLimit(event.target.value)}
              onBlur={() => void saveTabLimit()}
              onKeyDown={event => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              className="h-9 w-20 shrink-0 rounded-lg border border-border bg-surface px-3 text-sm text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:opacity-60"
            />
          </div>
          <div className="flex min-h-12 items-center justify-between gap-3 py-2">
            <span id="browser-history-label" className="text-sm text-foreground">
              {i18nService.t('browserHistoryTitle')}
            </span>
            <button
              type="button"
              aria-describedby="browser-history-label"
              className={actionButtonClassName}
              onClick={() => setPage('history')}
            >
              {i18nService.t('browserManage')}
            </button>
          </div>
          <div className="flex min-h-12 items-center justify-between gap-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="text-sm text-foreground">
                {i18nService.t('browserDownloadLocationTitle')}
              </div>
              <p
                className="mt-0.5 truncate text-xs text-secondary"
                title={downloadDirectory || i18nService.t('browserDownloadSystemFolder')}
              >
                {downloadDirectory || i18nService.t('browserDownloadSystemFolder')}
              </p>
            </div>
            <button
              type="button"
              className={actionButtonClassName}
              onClick={() => void chooseDownloadDirectory()}
            >
              {i18nService.t('browserDownloadChangeLocation')}
            </button>
          </div>
          <div className="flex min-h-12 items-center justify-between gap-3 py-2">
            <span className="text-sm text-foreground">
              {i18nService.t('browserAskDownloadLocationTitle')}
            </span>
            <span id="browser-ask-download-description" className="sr-only">
              {i18nService.t('browserAskDownloadLocationDescription')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={askDownloadLocation}
              aria-label={i18nService.t('browserAskDownloadLocationTitle')}
              aria-describedby="browser-ask-download-description"
              onClick={() => void toggleAskDownloadLocation()}
              className={`flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                askDownloadLocation ? 'bg-primary' : 'bg-border'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                  askDownloadLocation ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          <div className="flex min-h-12 items-center justify-between gap-3 py-2">
            <span id="browser-downloads-label" className="text-sm text-foreground">
              {i18nService.t('browserDownloadsTitle')}
            </span>
            <button
              type="button"
              aria-describedby="browser-downloads-label"
              className={actionButtonClassName}
              onClick={() => setPage('downloads')}
            >
              {i18nService.t('browserManage')}
            </button>
          </div>
        </div>
      </section>
      <section
        aria-labelledby="browser-proxy-title"
        className="overflow-hidden rounded-xl border border-border bg-surface"
      >
        <h3
          id="browser-proxy-title"
          className="flex items-center gap-2 border-b border-border bg-surface-raised px-4 py-3 text-sm font-semibold text-foreground"
        >
          <GlobeAltIcon className="h-4 w-4 text-secondary" aria-hidden="true" />
          {i18nService.t('browserProxySettings')}
        </h3>
        <div className="px-4">
          <div className="flex min-h-12 items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <label htmlFor="browser-proxy-mode" className="text-sm text-foreground">
                {i18nService.t('proxyMode')}
              </label>
              <p id="browser-proxy-mode-description" className="mt-0.5 text-xs text-secondary">
                {i18nService.t('browserProxyDescription')}
              </p>
            </div>
            <BrowserSelect
              id="browser-proxy-mode"
              aria-describedby="browser-proxy-mode-description"
              value={browserProxy.mode}
              disabled={isSaving}
              onChange={event =>
                onBrowserProxyChange({ ...browserProxy, mode: event.target.value as ProxyMode })
              }
            >
              <option value={ProxyMode.SYSTEM}>{i18nService.t('useSystemProxy')}</option>
              <option value={ProxyMode.DIRECT}>{i18nService.t('noProxy')}</option>
              <option value={ProxyMode.CUSTOM}>{i18nService.t('customProxy')}</option>
            </BrowserSelect>
          </div>
          {browserProxy.mode === ProxyMode.CUSTOM && (
            <div className="py-3">
              <CustomProxyFields
                id="browser-proxy"
                customProxy={browserProxy.custom}
                handleCustomProxyChange={(key, value) =>
                  onBrowserProxyChange({
                    ...browserProxy,
                    custom: { ...browserProxy.custom, [key]: value },
                  })
                }
                isSaving={isSaving}
              />
            </div>
          )}
          <div className="flex justify-end pb-3">
            <button
              type="submit"
              aria-busy={isSaving}
              disabled={isSaving}
              className={`inline-flex h-9 min-w-[88px] shrink-0 self-end items-center justify-center gap-1.5 rounded-xl px-5 text-sm font-medium text-white shadow-sm transition-all hover:shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${
                saveSucceeded
                  ? 'bg-green-600 hover:bg-green-600'
                  : 'bg-primary hover:bg-primary-hover'
              }`}
            >
              <span className="inline-flex items-center gap-1.5" aria-live="polite">
                {isSaving ? (
                  <>
                    <ArrowPathIcon className="h-4 w-4 animate-spin" aria-hidden="true" />
                    {i18nService.t('saving')}
                  </>
                ) : saveSucceeded ? (
                  <>
                    <CheckCircleIcon className="h-4 w-4 animate-scale-in" aria-hidden="true" />
                    {i18nService.t('settingsSaved')}
                  </>
                ) : (
                  i18nService.t('save')
                )}
              </span>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};

export default BrowserSettingsTab;
