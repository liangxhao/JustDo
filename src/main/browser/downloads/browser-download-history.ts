import { lstatSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import type { BrowserDownload } from '../../../shared/browser/browser.js';

export const browserDownloadHistoryLimit = 500;
const maxHistoryBytes = 4 * 1024 * 1024;
const downloadId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export interface BrowserDownloadHistoryEntry {
  view: BrowserDownload;
  path?: string;
}

function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && !!value && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
}

function byteCount(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? Math.max(0, value) : 0;
}

function verifiedFile(value: unknown) {
  if (!validText(value, 4096) || !isAbsolute(value)) return;
  try {
    if (lstatSync(value).isFile()) return value;
  } catch {
    // A saved download may have moved or been removed independently.
  }
}

export function readBrowserDownloadHistory(file: string) {
  const records = new Map<string, BrowserDownloadHistoryEntry>();
  try {
    if (statSync(file).size > maxHistoryBytes) return records;
    const history = JSON.parse(readFileSync(file, 'utf8'));
    if (history?.version !== 1 || !Array.isArray(history.entries)) return records;
    for (const row of history.entries.slice(-browserDownloadHistoryLimit)) {
      const view: Partial<BrowserDownload> | undefined = row?.view;
      if (!view || typeof view.id !== 'string' || !downloadId.test(view.id) || !validText(view.filename, 240)) continue;
      const status = !view.pending && (view.status === 'completed' || view.status === 'cancelled') ? view.status : 'interrupted';
      const path = status === 'cancelled' || view.pending ? undefined : verifiedFile(row.path);
      records.set(view.id, { path, view: {
        id: view.id, filename: view.filename, status, received: byteCount(view.received), total: byteCount(view.total),
        ...(validText(view.host, 320) && { host: view.host }),
        ...(typeof view.updatedAt === 'number' && Number.isSafeInteger(view.updatedAt) && view.updatedAt > 0 &&
          { updatedAt: view.updatedAt }),
        ...(path && { fileAvailable: true }),
      } });
    }
  } catch {
    // A damaged history file cannot prevent downloads or desktop startup.
  }
  return records;
}
