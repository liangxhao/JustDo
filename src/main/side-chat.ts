import type { ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';

import { type Command, type Reply, type SessionView, Status } from '../protocol.js';

export class SideChat {
  private owner?: string;
  private current?: { id: string; child: ChildProcess; state?: SessionView };
  private cleanup = Promise.resolve();

  sync(sessionId: string) {
    if (this.owner && this.owner !== sessionId) void this.close();
    this.owner = sessionId;
  }

  owns(child: ChildProcess) {
    return this.current?.child === child;
  }

  open(id: string, root: string, spawn: (path: string) => ChildProcess, update: (state: SessionView) => void) {
    void this.close();
    const path = mkdtempSync(resolve(root, 'side-'));
    const child = spawn(path);
    this.current = { id, child };
    const timer = setTimeout(() => { if (this.owns(child)) child.kill(); }, 25000);
    child.on('message', (state: SessionView | Reply) => {
      if ('requestId' in state || 'proxyLookup' in state || this.current?.child !== child) return;
      if (state.status !== Status.Starting) clearTimeout(timer);
      this.current.state = state;
      update(state);
    });
    child.on('error', () => child.kill());
    const previous = this.cleanup;
    this.cleanup = new Promise<void>(done => child.once('close', () => {
      clearTimeout(timer);
      if (this.owns(child)) {
        this.current = undefined;
        update({ status: Status.Error, messages: [], sessionId: '' });
      }
      // Only remove the directory created above, after the child released its JSONL handles.
      void rm(path, { recursive: true, force: true, maxRetries: 3 })
        .catch(() => console.warn('[SideChat] Temporary directory cleanup failed'))
        .then(() => previous).then(done);
    }));
    return true;
  }

  async dispatch(id: string, action: 'send' | 'stop', value: string,
    request: (child: ChildProcess, command: Command) => Promise<unknown>) {
    const current = this.current;
    if (!current?.state || id !== current.id || !current.child.connected) return false;
    const command: Command = action === 'send' ? { type: 'send', sessionId: current.state.sessionId, text: value }
      : { type: 'stop', runId: value };
    return request(current.child, command).then(() => true, () => false);
  }

  dismiss(id: string) {
    if (this.current?.id === id) void this.close();
    return true;
  }

  close() {
    const child = this.current?.child;
    this.current = undefined;
    if (child?.connected) {
      const timer = setTimeout(() => child.kill(), 3000);
      child.once('close', () => clearTimeout(timer));
      child.send({ type: 'close' }, () => {});
    }
    return this.cleanup;
  }
}
