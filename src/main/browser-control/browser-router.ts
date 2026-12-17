import { randomUUID } from 'node:crypto';

import { describeBrowserCapabilities, isBrowserEmbeddedAction } from '../../../plugins/extensions/browser-control/browserToolContract.js';
import type { BrowserControlView, BrowserTarget } from '../../shared/browser-control/browser-control.js';
import { defaultBrowserProfile } from '../../shared/browser/browser.js';
import { webAddress } from '../../shared/network/web-address.js';
import type { BrowserToolResult, DeviceAnswer, DeviceJob } from '../../shared/protocol.js';

type Proposal = NonNullable<DeviceAnswer['proposal']>;
type BrowserDriver = {
  prepare(input: unknown, job: DeviceJob): Promise<Proposal>;
  execute(ticket: string): Promise<string | BrowserToolResult>;
  cancel(ticket: string): void;
  invalidate(): void;
  finishRun?(runId: string): void;
};

type DriverName = 'embedded' | 'background' | 'extension' | 'cdp';
type Route = { target: BrowserTarget; driver: DriverName };
type Ticket = {
  route: Route;
  runId: string;
  launch?: { address?: string };
  list?: true;
  fallback?: { command: Record<string, unknown>; job: DeviceJob };
};

function failure(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

const stale = () => failure('BROWSER_NOT_DISPATCHED', 'The browser target changed before dispatch. Request a new snapshot.');
const differentRoute = (left: Route | undefined, right: Route) => left && left.driver !== right.driver;
const connectionUnavailable = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'BROWSER_CONNECTION_UNAVAILABLE';

function listsChromeTabs(result: string | BrowserToolResult) {
  try {
    const { tabs } = JSON.parse(typeof result === 'string' ? result : result.text);
    return Array.isArray(tabs) && tabs.length > 0;
  } catch { return false; }
}

export function browserRouter(options: {
  embedded: BrowserDriver & {
    profileNames?(): string[];
    tabStatus?(profile?: string): { tabCount: number; running: boolean };
    emulationDevices?: readonly string[];
  };
  background?: BrowserDriver & { tabStatus?(runId: string, profile?: string): { tabCount: number; running: boolean } };
  chrome: BrowserDriver & { state(): BrowserControlView['chrome'] };
  daily?: BrowserDriver & { state(): { connected: boolean } };
  launchChrome?(address?: string): Promise<boolean>;
  launchDescription?(address?: string): string;
  enabled(): boolean;
  embeddedAllowed(): boolean;
  bundledExtensionVersion?: string;
  changed(): void;
  withdraw(ticket: string): void;
}) {
  let sessionId = '';
  let version = 0;
  let embeddedRevision = 0;
  let chromeRevision = 0;
  let active: Ticket | undefined;
  let bound: Ticket | undefined;
  let switching = false;
  const tickets = new Map<string, Ticket>();
  const drivers = { embedded: options.embedded, background: options.background, extension: options.chrome, cdp: options.daily };

  function defaultTarget(): BrowserTarget {
    return options.embeddedAllowed() ? 'embedded' : 'chrome';
  }

  function view(): BrowserControlView {
    return {
      sessionId, effective: bound?.route.target ?? defaultTarget(), switching, embeddedAllowed: options.embeddedAllowed(),
      bundledExtensionVersion: options.bundledExtensionVersion, chrome: options.chrome.state(),
    };
  }

  function cancel(id: string) {
    const pending = tickets.get(id);
    if (!pending) return;
    tickets.delete(id);
    if (!pending.launch) drivers[pending.route.driver]?.cancel(id);
  }

  function withdrawTickets(only?: DriverName) {
    for (const [id, pending] of tickets) {
      if (only && (pending.route.driver !== only || pending.launch)) continue;
      cancel(id);
      options.withdraw(id);
    }
  }

  function reset() {
    version++;
    withdrawTickets();
    bound = undefined;
    for (const driver of Object.values(drivers)) driver?.invalidate();
  }

  function sync(id: string) {
    if (sessionId === id) return;
    sessionId = id;
    switching = false;
    reset();
    options.changed();
  }

  function embeddedPolicyChanged() {
    switching = !!active;
    if (active) {
      version++;
      withdrawTickets();
    } else reset();
    options.changed();
  }

  function chromeChanged(documentChanged = true) {
    if (documentChanged) {
      chromeRevision++;
      withdrawTickets('extension');
    }
    options.changed();
  }

  function embeddedChanged() {
    embeddedRevision++;
    withdrawTickets('embedded');
  }

  function routeFor(job: DeviceJob, hint: unknown, headless: unknown, command: Record<string, unknown>): Route {
    const previous = bound?.runId === job.runId ? bound.route : undefined;
    if (hint !== undefined && hint !== 'embedded' && hint !== 'chrome')
      throw failure('BROWSER_TARGET_SELECTED', 'Unknown browser target.');
    if (headless !== undefined && typeof headless !== 'boolean')
      throw failure('BROWSER_UNSUPPORTED_ACTION', 'Headless mode requires a boolean value.');
    const scheduled = job.source === 'schedule';
    const chosen = previous?.target ?? hint ?? defaultTarget();
    if (hint && hint !== chosen)
      throw failure('BROWSER_TARGET_SELECTED', 'Use the browser already in use for this turn. Choose a different browser in a new request.');
    if (chosen === 'chrome' && headless === true && !scheduled)
      throw failure('BROWSER_UNSUPPORTED_ACTION', 'Headless mode is available in the built-in browser.');
    if (previous) {
      if (!scheduled && chosen === 'embedded' && headless !== undefined && headless !== (previous.driver === 'background'))
        throw failure('BROWSER_TARGET_SELECTED', 'This turn already has a built-in browser in a different display mode.');
      return previous;
    }
    if (chosen === 'embedded') return { target: chosen, driver: scheduled || headless ? 'background' : 'embedded' };
    const chrome = options.chrome.state();
    const canStartWithoutPage = ['open', 'tabs', 'status', 'doctor'].includes(String(command.action));
    const useExtension = chrome.connected && (!!chrome.page || canStartWithoutPage);
    return { target: chosen, driver: options.daily && !useExtension && canStartWithoutPage ? 'cdp' : 'extension' };
  }

  async function prepare(input: unknown, job: DeviceJob): Promise<Proposal | { text: string }> {
    if (!options.enabled() || sessionId !== job.sessionId) throw stale();
    const { browser: hint, headless, ...command } = (input ?? {}) as Record<string, unknown>;
    const diagnosis = command.action === 'status' || command.action === 'doctor';
    if (!diagnosis && (switching || active))
      throw failure('BROWSER_BUSY', 'Wait for the browser operation or target switch to finish.');
    if (command.action === 'launch') {
      if (hint !== 'chrome' || command.profile !== undefined || !options.launchChrome)
        throw failure('BROWSER_TARGET_UNAVAILABLE', 'Specify Chrome to start the system browser.');
      const suppliedAddress = command.targetUrl ?? command.url;
      const address = webAddress(suppliedAddress);
      if (suppliedAddress !== undefined && !address)
        throw failure('BROWSER_NOT_DISPATCHED', 'Use an HTTP(S) address without embedded credentials.');
      const id = randomUUID();
      tickets.set(id, { route: { target: 'chrome', driver: 'extension' }, runId: job.runId, launch: { address } });
      return { id, path: 'Google Chrome', content: options.launchDescription?.(address) ?? 'Start Google Chrome.' };
    }
    let route = routeFor(job, hint, headless, command);
    if (route.target === 'embedded' && !options.embeddedAllowed()) {
      if (!diagnosis) throw failure('BROWSER_EMBEDDED_DISABLED', 'Built-in browser control is disabled in settings.');
      return { text: JSON.stringify({ browser: route.target, switching, available: false }) };
    }
    const profileNames = route.target === 'embedded' ? options.embedded.profileNames?.() ?? [defaultBrowserProfile] : [];
    const profile = command.profile ?? defaultBrowserProfile;
    if (route.target === 'embedded' && (typeof profile !== 'string' || !profileNames.includes(profile)))
      throw failure('BROWSER_NOT_DISPATCHED', 'Browser profile not found. Use profiles to list available profiles.');
    if (route.target === 'chrome' && command.profile !== undefined)
      throw failure('BROWSER_UNSUPPORTED_ACTION', 'Profiles are available in the built-in browser.');
    if (diagnosis) {
      const chrome = options.chrome.state();
      const connection = route.target === 'embedded' ? undefined : route.driver === 'extension' ? 'extension' : 'cdp';
      const connected = connection === 'extension' ? chrome.connected : options.daily?.state().connected ?? false;
      return { text: JSON.stringify({
        browser: route.target, switching,
        available: connection === 'cdp' ? !!options.daily : connection ? connected : !!drivers[route.driver],
        ...(connection && { connection, connected, ...(connection === 'extension' && job.source !== 'schedule' && { pageShared: !!chrome.page }) }),
        ...(route.target === 'embedded' && {
          profile, headless: route.driver === 'background',
          emulationDevices: options.embedded.emulationDevices,
          ...(route.driver === 'background' ? options.background?.tabStatus?.(job.runId, String(profile)) :
            options.embedded.tabStatus?.(String(profile))),
        }),
        capabilities: describeBrowserCapabilities(route.target, connection, route.target === 'embedded' || chrome.screenshot === true),
      }) };
    }
    const embeddedObservation = (command.action === 'snapshot' || command.action === 'text') &&
      [command.frame, command.interactive, command.urls, command.limit, command.ref].some(value => value !== undefined);
    const embeddedWait = command.action === 'wait' &&
      [command.url, command.loadState, command.timeMs, command.selectorState].some(value => value !== undefined);
    if (route.target !== 'embedded' &&
        (isBrowserEmbeddedAction(command.action) || command.action === 'resize' || command.action === 'clickCoords' ||
          command.action === 'batch' || (command.action === 'screenshot' && command.fullPage === true) ||
          embeddedObservation || embeddedWait))
      throw failure('BROWSER_UNSUPPORTED_ACTION', 'Select the built-in browser for this browser action.');
    if (command.action === 'profiles') {
      return { text: JSON.stringify({ ok: true, defaultProfile: defaultBrowserProfile,
        profiles: profileNames.map(name => ({
          name, isDefault: name === defaultBrowserProfile,
          ...(route.driver === 'background' ? options.background?.tabStatus?.(job.runId, name) ?? { running: false, tabCount: 0 }
            : options.embedded.tabStatus?.(name) ?? { running: false, tabCount: 0 }),
        })) }) };
    }
    const revision = version;
    const pageRevision = () => route.driver === 'embedded' ? embeddedRevision : route.driver === 'extension' ? chromeRevision : 0;
    let pageVersion = pageRevision();
    let driver = drivers[route.driver];
    if (!driver) throw failure('BROWSER_TARGET_UNAVAILABLE', 'This browser connection is unavailable.');
    const current = () => revision === version && sessionId === job.sessionId &&
      (bound?.runId !== job.runId || !differentRoute(bound.route, route));
    const fallback = route.driver === 'extension' && options.daily && bound?.runId !== job.runId &&
      command.action === 'open' ? { command, job } : undefined;
    let proposal: Proposal;
    try { proposal = await driver.prepare(command, job); }
    catch (error) {
      if (!fallback || !connectionUnavailable(error) || !current()) throw error;
      route = { target: 'chrome', driver: 'cdp' };
      pageVersion = pageRevision();
      driver = options.daily!;
      proposal = await driver.prepare(command, job);
    }
    if (!current() || pageVersion !== pageRevision()) {
      driver.cancel(proposal.id);
      throw stale();
    }
    tickets.set(proposal.id, { route, runId: job.runId, ...(command.action === 'tabs' && { list: true }),
      fallback: route.driver === 'extension' ? fallback : undefined });
    return proposal;
  }

  async function execute(id: string) {
    const pending = tickets.get(id);
    if (!pending || active || switching ||
        (!pending.launch && bound?.runId === pending.runId && differentRoute(bound.route, pending.route))) {
      cancel(id);
      throw stale();
    }
    tickets.delete(id);
    active = pending;
    let completed = pending;
    let { driver } = pending.route;
    const revision = version;
    try {
      if (pending.launch) {
        if (!await options.launchChrome?.(pending.launch.address)) throw failure('BROWSER_TARGET_UNAVAILABLE', 'Google Chrome could not be started.');
        return { text: 'Google Chrome opened.' };
      }
      let result: string | BrowserToolResult;
      try { result = await drivers[driver]!.execute(id); }
      catch (error) {
        const retry = pending.fallback;
        if (!retry || !options.daily || !connectionUnavailable(error) || revision !== version ||
            bound?.runId === pending.runId || switching) throw error;
        const prepared = await options.daily.prepare(retry.command, retry.job);
        if (revision !== version || switching) {
          options.daily.cancel(prepared.id);
          throw stale();
        }
        driver = 'cdp';
        completed = { route: { target: 'chrome', driver }, runId: pending.runId };
        result = await options.daily.execute(prepared.id);
      }
      if ((!pending.list || (completed.route.target === 'chrome' && listsChromeTabs(result))) &&
          revision === version && bound?.runId !== pending.runId) {
        bound = completed;
        options.changed();
      }
      return typeof result === 'string' ? { text: result } : result;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'TOOL_OUTCOME_UNKNOWN') {
        if (!pending.launch && revision === version) bound = completed;
        drivers[driver]?.invalidate();
        if (driver === 'extension') chromeChanged();
        else if (driver === 'embedded') embeddedChanged();
      }
      throw error;
    } finally {
      active = undefined;
      if (switching) embeddedPolicyChanged();
    }
  }

  function finishRun(runId: string) {
    version++;
    withdrawTickets();
    for (const driver of Object.values(drivers)) driver?.finishRun?.(runId);
    if (bound?.runId === runId) {
      bound = undefined;
      options.changed();
    }
  }

  return { sync, view, embeddedPolicyChanged, chromeChanged, embeddedChanged, prepare, execute, cancel, finishRun };
}
