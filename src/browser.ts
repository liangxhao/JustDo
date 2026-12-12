export const BrowserChannel = {
  State: 'browser:state',
  Update: 'browser:update',
  Open: 'browser:open',
  Navigate: 'browser:navigate',
  Action: 'browser:action',
  Layout: 'browser:layout',
  History: 'browser:history',
} as const;

export type BrowserBounds = { x: number; y: number; width: number; height: number };
export type BrowserVisit = { url: string; title: string; pinned: boolean };
export const browserTabLimit = { min: 1, max: 50, initial: 20 } as const;
export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop' | 'close' | 'select' | 'dispose';
export type HistoryAction = 'pin' | 'unpin' | 'delete';

export interface BrowserState {
  tabs: { id: string; title: string; url: string }[];
  activeId?: string;
  capacity: boolean;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  error?: 'load' | 'crash';
  recent: BrowserVisit[];
}

export interface BrowserBridge {
  state(): Promise<BrowserState>;
  subscribe(listener: (state: BrowserState) => void): () => void;
  open(url: string): Promise<boolean>;
  navigate(url: string, id: string): Promise<boolean>;
  action(action: BrowserAction, id?: string): Promise<void>;
  layout(id: string, bounds: BrowserBounds | null): Promise<void>;
  history(url: string, action: HistoryAction): Promise<void>;
}

// Canonical HTTP(S) URLs only. Relative addresses and protocol conversion
// belong to the address bar, never to page navigations or the IPC boundary.
export function webAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\p{Cc}\\]/u.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return;
  return url.href;
}
