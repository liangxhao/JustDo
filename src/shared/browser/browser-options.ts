export const BrowserOptionChannel = {
  Command: 'browser:option',
  FindResult: 'browser:find-result',
} as const;

export const BrowserOption = {
  Find: 'find', StopFind: 'stop-find', Zoom: 'zoom', Print: 'print', DevTools: 'device-tools',
  Screenshot: 'screenshot', MenuPreview: 'menu-preview', ClearData: 'clear-data',
} as const;

export const BrowserClearCategory = {
  History: 'history', SiteData: 'site-data', Cache: 'cache', Downloads: 'downloads', Passwords: 'passwords',
} as const;

export type BrowserClearCategory = typeof BrowserClearCategory[keyof typeof BrowserClearCategory];
export const browserZoom = { min: 0.5, max: 2, default: 1, step: 0.1 } as const;

export type BrowserOptionRequest = { tabId: string; url: string; revision: number } & (
  | { type: typeof BrowserOption.Find; text: string; sequence: number; forward: boolean; next: boolean }
  | { type: typeof BrowserOption.Zoom; factor?: number }
  | { type: typeof BrowserOption.ClearData; categories: BrowserClearCategory[] }
  | { type: typeof BrowserOption.StopFind | typeof BrowserOption.Print | typeof BrowserOption.DevTools |
      typeof BrowserOption.Screenshot | typeof BrowserOption.MenuPreview }
);

export interface BrowserOptionReply {
  ok: boolean;
  cancelled?: true;
  zoomFactor?: number;
  previewImage?: string;
  printFromPdfToolbar?: true;
  failedCategories?: BrowserClearCategory[];
}

export interface BrowserFindResult {
  tabId: string;
  sequence: number;
  matches: number;
  activeMatch: number;
}

export interface BrowserOptionsBridge {
  command(request: BrowserOptionRequest): Promise<BrowserOptionReply>;
  onFindResult(listener: (result: BrowserFindResult) => void): () => void;
}
