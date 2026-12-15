export interface ChromeTab {
  id?: number;
  openerTabId?: number;
  windowId: number;
  groupId: number;
  active: boolean;
  incognito: boolean;
  discarded?: boolean;
  title?: string;
  url?: string;
  pendingUrl?: string;
  status?: string;
}

type AppEvent<Args extends unknown[]> = {
  addListener(callback: (...args: Args) => void): void;
  removeListener(callback: (...args: Args) => void): void;
};
type Storage = { get(keys: string | string[]): Promise<Record<string, unknown>>; set(data: Record<string, unknown>): Promise<void> };
export type DebugTarget = { tabId: number } | { targetId: string };

interface ChromeApi {
  runtime: {
    getURL(path: string): string;
    openOptionsPage(): Promise<void>;
    sendMessage(message: unknown): Promise<unknown>;
    sendNativeMessage(host: string, message: unknown): Promise<unknown>;
    onStartup: AppEvent<[]>;
    onMessage: AppEvent<[unknown, { url?: string }, (reply: unknown) => void]>;
  };
  i18n: { getMessage(key: string, substitution?: string): string };
  action: { setBadgeText(options: { text: string }): Promise<void> };
  alarms: {
    create(name: string, options: { delayInMinutes: number }): void;
    clear(name: string): Promise<boolean>;
    onAlarm: AppEvent<[{ name: string }]>;
  };
  storage: { local: Storage; session: Storage };
  tabs: {
    query(options: { active?: boolean; currentWindow?: boolean; lastFocusedWindow?: boolean }): Promise<ChromeTab[]>;
    get(id: number): Promise<ChromeTab>;
    create(options: { url: string; active: boolean; windowId: number }): Promise<ChromeTab>;
    update(id: number, options: { active?: boolean; url?: string }): Promise<ChromeTab>;
    group(options: { tabIds: number; groupId?: number; createProperties?: { windowId: number } }): Promise<number>;
    ungroup(ids: number): Promise<void>;
    onCreated: AppEvent<[ChromeTab]>;
    onUpdated: AppEvent<[number, { status?: string; url?: string; title?: string; groupId?: number; discarded?: boolean }, ChromeTab]>;
    onActivated: AppEvent<[{ tabId: number; windowId: number }]>;
    onRemoved: AppEvent<[number]>;
    onReplaced: AppEvent<[number, number]>;
    onDetached: AppEvent<[number]>;
  };
  tabGroups: {
    update(id: number, options: { color: 'orange'; title: string }): Promise<unknown>;
  };
  windows: {
    getLastFocused(): Promise<{ id?: number; state?: string; incognito?: boolean; type?: string }>;
    update(id: number, options: { focused: boolean }): Promise<unknown>;
    onFocusChanged: AppEvent<[number]>;
  };
  webNavigation: {
    getFrame(options: { tabId: number; frameId: 0 }): Promise<{
      documentId: string;
      documentLifecycle: string;
      errorOccurred: boolean;
      url: string;
    } | null>;
    onCommitted: AppEvent<[{ tabId: number; frameId: number }]>;
  };
  debugger: {
    attach(target: DebugTarget, version: '1.3'): Promise<void>;
    detach(target: DebugTarget): Promise<void>;
    sendCommand(target: DebugTarget, method: string, params: Record<string, unknown>): Promise<unknown>;
    onDetach: AppEvent<[DebugTarget, 'target_closed' | 'canceled_by_user']>;
  };
}

export const chromeApi = (globalThis as typeof globalThis & { chrome: ChromeApi }).chrome;
