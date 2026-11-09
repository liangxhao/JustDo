import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { afterEach, expect, test } from 'vitest';

const patch = require('../../../../scripts/patches/v2026.10.7/050-harness-workspace-file-access.cjs');
const gate = 'dist/execution-environment-vhGltHa_.mjs';
const sdk = 'dist/config-contracts-Db6WHFol.d.ts';
const declaration = `type AgentHarnessContract = {
  executionEnvironment?: "host-only";
  conversationToolPolicySupport?: "exact";
};\n`;
const selector = `function resolveAgentHarnessExecutionRestriction(harness, facts) {
  if (harness.executionEnvironment !== "host-only") return;
  const label = harness.label;
  const consented = facts.nativeRuntimeConsent === harness.id;
  const restriction = [
    [facts.sandboxRequired, "sandbox-required", " requires a sandbox."],
    [facts.remoteExecution, "remote-execution", " requires remote execution."],
    [facts.workspaceRequired, "workspace-only", " cannot enforce this run's required workspace boundary. Choose another runtime."],
    [
      !consented && facts.workspaceOnly,
      "workspace-only",
      " cannot enforce this chat's workspace-only file access. Choose another runtime or ask an administrator to review the file-access policy."
    ],
    [!consented && facts.sandboxed, "sandbox", " runs outside the sandbox."],
    [!consented && Boolean(facts.permissionMode && facts.permissionMode !== "full"), "permission-mode", " requires full permissions."],
    [!consented && facts.toolPolicyRestricted, "tool-policy", " cannot enforce the tool policy."]
  ].find(([applies]) => applies);
  return restriction ? { reason: restriction[1], message: label + restriction[2] } : void 0;
}\n`;

const fixtures: string[] = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function makeRuntime() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-file-access-'));
  fixtures.push(root);
  fs.mkdirSync(path.join(root, 'dist'));
  const write = (file: string, source: string) => fs.writeFileSync(path.join(root, file), source);
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  write(gate, selector);
  write(sdk, declaration);
  return { root, read, write };
}

const managedHarness = {
  id: 'managed-runtime', label: 'Managed runtime', executionEnvironment: 'host-only',
  conversationToolPolicySupport: 'exact', workspaceOnlyFileAccessSupport: 'exact',
};
const fullWorkspace = { workspaceOnly: true, permissionMode: 'full' };
const evaluate = (body: string) =>
  vm.runInNewContext(body + '\nresolveAgentHarnessExecutionRestriction');

test('admits configured workspace file access only with both exact capabilities', () => {
  const runtime = makeRuntime();
  expect(evaluate(runtime.read(gate))(managedHarness, fullWorkspace)).toMatchObject({
    reason: 'workspace-only', message: expect.stringContaining("this chat's workspace-only file access"),
  });
  expect(() => patch.verifyPatch(runtime.root)).toThrow('missing');

  expect(patch.applyPatch(runtime.root)).toEqual([gate, sdk]);
  const decide = evaluate(runtime.read(gate));
  expect(decide(managedHarness, fullWorkspace)).toBeUndefined();
  expect(decide({ ...managedHarness, workspaceOnlyFileAccessSupport: true }, fullWorkspace))
    .toMatchObject({ reason: 'workspace-only' });
  expect(decide({ ...managedHarness, conversationToolPolicySupport: undefined }, fullWorkspace))
    .toMatchObject({ reason: 'workspace-only' });
  expect(decide({ ...managedHarness, workspaceOnlyFileAccessSupport: undefined }, fullWorkspace))
    .toMatchObject({ reason: 'workspace-only' });
  expect(runtime.read(sdk)).toContain('workspaceOnlyFileAccessSupport?: "exact";');
  expect(patch.applyPatch(runtime.root)).toEqual([]);
  expect(patch.verifyPatch(runtime.root)).toEqual([]);
});

test('keeps native workspace, sandbox, remote, permission and tool restrictions', () => {
  const runtime = makeRuntime();
  patch.applyPatch(runtime.root);
  const decide = evaluate(runtime.read(gate));

  for (const [facts, reason] of [
    [{ workspaceRequired: true, nativeRuntimeConsent: managedHarness.id }, 'workspace-only'],
    [{ sandboxRequired: true }, 'sandbox-required'],
    [{ sandboxed: true }, 'sandbox'],
    [{ remoteExecution: true }, 'remote-execution'],
    [{ permissionMode: 'guarded' }, 'permission-mode'],
    [{ permissionMode: 'workspace' }, 'permission-mode'],
    [{ toolPolicyRestricted: true }, 'tool-policy'],
  ] as const) {
    expect(decide(managedHarness, { ...fullWorkspace, ...facts })).toMatchObject({ reason });
  }
});

test('rejects partial sources and stale frozen bundles before writing', () => {
  const runtime = makeRuntime();
  const bundle = 'gateway-bundle.mjs';
  runtime.write(bundle, selector);
  expect(() => patch.applyPatch(runtime.root)).toThrow('rebuild the pristine runtime');
  expect(runtime.read(gate)).toBe(selector);
  expect(runtime.read(sdk)).toBe(declaration);

  fs.unlinkSync(path.join(runtime.root, bundle));
  patch.applyPatch(runtime.root);
  const patched = runtime.read(gate);
  runtime.write(bundle, patched.replace('const label =', 'const label3 =')
    .replace('message: label +', 'message: label3 +'));
  expect(patch.verifyPatch(runtime.root)).toEqual([]);

  runtime.write(bundle, selector);
  expect(() => patch.applyPatch(runtime.root)).toThrow('Gateway bundle');
  expect(runtime.read(bundle)).toBe(selector);
  runtime.write(sdk, declaration);
  expect(() => patch.applyPatch(runtime.root)).toThrow('Partial workspace file access patch');
  expect(runtime.read(gate)).toBe(patched);
  expect(runtime.read(sdk)).toBe(declaration);
});
