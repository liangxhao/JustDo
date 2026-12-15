import type { SelectedAttachment } from '../protocol.js';
import type { BrowserOptionsBridge } from './browser-options.js';
import type { BrowserAnnotationBridge } from './browser-annotation.js';
import type { BrowserImportBridge } from './browser-import.js';

export const BrowserChannel = {
  State: 'browser:state',
  Update: 'browser:update',
  Open: 'browser:open',
  Navigate: 'browser:navigate',
  Action: 'browser:action',
  Layout: 'browser:layout',
  History: 'browser:history',
  HistoryList: 'browser:history-list',
  HistoryRemove: 'browser:history-remove',
  HistoryFavicon: 'browser:history-favicon',
  Download: 'browser:download',
  DownloadClear: 'browser:download-clear',
  DownloadLocation: 'browser:download-location',
  Demonstration: 'browser:demonstration',
  Picture: 'browser:picture',
  Pictures: 'browser:pictures',
} as const;

export type BrowserBounds = { x: number; y: number; width: number; height: number };
export type BrowserVisit = { url: string; title: string; pinned: boolean; faviconUrl?: string; lastVisitAt?: number };
export const browserFaviconBytes = 256 * 1024;
export function isBrowserFaviconDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4 * Math.ceil(browserFaviconBytes / 3) + 64 &&
    /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value);
}
export const browserTabLimit = { min: 1, max: 50, initial: 20 } as const;
export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop' | 'close' | 'select' | 'dispose';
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
  kind: 'page' | 'click' | 'scroll' | 'note' | 'picture';
  address: string;
  text: string;
}
export const demoLimit = { steps: 100, requests: 80, pictures: 4 } as const;
export interface BrowserExchange {
  id: number;
  step?: number;
  method: string;
  status: number;
  milliseconds: number;
  site: number;
}
export interface BrowserRecording {
  recording: boolean;
  paused?: boolean;
  pictures: boolean;
  network: boolean;
  steps: BrowserStep[];
  requests: BrowserExchange[];
}
export type DemonstrationAction = 'stop' | 'pause' | 'resume' | 'clear' | 'capture' |
  { type: 'start'; pictures: boolean; network: boolean } | { type: 'remove'; id: number };

export interface BrowserState {
  tabs: { id: string; title: string; url: string; faviconUrl?: string }[];
  activeId?: string;
  documentRevision: number;
  approvedTab?: { sessionId: string; tabId: string };
  capacity: boolean;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  error?: 'load' | 'crash';
  recent: BrowserVisit[];
  downloads: BrowserDownload[];
  demonstration: BrowserRecording;
}

export interface BrowserBridge {
  options: BrowserOptionsBridge;
  annotation: BrowserAnnotationBridge;
  imports: BrowserImportBridge;
  state(): Promise<BrowserState>;
  subscribe(listener: (state: BrowserState) => void): () => void;
  open(url: string): Promise<string | undefined>;
  navigate(url: string, id: string): Promise<boolean>;
  action(action: BrowserAction, id?: string): Promise<void>;
  layout(id: string, bounds: BrowserBounds | null): Promise<void>;
  history(url: string, action: HistoryAction): Promise<void>;
  listHistory(): Promise<BrowserVisit[]>;
  removeHistory(urls?: string[]): Promise<void>;
  historyFavicon(url: string): Promise<void>;
  download(id: string, action: DownloadAction): Promise<boolean>;
  clearDownloads(): Promise<void>;
  downloadLocation(action?: DownloadLocationAction): Promise<DownloadLocation>;
  demonstration(id: string, action: DemonstrationAction): Promise<boolean>;
  picture(id: string, step: number): Promise<string | undefined>;
  pictures(id: string, sessionId: string, steps: number[]): Promise<SelectedAttachment[] | undefined>;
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
