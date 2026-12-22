import { connectionVersions } from './modules/connection-versions.js';
import { localizeOptions, setOptionsText, t } from './modules/options-i18n.js';
import { createWebLaunchOptions } from './modules/web-launch-options.js';

const SETTINGS_LANGUAGE_KEY = 'optionsLanguage';
const languageSelect = document.getElementById('settingsLanguage');
const languageStatus = document.getElementById('languageStatus');
const versionLabel = document.getElementById('connectionVersions');
const { extensionVersion, desktopVersion } = connectionVersions();
const storage = globalThis.chrome?.storage?.local;
const webLaunchOptions = createWebLaunchOptions({ document });
const connectionStatus = document.getElementById('connectionStatus');
const bootstrapStatus = document.getElementById('bootstrapStatus');
const accessMode = document.getElementById('accessMode');
const pairingString = document.getElementById('pairingString');
const pair = document.getElementById('pair');
const useLocal = document.getElementById('useLocal');
const disconnect = document.getElementById('disconnect');
const message = document.getElementById('message');
const retiredCustody = document.getElementById('retiredCustody');
let currentStatus;
let busy = false;
let disposed = false;
let refreshSequence = 0;
let languageRevision = 0;
let pendingLanguageSave = Promise.resolve();

function applyLanguage(value) {
  languageSelect.value = localizeOptions(value);
  versionLabel.textContent = t('connectionVersions', {
    extensionVersion: extensionVersion ?? t('versionUnavailable'),
    desktopVersion: desktopVersion ?? t('versionUnavailable'),
  });
}

applyLanguage('zh');
void (async () => {
  try {
    const saved = await storage?.get(SETTINGS_LANGUAGE_KEY);
    if (!disposed && languageRevision === 0) applyLanguage(saved?.[SETTINGS_LANGUAGE_KEY]);
  } catch { /* The default language stays available. */ }
})();
languageStatus.dataset.error = 'true';
languageSelect.addEventListener('change', () => {
  const revision = ++languageRevision;
  const value = languageSelect.value;
  setOptionsText(languageStatus, '');
  applyLanguage(value);
  pendingLanguageSave = pendingLanguageSave
    .then(() => storage.set({ [SETTINGS_LANGUAGE_KEY]: value }))
    .catch(() => {
      if (!disposed && revision === languageRevision) setOptionsText(languageStatus, 'languageSaveFailed');
    });
});

const navigation = [...document.querySelectorAll('.settings-nav button[aria-controls]')];
for (const button of navigation) {
  button.addEventListener('click', () => {
    for (const item of navigation) {
      item.setAttribute('aria-pressed', String(item === button));
      document.getElementById(item.getAttribute('aria-controls')).hidden = item !== button;
    }
  });
}

function updateControls() {
  const blocked = currentStatus?.retiredCopilotCustodyBlocked === true;
  const unavailable = busy || !currentStatus;
  useLocal.disabled = unavailable || blocked;
  accessMode.disabled = unavailable || !currentStatus?.paired || blocked;
  pairingString.disabled = unavailable || blocked;
  pair.disabled = unavailable || blocked || !pairingString.value.trim();
  disconnect.disabled =
    unavailable ||
    (!currentStatus?.paired && currentStatus?.nativeBootstrap?.disabled === true && !blocked);
}

async function refresh() {
  const sequence = ++refreshSequence;
  try {
    const status = await chrome.runtime.sendMessage({ type: 'getStatus' });
    if (disposed || sequence !== refreshSequence) return;
    if (!status || status.ok === false) throw new Error('Status unavailable');
    currentStatus = status;
    const custodyBlocked = status.retiredCopilotCustodyBlocked === true;
    retiredCustody.hidden = !custodyBlocked;
    setOptionsText(connectionStatus,
      custodyBlocked
        ? 'paused'
        : status.paired
          ? status.state === 'on'
            ? 'connected'
            : status.state === 'connecting'
              ? 'connecting'
              : 'unavailable'
          : 'notPaired',
    );
    connectionStatus.dataset.state = custodyBlocked ? 'paused' : status.state;
    setOptionsText(bootstrapStatus,
      status.nativeBootstrap?.disabled
        ? 'automaticDisabled'
        : status.nativeBootstrap?.state === 'manual_required'
          ? 'manualRequired'
          : ['retrying', 'waiting'].includes(status.nativeBootstrap?.state)
            ? 'waitingLocal'
            : 'automaticReady',
    );
    accessMode.value = status.accessMode === 'selected' ? 'selected' : 'all';
  } catch {
    if (disposed || sequence !== refreshSequence) return;
    currentStatus = undefined;
    retiredCustody.hidden = true;
    setOptionsText(connectionStatus, 'statusFailed');
    setOptionsText(bootstrapStatus, '');
    connectionStatus.dataset.state = 'error';
  }
  updateControls();
}

async function perform(task, success, onSuccess = () => {}, progress) {
  if (busy || disposed) return;
  busy = true;
  refreshSequence += 1;
  updateControls();
  setOptionsText(message, progress ?? '');
  message.dataset.error = 'false';
  try {
    const result = await task();
    if (!result || result.ok === false) {
      throw new Error(
        result?.error === 'Invalid pairing string.' ? 'invalidPairing' : 'operationFailed',
      );
    }
    onSuccess();
    setOptionsText(message, typeof success === 'function' ? success(result) : success);
  } catch (error) {
    setOptionsText(message,
      error instanceof Error && error.message === 'invalidPairing'
        ? 'invalidPairing'
        : 'operationFailed',
    );
    message.dataset.error = 'true';
  } finally {
    busy = false;
    if (!disposed) await refresh();
  }
}

useLocal.addEventListener('click', () => {
  void perform(
    () => chrome.runtime.sendMessage({ type: 'setNativeBootstrapEnabled', enabled: true }),
    result => {
      const status = result.result?.status;
      return status === 'paired' || status === 'existing'
        ? 'paired'
        : status === 'manual_required'
          ? 'manualRequired'
          : 'automaticFailed';
    },
    () => {},
    'lookingLocal',
  );
});
pairingString.addEventListener('input', updateControls);
pair.addEventListener('click', () => {
  const pendingPairingString = pairingString.value;
  if (!pendingPairingString.trim()) return;
  void perform(
    () =>
      chrome.runtime.sendMessage({
        type: 'pair',
        pairingString: pendingPairingString,
        accessMode: accessMode.value,
      }),
    'paired',
    () => {
      if (pairingString.value === pendingPairingString) pairingString.value = '';
    },
  );
});
disconnect.addEventListener('click', () => {
  void perform(() => chrome.runtime.sendMessage({ type: 'unpair' }), 'disconnected');
});
accessMode.addEventListener('change', () => {
  void perform(
    () => chrome.runtime.sendMessage({ type: 'setAccessMode', accessMode: accessMode.value }),
    'accessSaved',
  );
});

setOptionsText(connectionStatus, 'checking');
void refresh();
const statusRefreshTimer = setInterval(() => {
  if (!document.hidden && !busy) void refresh();
}, 2_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !busy && !disposed) void refresh();
});
window.addEventListener(
  'pagehide',
  () => {
    disposed = true;
    webLaunchOptions.dispose();
    refreshSequence += 1;
    clearInterval(statusRefreshTimer);
  },
  { once: true },
);
