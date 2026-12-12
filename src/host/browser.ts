import { randomUUID } from 'node:crypto';
import type { BrowserAnswer, BrowserJob } from '../protocol.js';

const pending = new Map<string, (reply?: BrowserAnswer) => void>();

export function answerBrowser(reply: BrowserAnswer) {
  pending.get(reply.id)?.(reply);
}

function exchange(job: BrowserJob, signal: AbortSignal): Promise<BrowserAnswer> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => finish();
    const timer = setTimeout(abort, 30000);
    function finish(reply?: BrowserAnswer) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      pending.delete(job.browserJob);
      if (reply) resolve(reply);
      else reject(new Error('Browser action interrupted. Check the page before continuing.'));
    }
    pending.set(job.browserJob, finish);
    signal.addEventListener('abort', abort, { once: true });
    process.send?.(job, error => { if (error) finish(); });
  });
}

export async function browse(input: unknown, signal: AbortSignal, sessionId: string, runId: string,
  confirm: (path: string, content: string, ticket: string) => Promise<boolean>) {
  const owner = { sessionId, runId };
  const { proposal } = await exchange({ ...owner, browserJob: randomUUID(), step: 'prepare', input }, signal);
  if (!proposal) throw new Error('No valid visible page or target. Open the browser and request a fresh snapshot.');
  const ticket = proposal.id;
  if (!await confirm(proposal.path, proposal.content, ticket) || signal.aborted) {
    if (process.connected) process.send?.({ ...owner, browserJob: randomUUID(), step: 'cancel', ticket } satisfies BrowserJob);
    throw new Error('Browser operation declined.');
  }
  const { result } = await exchange({ ...owner, browserJob: randomUUID(), step: 'execute', ticket }, signal);
  if (result === undefined) throw new Error('Browser action unconfirmed. Check the page. Do not repeat automatically.');
  return result;
}
