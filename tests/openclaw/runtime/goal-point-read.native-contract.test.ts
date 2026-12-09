import fs from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { expect, test } from 'vitest';

const sourceRoot = process.env.OPENCLAW_TEST_UPSTREAM_ROOT ?? process.env.OPENCLAW_SOURCE;
const targetVersion = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')).openclaw.version.replace(/^v/u, '');
const required = process.env.OPENCLAW_REQUIRE_MANAGEMENT_CONTRACTS === '1';
if ((required || sourceRoot) && (!sourceRoot || !fs.existsSync(path.join(sourceRoot, 'src/gateway/server-methods/session-active-runs.ts'))))
  throw new Error('Exact target native active-run source is required.');

function source(relative: string) {
  return ts.createSourceFile(relative, fs.readFileSync(path.join(sourceRoot!, relative), 'utf8'), ts.ScriptTarget.Latest, true);
}

function nativeFunction(tree: ts.SourceFile, name: string, ports: Record<string, unknown>) {
  const declarations = tree.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  expect(declarations, `one actual native ${name}`).toHaveLength(1);
  const code = ts.transpileModule(declarations[0].getText(tree).replace(/^export\s+/, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function(...Object.keys(ports), `${code}\nreturn ${name};`)(...Object.values(ports));
}

// Actual full target function bodies with controlled registry ports, not a Gateway/SQLite test.
test.skipIf(!sourceRoot)('native exact activity exposes complete chat identities and preserves projected-owner uncertainty', () => {
  expect(JSON.parse(fs.readFileSync(path.join(sourceRoot!, 'package.json'), 'utf8')).version).toBe(targetVersion);
  const tree = source('src/gateway/server-methods/session-active-runs.ts');
  const key = 'agent:main:synthetic';
  const owner = { target: { agentId: 'main' } };
  const foreignOwner = { target: { agentId: 'other' } };
  let projected: string | undefined;
  const read = nativeFunction(tree, 'resolveVisibleActiveSessionRunState', {
    parseAgentSessionKey: () => ({ agentId: 'main' }),
    findChatOwners: ({ agentId, canonicalKey }: { agentId: string; canonicalKey: string }) =>
      agentId === 'main' && canonicalKey === key ? [owner] : [],
    getLatestLiveSubagentRunByChildSessionKey: () => null,
    isAgentRunWaitingForCapacity: () => false,
    resolveProjectedAgentRunProgressState: (selection: unknown) => {
      expect(selection).toMatchObject({ sessionKeys: [key, key], sessionId: 'native-1' });
      return projected;
    },
  });
  const params = { requestedKey: key, canonicalKey: key, agentId: 'main', sessionId: 'native-1',
    trackedActiveRuns: [{ runId: 'exact-run', owner, progress: 'running' },
      { runId: 'unrelated-run', owner: foreignOwner, progress: 'running' }] };
  const observe = (selection: typeof params) => read(selection, () => true);
  expect(observe(params)).toEqual({ active: true, runIds: ['exact-run'] });
  expect(observe({ ...params, trackedActiveRuns: [] })).toEqual({ active: false, runIds: [] });
  expect(observe({ ...params, agentId: 'other' })).toEqual({ active: false, runIds: [] });
  expect(read({ ...params, trackedActiveRuns: [{ runId: 'settling-run', owner, terminalPersistence: true }] }, () => true))
    .toEqual({ active: true });
  for (const state of ['running', 'queued']) {
    projected = state;
    const row = observe({ ...params, trackedActiveRuns: [] });
    expect(row.active).toBe(true);
    expect(row).not.toHaveProperty('runIds');
    if (state === 'queued') expect(row.status).toBe('queued');
  }
});

test.skipIf(!sourceRoot)('native describe wires the same active-owner projector and exact identity set into its row', () => {
  const tree = source('src/gateway/server-methods/sessions-read-by-key.ts');
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  expect(calls.some(call => ts.isCallExpression(call.expression) &&
    call.expression.expression.getText(tree) === 'prepareSessionRowPublication' &&
    call.arguments.some(argument => ts.isCallExpression(argument) &&
      argument.expression.getText(tree) === 'createVisibleActiveSessionRunProjector' &&
      argument.arguments.map(value => value.getText(tree)).join(',') ===
        'read.state.rowContext.projectedAgentRuns,undefined,context.resolveGatewayContext,read.physicalPaths'))).toBe(true);
  expect(calls.some(call => call.expression.getText(tree) === 'presentation.present' &&
    call.arguments.map(argument => argument.getText(tree)).join(',') === 'record,presentationOptions')).toBe(true);
  const presentation = source('src/gateway/session-row-presentation.ts');
  const properties: ts.PropertyAssignment[] = [];
  const collect = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText(presentation) === 'activeRunIds') properties.push(node);
    ts.forEachChild(node, collect);
  };
  collect(presentation);
  expect(properties).toHaveLength(1);
  expect(properties[0].initializer.getText(presentation)).toBe('run.runIds');
});
