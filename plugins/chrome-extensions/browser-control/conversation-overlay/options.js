/* global chrome */
import { connectionVersions } from './modules/connection-versions.js';
import { localizeOptions, t } from './modules/options-i18n.js';
import { createWebLaunchOptions } from './modules/web-launch-options.js';

localizeOptions();
const { extensionVersion, desktopVersion } = connectionVersions();
document.getElementById('connectionVersions').textContent = t('connectionVersions', {
  extensionVersion: extensionVersion ?? t('versionUnavailable'),
  desktopVersion: desktopVersion ?? t('versionUnavailable'),
});
const webLaunchOptions = createWebLaunchOptions({ document });
const connectionStatus = document.getElementById('connectionStatus');
const bootstrapStatus = document.getElementById('bootstrapStatus');
const accessMode = document.getElementById('accessMode');
const pairingString = document.getElementById('pairingString');
const pair = document.getElementById('pair');
const useLocal = document.getElementById('useLocal');
const disconnectAutomatic = document.getElementById('disconnectAutomatic');
const disconnectManual = document.getElementById('disconnectManual');
const message = document.getElementById('message');
let currentStatus;
let busy = false;
let disposed = false;
let refreshSequence = 0;

function updateControls() {
  const unavailable = busy || !currentStatus;
  useLocal.disabled = unavailable;
  accessMode.disabled = unavailable || !currentStatus.paired;
  pairingString.disabled = unavailable;
  pair.disabled = unavailable || !pairingString.value.trim();
  disconnectAutomatic.disabled = unavailable || (!currentStatus.paired && currentStatus.nativeBootstrap.disabled);
  disconnectManual.disabled = unavailable || !currentStatus.paired;
}

async function refresh() {
  const sequence = ++refreshSequence;
  try {
    const status = await chrome.runtime.sendMessage({ action: 'state' });
    if (disposed || sequence !== refreshSequence) return;
    if (typeof status?.paired !== 'boolean' || !status.nativeBootstrap) throw new Error('Status unavailable');
    currentStatus = status;
    connectionStatus.textContent = t(
      status.paired
        ? status.state === 'on' ? 'connected' : status.state === 'connecting' ? 'connecting' : 'unavailable'
        : 'notPaired',
    );
    connectionStatus.dataset.state = status.state;
    bootstrapStatus.textContent = t(
      status.nativeBootstrap.disabled
        ? 'automaticDisabled'
        : status.nativeBootstrap.state === 'manual_required'
          ? 'manualRequired'
          : status.nativeBootstrap.state === 'ready' ? 'automaticReady' : 'waitingLocal',
    );
    accessMode.value = status.accessMode === 'selected' ? 'selected' : 'all';
  } catch {
    if (disposed || sequence !== refreshSequence) return;
    currentStatus = undefined;
    connectionStatus.textContent = t('statusFailed');
    connectionStatus.dataset.state = 'off';
    bootstrapStatus.textContent = '';
  }
  updateControls();
}

async function perform(task, success, onSuccess = () => {}, progress) {
  if (busy || disposed) return;
  busy = true;
  refreshSequence += 1;
  updateControls();
  message.textContent = progress ? t(progress) : '';
  message.dataset.error = 'false';
  try {
    const result = await task();
    if (!result?.ok) {
      throw new Error(
        result?.error === 'Invalid pairing string.' ? 'invalidPairing' : 'operationFailed',
      );
    }
    onSuccess();
    message.textContent = t(typeof success === 'function' ? success(result) : success);
  } catch (error) {
    message.textContent = t(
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
    () => chrome.runtime.sendMessage({ action: 'automatic' }),
    ({ result }) => result === 'paired' || result === 'existing'
      ? 'paired'
      : result === 'manual_required' ? 'manualRequired' : 'automaticFailed',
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
        action: 'connect',
        pairing: pendingPairingString,
      }),
    'paired',
    () => {
      if (pairingString.value === pendingPairingString) pairingString.value = '';
    },
  );
});
for (const button of [disconnectAutomatic, disconnectManual]) {
  button.addEventListener('click', () => {
    void perform(() => chrome.runtime.sendMessage({ action: 'disconnect' }), 'disconnected');
  });
}
accessMode.addEventListener('change', () => {
  void perform(
    () => chrome.runtime.sendMessage({ action: 'mode', mode: accessMode.value }),
    'accessSaved',
  );
});

connectionStatus.textContent = t('checking');
void refresh();
const stateChanged = ({ type } = {}) => {
  if (type === 'browser-control:state-changed' && !document.hidden && !busy && !disposed) void refresh();
};
chrome.runtime.onMessage.addListener(stateChanged);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !busy && !disposed) void refresh();
});
window.addEventListener(
  'pagehide',
  () => {
    disposed = true;
    webLaunchOptions.dispose();
    refreshSequence += 1;
    chrome.runtime.onMessage.removeListener(stateChanged);
  },
  { once: true },
);
