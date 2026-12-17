import { extname, isAbsolute, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, type BrowserWindow, dialog, type Session, type WebContents } from 'electron';

import {
  BrowserClearCategory, BrowserOption, BrowserOptionChannel, type BrowserOptionReply, type BrowserOptionRequest, browserZoom,
} from '../../shared/browser/browser-options.js';
import { webAddress } from '../../shared/network/web-address.js';
import { localHtmlAddress, workspaceBrowserAddress } from '../../shared/browser/local-html.js';
import { writeDocument } from '../storage/replace-file.js';
import { isBrowserPdf } from './browser-navigation.js';
import { holdBrowserProfile } from './data/browser-profile-usage.js';

interface BrowserOptionTarget {
  id: string;
  web: WebContents;
  document: string;
  revision: number;
  visible: boolean;
}

interface BrowserOptionsContext {
  win: BrowserWindow;
  listen(channel: string, handler: (input: unknown) => unknown): void;
  browserSession: Session;
  storageSessions?(): Session[];
  current(): BrowserOptionTarget | undefined;
  clearHistory(): void | Promise<void>;
  clearDownloads(): void | Promise<void>;
  clearPasswords(): void | Promise<void>;
  language(): string;
  downloadPath?(name: string): string;
}

type FindRequest = Extract<BrowserOptionRequest, { type: typeof BrowserOption.Find }>;

interface Find {
  target: BrowserOptionTarget;
  text: string;
  listener: (event: Electron.Event, result: Electron.FoundInPageResult) => void;
}

const failed: BrowserOptionReply = { ok: false };
const cancelled: BrowserOptionReply = { ok: false, cancelled: true };
const done: BrowserOptionReply = { ok: true };

function sameDocument(left: BrowserOptionTarget | undefined, right: BrowserOptionTarget) {
  return left?.id === right.id && left.web === right.web && left.document === right.document;
}

export function connectBrowserOptions({
  win, listen, browserSession, storageSessions, current, clearHistory, clearDownloads, clearPasswords, language, downloadPath,
}: BrowserOptionsContext) {
  let find: Find | undefined;
  let capturing = false;
  let clearing = false;

  function invalidate() {
    const previous = find;
    find = undefined;
    if (!previous) return;
    const { web } = previous.target;
    if (web.isDestroyed()) return;
    web.removeListener('found-in-page', previous.listener);
    web.stopFindInPage('clearSelection');
  }

  function search(request: FindRequest, target: BrowserOptionTarget, valid: () => boolean) {
    if (typeof request.text !== 'string' || !request.text.trim() || request.text.length > 500 ||
        !Number.isSafeInteger(request.sequence) || request.sequence < 0 ||
        typeof request.forward !== 'boolean' || typeof request.next !== 'boolean') return failed;
    const { web } = target;
    const continuing = request.next && !!find && sameDocument(find.target, target) && find.text === request.text;
    if (continuing && find) web.removeListener('found-in-page', find.listener);
    else invalidate();

    // WebContents starts a new match session with findNext enabled.
    const requestId = web.findInPage(request.text, { forward: request.forward, findNext: !continuing });
    const listener: Find['listener'] = (_event, result) => {
      if (result.requestId !== requestId || !result.finalUpdate || !valid() || win.webContents.isDestroyed()) return;
      win.webContents.send(BrowserOptionChannel.FindResult, {
        tabId: target.id, sequence: request.sequence, matches: Math.max(0, result.matches),
        activeMatch: Math.max(0, result.activeMatchOrdinal),
      });
    };
    find = { target, text: request.text, listener };
    web.on('found-in-page', listener);
    return done;
  }

  async function capture(web: WebContents, valid: () => boolean): Promise<BrowserOptionReply> {
    if (capturing) return failed;
    capturing = true;
    try {
      // The menu temporarily hides the child view. Its surface can take another
      // compositor frame to become available after the renderer restores it.
      let image: Electron.NativeImage | undefined;
      for (let frame = 0; frame < 8 && valid(); frame++) {
        if (current()?.visible) {
          web.invalidate();
          image = await web.capturePage().catch(() => undefined);
          if (image && !image.isEmpty()) break;
        }
        await delay(65);
      }
      if (!valid() || !image || image.isEmpty()) return failed;
      const title = web.getTitle().replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').trim().slice(0, 80);
      const filename = (title || 'Page') + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png';
      const output = await dialog.showSaveDialog(win, {
        title: language() === 'zh' ? '保存网页截图' : 'Save page screenshot',
        defaultPath: downloadPath?.(filename) ?? resolve(app.getPath('downloads'), filename),
        filters: [{ name: 'PNG', extensions: ['png'] }], properties: ['showOverwriteConfirmation'],
      });
      if (output.canceled) return cancelled;
      const path = output.filePath;
      if (!path || !isAbsolute(path) || extname(path).toLowerCase() !== '.png' || !valid()) return failed;
      await writeDocument(path, image.toPNG(), valid);
      return done;
    } finally {
      capturing = false;
    }
  }

  async function clearBrowserProfiles(clear: (profile: Session) => Promise<void>) {
    const profiles = storageSessions?.() ?? [browserSession];
    const releases: Array<() => void> = [];
    try {
      for (const profile of profiles) {
        const release = holdBrowserProfile(profile, 'clear');
        if (!release) throw new Error('A browser profile is in use by a background task.');
        releases.push(release);
      }
      const results = await Promise.allSettled(profiles.map(profile => Promise.resolve().then(() => clear(profile))));
      if (results.some(result => result.status === 'rejected')) throw new Error('Browser profile storage was not fully cleared.');
    } finally {
      for (const release of releases) release();
    }
  }

  const cleaners: Record<BrowserClearCategory, () => void | Promise<void>> = {
    [BrowserClearCategory.History]: clearHistory,
    [BrowserClearCategory.Downloads]: clearDownloads,
    [BrowserClearCategory.Passwords]: clearPasswords,
    [BrowserClearCategory.Cache]: () => clearBrowserProfiles(profile => profile.clearCache()),
    [BrowserClearCategory.SiteData]: () => clearBrowserProfiles(profile => profile.clearStorageData({
      storages: ['cookies', 'filesystem', 'indexdb', 'localstorage', 'websql', 'serviceworkers', 'cachestorage'],
    })),
  };

  async function clearData(categories: BrowserClearCategory[]): Promise<BrowserOptionReply> {
    if (clearing || !Array.isArray(categories) || !categories.length || categories.length > Object.keys(cleaners).length ||
        !categories.every(category => typeof category === 'string' && Object.hasOwn(cleaners, category))) return failed;
    clearing = true;
    try {
      const failedCategories: BrowserClearCategory[] = [];
      for (const category of new Set(categories)) {
        try { await cleaners[category](); }
        catch { failedCategories.push(category); }
      }
      return failedCategories.length ? { ok: false, failedCategories } : done;
    } finally {
      clearing = false;
    }
  }

  listen(BrowserOptionChannel.Command, async (input): Promise<BrowserOptionReply> => {
    if (!input || typeof input !== 'object' || Array.isArray(input) || win.isDestroyed()) return failed;
    const request = input as BrowserOptionRequest;
    const target = current();
    const url = webAddress(request.url) ?? localHtmlAddress(request.url) ?? workspaceBrowserAddress(request.url)?.href;
    if (!target || request.tabId !== target.id || request.revision !== target.revision || !url ||
        target.web.isDestroyed() || target.web.getURL() !== url) return failed;
    const { web } = target;
    const valid = () => !win.isDestroyed() && !web.isDestroyed() && sameDocument(current(), target) && web.getURL() === url;
    try {
      switch (request.type) {
        case BrowserOption.Find: return search(request, target, valid);
        case BrowserOption.StopFind:
          invalidate();
          return done;
        case BrowserOption.Zoom: {
          if (request.factor !== undefined) {
            const factor = request.factor;
            if (!Number.isFinite(factor) || factor < browserZoom.min || factor > browserZoom.max) return failed;
            web.setZoomFactor(Math.round(factor * 10) / 10);
          }
          return { ok: true, zoomFactor: web.getZoomFactor() };
        }
        case BrowserOption.Print:
          if (isBrowserPdf(web)) return { ok: true, printFromPdfToolbar: true };
          return await new Promise(resolve => web.print({ silent: false }, (success, reason) =>
            resolve(success ? done : /cancel/i.test(reason) ? cancelled : failed)));
        case BrowserOption.DevTools:
          web.openDevTools({ mode: 'detach', activate: true });
          return done;
        case BrowserOption.MenuPreview: {
          if (!target.visible) return failed;
          let image = await web.capturePage();
          if (!valid() || !current()?.visible || image.isEmpty()) return failed;
          const { width, height } = image.getSize();
          const scale = Math.min(1, 1920 / Math.max(width, height));
          if (scale < 1) image = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
          // This frame only backs the open menu. User screenshots follow the separate save path.
          const bytes = image.toJPEG(90);
          return bytes.length ? { ok: true, previewImage: 'data:image/jpeg;base64,' + bytes.toString('base64') } : failed;
        }
        case BrowserOption.Screenshot: return await capture(web, valid);
        case BrowserOption.ClearData: return await clearData(request.categories);
        default: return failed;
      }
    } catch {
      return failed;
    }
  });

  return { invalidate };
}
