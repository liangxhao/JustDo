import { randomUUID } from 'node:crypto';

import { HarnessError } from '@deepseek-ai/dsh-llm';

import type { DeviceAnswer, DeviceJob } from '../../shared/protocol.js';

const pending = new Map<string, (reply?: DeviceAnswer) => void>();

export function answerDevice(reply: DeviceAnswer) {
  pending.get(reply.id)?.(reply);
}

function exchange(job: DeviceJob, signal: AbortSignal): Promise<DeviceAnswer> {
  signal.throwIfAborted();
  if (!process.connected || !process.send)
    throw new HarnessError('The desktop connection is unavailable. The operation was not sent.', 'DEVICE_DISCONNECTED');
  return new Promise((resolve, reject) => {
    const abort = () => finish();
    // A Chrome remote-debugging operation can first require Chrome's connection approval.
    const timeout = job.kind === 'browser' && job.step === 'execute' ? 125000 : 30000;
    const timer = setTimeout(abort, timeout);
    function finish(reply?: DeviceAnswer) {
      if (!pending.delete(job.deviceJob)) return;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (reply?.error) reject(new HarnessError(reply.error.message, reply.error.code));
      else if (reply) resolve(reply);
      else if (job.step === 'execute')
        reject(new HarnessError('Action unconfirmed. Check the target before continuing. Do not repeat automatically.', 'TOOL_OUTCOME_UNKNOWN'));
      else reject(new HarnessError('The desktop did not prepare this action. The operation was not sent.', 'DEVICE_PREPARATION_UNAVAILABLE'));
    }
    pending.set(job.deviceJob, finish);
    signal.addEventListener('abort', abort, { once: true });
    process.send?.(job, error => { if (error) finish(); });
  });
}

export async function operate(kind: DeviceJob['kind'], input: unknown, signal: AbortSignal,
  invocation: Pick<DeviceJob, 'sessionId' | 'runId' | 'callId' | 'source'>,
  confirm: (path: string, content: string, ticket: string) => Promise<boolean>) {
  const owner = { kind, ...invocation };
  const prepared = await exchange({ ...owner, deviceJob: randomUUID(), step: 'prepare', input }, signal);
  if (kind === 'browser' && prepared.result) return prepared.result;
  const { proposal } = prepared;
  if (!proposal) {
    if (kind === 'drawio') throw new Error('No matching active canvas or version. Ask the user to open the diagram and request a fresh read.');
    throw new HarnessError('No valid visible page or target. Open the browser and request a fresh snapshot.', 'BROWSER_TARGET_UNAVAILABLE');
  }
  const ticket = proposal.id;
  let allowed = false;
  try {
    allowed = !signal.aborted && await confirm(proposal.path, proposal.content, ticket) && !signal.aborted;
  } finally {
    if (!allowed && process.connected)
      process.send?.({ ...owner, deviceJob: randomUUID(), step: 'cancel', ticket } satisfies DeviceJob, () => {});
  }
  if (!allowed) throw new HarnessError(kind + ' operation declined.', 'DEVICE_APPROVAL_DECLINED');
  const { result } = await exchange({ ...owner, deviceJob: randomUUID(), step: 'execute', ticket }, signal);
  if (result === undefined)
    throw new HarnessError('Action unconfirmed. Check the target. Do not repeat automatically.', 'TOOL_OUTCOME_UNKNOWN');
  return result;
}
