/* global chrome */
import { handleAppServerMessage } from './conversation-overlay/modules/app-server-background.js';
import { createBrowserActionBroker, registerSidePanelBrowser } from './conversation-overlay/modules/sidepanel-browser-background.js';
import { createDesktopBrowserAuthority } from './conversation-overlay/modules/desktop-browser-authority.js';
import { BROWSER_REGISTER_METHOD } from './conversation-overlay/modules/sidepanel-browser-client.js';
import { initializeTabSidePanel } from './conversation-overlay/modules/tab-side-panel.js';
import { updateToolbarIcon } from './conversation-overlay/modules/toolbar-icon.js';
import { createWebLaunchBackground } from './conversation-overlay/modules/web-launch-background.js';
import { trustedExtensionPage } from './conversation-overlay/modules/web-launch-security.js';

export function initializeChromeAssistant({ policy, desktopDocuments, ready, isConnected, relayIdentity }) {
  const broker = createBrowserActionBroker({ accessReady: ready, policy, desktopDocuments });
  const authority = createDesktopBrowserAuthority({ broker, policy, getRelayGeneration: relayIdentity });
  let registered = false;
  let publishedRelay;
  let publishTail = Promise.resolve();
  const controller = createWebLaunchBackground({
    browserRequest: (request, { signal }) => authority.request(request, signal),
    onBrowserConnection: connected => {
      registered = connected;
      if (connected) publish();
      else {
        publishedRelay = undefined;
        authority.clear();
      }
    },
  });
  function publish() {
    publishTail = publishTail.then(async () => {
      const connected = relayIdentity();
      if (!registered || publishedRelay === connected) return;
      await controller.client.request(BROWSER_REGISTER_METHOD, { connected: !!connected });
      if (registered) publishedRelay = connected;
    }).catch(() => {});
  }
  const handlePanel = initializeTabSidePanel(chrome, controller);
  registerSidePanelBrowser({ broker });
  chrome.runtime.onMessageExternal.addListener((message, sender, reply) =>
    controller.handleExternalMessage(message, sender, reply));
  void updateToolbarIcon(isConnected);
  return {
    relayChanged: () => {
      toolbarStateChanged(isConnected);
      if (!relayIdentity()) authority.clear();
      publish();
    },
    handleMessage(message, sender, reply) {
      if (message?.type === 'web-launch:panel:event') return false;
      if (handlePanel(message, sender, reply) || controller.handleMessage(message, sender, reply)) return true;
      return trustedExtensionPage(sender) && handleAppServerMessage(message, reply);
    },
  };
}

export function toolbarStateChanged(isConnected) {
  void updateToolbarIcon(isConnected);
  void chrome.runtime.sendMessage({ type: 'browser-control:state-changed' }).catch(() => {});
}
