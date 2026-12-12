import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { buildSync } from 'esbuild';
import ts from 'typescript';
import { beforeAll, expect, test } from 'vitest';

import { projectDiagnosticEvent } from '../../../src/main/engine/openclaw/runtimeDiagnostics';
import { SkillWorkshopService } from '../../../src/main/plugins/skills/skillWorkshopService';

const target = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')).openclaw.version.replace(/^v/u, '');
const explicitUpstream = process.env.OPENCLAW_TEST_UPSTREAM_ROOT || process.env.OPENCLAW_SOURCE;
const candidates = explicitUpstream ? [explicitUpstream] : ['../openclaw', '../../../openclaw'];
const upstream = candidates.map(root => path.resolve(root)).find(root => {
  const metadataPath = path.join(root, 'package.json');
  return fs.existsSync(path.join(root, 'packages/gateway-protocol/src/schema/agents-models-skills.ts')) &&
    fs.existsSync(metadataPath) &&
    JSON.parse(fs.readFileSync(metadataPath, 'utf8')).version === target;
});
const required = process.env.OPENCLAW_REQUIRE_MANAGEMENT_CONTRACTS === '1';
if ((explicitUpstream || required) && !upstream)
  throw new Error(`OpenClaw ${target} management contract source is unavailable${explicitUpstream ? ` at ${explicitUpstream}` : ''}.`);
type Native = { check: (schema: string, value: unknown) => boolean;
  retired: Record<string, (invocation: unknown) => unknown>; specs: unknown[][];
  resolveAgentRunLifecycleTerminalFacts: (input: unknown) => Record<string, unknown> };
let native: Native;
beforeAll(() => {
  if (!upstream) return;
  const source = (relative: string) => JSON.stringify(path.join(upstream, relative).replaceAll('\\', '/'));
  const code = [
    'import { Compile } from "typebox/schema";',
    'import * as skills from ' + source('packages/gateway-protocol/src/schema/agents-models-skills.ts') + ';',
    'import * as cron from ' + source('packages/gateway-protocol/src/schema/cron.ts') + ';',
    'import * as config from ' + source('packages/gateway-protocol/src/schema/config.ts') + ';',
    'import * as plugins from ' + source('packages/gateway-protocol/src/schema/plugins.ts') + ';',
    'import * as hooks from ' + source('packages/gateway-protocol/src/schema/hooks.ts') + ';',
    'import * as worker from ' + source('packages/gateway-protocol/src/schema/worker-admission.ts') + ';',
    'export { resolveAgentRunLifecycleTerminalFacts } from ' + source('packages/normalization-core/src/agent-run-terminal-outcome.ts') + ';',
    'export { CORE_GATEWAY_METHOD_SPECS as specs } from ' + source('src/gateway/methods/core-descriptors.ts') + ';',
    'export { skillsRetiredHandlers as retired } from ' + source('src/gateway/server-methods/skills-retired.ts') + ';',
    'const schemas = {...skills,...cron,...config,...plugins,...hooks,...worker};',
    'export const check=(name,value)=>{if(!schemas[name])throw Error("Missing upstream schema: "+name);return Compile(schemas[name]).Check(value)};',
  ].join('\n');
  const directory = path.resolve('build/upgrade-audit/module-contract-audit');
  fs.mkdirSync(directory, { recursive: true });
  const output = path.join(directory, 'native-management-contracts.cjs');
  buildSync({ stdin: { contents: code, resolveDir: upstream, loader: 'ts' }, outfile: output,
    bundle: true, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'silent' });
  native = createRequire(import.meta.url)(output);
}, 30_000);
const nativeTest = test.skipIf(!upstream);
const inventory = { agentId: 'main', mode: 'off', root: '/native/skills',
  skills: [{ name: 'release', description: 'Release', updatedAtMs: 10, sizeBytes: 5, files: ['SKILL.md'] }],
  archived: [{ name: 'release', live: true, versions: [{ id: 'saved', action: 'patch', createdAtMs: 9 }] }] };
const change = { id: 'c1', agentId: 'main', skillName: 'release', action: 'restore',
  actor: 'user', summary: 'Restored', versionId: 'backup-current', createdAtMs: 11 };
const draft = { id: 'release-draft', skillName: 'release', summary: 'Stage the release', createdAtMs: 12 };
const rejectedDraft = { id: 'release-second', skillName: 'release', summary: 'Add notes', createdAtMs: 13 };

function getWorkshopScopes() {
  const file = path.join(upstream!, 'extensions/skill-workshop/src/gateway-methods.ts');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const registration = [
    ...source.statements.filter(ts.isVariableStatement).filter(node =>
      node.declarationList.declarations.some(declaration => ['READ', 'ADMIN'].includes(declaration.name.getText(source)))),
    ...source.statements.filter(ts.isFunctionDeclaration).filter(node =>
      ['defineWorkshopMethod', 'registerSkillWorkshopGatewayMethods'].includes(node.name?.text ?? '')),
  ];
  expect(registration).toHaveLength(4);
  const code = ts.transpileModule(
    registration.map(node => node.getText(source).replace(/^export\s+/, '')).join('\n'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const validatorNames = ['List', 'Changes', 'Read', 'Archive', 'Restore', 'Undo']
    .map(name => `validateSkillsWorkshop${name}Params`);
  const register = new Function(...validatorNames, `${code}\nreturn registerSkillWorkshopGatewayMethods;`)();
  const scopes = new Map<string, string>();
  register({ registerGatewayMethod(method: string, _handler: unknown, { scope }: { scope: string }) {
    scopes.set(method, scope);
  } });
  return scopes;
}

nativeTest('the locked target closed Workshop validators accept product RPCs and reject old proposal fields', async () => {
  const values: Record<string, unknown> = {
    List: { agentId: 'main' }, Changes: { agentId: 'main', limit: 200, beforeMs: 10 },
    Read: { agentId: 'main', name: 'release', filePath: 'SKILL.md', versionId: 'saved' },
    Archive: { agentId: 'main', name: 'release', reason: 'Obsolete' },
    Restore: { agentId: 'main', name: 'release', versionId: 'saved' },
  };
  for (const [name, params] of Object.entries(values)) {
    expect(native.check('SkillsWorkshop' + name + 'ParamsSchema', params), name).toBe(true);
    expect(native.check('SkillsWorkshop' + name + 'ParamsSchema', { ...params as object, expectedRevisionHash: 'a'.repeat(64) }), name + ' rejects old CAS').toBe(false);
    expect(native.check('SkillsWorkshop' + name + 'ParamsSchema', { ...params as object, correlationId: 'old-client' }), name + ' rejects old receipt').toBe(false);
  }
  expect(native.check('SkillsWorkshopListResultSchema', inventory)).toBe(true);
  expect(native.check('SkillsWorkshopListResultSchema', { ...inventory, mode: 'propose', drafts: [draft] })).toBe(true);
  expect(native.check('SkillsWorkshopReadParamsSchema', {
    agentId: 'main', name: draft.skillName, draftId: draft.id,
  })).toBe(true);
  expect(native.check('SkillsWorkshopListResultSchema', { proposals: [] })).toBe(false);
  expect(native.check('SkillsWorkshopChangeResultSchema', { change })).toBe(true);
  expect(native.check('SkillsWorkshopChangesResultSchema', { changes: [change] })).toBe(true);
  expect(native.check('SkillsWorkshopReadResultSchema', { name: 'release', filePath: 'SKILL.md', files: ['SKILL.md'], content: '' })).toBe(true);
  expect(native.check('SkillsWorkshopChangesParamsSchema', { limit: 501 })).toBe(false);
  expect(native.check('SkillsWorkshopArchiveParamsSchema', { name: 'release', reason: '' })).toBe(false);
});

nativeTest('the native tool execution timeout passes its real schema and retains its phase through the app projection', () => {
  const payload = { phase: 'error', endedAt: 100, error: 'Tool execution timed out',
    timeoutPhase: 'tool_execution', stopReason: 'timeout', aborted: true };
  expect(native.check('WorkerLiveEventSchema', { kind: 'lifecycle', payload })).toBe(true);
  expect(native.check('WorkerLiveEventSchema', { kind: 'lifecycle', payload: {
    ...payload, timeoutPhase: 'unknown_tool_phase',
  } })).toBe(false);
  const facts = native.resolveAgentRunLifecycleTerminalFacts({ phase: 'error', data: payload });
  expect(facts).toMatchObject({ reason: 'hard_timeout', status: 'timeout', timeoutPhase: 'tool_execution' });
  const project = (data: Record<string, unknown>) => projectDiagnosticEvent({ event: 'agent', payload: {
    runId: 'native-run', sessionKey: 'native-session', stream: 'lifecycle', data,
  } }, 'connection-epoch');
  expect(project({ ...payload, ...facts, executionSettled: true })?.event).toMatchObject({
    phase: 'error', timeoutPhase: 'tool_execution', stopReason: 'timeout', executionSettled: true,
  });
  expect(project({ ...payload, timeoutPhase: 'unknown_tool_phase' })?.event.timeoutPhase).toBeUndefined();
  expect(project(payload)?.event.executionSettled).toBeUndefined();
});

nativeTest('service outgoing requests and parsed receipts pass the actual target schemas, including the restore backup distinction', async () => {
  const requests: string[] = [];
  let drafts = [draft, rejectedDraft];
  const service = new SkillWorkshopService(async (method, params) => {
    const target = params as { draftId?: string; filePath?: string };
    const results = {
      list: { ...inventory, drafts },
      read: {
        name: 'release', filePath: target.filePath,
        files: target.draftId ? ['SKILL.md', 'references/check.md'] : ['SKILL.md'],
        content: target.draftId ? 'Proposed' : 'Complete',
      },
      changes: { changes: [change] },
      applyDraft: { changes: [{ ...change, action: 'write_file' }] },
      discardDraft: { changes: [] },
      archive: { change: { ...change, action: 'archive' } },
      restore: { change },
    };
    const operation = method.split('.').at(-1)! as keyof typeof results;
    const stem = operation[0].toUpperCase() + operation.slice(1);
    const decision = operation === 'applyDraft' || operation === 'discardDraft';
    expect(native.check('SkillsWorkshop' + (decision ? 'Read' : stem) + 'ParamsSchema', params)).toBe(true);
    requests.push(method);
    if (decision) drafts = drafts.filter(item => item.id !== target.draftId);
    const result = results[operation];
    const resultStem = decision ? 'Changes' : operation === 'archive' || operation === 'restore' ? 'Change' : stem;
    expect(native.check('SkillsWorkshop' + resultStem + 'ResultSchema', result)).toBe(true);
    return result as never;
  });
  await service.list('main'); await service.changes({ agentId: 'main' });
  await service.read({ agentId: 'main', name: 'release', versionId: 'saved' });
  await service.archive({ agentId: 'main', name: 'release' });
  expect((await service.restore({ agentId: 'main', name: 'release', versionId: 'saved' })).versionId).toBe('backup-current');
  expect(requests).toEqual(['skills.workshop.list', 'skills.workshop.changes', 'skills.workshop.read', 'skills.workshop.archive', 'skills.workshop.restore']);
  const selection = { agentId: 'main', name: draft.skillName, draftId: draft.id };
  const preview = await service.previewDraft(selection);
  expect(preview).toMatchObject({
    filePath: 'SKILL.md', context: { files: ['SKILL.md', 'references/check.md'] }, content: 'Proposed', before: 'Complete',
  });
  const support = await service.previewDraft({ ...selection, filePath: 'references/check.md', context: preview.context });
  expect(support).toMatchObject({ filePath: 'references/check.md', content: 'Proposed', before: null });
  await expect(service.applyDraft({
    ...selection,
    files: [preview, support].map(({ filePath, fingerprint }) => ({ filePath, fingerprint })),
  })).resolves.toMatchObject([
    { action: 'write_file', versionId: 'backup-current' },
  ]);
  await expect(service.discardDraft({ ...selection, draftId: rejectedDraft.id })).resolves.toEqual([]);
  expect(requests.filter(method => method.endsWith('Draft'))).toEqual([
    'skills.workshop.applyDraft', 'skills.workshop.discardDraft',
  ]);
});

nativeTest('retired RPCs still appear in the catalog but the actual native handlers reject them with INVALID_REQUEST', async () => {
  const retired = ['skills.proposals.list', 'skills.proposals.inspect', 'skills.proposals.apply', 'skills.proposals.reject'];
  for (const method of retired) {
    expect(native.specs.some(row => row[0] === method)).toBe(true);
    let response: unknown[] | undefined;
    await native.retired[method]({ params: {}, respond: (...args: unknown[]) => { response = args; } });
    expect(response).toEqual([false, undefined, { code: 'INVALID_REQUEST', message: expect.stringContaining('retired') }]);
  }
});

nativeTest('the native Workshop extension registers reads and writes with their exact operator scopes', () => {
  const scopes = getWorkshopScopes();
  expect(scopes.get('skills.workshop.list')).toBe('operator.read');
  expect(scopes.get('skills.workshop.read')).toBe('operator.read');
  expect(scopes.get('skills.workshop.changes')).toBe('operator.read');
  expect(scopes.get('skills.workshop.archive')).toBe('operator.admin');
  expect(scopes.get('skills.workshop.restore')).toBe('operator.admin');
  expect(scopes.get('skills.workshop.applyDraft')).toBe('operator.admin');
  expect(scopes.get('skills.workshop.discardDraft')).toBe('operator.admin');
});

nativeTest.each([
  ['CronListParamsSchema', { includeDisabled: true, limit: 200, offset: 0, includeDeliveryPreviews: false }],
  ['CronGetParamsSchema', { id: 'job-1' }],
  ['CronRunParamsSchema', { id: 'job-1', mode: 'force' }],
  ['CronRunsParamsSchema', { scope: 'job', id: 'job-1', limit: 20, offset: 0, sortDir: 'desc' }],
  ['CronRemoveParamsSchema', { id: 'job-1' }],
  ['CronUpdateParamsSchema', { id: 'job-1', patch: { enabled: false } }],
  ['ConfigGetParamsSchema', {}],
  ['ConfigPatchParamsSchema', {
    raw: JSON.stringify({ plugins: { entries: { 'skill-workshop': { config: { autonomous: { mode: 'off' } } } } } }),
    baseHash: 'native-current-hash',
  }],
  ['SkillsStatusParamsSchema', { agentId: 'main' }],
  ['HooksStatusParamsSchema', { agentId: 'main' }],
  ['PluginsListParamsSchema', {}],
  ['PluginsRefreshParamsSchema', {}],
  ['PluginsSetEnabledParamsSchema', { pluginId: 'optional-plugin', enabled: false }],
  ['PluginsUninstallParamsSchema', { pluginId: 'optional-plugin', keepFiles: true }],
  ['PluginsReloadParamsSchema', { plugins: [{ pluginId: 'optional-plugin' }], waitForDrain: true }],
])('actual target %s accepts the app request and rejects extra legacy control fields', (schema, params) => {
  expect(native.check(schema, params)).toBe(true);
  expect(native.check(schema, { ...params, migrationMode: 'legacy' })).toBe(false);
});
