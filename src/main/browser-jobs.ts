import type { ChildProcess } from 'node:child_process';
import type { BrowserAnswer, BrowserJob, SessionView } from '../protocol.js';
import { Status } from '../protocol.js';
import type { connectBrowser } from './browser.js';

export function browserJobs(browser: ReturnType<typeof connectBrowser>) {
  let current: SessionView | undefined;
  let owner: ChildProcess | undefined;
  const approvals = new Map<string, boolean>();

  function cancel(id: string) {
    approvals.delete(id);
    browser.cancel(id);
  }

  function sync(child?: ChildProcess, state?: SessionView) {
    if (owner !== child || current?.runId !== state?.runId || current?.sessionId !== state?.sessionId ||
        state?.status !== Status.Running) {
      for (const id of approvals.keys()) cancel(id);
    }
    current = state;
    owner = child;
  }

  function decide(runId: string, id: string, allow: boolean) {
    if (current?.runId !== runId || current.approval?.id !== id || current.approval.kind !== 'browser' ||
        !approvals.has(id)) return;
    if (allow) approvals.set(id, true);
    else cancel(id);
  }

  async function handle(child: ChildProcess, job: BrowserJob) {
    const valid = () => owner === child && child.connected && current?.status === Status.Running &&
      current.runId === job.runId && current.sessionId === job.sessionId;
    const reply: BrowserAnswer = { type: 'browserAnswer', id: job.browserJob };
    if (valid()) {
      try {
        if (job.step === 'prepare') {
          const proposal = await browser.prepare(job.input);
          if (!valid()) return cancel(proposal.id);
          approvals.set(proposal.id, false);
          reply.proposal = proposal;
        } else if (job.step === 'cancel') return cancel(job.ticket);
        else if (job.step === 'execute' && approvals.get(job.ticket)) {
          approvals.delete(job.ticket);
          reply.result = await browser.execute(job.ticket);
        }
      } catch { /* Navigation, invalid targets and expired grants all fail closed. */ }
    }
    if (child.connected) child.send(reply, () => {});
  }
  return { sync, decide, handle };
}
