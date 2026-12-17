import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { type BrowserWindow, type Session, WebContentsView } from 'electron';

import { webAddress } from '../../shared/network/web-address.js';
import { MessageWebpageChannel, messageWebpageUrlLimit, type WebpageSource, WebpageAdmission } from '../../shared/browser/message-webpages.js';
import { isBrowserMetadataHost } from '../core/network/metadata-host.js';
import { isBrowserAuthenticationAuthority } from './authentication/browserTransportRequests.js';
import { browserNetworkPolicy } from './browser-network-policy.js';

type Listen = (channel: string, handler: (input: unknown, value: unknown) => unknown) => void;
type Lease = { view?: WebContentsView; current(): boolean };
const limit = 16;

function blockedHost(value: string) {
  const host = value.toLowerCase().replace(/\.+$/u, '');
  if (isBrowserMetadataHost(host) || host === 'localhost' || host.endsWith('.localhost') ||
      /^(?:0|127)\./.test(host)) return true;
  if (isIP(host) !== 6) return false;
  const canonical = new URL(`http://[${host}]/`).hostname;
  return /^\[(?:::1?\]|::ffff:(?:[\da-f]{1,2}|7f[\da-f]{2}):)/.test(canonical);
}

function networkAddress(value: string) {
  const url = URL.parse(value);
  return url && !url.username && !url.password && !isBrowserAuthenticationAuthority(value) &&
    !blockedHost(url.hostname.replace(/^\[|\]$/g, '')) ? url : undefined;
}

function readSource(input: unknown): WebpageSource | undefined {
  if (!input || typeof input !== 'object') return;
  const { sessionId, messageId, offset, url } = input as Partial<WebpageSource>;
  const address = webAddress(url);
  if (typeof sessionId !== 'string' || !sessionId || typeof messageId !== 'string' || !messageId ||
      typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
      !address || address.length > messageWebpageUrlLimit || !networkAddress(address)) return;
  return { sessionId, messageId, offset, url: address };
}

function boundsWithinWindow(win: BrowserWindow, input: unknown) {
  if (!input || typeof input !== 'object') return;
  const { x, y, width, height } = input as Record<string, number>;
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1) return;
  const [maxWidth, maxHeight] = win.getContentSize();
  const clipped = { x, y, width: Math.min(width, maxWidth - x), height: Math.min(height, maxHeight - y) };
  if (clipped.width > 0 && clipped.height > 0) return clipped;
}

export function connectMessageWebpages({ win, listen, prepareProfile, proxyCredentials, allowed, claim, testing }: {
  win: BrowserWindow; listen: Listen; prepareProfile(): Promise<Session>; allowed(): boolean;
  proxyCredentials(info: Electron.AuthInfo): { id: symbol; username: string; password: string } | undefined;
  claim(source: WebpageSource): { current(): boolean; verify(): Promise<boolean> } | undefined; testing: boolean;
}) {
  const mounts = new Map<string, Lease>();
  const pages = new Map<number, Lease>();
  const policies = new WeakMap<Session, ReturnType<typeof browserNetworkPolicy>>();

  function release(id: string) {
    const mount = mounts.get(id);
    if (!mount) return;
    mounts.delete(id);
    if (!mount.view) return;
    const view = mount.view;
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  function reset() {
    for (const id of mounts.keys()) release(id);
  }

  function hide() {
    for (const mount of mounts.values()) mount.view?.setVisible(false);
  }

  win.on('hide', hide);
  win.on('minimize', hide);

  listen(MessageWebpageChannel.Open, async input => {
    if (!allowed()) return WebpageAdmission.Disabled;
    const source = readSource(input);
    const proof = source && claim(source);
    if (!source || !proof || mounts.size >= limit) return WebpageAdmission.Unavailable;
    const id = randomUUID();
    const mount: Lease = { current: () => mounts.get(id) === mount && proof.current() && !win.isDestroyed() };
    mounts.set(id, mount);
    try {
      if (await proof.verify() && mount.current()) {
        const session = await prepareProfile();
        if (!allowed()) {
          release(id);
          return WebpageAdmission.Disabled;
        }
        if (mount.current()) {
          const view = new WebContentsView({ webPreferences: {
            session, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
            webviewTag: false, disableDialogs: true, navigateOnDragDrop: false, devTools: false,
          } });
          mount.view = view;
          view.setVisible(false);
          const page = view.webContents;
          const pageId = page.id;
          pages.set(pageId, mount);
          page.once('destroyed', () => { pages.delete(pageId); release(id); });
          page.setWindowOpenHandler(() => ({ action: 'deny' }));
          const guardNavigation = (event: Electron.Event & { url: string; isMainFrame: boolean }) => {
            if (!mount.current() || (!webAddress(event.url) && !(event.url === 'about:blank' && !event.isMainFrame)))
              event.preventDefault();
          };
          page.on('will-frame-navigate', guardNavigation);
          page.on('will-redirect', guardNavigation);
          let answeredProxy: symbol | undefined;
          page.on('login', (event, _details, info, reply) => {
            event.preventDefault();
            const auth = mount.current() ? proxyCredentials(info) : undefined;
            if (!auth || answeredProxy === auth.id) { reply(); return; }
            answeredProxy = auth.id;
            reply(auth.username, auth.password);
          });
          win.contentView.addChildView(view);
          await page.loadURL(source.url);
          if (mount.current()) return { id };
        }
      }
    } catch { /* The card keeps its Open in browser action when the page fails. */ }
    release(id);
    return WebpageAdmission.Unavailable;
  });

  listen(MessageWebpageChannel.Close, id => { if (typeof id === 'string') release(id); });
  listen(MessageWebpageChannel.Layout, (id, input) => {
    const mount = typeof id === 'string' ? mounts.get(id) : undefined;
    if (!mount?.view || !mount.current()) return;
    const bounds = boundsWithinWindow(win, input);
    if (bounds && !win.isMinimized() && (testing || win.isVisible())) {
      mount.view.setBounds(bounds);
      mount.view.setVisible(true);
    } else mount.view.setVisible(false);
  });

  function guard(session: Session, details: Electron.OnBeforeRequestListenerDetails, next: (result: Electron.CallbackResponse) => void) {
    const pageId = details.webContentsId ?? details.webContents?.id;
    const mount = pageId === undefined ? undefined : pages.get(pageId);
    if (!mount) return false;
    const url = networkAddress(details.url);
    if (!mount.current() || !url) next({ cancel: true });
    else if (url.protocol === 'about:' || url.protocol === 'data:' || url.protocol === 'blob:') {
      next({ cancel: details.resourceType === 'mainFrame' });
    } else if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
      let policy = policies.get(session);
      if (!policy) { policy = browserNetworkPolicy(session, blockedHost); policies.set(session, policy); }
      const result = policy(url.href);
      if (typeof result === 'boolean') next({ cancel: !result });
      else void result.then(ok => next({ cancel: !ok || !mount.current() }));
    } else next({ cancel: true });
    return true;
  }

  return { guard, reset };
}
