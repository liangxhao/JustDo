import type { createSidePanelDocumentAccess } from './sidePanelDocuments.js';

type Listener = (message: unknown, sender: { url?: string }, reply: (value: unknown) => void) => boolean;
export function initializeChromeAssistant(options: ReturnType<typeof createSidePanelDocumentAccess> & {
  isConnected(): boolean;
  relayIdentity(): WebSocket | undefined;
}): { relayChanged(): void; handleMessage: Listener };
