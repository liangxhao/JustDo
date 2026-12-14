export const OpenClawAssistantMediaIpc = {
  ReadDataUrl: 'openclaw:assistantMedia:readDataUrl',
  PreparePlayback: 'openclaw:assistantMedia:preparePlayback',
  ReleasePlayback: 'openclaw:assistantMedia:releasePlayback',
  SaveDelivery: 'openclaw:assistantMedia:saveDelivery',
} as const;

const MANAGED_OUTGOING_MEDIA_SOURCE =
  /^\/api\/chat\/media\/outgoing\/([^/?#]+)\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/full$/u;

/** Parse only the canonical session-bound route supplied by native chat history. */
export function parseManagedOutgoingMediaSource(
  source: unknown,
  expectedSessionKey?: string,
): string | null {
  if (typeof source !== 'string' || source.length > 2_048) return null;
  const match = MANAGED_OUTGOING_MEDIA_SOURCE.exec(source);
  if (!match) return null;
  try {
    const sessionKey = decodeURIComponent(match[1]);
    return sessionKey &&
      sessionKey.length <= 512 &&
      !/[\u0000-\u001f\u007f]/u.test(sessionKey) &&
      !/%[0-9a-f]{2}/iu.test(sessionKey) &&
      encodeURIComponent(sessionKey) === match[1] &&
      (expectedSessionKey === undefined || expectedSessionKey === sessionKey)
      ? sessionKey
      : null;
  } catch {
    return null;
  }
}

export interface OpenClawAssistantMediaPlaybackRequest {
  source: string;
  sessionKey: string;
  kind: 'audio' | 'video';
}

export type OpenClawAssistantMediaPlaybackResult =
  | { success: true; url: string }
  | { success: false; error: string };

export interface OpenClawAssistantMediaReleaseRequest {
  url: string;
}

export type OpenClawAssistantMediaReleaseResult = { success: boolean };

/** The fixed workspace document receives only these playback capabilities. */
export interface MediaPlaybackBridge {
  prepareAssistantMediaPlayback: (request: OpenClawAssistantMediaPlaybackRequest) => Promise<OpenClawAssistantMediaPlaybackResult>;
  releaseAssistantMediaPlayback: (request: OpenClawAssistantMediaReleaseRequest) => Promise<OpenClawAssistantMediaReleaseResult>;
}

/** Identify the legacy Markdown form of a staged browser screenshot. Main verifies its actual root. */
export function parseStagedBrowserScreenshotSource(source: unknown): string | null {
  if (typeof source !== 'string' || source.length > 2_048) return null;
  const location = source.trim();
  const fileUrl = /^file:/iu.test(location);
  const urlPath = /^file:\/\/(\/(?!\/)[^?#]*)$/iu.exec(location)?.[1];
  if (fileUrl && (!urlPath || /%(?:2f|5c)/iu.test(urlPath))) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath ?? location).replace(/\\/gu, '/');
  } catch {
    return null;
  }
  if (fileUrl) decoded = decoded.replace(/^\/([a-z]:\/)/iu, '$1');
  if (!/^(?:\/(?!\/)|[a-z]:\/)/iu.test(decoded) || /[\x00-\x1f\x7f]/u.test(decoded))
    return null;
  return /\/media\/outbound\/embedded-browser-screenshot---[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\.(?:png|jpe?g)$/iu
    .test(decoded) ? decoded : null;
}

export interface OpenClawAssistantMediaRequest {
  /** Managed image source or a browser screenshot reference from native history. */
  source: string;
  /** Session scope used by Gateway authorization and verified against outgoing routes. */
  sessionKey: string;
  /** Native assistant message ID required for legacy staged screenshot paths. */
  messageId?: string;
}

export type OpenClawAssistantMediaResult =
  | { success: true; dataUrl: string; mimeType: string }
  | { success: false; error: string };

export interface OpenClawAssistantDeliverySaveRequest {
  source: string;
  sessionKey: string;
  filename: string;
}

export const AssistantDeliverySaveError = {
  Busy: 'busy',
} as const;

export type OpenClawAssistantDeliverySaveResult =
  | { success: true; canceled: boolean }
  | { success: false; reason?: (typeof AssistantDeliverySaveError)[keyof typeof AssistantDeliverySaveError] };
