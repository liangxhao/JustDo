import { execFile } from 'node:child_process';
import { join } from 'node:path';
import {
  maxComputerDimension, parseComputerAction, type ComputerAction, type ComputerKey,
} from '../../plugins/extensions/computer/actions.js';
import { windowCommand, windowDriver } from './computer-win32.js';

const keys: Record<ComputerKey, number> = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, Space: 32, ArrowUp: 38, ArrowDown: 40,
  ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34,
};
const maxImageBytes = 4 * 1024 * 1024;

type Request = { action: 'prepare' } | (ComputerAction & { expected: string });
type Target = { token: string; label: string; width: number; height: number };
type Result = Target & { image?: string | null };
type Driver = (request: Request, signal: AbortSignal) => Promise<Result>;

const unavailable = () => new Error('Computer action unconfirmed. Check the target before continuing.');

const runWindows: Driver = (request, signal) => {
  const root = process.env.SystemRoot;
  if (process.platform !== 'win32' || !root) throw unavailable();
  const system = join(root, 'System32');
  const ps = join(system, 'WindowsPowerShell', 'v1.0');
  const payload = {
    action: request.action, owner: process.pid, limit: maxComputerDimension,
    expected: 'expected' in request ? request.expected : '',
    x: 'x' in request ? request.x : 0, y: 'y' in request ? request.y : 0,
    key: request.action === 'press' ? keys[request.key] : 0,
    text: request.action === 'type' ? request.text : '',
    wheel: request.action === 'scroll' ? (request.steps ?? 3) * (request.direction === 'up' ? 120 : -120) : 0,
  };
  return new Promise((resolve, reject) => {
    const child = execFile(join(ps, 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowCommand], {
      cwd: system, windowsHide: true, encoding: 'utf8', timeout: 12000, maxBuffer: 6 * 1024 * 1024, signal,
      env: {
        SystemRoot: root, WINDIR: root, PATH: [system, root, ps].join(';'),
        TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE,
      },
    }, (error, stdout) => {
      if (error) return reject(unavailable());
      try { resolve(JSON.parse(stdout)); } catch { reject(unavailable()); }
    });
    // A failed launch can close stdin before the write is flushed. The child
    // callback handles failure without forwarding the command or user data.
    child.stdin?.on('error', () => {});
    child.stdin?.end(Buffer.from(windowDriver).toString('base64') + '\n' +
      Buffer.from(JSON.stringify(payload)).toString('base64') + '\n');
  });
};

function checkedWindow({ token, label, width, height }: Result): Target {
  if (typeof token !== 'string' || !token || typeof label !== 'string' ||
      ![width, height].every(v => Number.isInteger(v) && v > 0 && v <= maxComputerDimension)) throw unavailable();
  const name = label.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim();
  if (!name) throw unavailable();
  return { token, label: name.length > 240 ? name.slice(0, 239) + '…' : name, width, height };
}

function checkedImage({ image, width, height }: Result): string {
  if (typeof image !== 'string' || image.length > Math.ceil(maxImageBytes / 3) * 4) throw unavailable();
  const png = Buffer.from(image, 'base64');
  if (png.length < 33 || png.length > maxImageBytes || png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) !== width ||
      png.readUInt32BE(20) !== height || png.toString('base64') !== image) throw unavailable();
  return image;
}

export function createComputerExecutor(run: Driver = runWindows) {
  let active: AbortController | undefined;
  let target: Target | undefined;
  let observed = false;

  function reset() {
    active?.abort();
    target = undefined;
    observed = false;
  }

  async function perform<T>(signal: AbortSignal, work: (live: AbortSignal) => Promise<T>) {
    if (active) throw unavailable();
    active = new AbortController();
    const live = AbortSignal.any([active.signal, signal]);
    try {
      live.throwIfAborted();
      const result = await work(live);
      live.throwIfAborted();
      return result;
    } catch (error) {
      reset();
      throw error;
    } finally {
      active = undefined;
    }
  }

  function prepare(signal: AbortSignal) {
    return perform(signal, async live => {
      target = undefined;
      observed = false;
      const info = await run({ action: 'prepare' }, live);
      live.throwIfAborted();
      target = checkedWindow(info);
      return target.label;
    });
  }

  function execute(input: ComputerAction, signal: AbortSignal): Promise<{ text: string; image?: string }> {
    return perform(signal, async live => {
      const action = parseComputerAction(input);
      const expected = target;
      if (!expected || (action.action === 'screenshot') === observed ||
          ('x' in action && (action.x >= expected.width || action.y >= expected.height))) throw unavailable();
      const info = await run({ ...action, expected: expected.token }, live);
      live.throwIfAborted();
      const actual = checkedWindow(info);
      if (expected.token !== actual.token || expected.width !== actual.width ||
          expected.height !== actual.height || expected.label !== actual.label) throw unavailable();
      if (action.action !== 'screenshot') return { text: 'Submitted ' + action.action + ' to the approved window.' };
      const image = checkedImage(info);
      observed = true;
      return {
        text: 'Approved window client area: ' + actual.width + ' × ' + actual.height +
          ' pixels. Use screenshot coordinates from the top left.',
        image,
      };
    });
  }
  return { prepare, execute, reset, target: () => observed ? target?.label : undefined };
}
