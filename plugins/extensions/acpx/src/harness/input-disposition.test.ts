import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, it } from 'vitest';

import { createManagedInputDisposition } from './input-disposition.js';

it('keeps an abandoned or corrupt negative fence across instances and separates native incarnations', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'runtime-input-'));
  const identity = { agentId: 'member', sessionKey: 'agent:member:chat', sessionId: 'sid-a', runId: 'run-a' };
  try {
    createManagedInputDisposition(directory).prepare(identity);
    expect(() => createManagedInputDisposition(directory).prepare({ ...identity, runId: 'later' })).toThrow(/uncertain/);
    const file = path.join(directory, (await readdir(directory))[0]);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, state: 'pending', id: expect.any(String), ...identity });
    await writeFile(file, '{invalid');
    expect(() => createManagedInputDisposition(directory).assertClear(identity)).toThrow(/uncertain/);
    const clear = createManagedInputDisposition(directory).prepare({ ...identity, sessionId: 'sid-b' });
    clear();
    expect(() => createManagedInputDisposition(directory).assertClear({ ...identity, sessionId: 'sid-b' })).not.toThrow();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('refuses non-exact or unbounded identity before creating negative metadata', () => {
  const store = createManagedInputDisposition('unused');
  expect(() => store.prepare({ agentId: 'member', sessionKey: 'bad key', sessionId: 'sid', runId: 'run' })).toThrow(/exact bounded/);
});
