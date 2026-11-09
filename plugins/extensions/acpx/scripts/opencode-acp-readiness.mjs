import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { createInterface } from 'node:readline';

const OPEN_CODE_VERSION = '2.2.7';
const INVENTORY_TIMEOUT_MS = 5_000;

function parse(line) {
  try {
    const message = JSON.parse(line);
    return message?.jsonrpc === '2.0' ? message : undefined;
  } catch {
    return undefined;
  }
}

function normalizeDirectory(directory) {
  if (typeof directory !== 'string' || /[\0\r\n]/u.test(directory) || !path.isAbsolute(directory))
    return;
  const normalized = path.normalize(directory);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function inventoryIdentity(result, cwd) {
  if (
    !result ||
    Object.hasOwn(result, 'nextCursor') ||
    !Array.isArray(result.sessions) ||
    result.sessions.length > 100
  )
    return;
  const ids = new Set();
  for (const session of result.sessions) {
    if (
      normalizeDirectory(session?.cwd) !== normalizeDirectory(cwd) ||
      typeof session.sessionId !== 'string' ||
      !session.sessionId ||
      ids.has(session.sessionId)
    )
      return;
    ids.add(session.sessionId);
  }
  return JSON.stringify([...ids].sort());
}

function eligibleSessionNew(packet) {
  const params = packet.params;
  return (
    packet.method === 'session/new' &&
    normalizeDirectory(params?.cwd) &&
    Array.isArray(params.mcpServers) &&
    params.mcpServers.length === 0 &&
    (params.additionalDirectories === undefined ||
      (Array.isArray(params.additionalDirectories) && params.additionalDirectories.length === 0))
  );
}

function activationError(packet) {
  const error = packet.error;
  return (
    packet.result === undefined &&
    error?.code === -32603 &&
    error.message === 'Internal error: Internal service failure' &&
    error.data?.errorName === 'ServiceUnavailableError' &&
    Object.keys(error.data).length === 1
  );
}

function writeLine(stream, line) {
  return new Promise((resolve, reject) => {
    if (stream.destroyed || stream.writableEnded) {
      reject(new Error('ACP stream closed'));
      return;
    }
    stream.write(line + '\n', error => (error ? reject(error) : resolve()));
  });
}

/** Relay the original child protocol, including all ACP tools and permissions. */
async function relay(child) {
  const client = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const server = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let peerReady = false;
  let initializeId;
  let tried = false;
  let control;
  let attempt;
  let closed = false;
  let clientFailure;

  async function list(cwd) {
    const id = 'opencode-inventory-' + randomUUID();
    let timer;
    const result = new Promise(resolve => {
      control = { id, resolve };
      timer = setTimeout(() => resolve(undefined), INVENTORY_TIMEOUT_MS);
    });
    try {
      await writeLine(
        child.stdin,
        JSON.stringify({ jsonrpc: '2.0', id, method: 'session/list', params: { cwd } }),
      );
      return inventoryIdentity(await result, cwd);
    } finally {
      clearTimeout(timer);
      // Keep the id reserved until the response is observed or the child exits.
      if (control?.id === id) control.resolve = () => {};
    }
  }

  const deliver = async (state, line) => {
    if (attempt !== state) return;
    attempt = undefined;
    await writeLine(process.stdout, line);
  };
  const dispatchInitial = async state => {
    if (!state.pending || closed) return;
    state.pending = false;
    await writeLine(child.stdin, state.line);
  };

  const forwardClient = async line => {
    const packet = parse(line);
    if (packet?.method === 'initialize' && !peerReady && initializeId === undefined)
      initializeId = packet.id;
    const command = packet?.method && Object.hasOwn(packet, 'id');
    if (attempt && (packet?.method || !packet)) {
      attempt.safe = false;
      if (attempt.failure) await deliver(attempt, attempt.failure);
      else await dispatchInitial(attempt);
    }
    if (!tried && command && packet.method === 'session/new') {
      tried = true;
      if (peerReady && eligibleSessionNew(packet)) {
        const state = { id: packet.id, line, cwd: packet.params.cwd, safe: true, pending: true };
        attempt = state;
        void list(state.cwd)
          .then(before => {
            state.before = before;
            return dispatchInitial(state);
          })
          .catch(() => child.kill());
        return;
      }
    }
    if (!closed) await writeLine(child.stdin, line);
  };

  const recover = async (state, line) => {
    state.failure = line;
    const after = await list(state.cwd);
    if (closed || attempt !== state) return;
    if (!state.safe || after === undefined || after !== state.before) {
      await deliver(state, line);
      return;
    }
    // The pinned peer reads the catalog before creating a session. On this
    // exact rejection its complete same-directory inventory is unchanged.
    attempt = undefined;
    process.stderr.write(
      '[acpx/OpenCode] Retrying fresh session initialization after location activation was delayed.\n',
    );
    await writeLine(child.stdin, state.line);
  };

  const forwardServer = async line => {
    const packet = parse(line);
    if (control && packet && !packet.method && packet.id === control.id) {
      const completed = control;
      control = undefined;
      completed.resolve(Object.hasOwn(packet, 'error') ? undefined : packet.result);
      return;
    }
    if (packet && !packet.method && initializeId !== undefined && packet.id === initializeId) {
      const result = packet.result;
      peerReady =
        !Object.hasOwn(packet, 'error') &&
        result?.protocolVersion === 1 &&
        result.agentInfo?.name === 'OpenCode' &&
        result.agentInfo.version === OPEN_CODE_VERSION &&
        !!result.agentCapabilities?.sessionCapabilities?.list;
      initializeId = undefined;
    }
    if (attempt && packet && !packet.method && packet.id === attempt.id) {
      if (attempt.safe && attempt.before !== undefined && activationError(packet)) {
        void recover(attempt, line).catch(() => child.kill());
      } else {
        await deliver(attempt, line);
      }
      return;
    }
    await writeLine(process.stdout, line);
  };

  async function pump(lines, forward) {
    for await (const line of lines) await forward(line);
  }
  const stop = () => {
    if (closed) return;
    closed = true;
    control?.resolve(undefined);
    child.stdin.end();
    client.close();
  };
  const signal = () => {
    stop();
    child.kill();
  };
  process.stdin.once('end', stop);
  child.once('exit', stop);
  child.once('error', stop);
  process.stdout.once('error', signal);
  process.once('SIGTERM', signal);
  process.once('SIGINT', signal);
  const clientPump = pump(client, forwardClient).then(stop, error => {
    if (closed) return;
    clientFailure = error;
    signal();
  });
  const serverPump = pump(server, forwardServer);
  try {
    await serverPump;
  } finally {
    stop();
    await clientPump;
    process.removeListener('SIGTERM', signal);
    process.removeListener('SIGINT', signal);
    process.stdout.removeListener('error', signal);
  }
  if (clientFailure) throw clientFailure;
}

const executable = process.argv[2];
if (!executable || !path.isAbsolute(executable))
  throw new Error('OpenCode executable unavailable.');
const child = spawn(executable, ['acp'], {
  cwd: process.cwd(),
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'inherit'],
});
child.stdin.on('error', () => {});
const exited = once(child, 'exit');
void exited.catch(() => {});
try {
  await relay(child);
  const [code] = await exited;
  process.exitCode = code ?? 1;
} catch {
  child.kill();
  await exited.catch(() => {});
  process.exitCode = 1;
} finally {
  process.stdin.pause();
}
