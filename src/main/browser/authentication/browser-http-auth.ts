import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';

import type { BrowserHttpAuthRequest } from '../../../shared/browser/browser.js';

type Respond = (username?: string, password?: string) => void;

/** Electron supplies an exact login callback. Neither the renderer nor a later document can replace it. */
export function browserHttpAuth(publish: () => void) {
  let pending: {
    page: WebContents;
    request: BrowserHttpAuthRequest;
    ownsPage(): boolean;
    respond: Respond;
    timeout: ReturnType<typeof setTimeout>;
    presented: boolean;
  } | undefined;

  function resolve(entry: NonNullable<typeof pending>, credentials?: { username: string; password: string }) {
    pending = undefined;
    clearTimeout(entry.timeout);
    try {
      if (credentials) entry.respond(credentials.username, credentials.password);
      else entry.respond();
    } catch {
      // Disposing a Chromium document can retire its login callback first.
    }
    if (entry.presented) publish();
  }

  return {
    request() {
      if (pending?.presented && pending.ownsPage()) return pending.request;
    },
    begin(page: WebContents, origin: string, realm: string, ownsPage: () => boolean, respond: Respond) {
      if (pending || !ownsPage()) { respond(); return; }
      const timeout = setTimeout(() => {
        if (pending?.timeout === timeout) resolve(pending);
      }, 120_000);
      pending = {
        page, request: { id: randomUUID(), origin, realm: realm.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 200) },
        ownsPage, respond, timeout, presented: false,
      };
    },
    present(page: WebContents) {
      if (pending?.page !== page || pending.presented || !pending.ownsPage()) return;
      pending.presented = true;
      publish();
    },
    cancel(page?: WebContents) {
      if (pending && (!page || pending.page === page)) resolve(pending);
    },
    answer(value: unknown) {
      if (!pending?.presented || !value || typeof value !== 'object') return false;
      const { id, username, password } = value as { id?: unknown; username?: unknown; password?: unknown };
      if (id !== pending.request.id) return false;
      if (username === undefined && password === undefined) {
        resolve(pending);
        return true;
      }
      if (!pending.ownsPage() || typeof username !== 'string' || typeof password !== 'string' ||
          username.length > 4096 || password.length > 4096 || username.includes('\0') || password.includes('\0')) return false;
      resolve(pending, { username, password });
      return true;
    },
  };
}
