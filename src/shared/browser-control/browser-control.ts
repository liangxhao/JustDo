export const BrowserControlChannel = {
  State: 'browser-control:state',
  Update: 'browser-control:update',
  Embedded: 'browser-control:embedded',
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

export interface BrowserControlBridge {
  state(sessionId: string): Promise<BrowserControlView>;
  subscribe(listener: (state: BrowserControlView) => void): () => void;
  setEmbeddedAllowed(allowed: boolean): Promise<BrowserControlView>;
}
