import { app, BrowserWindow } from 'electron';
import path from 'path';

import { initializationWindowArguments } from '../../../shared/app/initialization';
import { StartupFailureSource } from '../../../shared/app/startupFailure';
import { REPAIR_MODE_AVAILABLE_ARGUMENT } from '../../preload/repairModeArguments';
import { registerAppWindowDiagnostics } from './appWindowFailure';
import { isAllowedMainWindowNavigation } from './browserPanelSecurity';
import { registerContentSecurityPolicy } from './contentSecurityPolicy';
import { getMainWindowGeometry } from './mainWindowGeometry';
import { loadPackagedRenderer } from './renderer/packagedRendererLoader';
import { registerStartupEntryClock } from './startupEntryClock';
import { registerStartupWindowPresentation } from './startupWindowPresentation';

export type InitializationWindow = {
  window: BrowserWindow;
  loaded: Promise<boolean>;
  getApplicationUrl: () => string | undefined;
  reportWindowFailure: ReturnType<typeof registerAppWindowDiagnostics>;
};

/** An in-memory shell can report a bad userData directory before opening profiles. */
export function createInitializationWindow(options: {
  appName: string;
  firstLaunch: boolean;
  startupPresentation?: { route?: import('../../../shared/app/startup/routing').StartupRoute; entryStartedAt?: number };
  preloadPath: string;
  isWindows: boolean;
  isDev: boolean;
  devServerUrl: string;
  devServerPort: number;
  onReady: (window: BrowserWindow) => void;
  getEntryStartedAt?: () => number;
  enterRepairMode?: () => boolean | Promise<boolean>;
}): InitializationWindow {
  const window = new BrowserWindow({
    ...getMainWindowGeometry(),
    title: options.appName,
    frame: !options.isWindows,
    titleBarStyle: options.isWindows ? 'hidden' : undefined,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#F8F9FB',
    webPreferences: {
      partition: 'justdo-initialization',
      additionalArguments: [
        ...initializationWindowArguments(options.firstLaunch, true, options.startupPresentation),
        ...(options.enterRepairMode ? [REPAIR_MODE_AVAILABLE_ARGUMENT] : []),
      ],
      preload: options.preloadPath,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  if (options.getEntryStartedAt) registerStartupEntryClock(window.webContents, options.getEntryStartedAt);
  registerContentSecurityPolicy(
    { isDev: options.isDev, devServerPort: options.devServerPort },
    window.webContents.session,
  );
  let pageLoaded = false;
  let preloadFailed = false;
  const reportWindowFailure = registerAppWindowDiagnostics(window.webContents, 'AppInitialization', source => {
    if (!pageLoaded && source === StartupFailureSource.Preload) preloadFailed = true;
    return pageLoaded;
  }, options.enterRepairMode);
  const markLoaded = registerStartupWindowPresentation(window, options.onReady);
  const navigation = {
    isDev: options.isDev,
    devServerUrl: options.devServerUrl,
    applicationUrl: undefined as string | undefined,
  };
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => {
    if (!isAllowedMainWindowNavigation(event.url, navigation)) event.preventDefault();
  });
  window.webContents.on('will-frame-navigate', event => {
    if (!event.isMainFrame || !isAllowedMainWindowNavigation(event.url, navigation))
      event.preventDefault();
  });
  window.webContents.on('will-redirect', event => {
    if (!isAllowedMainWindowNavigation(event.url, navigation)) event.preventDefault();
  });
  const loading = options.isDev
    ? window.loadURL(options.devServerUrl).then(() => true)
    : loadPackagedRenderer(window, app, path.join(__dirname, '../dist'), url => {
        navigation.applicationUrl = url;
      });
  return {
    window,
    getApplicationUrl: () => navigation.applicationUrl,
    reportWindowFailure,
    loaded: loading.then(success => {
      if (!success || preloadFailed) return false;
      pageLoaded = true;
      markLoaded();
      return true;
    }).catch(error => {
      console.error('[AppInitialization] Window load failed:', error);
      return false;
    }),
  };
}
