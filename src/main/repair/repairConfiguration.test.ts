import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { inspectRepairConfiguration } from './repairConfiguration';

const validation = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: validation,
}));
vi.mock('../openclaw/config/models/providerSecretFile', () => ({
  restrictCredentialDirectory: vi.fn(),
}));

type ValidationCallback = (error: null | { code: number }, stdout: string) => void;
let fixtureRoot: string;
let runtimeRoot: string;
let dataRoot: string;
let configPath: string;
let replacement: string;

beforeEach(async () => {
  fixtureRoot = await mkdtemp(path.join(await realpath(tmpdir()), 'repair-configuration-test-'));
  runtimeRoot = path.join(fixtureRoot, 'runtime');
  dataRoot = path.join(fixtureRoot, 'application');
  configPath = path.join(dataRoot, 'openclaw', 'state', 'openclaw.json');
  const windows = process.platform === 'win32';
  const binary = path.join(runtimeRoot, 'node-runtime', windows ? 'node.exe' : 'bin/node');
  await mkdir(path.dirname(binary), { recursive: true });
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(binary, '');
  await writeFile(path.join(runtimeRoot, 'openclaw.mjs'), '');
  replacement = '';
  validation.mockReset();
  validation.mockImplementation((
    _executable: string,
    _argv: string[],
    { env }: { env: { OPENCLAW_CONFIG_PATH: string } },
    callback: ValidationCallback,
  ) => {
    void readFile(env.OPENCLAW_CONFIG_PATH, 'utf8').then(text => {
      replacement = text;
      callback(null, JSON.stringify({ valid: true, path: env.OPENCLAW_CONFIG_PATH }));
    });
  });
});

afterEach(async () => {
  await rm(fixtureRoot, { recursive: true, force: true });
});

describe('configuration repair candidates', () => {
  it('changes only the gateway binding and shows the exact bytes to the validator', async () => {
    const text = '\uFEFF{\r\n  // Local binding\r\n  "gateway": { "bind": "localhost" },\r\n  "note": "localhost",\r\n}\r\n';
    await writeFile(configPath, text);

    const result = await inspectRepairConfiguration(dataRoot, runtimeRoot);

    expect(result.finding).toBe(RepairFindingCode.ConfigLegacyBinding);
    expect(result.candidate?.source).toEqual(Buffer.from(text));
    expect(result.candidate?.replacement).toEqual(Buffer.from(text.replace('"bind": "localhost"', '"bind": "loopback"')));
    expect(replacement).toBe(result.candidate?.replacement.toString('utf8'));
    expect(result.candidate?.fingerprint).toMatch(/^[a-f0-9]{64}$/u);
    expect(await readFile(configPath, 'utf8')).toBe(text);
  });

  it('proposes the complete configuration after plain-text contamination', async () => {
    const content = '{ "gateway": { "bind": "loopback" } }\r\n';
    const text = `Interrupted settings save\r\n${content}`;
    await writeFile(configPath, text);

    const result = await inspectRepairConfiguration(dataRoot, runtimeRoot);

    expect(result.finding).toBe(RepairFindingCode.ConfigRecoverablePrefix);
    expect(result.candidate?.replacement.toString('utf8')).toBe(content);
    expect(await readFile(configPath, 'utf8')).toBe(text);
  });

  it.each([
    '{"gateway":\n{ "bind": "loopback" }',
    'an incomplete key: \n{ "gateway": { "bind": "loopback" } }',
  ])('never substitutes a partial or ambiguous root', async text => {
    await writeFile(configPath, text);

    expect(await inspectRepairConfiguration(dataRoot, runtimeRoot)).toEqual({
      finding: RepairFindingCode.ConfigInvalid,
    });
    expect(validation).not.toHaveBeenCalled();
    expect(await readFile(configPath, 'utf8')).toBe(text);
  });

  it('preserves include-owned configuration for its existing owner', async () => {
    await writeFile(configPath, '{ "gateway": { "bind": "localhost" }, "$include": "extra.json" }');

    expect(await inspectRepairConfiguration(dataRoot, runtimeRoot)).toEqual({
      finding: RepairFindingCode.CheckUnavailable,
    });
    expect(validation).not.toHaveBeenCalled();
  });

  it('does not offer an automatic action when the native validator rejected the replacement', async () => {
    validation.mockImplementation((
      _executable: string,
      _argv: string[],
      { env }: { env: { OPENCLAW_CONFIG_PATH: string } },
      callback: ValidationCallback,
    ) => {
      callback({ code: 1 }, JSON.stringify({
        valid: false,
        path: env.OPENCLAW_CONFIG_PATH,
        issues: [{ path: 'gateway' }],
      }));
    });
    await writeFile(configPath, '{ "gateway": { "bind": "localhost" } }');

    expect(await inspectRepairConfiguration(dataRoot, runtimeRoot)).toEqual({
      finding: RepairFindingCode.ConfigInvalid,
    });
  });

  it('reports the exact fault without publishing a candidate if native validation is unavailable', async () => {
    await writeFile(configPath, '{ "gateway": { "bind": "localhost" } }');

    expect(await inspectRepairConfiguration(dataRoot)).toEqual({
      finding: RepairFindingCode.ConfigLegacyBinding,
    });
    expect(validation).not.toHaveBeenCalled();
  });

  it('reports an unavailable check when the native validator cannot read the staged configuration', async () => {
    validation.mockImplementation((
      _executable: string,
      _argv: string[],
      { env }: { env: { OPENCLAW_CONFIG_PATH: string } },
      callback: ValidationCallback,
    ) => {
      const filename = env.OPENCLAW_CONFIG_PATH;
      callback({ code: 1 }, JSON.stringify({
        valid: false,
        path: filename,
        issues: [{ path: '<root>', message: `read failed at ${filename}: Error: Access to this API has been restricted.` }],
      }));
    });
    await writeFile(configPath, '{ "gateway": { "bind": "loopback" } }');

    expect(await inspectRepairConfiguration(dataRoot, runtimeRoot)).toEqual({
      finding: RepairFindingCode.CheckUnavailable,
    });
  });

  it('does not follow linked state directories outside the selected data root', async () => {
    const selected = path.join(fixtureRoot, 'linked-application');
    await mkdir(path.join(selected, 'openclaw'), { recursive: true });
    await symlink(path.dirname(configPath), path.join(selected, 'openclaw', 'state'), 'junction');
    await writeFile(configPath, '{ "gateway": { "bind": "localhost" } }');

    expect(await inspectRepairConfiguration(selected, runtimeRoot)).toEqual({
      finding: RepairFindingCode.ConfigUnreadable,
    });
    expect(validation).not.toHaveBeenCalled();
  });
});
