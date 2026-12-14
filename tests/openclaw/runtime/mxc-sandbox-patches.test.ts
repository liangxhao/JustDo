import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
const pluginPatch = require('../../../scripts/openclaw/patch-mxc-sandbox-plugin.cjs');
const runtimePatch = require('../../../scripts/patches/v2026.12.10/013-mxc-external-skill-paths.cjs');
const { NATIVE_CONTRACTS, SEAMS } = pluginPatch.__testing;
const nativeContracts = NATIVE_CONTRACTS.join('\n');
const pristine = () => [...SEAMS.map(([original]: [string, string]) => original), nativeContracts].join('\n');

it.each([
  ['x64', true], ['arm64', true], ['x64', false], ['arm64', false],
] as const)('retains selected Windows %s assets using SDK dependency resolution (hoisted=%s)', (arch, hoisted) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-target-'));
  const sdk = path.join(root, 'node_modules/@microsoft/mxc-sdk');
  const pty = path.join(hoisted ? root : sdk, 'node_modules/node-pty');
  try {
    fs.mkdirSync(sdk, { recursive: true });
    fs.mkdirSync(pty, { recursive: true });
    fs.writeFileSync(path.join(sdk, 'package.json'), JSON.stringify({ name: '@microsoft/mxc-sdk', version: '0.9.0' }));
    fs.writeFileSync(path.join(pty, 'package.json'), JSON.stringify({ name: 'node-pty' }));
    for (const name of ['x64', 'arm64']) {
      const bin = path.join(sdk, 'bin', name);
      fs.mkdirSync(bin, { recursive: true });
      for (const file of ['wxc-exec.exe', 'lxc-exec', 'wslcsdk.dll']) fs.writeFileSync(path.join(bin, file), file);
      fs.mkdirSync(path.join(pty, 'prebuilds', 'win32-' + name), { recursive: true });
    }
    pluginPatch.pruneMxcSandboxPluginForTarget(root, 'win-' + arch);
    expect(fs.readdirSync(path.join(sdk, 'bin'))).toEqual([arch]);
    expect(fs.readdirSync(path.join(sdk, 'bin', arch)).sort()).toEqual(['wslcsdk.dll', 'wxc-exec.exe']);
    expect(fs.readdirSync(path.join(pty, 'prebuilds'))).toEqual(['win32-' + arch]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('rejects node-pty resolved outside the packaged plugin before pruning anything', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-dependency-'));
  const plugin = path.join(root, 'plugin');
  const sdk = path.join(plugin, 'node_modules/@microsoft/mxc-sdk');
  const pty = path.join(root, 'node_modules/node-pty');
  try {
    fs.mkdirSync(sdk, { recursive: true });
    fs.mkdirSync(pty, { recursive: true });
    fs.writeFileSync(path.join(sdk, 'package.json'), JSON.stringify({ name: '@microsoft/mxc-sdk', version: '0.9.0' }));
    fs.writeFileSync(path.join(pty, 'package.json'), JSON.stringify({ name: 'node-pty' }));
    for (const arch of ['x64', 'arm64']) fs.mkdirSync(path.join(sdk, 'bin', arch), { recursive: true });
    expect(() => pluginPatch.pruneMxcSandboxPluginForTarget(plugin, 'win-x64')).toThrow(/within its packaged plugin/);
    expect(fs.readdirSync(path.join(sdk, 'bin')).sort()).toEqual(['arm64', 'x64']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it.each(['bin', 'arch'])('rejects an external SDK %s link before deleting assets', link => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-bin-boundary-'));
  const plugin = path.join(root, 'plugin');
  const sdk = path.join(plugin, 'node_modules/@microsoft/mxc-sdk');
  const pty = path.join(plugin, 'node_modules/node-pty');
  const outside = path.join(root, 'outside');
  try {
    fs.mkdirSync(sdk, { recursive: true });
    fs.mkdirSync(path.join(pty, 'prebuilds/win32-x64'), { recursive: true });
    fs.mkdirSync(path.join(outside, 'x64'), { recursive: true });
    fs.writeFileSync(path.join(sdk, 'package.json'), JSON.stringify({ name: '@microsoft/mxc-sdk', version: '0.9.0' }));
    fs.writeFileSync(path.join(pty, 'package.json'), JSON.stringify({ name: 'node-pty' }));
    fs.writeFileSync(path.join(outside, 'x64/wxc-exec.exe'), 'fixture');
    fs.writeFileSync(path.join(outside, 'x64/lxc-exec'), 'must remain');
    if (link === 'bin') fs.symlinkSync(outside, path.join(sdk, 'bin'), 'junction');
    else {
      fs.mkdirSync(path.join(sdk, 'bin/arm64'), { recursive: true });
      fs.symlinkSync(path.join(outside, 'x64'), path.join(sdk, 'bin/x64'), 'junction');
    }
    expect(() => pluginPatch.pruneMxcSandboxPluginForTarget(plugin, 'win-x64')).toThrow(/within its packaged plugin/);
    expect(fs.readFileSync(path.join(outside, 'x64/lxc-exec'), 'utf8')).toBe('must remain');
    if (link === 'arch') expect(fs.existsSync(path.join(sdk, 'bin/arm64'))).toBe(true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
describe('MXC native readiness and retained integration', () => {
  it('keeps native executor probing and policy cleanup while projecting external skills', () => {
    const source = pristine();
    const current = pluginPatch.transformMxcPlugin(source);
    expect(current).toContain(nativeContracts);
    expect(current).toContain('containerPath: hostPath');
    expect(current).toContain('output.includes("S-1-15-3-")');
    expect(current).toContain('resolveMxcMaterializedSkillMounts(context)');
    expect(current).toContain('dedupeAndSortMounts(resolveMxcMaterializedSkillMounts({');
    expect(pluginPatch.transformMxcPlugin(current)).toBe(current);
  });
  it.each([
    (s: string) => s.replace('preservePolicy: false', 'preservePolicy: true'),
    (s: string) => s.replace('destroyOnExit: true', 'destroyOnExit: false'),
    (s: string) => s.replace('prepareMxcHost(mxcBinaryPath);', 'prepareMxcHost();'),
    (s: string) => s.replace('MxcProbeOutputSchema.safeParse(probe)', 'probe'),
    (s: string) => s.replace('readonlyPaths: protectedSkillPolicyPaths', 'readonlyPaths: []'),
    (s: string) => s + '\nclearPolicyOnExit: true',
    (s: string) => s + '\nJUSTDO_MXC_EXECUTOR_HOST_PROBE_V2026_9_8',
    (s: string) => s + '\n/*SANDBOX_EXTERNAL_READONLY_SKILLS_V2026_11_7*/',
  ])('refuses native contract drift or historical build shapes', mutate => {
    expect(() => pluginPatch.transformMxcPlugin(mutate(pristine()))).toThrow();
  });
  it('rejects incomplete and ambiguous retained seams before packaging', () => {
    const source = pristine();
    const current = pluginPatch.transformMxcPlugin(source);
    for (const invalid of [
      current.replace(SEAMS[2][1], SEAMS[2][0]),
      current.replace('containerPath: hostPath', 'containerPath: "other"'),
      source + '\n' + SEAMS[0][0],
    ]) expect(() => pluginPatch.transformMxcPlugin(invalid)).toThrow();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-patch-'));
    try {
      fs.mkdirSync(path.join(directory, 'dist'));
      fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ version: '2026.12.10' }));
      const entry = path.join(directory, 'dist/index.js');
      fs.writeFileSync(entry, current);
      expect(() => pluginPatch.verifyMxcSandboxPlugin(directory)).not.toThrow();
      fs.writeFileSync(entry, source);
      expect(() => pluginPatch.verifyMxcSandboxPlugin(directory)).toThrow(/missing/);
      fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ version: '2026.9.8' }));
      expect(() => pluginPatch.verifyMxcSandboxPlugin(directory)).toThrow(/supports/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

  it('uses the SDK-admitted external skill path for both policy and file access', () => {
    const helper = SEAMS[0][1].split('function resolveMxcProtectedSkillMounts')[0];
    const select = new Function(
      'path',
      'normalizeMxcPathForComparison',
      'resolveReadOnlyWorkspaceSkillMounts',
      `${helper} return resolveMxcMaterializedSkillMounts;`,
    );
    const skills = path.join('external-runtime', 'skills');
    const accepted = [
      { hostPath: path.join('writable-workspace', 'skills'), containerPath: 'workspace/skills' },
      { hostPath: skills, containerPath: 'workspace/projected-skills' },
    ];
    const resolve = select(path, (value: string) => path.resolve(value).toLowerCase(), () => accepted);
    const context = { workspaceAccess: 'rw', skillsWorkspaceDir: 'external-runtime' };

    expect(resolve(context)).toEqual([{ hostPath: skills, containerPath: skills }]);
    expect(resolve({ ...context, workspaceAccess: 'ro' })).toEqual([]);
    expect(resolve({ ...context, skillsWorkspaceDir: 'unadmitted-root' })).toEqual([]);
  });
});

it('projects the external copy only for writable MXC and verifies the exact bundle shape', () => {
  const { CURRENT, MARKER, ORIGINAL, OWNER, SOURCE } = runtimePatch.__testing;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-mxc-path-'));
  try {
    const source = path.join(root, SOURCE);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, `${OWNER.replace(') {', '){')}${ORIGINAL}}`);
    expect(() => runtimePatch.verifyPatch(root)).toThrow(/missing/);

    expect(runtimePatch.applyPatch(root)).toHaveLength(1);
    const resolve = new Function(
      'e',
      't',
      'containerJoin',
      'MATERIALIZED_SANDBOX_SKILLS_WORKSPACE_PARTS',
      `${CURRENT} return n;`,
    ) as (...args: unknown[]) => string;
    const sandbox = {
      backendId: 'mxc',
      workspaceAccess: 'rw',
      containerWorkdir: '/workspace',
      skillsWorkspaceDir: 'C:\\External\\skills-runtime',
    };
    expect(resolve({ sandbox }, '', () => '/projected', [])).toBe('C:/External/skills-runtime');
    expect(resolve({ sandbox: { ...sandbox, backendId: 'docker' } }, '', () => '/projected', [])).toBe('/projected');
    expect(resolve({ sandbox: { ...sandbox, workspaceAccess: 'ro' } }, '', () => '/projected', [])).toBe('/workspace');

    const bundle = path.join(root, 'gateway-bundle.mjs');
    const { transformSync } = require('esbuild');
    const emitted = transformSync(fs.readFileSync(source, 'utf8').replace(` /*${MARKER}*/`, ''), {
      format: 'esm',
      target: 'node24',
    }).code.replace('containerJoin(', 'containerJoin2(');
    fs.writeFileSync(bundle, emitted);
    runtimePatch.verifyPatch(root);
    expect(runtimePatch.applyPatch(root)).toEqual([]);
    expect(fs.readFileSync(bundle, 'utf8')).toBe(emitted);
    fs.writeFileSync(bundle, emitted.replace('backendId === "mxc"', 'backendId === "docker"'));
    expect(() => runtimePatch.verifyPatch(root)).toThrow();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
