import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

export function extensionIdentity(key) {
  return createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
    .replace(/./g, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
}

export async function waitFor(read, name, timeout = 15000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + name);
}

export async function startTestChromium({ chromium, profile, extension, companionExtension, initialUrl }) {
  const chrome = spawn(chromium, ['--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--user-data-dir=' + profile,
    '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-sync',
    '--no-first-run', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const close = async () => {
    if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
      const exited = once(chrome, 'exit');
      chrome.kill();
      await Promise.race([exited, delay(2500)]);
    }
  };
  let sequence = 0;
  let output = '';
  const requests = new Map();
  function disconnected(error) {
    for (const finish of requests.values()) finish(undefined, error);
  }
  chrome.once('error', disconnected);
  chrome.once('exit', code => disconnected(new Error('Chromium exited with status ' + code)));
  const [input, replies] = chrome.stdio.slice(3);
  input.on('error', disconnected);
  replies.setEncoding('utf8').on('data', chunk => {
    output += chunk;
    for (let end = output.indexOf('\0'); end >= 0; end = output.indexOf('\0')) {
      const message = JSON.parse(output.slice(0, end));
      output = output.slice(end + 1);
      requests.get(message.id)?.(message);
    }
  });
  const call = (method, params = {}, sessionId, timeoutMs = 5000) => new Promise((resolveCall, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      requests.delete(id);
      reject(new Error('Chromium did not answer ' + method));
    }, timeoutMs);
    requests.set(id, (message, error) => {
      clearTimeout(timeout);
      requests.delete(id);
      if (error) reject(error);
      else if (message.error) reject(new Error(method + ': ' + message.error.message));
      else resolveCall(message.result);
    });
    input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
  let extensionId;
  let companionExtensionId;
  try {
    await call('Browser.getVersion', {}, undefined, 15000);
    ({ id: extensionId } = await call('Extensions.loadUnpacked', { path: extension }, undefined, 15000));
    if (companionExtension) {
      ({ id: companionExtensionId } = await call('Extensions.loadUnpacked', { path: companionExtension }, undefined, 15000));
    }
    await call('Target.createTarget', { url: initialUrl });
  }
  catch (error) { await close(); throw error; }
  const locate = async (filter, match) => (await call('Target.getTargets', filter && { filter })).targetInfos.find(
    target => typeof match === 'string' ? target.url === match : match(target),
  );
  const attach = async target => (await call('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
  const evaluate = async (session, expression) => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
    assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
    return result.result.value;
  };
  return { extensionId, companionExtensionId, call, locate, attach, evaluate, async close() {
    await call('Browser.close').catch(() => {});
    await close();
  } };
}
