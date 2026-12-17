import type { SelectedAttachment } from '../protocol.js';
import type { BrowserOptionsBridge } from './browser-options.js';
import type { BrowserAnnotationBridge } from './browser-annotation.js';
import type { BrowserImportBridge } from './browser-import.js';
import type { BrowserRecordingTarget, RecordingActionType } from './browser-recording-guest.js';
import type { RecordingInteraction } from './recording-details.js';
import { localHtmlAddress, nativeHtmlInput } from './local-html.js';
import type { RecordingBody, RecordingBodyDirection, RecordingBodyState } from './recording-network.js';

export const BrowserChannel = {
  State: 'browser:state',
  Profile: 'browser:profile',
  Update: 'browser:update',
  Open: 'browser:open',
  Duplicate: 'browser:duplicate',
  Navigate: 'browser:navigate',
  Action: 'browser:action',
  Layout: 'browser:layout',
  HttpAuthAnswer: 'browser:http-auth-answer',
  History: 'browser:history',
  HistoryList: 'browser:history-list',
  AddressPaste: 'browser:address-paste',
  FocusAddress: 'browser:focus-address',
  HistoryRemove: 'browser:history-remove',
  HistoryFavicon: 'browser:history-favicon',
  Download: 'browser:download',
  DownloadClear: 'browser:download-clear',
  DownloadLocation: 'browser:download-location',
  Demonstration: 'browser:demonstration',
  RecordingReview: 'browser:recording-review',
  RecordingExport: 'browser:recording-export',
  RecordingBody: 'browser:recording-body',
  RecordingOpen: 'browser:recording-open',
  Picture: 'browser:picture',
  Pictures: 'browser:pictures',
  ControlState: 'browser-control:state',
  ControlUpdate: 'browser-control:update',
  ControlEmbedded: 'browser-control:embedded',
  ControlAutomatic: 'browser-control:automatic',
  ControlInspectCdp: 'browser-control:inspect-cdp',
  ControlOpenChromeSetup: 'browser-control:open-chrome-setup',
  ControlTestCdp: 'browser-control:test-cdp',
  ControlPair: 'browser-control:pair',
  ControlCopyPairing: 'browser-control:copy-pairing',
  ControlReveal: 'browser-control:reveal',
  ControlDisconnect: 'browser-control:disconnect',
  ControlFocus: 'browser-control:focus',
} as const;

export type BrowserTarget = 'embedded' | 'chrome';

export interface BrowserControlView {
  sessionId: string;
  effective: BrowserTarget;
  embeddedAllowed: boolean;
  switching: boolean;
  bundledExtensionVersion?: string;
  automaticPairing?: { available: boolean; enabled: boolean };
  chrome: { connected: boolean; screenshot?: boolean; page?: { url: string; title: string } };
}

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

export interface BrowserControlBridge {
  state(sessionId: string): Promise<BrowserControlView>;
  subscribe(listener: (state: BrowserControlView) => void): () => void;
  setEmbeddedAllowed(allowed: boolean): Promise<BrowserControlView>;
  setAutomaticPairing(approved: boolean): Promise<BrowserControlView>;
  inspectCdp(): Promise<BrowserCdpStatus>;
  openChromeSetup(page: keyof typeof chromeSetupAddresses): Promise<boolean>;
  testCdp(): Promise<void>;
  pairing(sessionId: string): Promise<{ endpoint: string; code: string; expiresAt: number }>;
  copyPairing(): Promise<void>;
  revealExtension(): Promise<boolean>;
  disconnect(sessionId: string): Promise<BrowserControlView>;
  focusChrome(sessionId: string): Promise<boolean>;
}

export type BrowserBounds = { x: number; y: number; width: number; height: number };
export type BrowserVisit = { url: string; title: string; pinned: boolean; faviconUrl?: string; lastVisitAt?: number };
export type BrowserAddressSuggestion = Pick<BrowserVisit, 'url' | 'title'>;
export const browserAddressQueryLimit = 512;
export const browserFaviconBytes = 256 * 1024;
export function isBrowserFaviconDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4 * Math.ceil(browserFaviconBytes / 3) + 64 &&
    /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value);
}
export const browserTabLimit = { min: 1, max: 50, initial: 20 } as const;
export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop' | 'close' | 'select' | 'dispose' | 'open-local-external' |
  { type: 'rename'; title: string } | { type: 'mute'; muted: boolean };
export type HistoryAction = 'pin' | 'unpin' | 'delete';
export type DownloadAction = 'cancel' | 'pause' | 'resume' | 'reveal' | 'open' | 'delete';
export type DownloadLocationAction = 'choose' | 'reset' | { askEveryTime: boolean };
export interface DownloadLocation {
  directory: string;
  custom: boolean;
  available: boolean;
  askEveryTime: boolean;
}
export interface BrowserDownload {
  id: string;
  filename: string;
  received: number;
  total: number;
  resumable?: boolean;
  pending?: boolean;
  host?: string;
  updatedAt?: number;
  fileAvailable?: true;
  status: 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted';
}
export interface BrowserStep {
  id: number;
  kind: 'page' | 'note' | 'picture' | RecordingActionType;
  address: string;
  text: string;
  target?: BrowserRecordingTarget;
  value?: string;
  interaction?: RecordingInteraction;
  sensitive?: boolean;
  captureFor?: number;
  relatedStep?: number;
  note?: string;
}
export const demoLimit = { steps: 200, requests: 2000, pictures: 12, pictureBytes: 10 * 1024 * 1024 } as const;
export interface BrowserExchange {
  id: number;
  step?: number;
  method: string;
  status: number;
  milliseconds: number;
  site: number;
  resource?: 'api' | 'document';
  address?: string;
  outcome?: 'complete' | 'failed' | 'cancelled' | 'redirected';
  failure?: 'dns' | 'tls' | 'timeout' | 'blocked' | 'connection' | 'other';
  crossOrigin?: true;
  bodies?: Partial<Record<RecordingBodyDirection, RecordingBodyState>>;
}
export interface BrowserRecording {
  id: number;
  recording: boolean;
  paused?: boolean;
  pictures: boolean;
  network: boolean;
  steps: BrowserStep[];
  requests: BrowserExchange[];
  reference?: string;
}
export type DemonstrationAction = 'stop' | 'pause' | 'resume' | 'capture' |
  { type: 'start'; pictures: boolean; network: boolean };
export type RecordingReviewAction = 'clear' | { type: 'remove'; id: number };
export type RecordingReviewSource = { sessionId: string; recordingId: number; revisionToken?: string };
export type RecordingOpenedRevision = {
  source: RecordingReviewSource;
  recording: BrowserRecording;
  title: string;
  note?: string;
  reference: string;
  readOnly?: true;
  external?: true;
};
export type RecordingReviewExport = {
  format?: 'dev';
  title: string;
  note?: string;
  steps: { id: number; note?: string; value?: string }[];
  requests: number[];
};

export type BrowserHttpAuthRequest = { id: string; origin: string; realm: string };
export type BrowserHttpAuthAnswer = { id: string } | { id: string; username: string; password: string };

export const defaultBrowserProfile = 'embedded';
export const importedBrowserProfile = 'imported';
export function isBrowserProfileName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(value);
}

export interface BrowserState {
  tabs: { id: string; profile: string; title: string; url: string; faviconUrl?: string; customTitle?: string; muted?: boolean }[];
  newTabProfile: string;
  profiles: string[];
  activeId?: string;
  documentRevision: number;
  viewportRevision: number;
  approvedTab?: { sessionId: string; tabId: string };
  capacity: boolean;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  error?: 'load' | 'crash' | 'not-loaded';
  errorCode?: string;
  httpAuth?: BrowserHttpAuthRequest;
  recent: BrowserVisit[];
  downloads: BrowserDownload[];
  demonstration: BrowserRecording;
}

export type BrowserOpenTarget = string | { workspace: string; localHtml: string; navigationSuffix?: string };

export interface BrowserBridge {
  control: BrowserControlBridge;
  options: BrowserOptionsBridge;
  annotation: BrowserAnnotationBridge;
  imports: BrowserImportBridge;
  state(): Promise<BrowserState>;
  chooseProfile(name: string, create?: true): Promise<boolean>;
  subscribe(listener: (state: BrowserState) => void): () => void;
  open(target: BrowserOpenTarget): Promise<string | undefined>;
  duplicate(id: string): Promise<string | undefined>;
  navigate(url: string, id: string): Promise<boolean>;
  action(action: 'open-local-external', id: string): Promise<boolean>;
  action(action: Exclude<BrowserAction, 'open-local-external'>, id?: string): Promise<void>;
  layout(id: string, update: { revision: number; bounds: BrowserBounds | null }): Promise<boolean>;
  answerHttpAuth(answer: BrowserHttpAuthAnswer): Promise<boolean>;
  history(url: string, action: HistoryAction): Promise<void>;
  listHistory(): Promise<BrowserVisit[]>;
  suggestAddress(query: string): Promise<BrowserAddressSuggestion[]>;
  readAddressClipboard(): Promise<string>;
  onFocusAddress(listener: (id: string) => void): () => void;
  removeHistory(urls?: string[]): Promise<void>;
  historyFavicon(url: string): Promise<void>;
  download(id: string, action: DownloadAction): Promise<boolean>;
  clearDownloads(): Promise<void>;
  downloadLocation(action?: DownloadLocationAction): Promise<DownloadLocation>;
  demonstration(id: string, action: DemonstrationAction): Promise<boolean>;
  reviewRecording(source: RecordingReviewSource, action: RecordingReviewAction): Promise<boolean>;
  exportRecording(source: RecordingReviewSource, selection: RecordingReviewExport): Promise<string | undefined>;
  recordingBody(source: RecordingReviewSource, row: number, direction: RecordingBodyDirection): Promise<RecordingBody | undefined>;
  openRecordingRevision(sessionId: string, reference?: string, messageId?: string): Promise<RecordingOpenedRevision | null | undefined>;
  picture(source: RecordingReviewSource, step: number): Promise<string | undefined>;
  pictures(source: RecordingReviewSource, steps: number[]): Promise<SelectedAttachment[] | undefined>;
}

// Canonical HTTP(S) URLs only. Relative addresses and protocol conversion
// belong to the address bar, never to page navigations or the IPC boundary.
export function webAddress(value: unknown): string | undefined {
  // Chromium accepts spaces in some IDN hostnames that Node rejects. Require
  // a non-empty, space-free authority before handing the URL to either parser.
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#\s]+(?:[/?#]|$)/iu.test(value) || /[\p{Cc}\\]/u.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return;
  return url.href;
}

const searchTerm = '{query}';
export const browserSearchTemplateLimit = 2048;

export const browserSearchPresets = [
  { id: 'baidu', name: { zh: '百度', en: 'Baidu' }, template: 'https://www.baidu.com/s?wd={query}' },
  { id: 'google', name: { zh: 'Google', en: 'Google' }, template: 'https://www.google.com/search?q={query}' },
] as const;

export function validBrowserSearchTemplate(value: unknown): value is string {
  if (value === '') return true;
  if (typeof value !== 'string' || value.length > browserSearchTemplateLimit || /[\s#]/u.test(value) ||
      value.split(searchTerm).length !== 2 || !webAddress(value)) return false;
  const queryStart = value.indexOf('?');
  return queryStart >= 0 && value.slice(queryStart + 1).split('&').some(param => /^[^=]+=\{query\}$/.test(param));
}

export function resolveBrowserInput(value: string, template: string | null): { url: string } | { query: string } | undefined {
  const raw = value.trim();
  const local = localHtmlAddress(raw);
  if (local || nativeHtmlInput(raw)) return { url: local ?? raw };
  if (!raw || /^[/?#]/.test(raw) || /[\p{Cc}\\]/u.test(raw)) return;
  const explicit = /^[a-z][\w+.-]*:/i.test(raw) && !/^[\w.-]+:\d+(?:[/?#]|$)/i.test(raw);
  const loopback = /^(?:localhost|127(?:\.\d+){3}|\[::1\])(?=[:/?#]|$)/i.test(raw);
  // Keep web addresses direct. Treat bare numbers as search terms rather than IPv4 shortcuts.
  const keyword = !explicit && !loopback && (/\s/u.test(raw) || !/[.:/?#@]/u.test(raw));
  if (keyword && template === null) return { query: raw };

  let address = explicit ? raw : (loopback ? 'http://' : 'https://') + raw;
  if (keyword && template) {
    if (!validBrowserSearchTemplate(template)) return;
    const encoded = new URLSearchParams({ q: raw }).toString().slice(2);
    address = template.replace(searchTerm, encoded);
  }
  const url = webAddress(address);
  if (url) return { url };
}
