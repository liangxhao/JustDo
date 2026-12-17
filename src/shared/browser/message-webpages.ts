export const MessageWebpageChannel = {
  Open: 'message-webpage:open',
  Layout: 'message-webpage:layout',
  Close: 'message-webpage:close',
} as const;

export const WebpageAdmission = {
  Disabled: 'disabled',
  Unavailable: 'unavailable',
} as const;

export const messageWebpageUrlLimit = 4096;

export type WebpageSource = { sessionId: string; messageId: string; offset: number; url: string };
export type WebpageBounds = { x: number; y: number; width: number; height: number };

export interface MessageWebpageBridge {
  open(source: WebpageSource): Promise<{ id: string } | typeof WebpageAdmission[keyof typeof WebpageAdmission]>;
  layout(id: string, bounds: WebpageBounds | null): Promise<void>;
  close(id: string): Promise<void>;
}
