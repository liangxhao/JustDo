import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test } from 'vitest';

const { readOpenClawSourceLock, verifyOpenClawPatchManifest } =
  require('../../../scripts/openclaw/verify-openclaw-runtime-patches.cjs');
const { verifyBundledDependencies } = require('../../../scripts/openclaw/openclaw-bundled-dependencies.cjs');
const root = path.resolve(__dirname, '../../..');
const runtime = process.env.OPENCLAW_TEST_NATIVE_RUNTIME_DIR;
if (process.env.OPENCLAW_REQUIRE_BUNDLED_DEPENDENCIES === '1' && !runtime)
  throw new Error('The bundled dependency contract requires the explicit frozen runtime.');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).openclaw.version;
const sourceLock = readOpenClawSourceLock(root, version);
const hash = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// These come from the exact target upstream's package-bundled-mcp contract,
// independently of the artifact under test and its generated proof.
const patchedChromeFiles: Record<string, string> = {
  'build/src/TextSnapshot.js': '21be06826da0dafaadf712b1dc689f6f07c63042a0b6ee30c4afca9a0d616963',
  'build/src/McpPage.js': '313ce4bfaaea85ab3c57a0bb8f4ad23c093ad33f25407170b2bef6f1654b30b8',
  'build/src/OPENCLAW_PATCH_NOTICE.md': 'c490fb032360cf26141c4a8d72c6ab4587613051619aa88c346662eaaa6daee5',
  LICENSE: '58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd',
  'build/src/third_party/THIRD_PARTY_NOTICES': '79e0eeaebdc9a605a3a2a51ecfe8da1e0f68df37416e405ba96dd4376a488e64',
};
const chromeName = 'chrome-devtools-mcp';
const chromeVersion = '1.12.0';

test.skipIf(!runtime)('the frozen native Browser resolves the complete patched bundled Chrome CLI', () => {
  const selected = fs.realpathSync(runtime!);
  const manifest = verifyOpenClawPatchManifest(selected, { repoRoot: root });
  const proof = verifyBundledDependencies(selected, { sourceLock });
  expect(proof.dependencies.map((dependency: { name: string }) => dependency.name)).toEqual([
    '@homebridge/ciao', 'acorn', chromeName, 'playwright-core',
  ]);
  const dependency = proof.dependencies.find((item: { name: string }) => item.name === chromeName);
  expect(dependency.version).toBe(chromeVersion);
  expect(dependency.path).toBe('node_modules/chrome-devtools-mcp');
  expect(dependency.files).toHaveLength(379);
  expect(dependency.baseOrigin.inBundle).toBe(true);
  for (const [relative, expected] of Object.entries(patchedChromeFiles)) {
    expect(hash(path.join(selected, dependency.path, relative)), relative).toBe(expected);
    expect(dependency.files.find((file: { path: string }) => file.path === relative)?.sha256).toBe(expected);
  }

  const dist = path.join(selected, 'dist');
  const candidates = fs.readdirSync(dist).filter(file => /^chrome-mcp-options-.+\.mjs$/u.test(file) &&
    fs.readFileSync(path.join(dist, file), 'utf8').includes('function normalizeChromeMcpOptions('));
  expect(candidates).toHaveLength(1);
  const optionsFile = path.join(dist, candidates[0]);
  const alias = fs.readFileSync(optionsFile, 'utf8').match(/\bnormalizeChromeMcpOptions as ([\w$]+)\b/u)?.[1];
  expect(alias).toBeTruthy();
  const executable = path.join(selected, 'node-runtime', process.platform === 'win32' ? 'node.exe' : 'bin/node');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bundled-browser-contract-'));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !/^OPENCLAW_/iu.test(name) && !/^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)$/iu.test(name)));
    const appData = path.join(profile, 'app-data'), localAppData = path.join(profile, 'local-app-data');
    fs.mkdirSync(appData); fs.mkdirSync(localAppData);
    const scoped = { ...env, HOME: profile, USERPROFILE: profile, APPDATA: appData, LOCALAPPDATA: localAppData, OPENCLAW_HOME: profile,
      OPENCLAW_STATE_DIR: profile, OPENCLAW_CONFIG_PATH: path.join(profile, 'openclaw.json'),
      CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1', CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1' };
    const script = `
      import assert from 'node:assert/strict';
      import { ${alias} as normalize } from ${JSON.stringify(pathToFileURL(optionsFile).href)};
      const actual = normalize();
      assert.equal(actual.command, process.execPath);
      assert.equal(actual.env.CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS, '1');
      console.log(JSON.stringify({ command: actual.command, cli: actual.args[0] }));`;
    const resolved = JSON.parse(execFileSync(executable, ['--input-type=module', '-e', script], {
      cwd: selected, env: scoped, encoding: 'utf8', windowsHide: true, timeout: 15_000,
    }));
    const expectedCli = path.join(selected, dependency.path, 'build/src/bin/chrome-devtools-mcp.js');
    expect(fs.realpathSync(resolved.cli)).toBe(fs.realpathSync(expectedCli));
    expect(execFileSync(executable, [resolved.cli, '--version'], {
      cwd: selected, env: scoped, encoding: 'utf8', windowsHide: true, timeout: 15_000,
    }).trim()).toBe(chromeVersion);
    expect(verifyOpenClawPatchManifest(selected, { repoRoot: root })).toEqual(manifest);
    expect(verifyBundledDependencies(selected, { sourceLock })).toEqual(proof);
  } finally {
    expect(path.dirname(profile)).toBe(os.tmpdir());
    expect(path.basename(profile)).toMatch(/^bundled-browser-contract-/u);
    fs.rmSync(profile, { recursive: true, force: true });
  }
}, 120_000);

test.skipIf(!runtime)('the real bundled proof rejects stock Chrome bytes without touching the frozen runtime', () => {
  const selected = fs.realpathSync(runtime!);
  const proof = verifyBundledDependencies(selected, { sourceLock });
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bundled-chrome-tamper-'));
  try {
    for (const relative of ['package.json', 'npm-shrinkwrap.json', 'runtime-bundled-dependencies.json'])
      fs.copyFileSync(path.join(selected, relative), path.join(fixture, relative));
    for (const { path: relative } of proof.dependencies) {
      fs.cpSync(path.join(selected, relative), path.join(fixture, relative), { recursive: true });
    }
    expect(() => verifyBundledDependencies(fixture, { sourceLock })).not.toThrow();
    // Remove the frame-qualified caller exactly as in the stock registry build;
    // retain the independently recorded whole-tree proof so this cannot re-sign.
    const chrome = proof.dependencies.find((item: { name: string }) => item.name === chromeName);
    const page = path.join(fixture, chrome.path, 'build/src/McpPage.js');
    const original = fs.readFileSync(page, 'utf8');
    const call = 'resolveCdpElementId(backendNodeId, elementHandle.frame)';
    expect(original.split(call)).toHaveLength(2);
    fs.writeFileSync(page, original.replace(call, 'resolveCdpElementId(backendNodeId)'));
    expect(() => verifyBundledDependencies(fixture, { sourceLock })).toThrow(/bundled|tree|mismatch|changed/i);
    expect(verifyBundledDependencies(selected, { sourceLock })).toEqual(proof);
  } finally {
    expect(path.dirname(fixture)).toBe(os.tmpdir());
    expect(path.basename(fixture)).toMatch(/^bundled-chrome-tamper-/u);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 120_000);
