import { readFileSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { gt, prerelease } from 'semver';

import {
  AppUpdateCheckFrequency as Frequency, DEFAULT_APP_UPDATE_CHECK_FREQUENCY,
  type AppReleaseHistory,
  type AppUpdateActionResult, type AppUpdateCheckFrequency, type AppUpdateErrorCode,
  type AppUpdatePreferences, type AppUpdateState,
} from '../../../shared/app/appUpdate.js';
import { UPDATE_RELEASE_FILE, UPDATE_RELEASE_HISTORY_FILE,
  updateConfiguration, updateInstallerName, type UpdateRelease } from '../../../shared/app/update-release.js';
import { writeDocument } from '../../storage/replace-file.js';
import { mainLog } from '../logging/logger.js';
import { prepareUpdateInstaller, readReleaseHistory, readUpdateRelease, saveUpdateInstaller, type PreparedUpdateInstaller } from './update-release.js';

const STARTUP_CHECK_DELAY = 10_000;
const CHECK_HOUR = 10;
const CHECK_TIMEOUT = 10_000;
const DOWNLOAD_TIMEOUT = 60 * 60_000;

export function nextAutomaticCheckAt(frequency: AppUpdateCheckFrequency, now: number, last?: number) {
  if (frequency === Frequency.Never) return;
  const slot = new Date(now);
  slot.setHours(CHECK_HOUR, 0, 0, 0);
  const days = frequency === Frequency.Weekly ? 7 : 1;
  if (frequency === Frequency.Weekly) slot.setDate(slot.getDate() - (slot.getDay() + 6) % 7);
  if (slot.getTime() > now) slot.setDate(slot.getDate() - days);
  if (last === undefined || last < slot.getTime() || last > now) return now + STARTUP_CHECK_DELAY;
  slot.setDate(slot.getDate() + days);
  return slot.getTime();
}

function isFrequency(value: unknown): value is AppUpdateCheckFrequency {
  return value === Frequency.Never || value === Frequency.Daily || value === Frequency.Weekly;
}

type UpdateOptions = {
  currentVersion: string;
  product: string;
  settings: string;
  cache: string;
  unavailableReason?: AppUpdatePreferences['unavailableReason'];
  configuration?: NonNullable<ReturnType<typeof updateConfiguration>>;
  emit: (state: AppUpdateState) => void;
  requestInstall: (installer: PreparedUpdateInstaller) => boolean;
  fetch?: typeof fetch;
  prepareInstaller?: typeof prepareUpdateInstaller;
};

export class AutoUpdateService {
  private current: AppUpdateState;
  private checkFrequency: AppUpdateCheckFrequency = DEFAULT_APP_UPDATE_CHECK_FREQUENCY;
  private lastAutomaticCheck?: number;
  private nextAutomaticCheck?: number;
  private timer?: ReturnType<typeof setTimeout>;
  private preferenceWrites = Promise.resolve();
  private readonly settingsFile: string;
  private readonly installerFile: string;
  private readonly controller = new AbortController();
  private release?: UpdateRelease;
  private checkTask?: Promise<AppUpdateState>;
  private downloadTask?: Promise<AppUpdateActionResult>;
  private releaseHistoryTask?: Promise<AppReleaseHistory>;
  private closed = false;

  constructor(private readonly options: UpdateOptions) {
    this.settingsFile = join(options.settings, 'update-preferences.json');
    this.installerFile = join(options.cache, 'pending.exe');
    this.current = { revision: 0, phase: options.configuration ? 'idle' : 'unsupported', currentVersion: options.currentVersion };
    try {
      const { checkFrequency, lastAutomaticCheck } = JSON.parse(readFileSync(this.settingsFile, 'utf8'));
      if (isFrequency(checkFrequency)) this.checkFrequency = checkFrequency;
      if (typeof lastAutomaticCheck === 'number' && Number.isFinite(lastAutomaticCheck)) this.lastAutomaticCheck = lastAutomaticCheck;
    } catch { /* Missing or invalid settings use the defaults. */ }
    this.schedule();
  }

  state(): AppUpdateState { return { ...this.current }; }

  preferences(): AppUpdatePreferences {
    return {
      supported: !!this.options.configuration, checkFrequency: this.checkFrequency,
      nextCheckAt: this.nextAutomaticCheck, unavailableReason: this.options.unavailableReason,
    };
  }

  async setCheckFrequency(value: unknown) {
    if (!isFrequency(value)) throw new Error('Invalid automatic update frequency');
    if (!this.options.configuration || this.closed) return this.preferences();
    await this.persist(value);
    return this.preferences();
  }

  private persist(checkFrequency?: AppUpdateCheckFrequency) {
    const operation = this.preferenceWrites.then(async () => {
      const frequency = checkFrequency ?? this.checkFrequency;
      await writeDocument(this.settingsFile, JSON.stringify({
        checkFrequency: frequency, lastAutomaticCheck: this.lastAutomaticCheck,
      }));
      if (checkFrequency !== undefined) {
        this.checkFrequency = checkFrequency;
        this.schedule();
      }
    });
    this.preferenceWrites = operation.catch(() => {});
    return operation;
  }

  private schedule() {
    clearTimeout(this.timer);
    this.nextAutomaticCheck = undefined;
    if (!this.options.configuration || this.closed) return;
    const now = Date.now();
    const next = nextAutomaticCheckAt(this.checkFrequency, now, this.lastAutomaticCheck);
    if (next === undefined) return;
    this.nextAutomaticCheck = next;
    this.timer = setTimeout(() => {
      this.lastAutomaticCheck = Date.now();
      void this.persist().catch(() => mainLog.warn('AutoUpdate', 'Could not record the automatic check time'));
      this.schedule();
      void this.check();
    }, next - now);
    this.timer.unref();
  }

  private transition(update: Omit<AppUpdateState, 'currentVersion' | 'revision'>) {
    this.current = { ...update, revision: this.current.revision + 1, currentVersion: this.options.currentVersion };
    if (!this.closed) this.options.emit(this.state());
  }

  private fail(errorCode: AppUpdateErrorCode) {
    if (this.closed) return;
    mainLog.warn('AutoUpdate', 'Update operation failed', { errorCode });
    this.transition({ ...this.current, phase: 'error', errorCode, downloadPercent: undefined });
  }

  private fetch(file: string, timeout: number) {
    return (this.options.fetch ?? globalThis.fetch)(new URL(file, this.options.configuration?.feedUrl), {
      cache: 'no-store', credentials: 'omit',
      signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(timeout)]),
    });
  }

  check(): Promise<AppUpdateState> {
    if (this.checkTask) return this.checkTask;
    if (!this.options.configuration || this.closed ||
        this.current.phase === 'downloading' || this.current.phase === 'downloaded' || this.current.phase === 'installing')
      return Promise.resolve(this.state());
    this.release = undefined;
    this.transition({ phase: 'checking' });
    this.checkTask = this.fetch(UPDATE_RELEASE_FILE, CHECK_TIMEOUT)
      .then(readUpdateRelease)
      .then(release => {
        if (this.closed) return;
        if (!prerelease(release.version) && gt(release.version, this.options.currentVersion)) {
          this.release = release;
          this.transition({ phase: 'available', availableVersion: release.version, releaseNotes: release.releaseNotes });
        } else this.transition({ phase: 'up-to-date' });
      })
      .catch(() => this.fail('CHECK_FAILED'))
      .then(() => this.state())
      .finally(() => { this.checkTask = undefined; });
    return this.checkTask;
  }

  releaseHistory(): Promise<AppReleaseHistory | null> {
    if (!this.options.configuration || this.closed) return Promise.resolve(null);
    if (this.releaseHistoryTask) return this.releaseHistoryTask;
    this.releaseHistoryTask = this.fetch(UPDATE_RELEASE_HISTORY_FILE, CHECK_TIMEOUT)
      .then(readReleaseHistory)
      .catch(() => { throw new Error('Release history unavailable'); })
      .finally(() => { this.releaseHistoryTask = undefined; });
    return this.releaseHistoryTask;
  }

  download(): Promise<AppUpdateActionResult> {
    if (this.downloadTask) return this.downloadTask;
    const { release, current } = this;
    const configuration = this.options.configuration;
    if (!configuration || !release || this.closed ||
        (current.phase !== 'available' && !(current.phase === 'error' && current.errorCode === 'DOWNLOAD_FAILED')))
      return Promise.resolve({ success: false, state: this.state(), errorCode: 'DOWNLOAD_FAILED' });
    this.transition({ ...current, phase: 'downloading', errorCode: undefined, downloadPercent: 0 });
    this.downloadTask = this.downloadInstaller(release)
      .then(() => {
        if (this.closed) return { success: false, state: this.state() };
        this.transition({ ...this.current, phase: 'downloaded', downloadPercent: undefined });
        return { success: true, state: this.state() };
      })
      .catch(async () => {
        await rm(this.installerFile, { force: true }).catch(() => {});
        this.fail('DOWNLOAD_FAILED');
        return { success: false, state: this.state(), errorCode: 'DOWNLOAD_FAILED' as const };
      })
      .finally(() => { this.downloadTask = undefined; });
    return this.downloadTask;
  }

  private async downloadInstaller(release: UpdateRelease) {
    await mkdir(this.options.cache, { recursive: true });
    await rm(this.installerFile, { force: true });
    this.controller.signal.throwIfAborted();
    const response = await this.fetch(updateInstallerName(this.options.product, release.version), DOWNLOAD_TIMEOUT);
    await saveUpdateInstaller(response, this.installerFile, release, downloadPercent => {
      if (!this.closed && this.current.downloadPercent !== downloadPercent)
        this.transition({ ...this.current, downloadPercent });
    });
    this.controller.signal.throwIfAborted();
  }

  async install(): Promise<AppUpdateActionResult> {
    const { release } = this;
    const configuration = this.options.configuration;
    if (!configuration || !release || this.closed || this.current.phase !== 'downloaded')
      return { success: false, state: this.state(), errorCode: 'INSTALL_FAILED' };
    this.transition({ ...this.current, phase: 'installing' });
    let installer: PreparedUpdateInstaller | undefined;
    try {
      installer = await (this.options.prepareInstaller ?? prepareUpdateInstaller)(
        this.installerFile, release, this.controller.signal,
      );
      if (!this.closed && this.options.requestInstall(installer))
        return { success: true, state: this.state() };
      installer.cancel();
      this.cancelInstall();
      return { success: false, state: this.state() };
    } catch {
      installer?.cancel();
      await rm(this.installerFile, { force: true }).catch(() => {});
      this.fail('INSTALL_FAILED');
      return { success: false, state: this.state(), errorCode: 'INSTALL_FAILED' };
    }
  }

  cancelInstall() {
    if (!this.closed && this.current.phase === 'installing') this.transition({ ...this.current, phase: 'downloaded' });
  }

  async close(preserveInstaller: boolean) {
    this.closed = true;
    clearTimeout(this.timer);
    if (!preserveInstaller) this.controller.abort();
    await this.preferenceWrites;
    if (!preserveInstaller && this.options.configuration) await rm(this.installerFile, { force: true }).catch(() => {});
  }
}
