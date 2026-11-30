import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { BROWSER_HISTORY_ADDRESS_SUGGESTIONS } from '../../../shared/browser/browser';

const electronMock = vi.hoisted(() => ({ getPath: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: electronMock.getPath },
  safeStorage: { decryptString: vi.fn(), encryptString: vi.fn() },
  session: { fromPartition: vi.fn() },
}));

import {
  clearBrowserHistory,
  clearBrowserHistoryFaviconDataSince,
  deleteBrowserHistory,
  listBrowserHistory,
  readBrowserHistoryFavicon,
  recordBrowserHistory,
  updateBrowserHistoryFavicon,
  updateBrowserHistoryFaviconData,
  updateBrowserHistoryTitle,
} from '../data/browserDataImportService';
import { getBrowserFaviconCacheSignal } from './browserFaviconCache';

let directory: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-browser-history-'));
  electronMock.getPath.mockReturnValue(directory);
});
afterEach(() => {
  vi.restoreAllMocks();
  const target = path.resolve(directory);
  if (
    path.dirname(target) !== path.resolve(os.tmpdir()) ||
    !path.basename(target).startsWith('justdo-browser-history-')
  ) {
    throw new Error('Refusing to remove an unexpected temporary directory.');
  }
  fs.rmSync(target, { recursive: true, force: true });
});

describe('browser history favicon storage', () => {
  test('corrects a recorded title without counting or restoring a visit', () => {
    const url = 'https://example.com/docs';
    vi.spyOn(Date, 'now').mockReturnValue(100);
    const first = recordBrowserHistory(url, 'Previous title')!;
    updateBrowserHistoryTitle(url, 'Documentation', first);
    expect(listBrowserHistory('')).toEqual([
      { url, title: 'Documentation', lastVisitAt: 100, visitCount: 1 },
    ]);

    const second = recordBrowserHistory(url, 'Most recent title')!;
    updateBrowserHistoryTitle(url, 'Outdated title', first);
    expect(listBrowserHistory('')[0].title).toBe('Most recent title');
    deleteBrowserHistory([url]);
    updateBrowserHistoryTitle(url, 'Deleted title', second);
    expect(listBrowserHistory('')).toEqual([]);
  });

  test('persists, searches and deletes native file visits with their actual file URL', () => {
    const url = 'file:///C:/reports/%E5%9C%B0%E7%90%83%20%23100%25.html?mode=3d#camera';
    recordBrowserHistory(url, '3D globe');
    recordBrowserHistory(url, 'Interactive globe');

    expect(listBrowserHistory('globe')).toEqual([
      {
        url,
        title: 'Interactive globe',
        lastVisitAt: expect.any(Number),
        visitCount: 2,
      },
    ]);
    expect(deleteBrowserHistory([url])).toBe(1);
    expect(listBrowserHistory('')).toEqual([]);
  });

  test('suggests up to six recent websites matching a literal substring in the URL or title', () => {
    const now = vi.spyOn(Date, 'now');
    const urls = Array.from({ length: 6 }, (_, index) => `https://example.com/REPORT_2026/${index}`);
    now.mockReturnValue(1);
    recordBrowserHistory('https://example.com/report_2026/older', 'Older web result');
    urls.forEach((url, index) => {
      now.mockReturnValue(index + 2);
      recordBrowserHistory(url, 'Report');
    });
    now.mockReturnValue(10);
    const titleMatchUrl = 'https://example.com/library';
    recordBrowserHistory(titleMatchUrl, 'Library report_2026');
    recordBrowserHistory('https://example.com/report12026', 'Wildcard lookalike');
    recordBrowserHistory('file:///C:/reports/report_2026.html', 'Local report');
    const oldPreview = `http://127.0.0.1:43210/${'a'.repeat(32)}/report_2026.html`;
    const db = new Database(path.join(directory, 'browser-import.sqlite'));
    db.prepare(
      'INSERT INTO imported_history(url,title,last_visit_at,visit_count) VALUES (?,?,?,?)',
    ).run(oldPreview, 'Old preview', 11, 1);
    db.close();

    const result = listBrowserHistory('report_2026', BROWSER_HISTORY_ADDRESS_SUGGESTIONS);

    expect(result.map(({ url }) => url)).toEqual([titleMatchUrl, ...urls.slice(1).reverse()]);
    expect(listBrowserHistory('report_2026').map(({ url }) => url)).toContain(
      'file:///C:/reports/report_2026.html',
    );
  });

  test('omits stored retired preview addresses without deleting or inventing source paths', () => {
    recordBrowserHistory('http://127.0.0.1:3000/index.html', 'Local development');
    const url = `http://127.0.0.1:43210/${'a'.repeat(32)}/x.html`;
    const db = new Database(path.join(directory, 'browser-import.sqlite'));
    db.prepare(
      'INSERT INTO imported_history(url,title,last_visit_at,visit_count) VALUES (?,?,?,?)',
    ).run(url, 'Old globe', 10, 1);
    db.close();

    expect(listBrowserHistory('').map(entry => entry.url)).toEqual([
      'http://127.0.0.1:3000/index.html',
    ]);
    recordBrowserHistory(url, 'Old globe');
    const unchanged = new Database(path.join(directory, 'browser-import.sqlite'), {
      readonly: true,
    });
    expect(
      unchanged.prepare('SELECT visit_count FROM imported_history WHERE url = ?').get(url),
    ).toEqual({ visit_count: 1 });
    unchanged.close();
  });

  test('clearing icon caches respects visit time and retains history and source URLs', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    recordBrowserHistory('https://example.com/old', 'Old', 'https://example.com/icon.png');
    updateBrowserHistoryFaviconData('https://example.com/old', 'data:image/png;base64,aWNvbg==');
    clock.mockReturnValue(200);
    recordBrowserHistory('https://example.com/new', 'New', 'https://example.com/icon.png');
    updateBrowserHistoryFaviconData('https://example.com/new', 'data:image/png;base64,aWNvbg==');
    const pendingCacheSignal = getBrowserFaviconCacheSignal();
    clearBrowserHistoryFaviconDataSince(150);
    expect(pendingCacheSignal.aborted).toBe(true);
    expect(readBrowserHistoryFavicon('https://example.com/old')?.faviconDataUrl).toBe(
      'data:image/png;base64,aWNvbg==',
    );
    expect(readBrowserHistoryFavicon('https://example.com/new')).toEqual({
      faviconUrl: 'https://example.com/icon.png',
      faviconDataUrl: '',
    });
    clearBrowserHistoryFaviconDataSince(null);
    expect(readBrowserHistoryFavicon('https://example.com/old')?.faviconDataUrl).toBe('');
    expect(listBrowserHistory('')).toHaveLength(2);
  });
  test('persists loaded images separately, keeping list payloads and visit metadata small', () => {
    recordBrowserHistory('https://example.com/', 'Example', 'https://example.com/icon.svg');
    const before = listBrowserHistory('')[0];
    updateBrowserHistoryFaviconData('https://example.com/', 'data:image/png;base64,aWNvbg==');
    expect(readBrowserHistoryFavicon('https://example.com/')).toEqual({
      faviconUrl: 'https://example.com/icon.svg',
      faviconDataUrl: 'data:image/png;base64,aWNvbg==',
    });
    expect(listBrowserHistory('')[0]).toEqual(before);
    updateBrowserHistoryFaviconData('https://missing.example/', 'data:image/png;base64,aWNvbg==');
    updateBrowserHistoryFaviconData('https://example.com/', 'data:text/html,private');
    expect(listBrowserHistory('')).toHaveLength(1);
    expect(readBrowserHistoryFavicon('https://example.com/')?.faviconDataUrl).toBe(
      'data:image/png;base64,aWNvbg==',
    );
    deleteBrowserHistory(['https://example.com/']);
    expect(readBrowserHistoryFavicon('https://example.com/')).toBeNull();
  });
  test('persists icons across reads and updates them without counting another visit', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    recordBrowserHistory('https://example.com/docs', 'Docs', 'https://cdn.example.com/site.svg');
    expect(listBrowserHistory('Docs')[0].faviconUrl).toBe('https://cdn.example.com/site.svg');

    clock.mockReturnValue(200);
    updateBrowserHistoryFavicon('https://example.com/docs', 'https://cdn.example.com/site-v2.svg');
    expect(listBrowserHistory('')[0]).toEqual({
      url: 'https://example.com/docs',
      title: 'Docs',
      lastVisitAt: 100,
      visitCount: 1,
      faviconUrl: 'https://cdn.example.com/site-v2.svg',
    });

    recordBrowserHistory('https://example.com/docs', 'New title');
    expect(listBrowserHistory('')[0]).toEqual({
      url: 'https://example.com/docs',
      title: 'New title',
      lastVisitAt: 200,
      visitCount: 2,
      faviconUrl: 'https://cdn.example.com/site-v2.svg',
    });
  });

  test('reads an older database without changing it and preserves its history when adding the icon column', () => {
    const dbPath = path.join(directory, 'browser-import.sqlite');
    const oldDb = new Database(dbPath);
    oldDb.exec(`CREATE TABLE imported_history (
      url TEXT PRIMARY KEY, title TEXT NOT NULL, last_visit_at INTEGER NOT NULL, visit_count INTEGER NOT NULL
    )`);
    oldDb
      .prepare('INSERT INTO imported_history VALUES (?, ?, ?, ?)')
      .run('https://example.com/docs', 'Docs', 10, 3);
    oldDb.close();

    expect(listBrowserHistory('Docs')).toEqual([
      { url: 'https://example.com/docs', title: 'Docs', lastVisitAt: 10, visitCount: 3 },
    ]);
    expect(readBrowserHistoryFavicon('https://example.com/docs')).toEqual({
      faviconUrl: '',
      faviconDataUrl: '',
    });
    const unchangedDb = new Database(dbPath, { readonly: true });
    expect(unchangedDb.pragma('table_info(imported_history)')).toHaveLength(4);
    unchangedDb.close();

    recordBrowserHistory('https://other.example.com/', 'Other');
    updateBrowserHistoryFavicon('https://example.com/docs', 'https://example.com/brand.svg');
    expect(listBrowserHistory('Docs')[0]).toEqual({
      url: 'https://example.com/docs',
      title: 'Docs',
      lastVisitAt: 10,
      visitCount: 3,
      faviconUrl: 'https://example.com/brand.svg',
    });
    expect(listBrowserHistory('')).toHaveLength(2);
    updateBrowserHistoryFaviconData('https://example.com/docs', 'data:image/png;base64,aWNvbg==');
    expect(readBrowserHistoryFavicon('https://example.com/docs')?.faviconDataUrl).toBe(
      'data:image/png;base64,aWNvbg==',
    );
  });

  test('rejects non-web icons, sanitizes URL credentials, and never creates visits from icon updates', () => {
    recordBrowserHistory('https://example.com/docs', 'Docs', 'file:///icon.png');
    updateBrowserHistoryFavicon('https://missing.example.com/', 'https://example.com/icon.png');
    updateBrowserHistoryFavicon('https://example.com/docs', 'javascript:alert(1)');
    expect(listBrowserHistory('')).toEqual([
      {
        url: 'https://example.com/docs',
        title: 'Docs',
        lastVisitAt: expect.any(Number),
        visitCount: 1,
      },
    ]);
    updateBrowserHistoryFavicon(
      'https://example.com/docs',
      'https://user:pass@cdn.example.com/icon.png?access_token=private-value&v=2',
    );
    const icon = new URL(listBrowserHistory('')[0].faviconUrl!);
    expect(icon.username).toBe('');
    expect(icon.password).toBe('');
    expect(icon.searchParams.get('access_token')).toBe('[REDACTED]');
    expect(icon.searchParams.get('v')).toBe('2');
  });

  test('deleting or clearing history removes its associated icons', () => {
    recordBrowserHistory('https://example.com/docs', 'Docs', 'https://example.com/docs-icon.svg');
    recordBrowserHistory('https://example.com/home', 'Home', 'https://example.com/home-icon.svg');
    expect(deleteBrowserHistory(['https://example.com/docs'])).toBe(1);
    expect(listBrowserHistory('')[0].faviconUrl).toBe('https://example.com/home-icon.svg');
    expect(clearBrowserHistory()).toBe(1);
    expect(listBrowserHistory('')).toEqual([]);
  });
});
