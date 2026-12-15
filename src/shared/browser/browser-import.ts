export const BrowserImportChannel = {
  Import: 'browser:import-data',
  Accounts: 'browser:saved-logins',
  Fill: 'browser:fill-login',
} as const;

export const BrowserImportKind = { Cookies: 'cookies', Passwords: 'passwords' } as const;
export type BrowserImportKind = typeof BrowserImportKind[keyof typeof BrowserImportKind];

export interface BrowserImportResult {
  status: 'complete' | 'canceled' | 'unavailable' | 'invalid';
  imported: number;
  skipped: number;
}

export interface BrowserSavedLogin { id: string; username: string }

export interface BrowserImportBridge {
  importFile(tabId: string, url: string, kind: BrowserImportKind, revision: number): Promise<BrowserImportResult>;
  savedLogins(tabId: string, url: string, revision: number): Promise<BrowserSavedLogin[]>;
  fillLogin(tabId: string, url: string, id: string, revision: number): Promise<boolean>;
}
