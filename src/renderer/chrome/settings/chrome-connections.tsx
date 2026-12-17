import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ClipboardDocumentIcon,
  ExclamationTriangleIcon,
  WindowIcon,
} from '@heroicons/react/24/outline';
import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { chromeSetupAddresses, type BrowserCdpStatus } from '@shared/chrome/chrome.js';
import type { BrowserControl } from '@/features/browser-control/BrowserControl';
import { useLanguage } from '@/services/i18n';
import { BrowserSettingsSwitch } from '@/features/settings/browser-settings-controls';
import { chromeSettingsLabels } from './chrome-settings-labels';
import './chrome-settings.css';

interface ConnectionRowProps {
  variant: 'extension' | 'cdp';
  onTest(): void;
  testing: boolean;
  disabled?: boolean;
  waiting?: string;
  verified?: string;
  error?: string;
  result?: string;
  children: ReactNode;
}

function ChromeConnectionRow({ variant, onTest, testing, disabled, waiting, verified, error, result, children }: ConnectionRowProps) {
  const t = chromeSettingsLabels[useLanguage()];
  const id = 'chrome-' + variant + '-connection';
  const isCdp = variant === 'cdp';
  const [expanded, setExpanded] = useState(false);
  const title = isCdp ? t.cdp : t.extension;
  const testTitle = isCdp ? t.testCdp : t.testExtension;
  return <div className="browser-chrome-connection-group" role="group" aria-label={title} data-result={result}>
    <div className="browser-chrome-connection-row">
      <button type="button" id={id + '-toggle'} className="browser-chrome-connection-toggle"
        aria-expanded={expanded} aria-controls={id + '-details'} onClick={() => setExpanded(value => !value)}>
        <ChevronDownIcon aria-hidden="true" />
        <span>{title}</span>
        {!isCdp && <span className="browser-chrome-recommended">{t.recommended}</span>}
      </button>
      <div className="browser-settings-actions">
        {verified && <span className="browser-chrome-test-success" role="status">
          <CheckCircleIcon aria-hidden="true" />{verified}
        </span>}
        <button id={'test-' + id} type="button" className="browser-settings-action"
          aria-label={testTitle} title={testTitle} aria-busy={testing} disabled={disabled || testing} onClick={onTest}>
          <ArrowPathIcon aria-hidden="true" />{t.testConnection}
        </button>
      </div>
    </div>
    {testing && waiting && <p className="browser-chrome-test-waiting" role="status">{waiting}</p>}
    {error && <p className="browser-chrome-test-error" role="alert">
      <ExclamationTriangleIcon aria-hidden="true" />{error}
    </p>}
    <div id={id + '-details'} hidden={!expanded}>
      <div className="browser-chrome-connection-details">{children}</div>
    </div>
  </div>;
}

function ChromeExtensionConnection({ control }: { control: BrowserControl }) {
  const t = chromeSettingsLabels[useLanguage()];
  const automatic = control.view?.automaticPairing;
  const [automaticFailed, setAutomaticFailed] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<'connected' | 'disconnected' | 'failed'>();
  const [pairing, setPairing] = useState<'copying' | 'copied' | 'failed'>();
  const verified = result === 'connected' && control.view?.chrome.connected;
  const disconnected = result === 'disconnected' && !control.view?.chrome.connected;
  const connectionError = result === 'failed' ? t.extensionFailed : disconnected ? t.extensionDisconnected : undefined;

  async function test() {
    setTesting(true);
    setResult(undefined);
    try {
      const state = await control.refresh({ reportFailure: false });
      setResult(state ? state.chrome.connected ? 'connected' : 'disconnected' : 'failed');
    } catch { setResult('failed'); }
    finally { setTesting(false); }
  }

  async function copyPairing() {
    setPairing('copying');
    try {
      await window.harness.chrome.copyPairing();
      setPairing('copied');
    } catch { setPairing('failed'); }
  }

  return <ChromeConnectionRow variant="extension" onTest={() => void test()} testing={testing} disabled={control.pending}
    verified={verified ? t.extensionConnected : undefined} error={connectionError}
    result={verified ? 'connected' : disconnected ? 'disconnected' : result === 'failed' ? result : undefined}>
    <p>{t.extensionDescription}</p>
    <p>{t.sidebarUsesChrome}</p>
    <div className="browser-chrome-automatic">
      <div>
        <h4>{t.automaticPairing}</h4>
        <p>{t.automaticDescription}</p>
        {automaticFailed && <p className="browser-chrome-test-error" role="alert">{t.automaticFailed}</p>}
      </div>
      {automatic?.available && <BrowserSettingsSwitch id="chrome-automatic-pairing" aria-label={t.allowAutomatic}
        aria-checked={automatic.enabled} disabled={control.pending} onClick={async () => {
          setAutomaticFailed(false);
          if (!await control.apply(() => window.harness.chrome.setAutomaticPairing(!automatic.enabled))) setAutomaticFailed(true);
        }} />}
    </div>
    <details id="chrome-manual-pairing" className="browser-chrome-manual">
      <summary className="browser-chrome-install-summary">
        <ChevronDownIcon aria-hidden="true" />{t.manual}
      </summary>
      <div className="browser-chrome-manual-body">
        <p>{t.manualDescription}</p>
        <div className="browser-settings-actions">
          <button type="button" id="copy-chrome-pairing" className="browser-settings-action"
            disabled={pairing === 'copying' || !control.view || control.view.chrome.connected} onClick={() => void copyPairing()}>
            <ClipboardDocumentIcon aria-hidden="true" />{t.copyPairing}
          </button>
          {pairing === 'copied' && <span className="browser-chrome-test-success" role="status">
            <CheckCircleIcon aria-hidden="true" />{t.copiedPairing}
          </span>}
          {pairing === 'failed' && <p className="browser-chrome-test-error" role="alert">{t.pairingFailed}</p>}
        </div>
      </div>
    </details>
  </ChromeConnectionRow>;
}

function ChromeSetupStep({ number, complete, title, children, action }: {
  number: number; complete: boolean; title: string; children: ReactNode; action?: ReactNode;
}) {
  return <div className="browser-chrome-setup-step" data-complete={complete}>
    <span className="browser-chrome-setup-marker" aria-label={String(number)}>
      {complete ? <CheckCircleIcon aria-hidden="true" /> : number}
    </span>
    <div className="browser-chrome-setup-content">
      <h4>{title}</h4>
      <p>{children}</p>
    </div>
    {action}
  </div>;
}

function ChromeCdpConnection() {
  const t = chromeSettingsLabels[useLanguage()];
  const [status, setStatus] = useState<BrowserCdpStatus>();
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<'connected' | 'failed' | 'timeout'>();
  const [address, setAddress] = useState<'copying' | 'copied' | 'failed'>();
  const bridge = window.harness.chrome;
  const refresh = useCallback(async () => {
    setLoading(true);
    setResult(undefined);
    try { setStatus(await bridge.inspectCdp()); }
    catch { setStatus(undefined); }
    finally { setLoading(false); }
  }, [bridge]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function test() {
    setTesting(true);
    setResult(undefined);
    try {
      await bridge.testCdp();
      setResult('connected');
    } catch (error) {
      setResult(error instanceof Error && /timed?\s*out|timeout/i.test(error.message) ? 'timeout' : 'failed');
    } finally { setTesting(false); }
  }

  async function copyAddress() {
    setAddress('copying');
    try {
      setAddress(await bridge.openChromeSetup('remoteDebugging') ? 'copied' : 'failed');
    } catch { setAddress('failed'); }
  }

  const ready = status?.endpointReachable === true;
  const verified = result === 'connected';
  const statusLabel = loading ? t.statusLoading : !status ? t.statusFailed : ready ? t.statusReady
    : status.issue === 'port-occupied-by-other-process' ? t.statusOccupied
      : status.issue === 'chrome-restart-required' ? t.statusRestart : t.statusNotReady;
  const description = status?.issue === 'port-occupied-by-other-process' ? t.occupiedPortDescription
    : status?.issue === 'chrome-restart-required' ? t.staleDebuggingDescription : t.restartStepDescription;

  return <ChromeConnectionRow variant="cdp" onTest={() => void test()} disabled={loading || !ready} testing={testing}
    waiting={t.authorizationWaiting} verified={verified ? t.cdpVerified : undefined} result={result}
    error={result === 'timeout' ? t.authorizationTimedOut : result === 'failed' ? t.cdpFailed : undefined}>
    <p>{t.cdpDescription}</p>
    <div className="browser-chrome-cdp-status" role="status" aria-live="polite" data-ready={ready}>
      {ready ? <CheckCircleIcon aria-hidden="true" /> : <ExclamationTriangleIcon aria-hidden="true" />}
      <div>
        <strong>{statusLabel}</strong>
        {status?.activePort && <div className="browser-chrome-cdp-port">
          <div>{t.detectedPort}: {status.activePort}</div>
          <div>{status.activePortOwner
            ? t.portOwner(status.activePortOwner.processName || t.processUnknown, status.activePortOwner.pid)
            : status.issue === 'chrome-restart-required' ? t.portUnoccupied : t.portOwnerUnknown}</div>
        </div>}
      </div>
    </div>
    <div className="browser-chrome-setup">
      <ChromeSetupStep number={1} complete={status?.chromeFound === true} title={t.chromeStep}>
        {t.chromeStepDescription}
      </ChromeSetupStep>
      <ChromeSetupStep number={2} complete={status?.remoteDebuggingEnabled === true} title={t.debuggingStep}
        action={<button type="button" id="copy-chrome-debugging-address" className="browser-settings-action"
          disabled={testing || address === 'copying' || status?.chromeFound !== true} onClick={() => void copyAddress()}>
          <ArrowTopRightOnSquareIcon aria-hidden="true" />{t.copyDebuggingAddress}
        </button>}>
        {t.debuggingStepDescription}
      </ChromeSetupStep>
      {address === 'copied' && <div className="browser-chrome-address-copied" role="status">
        {t.debuggingAddressCopied} <code>{chromeSetupAddresses.remoteDebugging}</code>
      </div>}
      {address === 'failed' && <p className="browser-chrome-test-error" role="alert">{t.openSetupFailed}</p>}
      <ChromeSetupStep number={3} complete={ready} title={t.restartStep}
        action={<button type="button" id="refresh-chrome-cdp-status" className="browser-settings-action"
          aria-busy={loading} disabled={loading || testing} onClick={() => void refresh()}>
          <ArrowPathIcon aria-hidden="true" />{t.refresh}
        </button>}>
        {description}
      </ChromeSetupStep>
      <ChromeSetupStep number={4} complete={verified} title={t.authorizeStep}>
        {t.authorizeStepDescription}
      </ChromeSetupStep>
    </div>
  </ChromeConnectionRow>;
}

export function ChromeConnectionSettings({ control }: { control: BrowserControl }) {
  const t = chromeSettingsLabels[useLanguage()];
  return <section className="browser-settings-card" id="browser-chrome-connections" aria-labelledby="chrome-connections-title">
    <header className="browser-settings-heading">
      <div>
        <h2 id="chrome-connections-title"><WindowIcon aria-hidden="true" />{t.title}</h2>
        <p>{t.description}</p>
      </div>
    </header>
    <div className="browser-chrome-connections-body">
      <ChromeExtensionConnection key={control.sessionId} control={control} />
      <ChromeCdpConnection />
    </div>
  </section>;
}
