import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { describe, expect, it } from 'vitest';

const { TARGET, IDENTITY, transform, verifyCurrent } = require('../../../../scripts/patches/v2026.10.7/052-subagent-settle-context.cjs').__testing as {
  TARGET: string;
  IDENTITY: string;
  transform: (source: string) => string;
  verifyCurrent: (source: string, nativeIdentity?: string) => void;
};
const { functionRange } = require('../../../../scripts/patches/v2026.10.7/prepared-read-patch-shapes.js') as {
  functionRange: (source: string, name: string) => { text: string };
};

const requestedRuntime = process.env.OPENCLAW_PRISTINE_DIR;
const runtime = requestedRuntime ?? ['build/upgrade-audit/v2026.10.7/dependency-snapshot', 'vendor/openclaw-runtime/current']
  .find(dir => fs.existsSync(path.join(dir, TARGET)));
const required = process.env.OPENCLAW_RUNTIME_CONTRACT_REQUIRED === '1';
const requester = 'agent:main:main';

function readSources() {
  if (!runtime) throw new Error('Settlement context validation needs an OpenClaw runtime');
  const manifest = JSON.parse(fs.readFileSync(path.join(runtime, 'package.json'), 'utf8'));
  expect([manifest.name, manifest.version]).toEqual(['openclaw', '2026.10.7']);
  return {
    prompt: fs.readFileSync(path.join(runtime, TARGET), 'utf8'),
    identity: fs.readFileSync(path.join(runtime, 'dist', IDENTITY), 'utf8'),
    scope: fs.readFileSync(path.join(runtime, 'dist/subagent-session-read-scope-BxmKFZMd.mjs'), 'utf8'),
    numbers: fs.readFileSync(path.join(runtime, 'dist/number-coercion-CkhMiRw8.mjs'), 'utf8'),
  };
}

function child(runId: string, delivery: 'pending' | 'delivered', batch: string[], nextAttemptAt?: number) {
  return {
    runId,
    task: `task:${runId}`,
    childSessionKey: `agent:main:subagent:${runId}`,
    createdAt: 500,
    requesterSessionKey: requester,
    requesterAgentId: 'main',
    requesterStorePath: 'fixture-store',
    execution: { status: 'terminal', endedAt: 1_000 },
    completion: { required: true },
    delivery: { status: delivery },
    requesterSettleWake: { status: 'dispatching', batchRunIds: batch, attemptCount: 2, nextAttemptAt },
  };
}

type Child = ReturnType<typeof child>;
type ReadIndex = { latestRunsByChildSessionKey: Map<string, Child> };

function promptFixture(sources: ReturnType<typeof readSources>, patch: boolean) {
  const batch = ['delivered', 'pending', 'retry'];
  const rows = new Map([
    child('delivered', 'delivered', batch),
    child('pending', 'pending', batch),
    child('retry', 'pending', batch, 2_000),
    child('independent', 'pending', ['independent']),
  ].map(row => [row.runId, row]));
  const source = patch ? transform(sources.prompt) : sources.prompt;
  const owners = [
    functionRange(sources.numbers, 'asFiniteNumber').text,
    ...['buildAnnounceIdempotencyKey', 'buildRequesterSettleWakeIdentity', 'isRequesterSettleWakeForRun']
      .map(name => functionRange(sources.identity, name).text),
    ...['getSubagentRunIdentity', 'isSameSubagentRun', 'normalizeGeneration']
      .map(name => functionRange(sources.scope, name).text),
    ...['quotePromptData', 'hasOutstandingCompletion', 'formatPendingResult']
      .map(name => functionRange(source, name).text),
    'const RECENT_PROMPT_MAX_ENTRIES = 8, PENDING_RESULT_MAX_ENTRIES = 8, PENDING_RESULT_MAX_CHARS = 2000;',
    ...['buildActiveSubagentRuntimeContext', 'buildRuntimeFactsContext']
      .map(name => `async ${functionRange(source, name).text}`),
  ].join('\n');
  // Run the actual prompt and identity owners. Substitute only the session and
  // registry reads, result text, and other unrelated runtime facts.
  const native = vm.runInNewContext(`${owners}\n;({ buildRuntimeFactsContext, buildRequesterSettleWakeIdentity });`, {
    sanitizeForPromptLiteral: (value: string) => value,
    truncateUtf16Safe: (value: string, limit: number) => value.slice(0, limit),
    resolveSubagentCompletionResultText: (row: Child) => `finding:${row.runId}`,
    resolveMainSessionAlias: () => ({ alias: 'main' }),
    resolveInternalSessionKey: ({ key }: { key: string }) => key,
    resolvePhysicalSessionStorePath: () => 'fixture-store',
    isSubagentRunVisibleToSession: () => true,
    subagentRuns: rows,
    buildSubagentRunReadIndexFromRuns: () => ({
      latestRunsByChildSessionKey: new Map([...rows.values()].map(row => [row.childSessionKey, row])),
    }),
    withSubagentRunReadSnapshot: (
      _: unknown,
      select: (rows: Map<string, Child>) => { index: ReadIndex },
      read: (context: { index: ReadIndex }, rows: Map<string, Child>) => unknown,
    ) => read(select(rows), rows),
    captureSubagentListReadContext: () => ({}),
    buildSubagentList: () => ({ active: [], recent: [] }),
    buildMediaTaskRuntimeContext: () => undefined,
  }) as {
    buildRuntimeFactsContext: (params: Record<string, unknown>) => Promise<{ text: string }[]>;
    buildRequesterSettleWakeIdentity: (params: Record<string, unknown>) => { runId: string };
  };
  const id = (attemptIndex: number) => native.buildRequesterSettleWakeIdentity({
    requesterSessionKey: requester, requesterAgentId: 'main', batchRunIds: batch, attemptIndex,
  }).runId;
  const findings = async (runId?: string) => (await native.buildRuntimeFactsContext({
    cfg: {}, executionHost: false, capabilityToolNames: new Set<string>(), sessionKey: requester, agentId: 'main', runId,
  })).flatMap(({ text }) => text.match(/finding:\w+/gu) ?? []);
  return { id, findings };
}

const allFindings = ['finding:delivered', 'finding:independent', 'finding:pending', 'finding:retry'];

describe.skipIf(!runtime && !requestedRuntime && !required)('native subagent settlement context', () => {
  it('reproduces the same results on successive requests of a single native retry before the fix', async ({ skip }) => {
    const sources = readSources();
    if (transform(sources.prompt) === sources.prompt) skip('pristine negative control');
    const native = promptFixture(sources, false);

    for (let request = 0; request < 3; request++) {
      expect(await native.findings(native.id(1))).toEqual(allFindings);
    }
  });

  it('omits only results carried by the current wake and retains scheduled replay and independent findings', async () => {
    const native = promptFixture(readSources(), true);

    expect(await native.findings(native.id(1))).toEqual(['finding:independent', 'finding:retry']);
    expect(await native.findings(native.id(0))).toEqual(allFindings);
    expect(await native.findings()).toEqual(allFindings);
    expect(await native.findings('ordinary-turn')).toEqual(allFindings);
  });

  it('rejects partial wiring or a run ID from outside the admitted attempt', () => {
    const source = transform(readSources().prompt);
    const prepare = functionRange(source, 'prepareEmbeddedAttemptPromptContext').text;
    const context = functionRange(source, 'buildActiveSubagentRuntimeContext').text;

    expect(transform(source)).toBe(source);
    expect(() => transform(source.replace('runId: params.runId,\n\t\tincludeSpawnContext:', 'includeSpawnContext:'))).toThrow();
    expect(() => transform(source.replace('sessionId: attempt.sessionId,\n\t\trunId: attempt.runId,\n\t\tagentId:',
      'sessionId: foreign.sessionId,\n\t\trunId: foreign.runId,\n\t\tagentId:'))).toThrow();
    expect(() => transform(source.replace(prepare, prepare.replace('\tconst { attempt } = input;',
      '\t/*\n\tconst { attempt } = input;\n\t*/\n\tconst { attempt } = { attempt: { ...input.attempt, runId: undefined } };')))).toThrow();
    expect(() => transform(source.replace(prepare, prepare.replace('sessionKey: attempt.sessionKey,\n\t\tsessionId: attempt.sessionId,',
      'sessionKey: foreign.sessionKey,\n\t\tsessionId: attempt.sessionId,')))).toThrow();
    expect(() => transform(source.replace(context, context.replace('left.runId > right.runId ? 1 : 0));',
      'left.runId > right.runId ? 1 : 0)).concat(visible.filter(hasOutstandingCompletion));')))).toThrow();
  });

  it('checks the native identity helper and the corresponding esbuild-renamed bindings', () => {
    const sources = readSources();
    const identity = functionRange(sources.identity, 'isRequesterSettleWakeForRun').text;
    const source = transform(sources.prompt)
      .replace(`import { s as isRequesterSettleWakeForRun } from "./${IDENTITY}";\n`, '')
      .replace(/\b(visible|snapshot|pending)\b/gu, name => `${name}3`)
      .replace(/(?<!\.)\bagentId\b(?=\s*[),;=])/gu, 'agentId4')
      .replace('{ index }, snapshot3', '{ index: index6 }, snapshot3');

    expect(() => verifyCurrent(`${identity}\n${source}`, identity)).not.toThrow();
    expect(() => verifyCurrent(`${identity}\n${source.replace('runsById: snapshot3', 'runsById: snapshot2')}`, identity)).toThrow();
    expect(() => verifyCurrent(`function isRequesterSettleWakeForRun() { return true; }\n${source}`, identity)).toThrow();
  });
});
