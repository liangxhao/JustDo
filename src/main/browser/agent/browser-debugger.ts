import type { Debugger, WebContents } from 'electron';

type Owner = { session: Debugger; holders: number; detached(): void };

const owners = new WeakMap<WebContents, Owner>();

/** Browser tools may borrow our debugger but never join or detach an outside debugger. */
export function acquireBrowserDebugger(page: WebContents) {
  if (page.isDestroyed()) throw unavailable();
  const session = page.debugger;
  let owner = owners.get(page);
  if (!owner || !session.isAttached()) {
    if (session.isAttached()) throw unavailable();
    try { session.attach('1.3'); } catch { throw unavailable(); }
    const next: Owner = {
      session,
      holders: 0,
      detached() { if (owners.get(page) === next) owners.delete(page); },
    };
    owners.set(page, next);
    session.once('detach', next.detached);
    owner = next;
  }
  owner.holders++;
  let released = false;
  return {
    session: owner.session,
    active: () => !released && owners.get(page) === owner && !page.isDestroyed() && session.isAttached(),
    release() {
      if (released) return;
      released = true;
      owner.holders--;
      if (owner.holders || owners.get(page) !== owner) return;
      owners.delete(page);
      session.off('detach', owner.detached);
      if (!page.isDestroyed() && session.isAttached()) session.detach();
    },
  };
}

function unavailable() {
  return Object.assign(new Error('The browser debugger is unavailable or is owned by another session.'),
    { code: 'BROWSER_DEBUGGER_UNAVAILABLE' });
}
