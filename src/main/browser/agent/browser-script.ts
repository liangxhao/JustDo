import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { isBrowserScriptSource } from '../../../../plugins/extensions/browser-control/browserToolContract.js';
import type { BrowserScriptRequest, BrowserScriptReply } from './browser-script-worker.js';

const inputLimit = 256 * 1024;
const workerTimeoutMs = 3000;

function scriptError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

const unavailable = () => scriptError('BROWSER_SCRIPT_UNAVAILABLE', 'The browser script runtime could not finish.');
const cancelled = () => scriptError('BROWSER_SCRIPT_CANCELLED', 'The browser script was cancelled.');
const timedOut = () => scriptError('BROWSER_SCRIPT_TIMEOUT', 'The browser script exceeded its time limit.');

export async function evaluateBrowserScript(source: string, data: unknown, signal?: AbortSignal): Promise<unknown> {
  if (signal?.aborted) throw cancelled();
  if (!isBrowserScriptSource(source)) {
    throw scriptError('BROWSER_SCRIPT_INVALID', 'Provide a synchronous JavaScript function.');
  }
  const input = JSON.stringify(data);
  if (input === undefined || Buffer.byteLength(input) > inputLimit) {
    throw scriptError('BROWSER_SCRIPT_LIMIT', 'The observed page data exceeds the script input limit. Narrow the read scope.');
  }

  const request: BrowserScriptRequest = { source, input };
  let worker: Worker;
  try {
    worker = new Worker(join(__dirname, 'browser-script-worker.mjs'), { workerData: request, env: {}, execArgv: [] });
  } catch {
    throw unavailable();
  }
  let reply: BrowserScriptReply;
  let onAbort: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    reply = await new Promise<BrowserScriptReply>((resolve, reject) => {
      onAbort = () => reject(cancelled());
      timeout = setTimeout(() => reject(timedOut()), workerTimeoutMs);
      worker.once('message', resolve);
      worker.once('error', () => reject(unavailable()));
      worker.once('exit', () => reject(unavailable()));
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  } finally {
    clearTimeout(timeout);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    await worker.terminate().catch(() => {});
  }
  if (signal?.aborted) throw cancelled();
  switch (reply.status) {
    case 'ok': return JSON.parse(reply.json);
    case 'timeout': throw timedOut();
    case 'limit': throw scriptError('BROWSER_SCRIPT_LIMIT', 'The script result exceeds 32 KiB. Return less data.');
    case 'invalid': throw scriptError('BROWSER_SCRIPT_INVALID', 'The script could not return a synchronous JSON result.');
    case 'unavailable': throw unavailable();
  }
}
