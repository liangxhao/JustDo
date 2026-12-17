import type { BrowserControlView } from '../browser-control/browser-control.js';

export const ChromeBrowserLinkChannel = 'browser:open-chrome-link';

export const ChromeControlChannel = {
  Automatic: 'browser-control:automatic',
  InspectCdp: 'browser-control:inspect-cdp',
  OpenChromeSetup: 'browser-control:open-chrome-setup',
  TestCdp: 'browser-control:test-cdp',
  Pair: 'browser-control:pair',
  CopyPairing: 'browser-control:copy-pairing',
  Reveal: 'browser-control:reveal',
  Disconnect: 'browser-control:disconnect',
  Focus: 'browser-control:focus',
} as const;

export const chromeSetupAddresses = {
  extensions: 'chrome://extensions',
  remoteDebugging: 'chrome://inspect/#remote-debugging',
} as const;

export type BrowserCdpIssue = 'unsupported-platform' | 'chrome-not-found' | 'remote-debugging-disabled' |
  'port-occupied-by-other-process' | 'chrome-restart-required' | 'not-running';

export interface BrowserCdpStatus {
  chromeFound: boolean;
  remoteDebuggingEnabled: boolean;
  activePort: number | null;
  activePortOwner: { pid: number; processName: string | null } | null;
  endpointReachable: boolean;
  issue: BrowserCdpIssue | null;
}

export interface ChromeBridge {
  openLink(url: string): Promise<boolean>;
  setAutomaticPairing(approved: boolean): Promise<BrowserControlView>;
  inspectCdp(): Promise<BrowserCdpStatus>;
  openChromeSetup(page: keyof typeof chromeSetupAddresses): Promise<boolean>;
  testCdp(): Promise<void>;
  pairing(): Promise<{ endpoint: string; code: string; expiresAt: number }>;
  copyPairing(): Promise<void>;
  revealExtension(): Promise<boolean>;
  disconnect(): Promise<BrowserControlView>;
  focusChrome(sessionId: string): Promise<boolean>;
}
