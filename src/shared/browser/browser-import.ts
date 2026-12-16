export const BrowserImportChannel = {
  Import: 'browser:import-data',
  HistorySources: 'browser:history-sources',
  OpenPasswordManager: 'browser:open-password-manager',
  Accounts: 'browser:saved-logins',
  Fill: 'browser:fill-login',
} as const;
export const BrowserCredentialGuestChannel = { Submitted: 'browser-guest:login-submitted' } as const;

export const BrowserImportKind = { Cookies: 'cookies', Passwords: 'passwords', History: 'history' } as const;
export type BrowserImportKind = typeof BrowserImportKind[keyof typeof BrowserImportKind];

export interface BrowserImportResult {
  status: 'complete' | 'canceled' | 'unavailable' | 'invalid';
  imported: number;
  skipped: number;
}

export interface BrowserHistorySource { id: string; browser: string; profile: string }

export interface BrowserSavedLogin { id: string; username: string }

export interface BrowserImportBridge {
  importFile(tabId: string, url: string, kind: BrowserImportKind, revision: number, sourceId?: string): Promise<BrowserImportResult>;
  historySources(tabId: string, url: string, revision: number): Promise<BrowserHistorySource[]>;
  openPasswordManager(tabId: string, url: string, revision: number): Promise<boolean>;
  savedLogins(tabId: string, url: string, revision: number): Promise<BrowserSavedLogin[]>;
  fillLogin(tabId: string, url: string, id: string, revision: number): Promise<boolean>;
}
