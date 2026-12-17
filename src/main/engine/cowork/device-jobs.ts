import type { ChildProcess } from 'node:child_process';
import type { DeviceAnswer, DeviceJob, SessionView } from '../../../shared/protocol.js';
import { PermissionMode, Status } from '../../../shared/protocol.js';
import type { browserRouter } from '../../browser-control/browser-router.js';
import type { drawingControl } from '../../plugins/app/drawioControl.js';

export function deviceJobs(browser: Pick<ReturnType<typeof browserRouter>, 'prepare' | 'execute' | 'cancel' | 'finishRun'>,
  drawing: ReturnType<typeof drawingControl>) {
  let current: SessionView | undefined;
  let owner: ChildProcess | undefined;
  const approvals = new Map<string, { kind: DeviceJob['kind']; callId: string; allowed: boolean; path: string; content: string }>();

  function cancel(id: string, kind = approvals.get(id)?.kind) {
    if (kind === 'drawio') drawing.cancel(id);
    else if (kind === 'browser') browser.cancel(id);
    approvals.delete(id);
  }

  function sync(child?: ChildProcess, state?: SessionView) {
    if (owner !== child || current?.runId !== state?.runId || current?.sessionId !== state?.sessionId ||
        state?.status !== Status.Running) {
      drawing.reset();
      for (const id of approvals.keys()) cancel(id);
      if (current?.runId) browser.finishRun(current.runId);
    }
    current = state;
    owner = child;
  }

  function withdraw(id: string) {
    if (approvals.get(id)?.kind !== 'browser') return;
    approvals.delete(id);
    if (owner?.connected && current?.runId) owner.send({
      type: 'revokeDeviceApproval', id, sessionId: current.sessionId, runId: current.runId,
    }, () => {});
  }

  function decide(runId: string, id: string, allow: boolean) {
    const grant = approvals.get(id);
    if (!grant || current?.runId !== runId || current.approval?.id !== id || current.approval.kind !== grant.kind) return;
    if (allow && current.approval.path === grant.path && current.approval.content === grant.content) grant.allowed = true;
    else cancel(id);
  }

  function isCurrent(job: DeviceJob) {
    return !!owner?.connected && current?.status === Status.Running && current.runId === job.runId &&
      current.sessionId === job.sessionId && typeof job.callId === 'string' && !!job.callId;
  }

  function canWriteWorkspace(job: DeviceJob) {
    return isCurrent(job) && (current?.permissionMode === PermissionMode.Workspace || current?.permissionMode === PermissionMode.Full);
  }

  async function handle(child: ChildProcess, job: DeviceJob) {
    const valid = () => owner === child && isCurrent(job);
    const reply: DeviceAnswer = { type: 'deviceAnswer', id: job.deviceJob };
    let sentToBrowser = false;
    if (valid()) {
      try {
        if (job.step === 'prepare') {
          const prepared = job.kind === 'drawio' ? await drawing.prepare(job.input, job) :
            await browser.prepare(job.input, job);
          if ('text' in prepared) {
            if (valid()) reply.result = prepared;
          } else {
            if (!valid()) return cancel(prepared.id, job.kind);
            approvals.set(prepared.id, { ...prepared, kind: job.kind, callId: job.callId, allowed: false });
            reply.proposal = prepared;
          }
        } else {
          const grant = approvals.get(job.ticket);
          if (grant?.kind === job.kind && grant.callId === job.callId) {
            if (job.step === 'cancel') return cancel(job.ticket);
            if (job.step === 'execute' && grant.allowed) {
              approvals.delete(job.ticket);
              sentToBrowser = job.kind === 'browser';
              reply.result = job.kind === 'drawio' ? await drawing.execute(job.ticket) : await browser.execute(job.ticket);
              if (!valid()) delete reply.result;
            }
          }
        }
      } catch (error) {
        if (job.kind === 'browser' && error instanceof Error && 'code' in error && typeof error.code === 'string' &&
            /^(BROWSER_[A-Z_]+|TOOL_OUTCOME_UNKNOWN)$/.test(error.code)) {
          reply.error = { code: error.code, message: error.message };
        }
      }
    }
    if (job.kind === 'browser' && job.step === 'execute' && !sentToBrowser) {
      reply.error = { code: 'BROWSER_NOT_DISPATCHED', message: 'This browser approval expired before dispatch.' };
    }
    if (child.connected) child.send(reply, () => {});
  }
  function stop(runId: string) {
    if (current?.runId === runId) sync();
  }
  return { sync, decide, handle, stop, withdraw, isCurrent, canWriteWorkspace };
}
