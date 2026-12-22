import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { inspectGatewayConfigRecovery, inspectRepairConfiguration } from './repairConfiguration';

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
  await mkdir(path.join(runtimeRoot, 'dist', 'plugin-sdk'), { recursive: true });
  await writeFile(path.join(runtimeRoot, 'dist', 'plugin-sdk', 'health.js'), '');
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

  it('validates a binding repair using the startup schema when an exec SecretRef is outside the sandbox', async () => {
    const command = path.join(dataRoot, 'credentials', 'node.exe');
    await mkdir(path.dirname(command), { recursive: true });
    await writeFile(command, '');
    const text = JSON.stringify({
      gateway: {
        mode: 'local', bind: 'localhost',
        auth: { mode: 'token', token: { source: 'exec', provider: 'fixture', id: 'token' } },
      },
      secrets: { providers: { fixture: { source: 'exec', command, jsonOnly: true } } },
    });
    await writeFile(configPath, text);

    const result = await inspectRepairConfiguration(dataRoot, runtimeRoot);

    expect(result.candidate?.replacement.toString('utf8')).toBe(text.replace('"localhost"', '"loopback"'));
    const [, args, { env }] = validation.mock.calls[0];
    expect(args).toEqual([
      '--permission', `--allow-fs-read=${runtimeRoot}`, `--allow-fs-read=${path.dirname(env.OPENCLAW_CONFIG_PATH)}`,
      '--input-type=module', '--eval', expect.stringContaining('readConfigFileSnapshot'), '--',
      path.join(runtimeRoot, 'dist', 'plugin-sdk', 'health.js'),
    ]);
    expect(env.OPENCLAW_CONFIG_READONLY).toBe('1');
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
      _options: unknown,
      callback: ValidationCallback,
    ) => callback({ code: 2 }, ''));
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

function validateByContent(issuesForSource: (text: string) => string[]): void {
  validation.mockImplementation((
    _executable: string,
    _argv: string[],
    { env }: { env: { OPENCLAW_CONFIG_PATH: string } },
    callback: ValidationCallback,
  ) => {
    void readFile(env.OPENCLAW_CONFIG_PATH, 'utf8').then(text => {
      const issues = issuesForSource(text).map(issuePath => ({ path: issuePath }));
      callback(issues.length ? { code: 1 } : null, JSON.stringify({
        valid: issues.length === 0,
        path: env.OPENCLAW_CONFIG_PATH,
        issues,
      }));
    });
  });
}

describe('Gateway configuration recovery', () => {
  it('isolates only the MCP definition that native validation found invalid', async () => {
    const bad = '{ "transport": "broken", "env": { "LITERAL": "$${ESCAPED}" } }';
    const text = `\uFEFF{\r\n  // User settings\r\n  "mcp": { "servers": { "ok": { "url": "\${CORP_MCP_URL}" }, "broken": ${bad} },\r\n    "apps": { "enabled": true } },\r\n}\r\n`;
    await writeFile(configPath, text);
    validateByContent(candidate => candidate.includes(bad) ? ['mcp.servers.broken.transport'] : []);

    const result = await inspectGatewayConfigRecovery(dataRoot, runtimeRoot);

    expect(result).toMatchObject({
      finding: RepairFindingCode.ConfigMcpIsolation,
      mcpServerName: 'broken',
      mcpField: 'transport',
    });
    expect(result.candidate?.source.toString('utf8')).toBe(text);
    expect(result.candidate?.replacement.toString('utf8')).toBe(text.replace(bad, '{"enabled":false}'));
    expect(await readFile(configPath, 'utf8')).toBe(text);
    expect(validation).toHaveBeenCalledTimes(2);
  });

  it('uses the read-only startup snapshot for an explicit replacement with an exec SecretRef', async () => {
    await writeFile(configPath, '{broken');
    const replacementFile = path.join(fixtureRoot, 'replacement.json');
    const text = JSON.stringify({
      gateway: { mode: 'local', auth: { mode: 'token', token: { source: 'exec', provider: 'fixture', id: 'token' } } },
      secrets: { providers: { fixture: { source: 'exec', command: path.join(fixtureRoot, 'missing.exe'), jsonOnly: true } } },
    });
    await writeFile(replacementFile, text);

    const result = await inspectGatewayConfigRecovery(dataRoot, runtimeRoot, { replacementFile });

    expect(result.finding).toBe(RepairFindingCode.ConfigReplaceFromFile);
    expect(replacement).toBe(text);
    const [, args, { env }] = validation.mock.calls[0];
    expect(args).toEqual([
      '--permission', `--allow-fs-read=${runtimeRoot}`, `--allow-fs-read=${path.dirname(env.OPENCLAW_CONFIG_PATH)}`,
      '--input-type=module', '--eval', expect.stringContaining('readConfigFileSnapshot'), '--',
      path.join(runtimeRoot, 'dist', 'plugin-sdk', 'health.js'),
    ]);
    expect(env.OPENCLAW_CONFIG_READONLY).toBe('1');
  });

  it.each([
    { name: 'an environment-dependent URL', server: { url: '${CORP_MCP_URL}' }, issue: 'mcp.servers.remote.url' },
    {
      name: 'an environment-dependent URL with a fallback',
      server: { url: '${CORP_MCP_URL:-https://fallback.example.invalid}' },
      issue: 'mcp.servers.remote.url',
    },
  ])('does not isolate an MCP definition with $name', async ({ server, issue }) => {
    const text = JSON.stringify({ mcp: { servers: { remote: server } } });
    await writeFile(configPath, text);
    validateByContent(() => [issue]);

    expect(await inspectGatewayConfigRecovery(dataRoot, runtimeRoot)).toEqual({
      finding: RepairFindingCode.ConfigInvalid,
    });
    expect(validation).toHaveBeenCalledTimes(1);
    expect(await readFile(configPath, 'utf8')).toBe(text);
  });

  it.each([
    {
      text: '{"mcp":{"servers":{"broken":{"transport":false}}}}',
      issues: ['mcp.servers.broken.transport', 'models.providers.demo'],
    },
    {
      text: '{"mcp":{"servers":{"broken":{"transport":false},"broken.transport":{}}}}',
      issues: ['mcp.servers.broken.transport'],
    },
    {
      text: '{"mcp":{"servers":{"broken":{"command":"node"},"broken":{"transport":false}}}}',
      issues: ['mcp.servers.broken.transport'],
    },
  ])('preserves definitions when native errors cannot be isolated to one source key', async ({ text, issues }) => {
    await writeFile(configPath, text);
    validateByContent(() => issues);

    expect(await inspectGatewayConfigRecovery(dataRoot, runtimeRoot)).toEqual({
      finding: RepairFindingCode.ConfigInvalid,
    });
    expect(await readFile(configPath, 'utf8')).toBe(text);
    expect(validation).toHaveBeenCalledTimes(1);
  });

  it('discards isolation when the entire replacement still fails native validation', async () => {
    const text = '{"mcp":{"servers":{"broken":{"transport":false}}}}';
    await writeFile(configPath, text);
    validateByContent(candidate => candidate === text ? ['mcp.servers.broken.transport'] : ['gateway']);

    expect(await inspectGatewayConfigRecovery(dataRoot, runtimeRoot)).toEqual({
      finding: RepairFindingCode.ConfigInvalid,
    });
    expect(validation).toHaveBeenCalledTimes(2);
  });

  it('uses the native backup after validating it when the source cannot be parsed', async () => {
    await writeFile(configPath, '{"broken":');
    const backup = `${configPath}.last-good`;
    const text = '{ "gateway": { "bind": "loopback" } }';
    await writeFile(backup, text);
    const result = await inspectGatewayConfigRecovery(dataRoot, runtimeRoot);
    const isolationOnly = await inspectGatewayConfigRecovery(dataRoot, runtimeRoot, { isolateOnly: true });

    expect(result.finding).toBe(RepairFindingCode.ConfigRestoreBackup);
    expect(result.candidate?.replacement.toString('utf8')).toBe(text);
    expect(result.backupAt).toEqual(expect.any(Number));
    expect(isolationOnly).toEqual({ finding: RepairFindingCode.ConfigInvalid });
    expect(await readFile(configPath, 'utf8')).toBe('{"broken":');
    expect(validation).toHaveBeenCalledTimes(1);
  });

  it('validates an explicit replacement and reproduces its authorized backup handoff fingerprint', async () => {
    await writeFile(configPath, '{broken');
    const replacementFile = `${configPath}.last-good`;
    await writeFile(replacementFile, '{ "gateway": { "bind": "loopback" } }');
    const result = await inspectGatewayConfigRecovery(dataRoot, runtimeRoot, { replacementFile });
    const handoff = await inspectGatewayConfigRecovery(dataRoot, runtimeRoot, {
      replacementFile,
      replacementCode: RepairFindingCode.ConfigRestoreBackup,
    });
    const verified = await inspectGatewayConfigRecovery(dataRoot, runtimeRoot);

    expect(result.finding).toBe(RepairFindingCode.ConfigReplaceFromFile);
    expect(handoff.candidate?.fingerprint).toBe(verified.candidate?.fingerprint);
    expect(handoff.candidate?.fingerprint).not.toBe(result.candidate?.fingerprint);
  });

  it.each([
    '{ "$include": "other.json" }',
    '{ "mcp": { "servers": { "remote": { "headers": { "Authorization": "Bearer __OPENCLAW_REDACTED__" } } } } }',
  ])('rejects an external replacement with include references or redacted placeholders', async text => {
    await writeFile(configPath, '{broken');
    const replacementFile = path.join(fixtureRoot, 'replacement.json');
    await writeFile(replacementFile, text);

    expect(await inspectGatewayConfigRecovery(dataRoot, runtimeRoot, { replacementFile })).toEqual({
      finding: RepairFindingCode.ConfigCandidateInvalid,
    });
    expect(validation).not.toHaveBeenCalled();
  });
});
