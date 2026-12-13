import { randomUUID } from 'node:crypto';
import type { DeviceAnswer, DeviceJob } from '../protocol.js';

const pending = new Map<string, (reply?: DeviceAnswer) => void>();

export function answerDevice(reply: DeviceAnswer) {
  pending.get(reply.id)?.(reply);
}

function exchange(job: DeviceJob, signal: AbortSignal): Promise<DeviceAnswer> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => finish();
    const timer = setTimeout(abort, 30000);
    function finish(reply?: DeviceAnswer) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      pending.delete(job.deviceJob);
      if (reply) resolve(reply);
      else reject(new Error('Action interrupted. Check the target before continuing.'));
    }
    pending.set(job.deviceJob, finish);
    signal.addEventListener('abort', abort, { once: true });
    process.send?.(job, error => { if (error) finish(); });
  });
}

export async function operate(kind: DeviceJob['kind'], input: unknown, signal: AbortSignal, sessionId: string, runId: string,
  confirm: (path: string, content: string, ticket: string) => Promise<boolean>) {
  const owner = { kind, sessionId, runId };
  const { proposal } = await exchange({ ...owner, deviceJob: randomUUID(), step: 'prepare', input }, signal);
  if (!proposal && kind === 'drawio') throw new Error('No matching active canvas or version. Ask the user to open the diagram and request a fresh read.');
  if (!proposal) throw new Error(kind === 'computer' ? 'No valid external window or approved screenshot. Stop and ask the user.' : 'No valid visible page or target. Open the browser and request a fresh snapshot.');
  const ticket = proposal.id;
  if (!await confirm(proposal.path, proposal.content, ticket) || signal.aborted) {
    if (process.connected) process.send?.({ ...owner, deviceJob: randomUUID(), step: 'cancel', ticket } satisfies DeviceJob);
    throw new Error(kind + ' operation declined.');
  }
  const { result } = await exchange({ ...owner, deviceJob: randomUUID(), step: 'execute', ticket }, signal);
  if (result === undefined) throw new Error('Action unconfirmed. Check the target. Do not repeat automatically.');
  return result;
}
