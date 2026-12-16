import type { WebContents } from 'electron';
import { isBrowserAuthenticationAuthority } from '../authentication/browserTransportRequests.js';

import type { DiagnosticAction } from './browser-tools.js';

const recordLimit = 60;
const pendingLimit = 128;
const idleWindowMs = 500;
type FinishDetails = Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails;
type ConsoleRecord = { level: string; message: string; url?: string };
type RequestRecord = { method: string; url: string; resourceType: string; status?: number; error?: string };

function safeUrl(value: string) {
  if (isBrowserAuthenticationAuthority(value)) return;
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
  return (url.origin + url.pathname).slice(0, 512);
}

function safeMessage(value: string) {
  return value.slice(0, 2000).replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/https?:\/\/[^\s<>"']+/g, url => safeUrl(url) ?? '[URL]')
    .replace(/\b(authorization|password|cookie|token|secret)\s*[:=]\s*[^,;]+/gi, '$1=[redacted]')
    .slice(0, 500);
}

function append<T>(rows: T[], row: T) {
  rows.push(row);
  if (rows.length > recordLimit) rows.shift();
}

export function browserDiagnostics() {
  const pending = new Map<number, { page: WebContents; generation: object; record?: RequestRecord }>();
  const documents = new WeakMap<WebContents, {
    generation: object;
    console: ConsoleRecord[];
    requests: RequestRecord[];
    lastNetworkActivity: number;
    lostRequest: boolean;
  }>();

  function reset(page: WebContents) {
    documents.set(page, { generation: {}, console: [], requests: [], lastNetworkActivity: performance.now(), lostRequest: false });
    for (const [id, entry] of pending) if (entry.page === page) pending.delete(id);
  }

  return {
    reset,
    bind(page: WebContents) {
      reset(page);
      page.on('console-message', ({ level, message, sourceId }) => {
        const records = documents.get(page);
        if (records) append(records.console, { level, message: safeMessage(message), url: safeUrl(sourceId) });
      });
      page.on('destroyed', () => {
        documents.delete(page);
        for (const [id, entry] of pending) if (entry.page === page) pending.delete(id);
      });
    },
    begin(page: WebContents, details: Electron.OnBeforeRequestListenerDetails) {
      const document = documents.get(page);
      const url = details.resourceType === 'subFrame' ? undefined : safeUrl(details.url);
      if (!document || (!url && details.resourceType !== 'subFrame')) return;
      document.lastNetworkActivity = performance.now();
      if (pending.size >= pendingLimit && !pending.has(details.id)) {
        const first = pending.keys().next();
        if (!first.done) {
          const retired = pending.get(first.value)!;
          const owner = documents.get(retired.page);
          if (owner?.generation === retired.generation) owner.lostRequest = true;
          pending.delete(first.value);
        }
      }
      pending.set(details.id, {
        page, generation: document.generation,
        ...(url && { record: { method: details.method, url, resourceType: details.resourceType } }),
      });
    },
    finish(details: FinishDetails) {
      const entry = pending.get(details.id);
      if (!entry) return;
      pending.delete(details.id);
      const document = documents.get(entry.page);
      if (document?.generation !== entry.generation) return;
      document.lastNetworkActivity = performance.now();
      if (!entry.record || isBrowserAuthenticationAuthority(details.url)) return;
      const outcome = 'statusCode' in details ? { status: details.statusCode } : { error: safeMessage(details.error) };
      append(document.requests, { ...entry.record, ...outcome });
    },
    idle(page: WebContents) {
      const document = documents.get(page);
      if (!document || document.lostRequest || performance.now() - document.lastNetworkActivity < idleWindowMs) return false;
      for (const entry of pending.values()) if (entry.page === page && entry.generation === document.generation) return false;
      return true;
    },
    read(page: WebContents, action: DiagnosticAction, limit: number) {
      const document = documents.get(page);
      if (!document) return [];
      if (action === 'requests') return document.requests.slice(-limit);
      return (action === 'errors' ? document.console.filter(row => row.level === 'error') : document.console).slice(-limit);
    },
  };
}
