import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ version: '0.2.3-alpha.3', calls: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: Object.assign(() => {}, {
    [Symbol.for('nodejs.util.promisify.custom')]: async (...args: unknown[]) => {
      native.calls(...args);
      const nodeVersion = Array.isArray(args[1]) && args[1].length === 1;
      return { stdout: nodeVersion ? 'v24.22.3\n' : `${native.version}\n`, stderr: '' };
    },
  }),
}));

import { prepareDeepSeekHarnessLaunch } from './deepseek-launch.js';

it('prepares a private exact model and rejects an ambient Cordis overlay on resume', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'deepseek-acp-')));
  try {
    const packageRoot = path.join(root, '@deepseek-ai', 'dsh');
    const entry = path.join(packageRoot, 'lib', 'bin.js');
    const node = path.join(root, process.platform === 'win32' ? 'node.exe' : 'node');
    const home = path.join(root, 'home');
    const cwd = path.join(root, 'workspace');
    await Promise.all([fs.mkdir(path.dirname(entry), { recursive: true }), fs.mkdir(home), fs.mkdir(cwd)]);
    await Promise.all([
      fs.writeFile(entry, '', { mode: 0o700 }),
      fs.writeFile(node, '', { mode: 0o700 }),
      fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({
        name: '@deepseek-ai/dsh', version: native.version, bin: { dsh: 'lib/bin.js' },
      })),
    ]);
    const input = {
      command: [entry, '--profile', 'acp'], home, cwd, catalogOnly: false, pluginRoot: root,
      env: { PATH: root, DEEPSEEK_BASE_URL: 'http://127.0.0.1:12345', DEEPSEEK_API_KEY: 'synthetic-only',
        DSH_HOME: path.join(root, 'user-home'), NODE_OPTIONS: '--untrusted-setting' },
    };
    const prepared = await prepareDeepSeekHarnessLaunch(input);
    expect(prepared.command).toEqual([node, entry, '--profile', 'gateway-member']);
    expect(prepared.modelId).toBe('["deepseek-official","deepseek-flash"]');
    expect(prepared.env).toEqual({ DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'synthetic-only' });
    for (const [, , options] of native.calls.mock.calls) {
      expect(options.env.DEEPSEEK_API_KEY).toBeUndefined();
      expect(options.env.NODE_OPTIONS).toBeUndefined();
    }
    const profile = path.join(home, 'profiles', 'gateway-member');
    const manifest = JSON.parse(await fs.readFile(path.join(profile, 'package.json'), 'utf8'));
    expect(manifest.dsh.profile.bundles).toEqual([]);
    const policy = await fs.readFile(path.join(profile, 'cordis.patch.yml'), 'utf8');
    expect(policy).toContain('http://127.0.0.1:12345/');
    expect(policy).not.toContain('synthetic-only');
    expect(policy).not.toMatch(/dsh-(?:mcp-resources|agent-instructions|tool-(?:fs|pwsh|bash|skill))"/u);

    const userHome = input.env.DSH_HOME;
    const userEnv = path.join(userHome, '.env');
    await fs.mkdir(userHome);
    await fs.writeFile(userEnv, 'DEEPSEEK_BASE_URL=http://127.0.0.1:23456\nDEEPSEEK_API_KEY=native-fixture\nNODE_OPTIONS=ignored\n');
    const nativeSource = { ...input, env: { PATH: root, DSH_HOME: userHome } };
    await expect(prepareDeepSeekHarnessLaunch({ ...nativeSource, env: {
      ...nativeSource.env, DEEPSEEK_BASE_URL: input.env.DEEPSEEK_BASE_URL,
    } })).rejects.toThrow('in the same source');
    const fromNative = await prepareDeepSeekHarnessLaunch(nativeSource);
    expect(fromNative.env).toEqual({ DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'native-fixture' });
    expect(await fs.readFile(path.join(profile, 'cordis.patch.yml'), 'utf8')).toContain('http://127.0.0.1:23456/');

    await fs.writeFile(path.join(home, 'cordis.patch.yml'), '[]');
    await expect(prepareDeepSeekHarnessLaunch({ ...input, modelId: prepared.modelId }))
      .rejects.toThrow('Unexpected settings or packages');
    expect(await fs.readFile(path.join(home, 'cordis.patch.yml'), 'utf8')).toBe('[]');
  } finally {
    await fs.rm(root, { force: true, recursive: true });
  }
});
