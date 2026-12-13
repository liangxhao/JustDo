import type { ChildProcess } from 'node:child_process';
import type { DeviceAnswer, DeviceJob, SessionView } from '../protocol.js';
import { Status } from '../protocol.js';
import type { connectBrowser } from './browser.js';
import type { computerControl } from './computer-control.js';
import type { drawingControl } from '../drawio/control.js';

export function deviceJobs(browser: ReturnType<typeof connectBrowser>, computer: ReturnType<typeof computerControl>,
  drawing: ReturnType<typeof drawingControl>) {
  let current: SessionView | undefined;
  let owner: ChildProcess | undefined;
  const approvals = new Map<string, { kind: DeviceJob['kind']; allowed: boolean; path: string; content: string }>();

  function cancel(id: string, kind = approvals.get(id)?.kind) {
    if (kind === 'computer') computer.cancel(id);
    else if (kind === 'drawio') drawing.cancel(id);
    else if (kind === 'browser') browser.cancel(id);
    approvals.delete(id);
  }

  function sync(child?: ChildProcess, state?: SessionView) {
    if (owner !== child || current?.runId !== state?.runId || current?.sessionId !== state?.sessionId ||
        state?.status !== Status.Running) {
      computer.reset();
      drawing.reset();
      for (const id of approvals.keys()) cancel(id);
    }
    current = state;
    owner = child;
  }

  function decide(runId: string, id: string, allow: boolean) {
    const grant = approvals.get(id);
    if (!grant || current?.runId !== runId || current.approval?.id !== id || current.approval.kind !== grant.kind) return;
    if (allow && current.approval.path === grant.path && current.approval.content === grant.content) grant.allowed = true;
    else cancel(id);
  }

  async function handle(child: ChildProcess, job: DeviceJob) {
    const valid = () => owner === child && child.connected && current?.status === Status.Running &&
      current.runId === job.runId && current.sessionId === job.sessionId;
    const reply: DeviceAnswer = { type: 'deviceAnswer', id: job.deviceJob };
    if (valid()) {
      try {
        if (job.step === 'prepare') {
          const proposal = job.kind === 'drawio' ? await drawing.prepare(job.input, job) :
            await (job.kind === 'computer' ? computer : browser).prepare(job.input);
          if (!valid()) return cancel(proposal.id, job.kind);
          approvals.set(proposal.id, { ...proposal, kind: job.kind, allowed: false });
          reply.proposal = proposal;
        } else if (job.step === 'cancel') return cancel(job.ticket);
        else if (job.step === 'execute' && approvals.get(job.ticket)?.kind === job.kind && approvals.get(job.ticket)?.allowed) {
          approvals.delete(job.ticket);
          reply.result = job.kind === 'computer' ? await computer.execute(job.ticket) :
            job.kind === 'drawio' ? await drawing.execute(job.ticket) :
            { text: await browser.execute(job.ticket) };
          if (!valid()) delete reply.result;
        }
      } catch { /* Navigation, invalid targets and expired grants all fail closed. */ }
    }
    if (child.connected) child.send(reply, () => {});
  }
  function stop(runId: string) {
    if (current?.runId === runId) sync();
  }
  return { sync, decide, handle, stop };
}
