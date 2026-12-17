/* global crypto */
export const BROWSER_ACTION_REQUEST = 'chrome/browser/action';
export const BROWSER_CLAIM_REQUEST = 'chrome/browser/claim';
export const BROWSER_RELEASE_REQUEST = 'chrome/browser/release';
export const BROWSER_REGISTER_METHOD = 'chrome/browser/register';
export const BROWSER_ACTION_PORT = 'side-panel:browser';
export const CHROME_ACTION_UNCONFIRMED = 'Chrome may have applied the action. Check the page before trying again.';

const unavailable = () => ({ ok: false, error: 'Chrome page access is unavailable for this turn.' });

export function createSidePanelBrowserClient(chromeApi = globalThis.chrome) {
  const grants = new Map();

  async function reserve(tabId, windowId, threadId, turnId) {
    if (!chromeApi?.runtime?.connect) return undefined;
    let port;
    try {
      port = chromeApi.runtime.connect({ name: BROWSER_ACTION_PORT });
    } catch {
      return undefined;
    }
    const pending = new Map();
    let grant;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      if (grant) grants.delete(grant);
      for (const finish of pending.values()) finish();
      port.disconnect();
    };
    port.onDisconnect.addListener(close);
    port.onMessage.addListener(message => {
      pending.get(message?.id)?.(message.response);
    });
    const send = (message, signal) => new Promise(resolve => {
      if (closed || signal?.aborted) {
        resolve(unavailable());
        return;
      }
      const id = crypto.randomUUID();
      const cancel = () => {
        try { port.postMessage({ type: 'cancel', id }); } catch { close(); }
        pending.get(id)?.();
      };
      const timer = setTimeout(cancel, 15_000);
      pending.set(id, response => {
        pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        // A lost reply after handing a write to the worker cannot prove it failed.
        const command = message.command;
        const write = command?.action === 'navigate' || command?.action === 'open' ||
          (command?.action === 'act' && command.request?.kind !== 'wait');
        resolve(response ?? (write
          ? { ok: false, error: CHROME_ACTION_UNCONFIRMED }
          : unavailable()));
      });
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        port.postMessage({ ...message, id });
      } catch {
        pending.get(id)?.(unavailable());
        close();
      }
    });
    const reserved = await send({ type: 'reserve', tabId, windowId });
    if (closed || reserved?.ok !== true || typeof reserved.grant !== 'string') {
      close();
      return undefined;
    }
    grant = reserved.grant;
    grants.set(grant, { threadId, turnId, send, close });
    return grant;
  }

  return {
    reserve,
    request: (params, signal) => {
      const entry = grants.get(params?.grant);
      if (!entry || (params.threadId !== undefined && params.threadId !== entry.threadId))
        return unavailable();
      return entry.send({ type: 'action', grant: params.grant, command: params.command }, signal);
    },
    releaseTurn: (threadId, turnId) => {
      for (const entry of grants.values())
        if (entry.threadId === threadId && entry.turnId === turnId) entry.close();
    },
    releaseThread: threadId => {
      for (const entry of grants.values())
        if (entry.threadId === threadId) entry.close();
    },
    releaseAll: () => {
      for (const entry of grants.values()) entry.close();
    },
  };
}
