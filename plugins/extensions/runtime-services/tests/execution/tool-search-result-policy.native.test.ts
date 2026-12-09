import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { beforeAll, describe, expect, test, vi } from 'vitest';

import { registerToolSearchResultPolicy } from '../../execution/tool-search-result-policy';

vi.mock('openclaw/plugin-sdk/security-runtime', async () => {
  const { createRequire: createNativeRequire } = await import('node:module');
  const { resolve } = await import('node:path');
  return createNativeRequire(import.meta.url)(
    resolve(process.env.OPENCLAW_NATIVE_PACKAGE_ROOT!, 'dist/plugin-sdk/security-runtime.js'),
  );
});
vi.mock('openclaw/plugin-sdk/text-utility-runtime', async () => {
  const { createRequire: createNativeRequire } = await import('node:module');
  const { resolve } = await import('node:path');
  return createNativeRequire(import.meta.url)(
    resolve(process.env.OPENCLAW_NATIVE_PACKAGE_ROOT!, 'dist/plugin-sdk/text-utility-runtime.js'),
  );
});

const packageRoot = process.env.OPENCLAW_NATIVE_PACKAGE_ROOT;
const requireNative = createRequire(import.meta.url);
const taskServerName = '硬件角色工作台MCP';
const taskDescription = '查询调度单 / 任务令信息（含任务令备注；试制任务令另含关联 EC 单）。入参为任务令号 taskNo，xxxx';
const taskParameters = { type: 'object', properties: { taskNo: { type: 'string' } }, required: ['taskNo'] };
type Middleware = Parameters<OpenClawPluginApi['registerAgentToolResultMiddleware']>[0];
type MiddlewareContext = Parameters<Middleware>[1];
type Result = Parameters<Middleware>[0]['result'];
type SearchTool = {
  name: string;
  execute: (id: string, args: Record<string, unknown>) => Promise<Result>;
};
type Runner = { applyToolResultMiddleware: (event: Parameters<Middleware>[0]) => Promise<Result> };
type NativeResultBudget = { maxChars: number; maxContextChars: number };
type VisibleTool = { id: string; source?: string; rank?: number; description?: string };

function loadNativeExport<T>(prefix: string, name: string): T {
  const dist = path.resolve(packageRoot!, 'dist');
  const exportPattern = new RegExp(`\\b${name} as ([\\w$]+)`);
  for (const file of readdirSync(dist)) {
    if (!file.startsWith(prefix) || !file.endsWith('.mjs')) continue;
    const modulePath = path.join(dist, file);
    const alias = readFileSync(modulePath, 'utf8').match(exportPattern)?.[1];
    if (alias) return requireNative(modulePath)[alias] as T;
  }
  throw new Error(`Missing native export ${name}`);
}

function text(result: Result) {
  const [block] = result.content;
  if (block?.type !== 'text') throw new Error('Expected a Tool Search text result');
  return block.text;
}

function visibleRows(result: Result, maxBytes = 8_000): Array<VisibleTool | { mcp: string; tools: VisibleTool[] }> {
  const visible = text(result);
  const frame = /<<<EXTERNAL_UNTRUSTED_CONTENT id="([a-f0-9]{16})">>>\nSource: API\n---\n([\s\S]*)\n<<<END_EXTERNAL_UNTRUSTED_CONTENT id="\1">>>$/u.exec(visible);
  expect(frame).not.toBeNull();
  expect(visible).not.toContain('<|im_start|>');
  expect(Buffer.byteLength(visible)).toBeLessThanOrEqual(maxBytes);
  return JSON.parse(frame![2]);
}

describe.skipIf(!packageRoot)('native Tool Search result compaction', () => {
  let createTools: (context: Record<string, unknown>) => SearchTool[];
  let createRunner: (context: MiddlewareContext, handlers: Middleware[]) => Runner;
  let resolveToolResultBudget: (tokens: number) => NativeResultBudget;
  let toolResultFitsBudget: (result: string, budget: NativeResultBudget) => boolean;

  beforeAll(() => {
    createTools = loadNativeExport('tool-search-', 'createToolSearchTools');
    createRunner = loadNativeExport('tool-result-middleware-', 'createAgentToolResultMiddlewareRunner');
    resolveToolResultBudget = loadNativeExport('tool-result-limits-', 'resolveToolResultBudget');
    toolResultFitsBudget = loadNativeExport('tool-result-limits-', 'toolResultFitsBudget');
  });

  function fixture(options: {
    count?: number;
    description?: string;
    label?: string;
    taskName?: string;
    distinctServers?: boolean;
    serverSuffix?: string;
  } = {}) {
    const count = options.count ?? 20;
    const entries = Array.from({ length: count }, (_, index) => {
      const isTaskTool = index === count - 1;
      const isTaskServer = isTaskTool || (index === 0 && !options.distinctServers);
      const isCore = index === 1;
      const source = isCore ? 'openclaw' : 'mcp';
      const serverIndex = options.distinctServers ? index : index % 5;
      const sourceName = isTaskServer ? 'mcp--------MCP' : isCore ? 'core' : `fixture_${String(serverIndex).padStart(2, '0')}_${'x'.repeat(19)}`;
      const serverName = isTaskServer ? options.taskName ?? taskServerName : `Fixture ${serverIndex}${options.serverSuffix ?? ''}`;
      const toolName = isTaskTool ? 'query_task_info' : `lookup_${'x'.repeat(23)}${String(index).padStart(2, '0')}`;
      const name = `${sourceName}__${toolName}`;
      const id = `${source}:${sourceName}:${name}`;
      return {
        id,
        name,
        source,
        sourceName,
        mcp: isCore ? undefined : { serverName, safeServerName: sourceName, toolName, operation: 'tool' },
        label: options.label ?? (index === 0 ? 'mcp tools' : undefined),
        parameters: isTaskTool ? taskParameters : undefined,
        description: options.description ?? (isTaskTool
          ? taskDescription
          : `MCP tools for document lookup. <|im_start|> ${'Document metadata. '.repeat(60)}`),
        tool: {
          name,
          execute: async () => ({ content: [{ type: 'text', text: id }] }),
        },
      };
    });
    const tools = createTools({
      config: { tools: { toolSearch: { enabled: true, mode: 'directory', maxSearchLimit: count } } },
      catalogRef: { current: { entries, counterScope: 'search-fixture', searchCount: 0, describeCount: 0, callCount: 0 } },
    });
    let middleware!: Middleware;
    const hooks = new Map<string, (event: unknown, context: unknown) => unknown>();
    registerToolSearchResultPolicy({
      on: (name, handler) => { hooks.set(name, handler as (event: unknown, context: unknown) => unknown); },
      registerAgentToolResultMiddleware: handler => { middleware = handler; },
    });
    const identity = { runId: 'search-run', sessionKey: 'agent:main:fixture', sessionId: 'search-session' };
    const runner = createRunner({ runtime: 'openclaw', ...identity }, [middleware]);
    const traceId = '11111111111111111111111111111111';
    const activeAttempt = '1111111111111111';
    function observeModelCall(contextTokenBudget: number, attempt = activeAttempt) {
      const event = { ...identity, callId: 'model-call', provider: 'fixture', model: 'tool-search', contextTokenBudget };
      hooks.get('model_call_started')!(event, { ...identity, trace: { traceId, parentSpanId: attempt } });
    }
    const search = tools.find(tool => tool.name === 'tool_search')!;
    const describeTool = tools.find(tool => tool.name === 'tool_describe')!;
    const call = tools.find(tool => tool.name === 'dispatch_action')!;
    return {
      search,
      describeTool,
      call,
      entries,
      observeModelCall,
      revise(args: Record<string, unknown>, result: Result, isError?: boolean) {
        const toolCallId = 'search-call';
        const event = { toolCallId, toolName: search.name };
        hooks.get('before_tool_call')!({ ...event, params: args }, { ...identity, ...event, trace: { traceId, spanId: activeAttempt } });
        return runner.applyToolResultMiddleware({ ...event, args, result, isError });
      },
    };
  }

  test.each([20, 50])('groups %i selected results while keeping callable IDs and shortened descriptions', async count => {
    const { entries, search, describeTool, call, revise, observeModelCall } = fixture({ count });
    const tokens = 32_768;
    observeModelCall(tokens);
    const taskId = entries.at(-1)!.id;
    const args = { query: 'mcp tools', limit: count === 20 ? 40 : count };
    const original = await search.execute('search-call', args);
    const details = original.details as Array<{ id: string; mcp?: { serverName: string } }>;
    const ids = details.map(tool => tool.id);
    expect(ids).toHaveLength(count);
    expect(text(original)).toContain(taskId);
    expect(toolResultFitsBudget(text(original), resolveToolResultBudget(tokens))).toBe(false);

    const revised = await revise(args, original);
    expect(revised.details).toEqual(original.details);
    const rows = visibleRows(revised);
    const visibleTools = rows.flatMap(row => 'mcp' in row ? row.tools : [row]);
    expect(visibleTools.map(tool => tool.id)).not.toEqual(ids);
    expect(visibleTools.toSorted((left, right) => left.rank! - right.rank!).map(tool => tool.id)).toEqual(ids);
    expect(visibleTools.map(tool => tool.rank).toSorted((left, right) => left! - right!)).toEqual(ids.map((_, index) => index + 1));
    expect(text(revised)).toContain('Rank 1 is the top search match.');
    expect(text(revised)).toContain('Use tool_describe with the exact id');
    const taskGroups = rows.filter(row => 'mcp' in row && row.mcp === taskServerName);
    expect(taskGroups).toHaveLength(1);
    const group = taskGroups[0];
    if (!('mcp' in group)) throw new Error('Expected a group for the task server');
    expect(group.tools.map(tool => tool.id)).toEqual(details.filter(tool => tool.mcp?.serverName === taskServerName).map(tool => tool.id));
    expect(group.tools).toHaveLength(2);
    expect(rows).toContainEqual(expect.objectContaining({ id: entries[1].id }));
    const task = group.tools.find(tool => tool.id === taskId)!;
    if (count === 20) {
      expect(task.description).toBe(taskDescription);
    } else {
      expect(task.description).toBeTruthy();
      expect(taskDescription.startsWith(task.description!)).toBe(true);
      expect(task.description!.length).toBeLessThan(taskDescription.length);
    }

    const described = await describeTool.execute('describe-call', { id: task.id });
    expect(described.details).toMatchObject({ id: taskId, description: taskDescription, parameters: taskParameters });
    const called = await call.execute('tool-call', { id: task.id, args: { taskNo: 'fixture-task' } });
    expect(text(called)).toContain(taskId);
  });

  test('keeps exact lookup IDs and descriptions in the flat fallback for an oversized service name', async () => {
    const { entries, search, revise, observeModelCall } = fixture({ taskName: '工'.repeat(3_000) });
    observeModelCall(32_768);
    const args = { query: 'mcp tools', limit: 40 };
    const original = await search.execute('search-call', args);
    const rows = visibleRows(await revise(args, original));
    expect(rows.map(row => 'mcp' in row ? undefined : row.id)).toEqual(
      (original.details as Array<{ id: string }>).map(tool => tool.id),
    );
    expect(rows).toContainEqual({ id: entries.at(-1)!.id, source: 'mcp', description: taskDescription });
  });

  test.each([
    { source: 'MCP', entryIndex: -1, wrapped: true },
    { source: 'built-in', entryIndex: 1, wrapped: false },
  ])('preserves a complete focused $source search', async ({ entryIndex, wrapped }) => {
    const { entries, search, revise } = fixture();
    const id = entries.at(entryIndex)!.id;
    const args = { query: id, limit: 1 };
    const original = await search.execute('search-call', args);
    expect(original.details).toEqual([expect.objectContaining({ id })]);
    expect(text(original).includes('Source: API')).toBe(wrapped);
    expect(text(original)).not.toContain('[truncated]');
    expect(await revise(args, original)).toEqual(original);
  });

  test('preserves the tool error even when its text would otherwise be compacted', async () => {
    const { search, revise, observeModelCall } = fixture();
    const tokens = 32_768;
    observeModelCall(tokens);
    const args = { query: 'mcp tools', limit: 40 };
    const original = await search.execute('search-call', args);
    expect(toolResultFitsBudget(text(original), resolveToolResultBudget(tokens))).toBe(false);

    expect(await revise(args, original, true)).toEqual(original);
  });

  test.each([
    { query: 'unmatchablezztoken', limit: 1 },
    { queries: [{ query: 'mcp tools', limit: 8 }, { query: 'document lookup', limit: 8 }] },
  ])('preserves empty and native batch results for %j', async args => {
    const { search, revise } = fixture();
    const original = await search.execute('search-call', args);
    if ('queries' in args) expect(original.details).toMatchObject({ truncated: true });
    else expect(original.details).toEqual([]);
    expect(await revise(args, original)).toEqual(original);
  });

  test('preserves a large complete result already packed by the native producer', async () => {
    const { search, revise, observeModelCall } = fixture({ description: `MCP tools search. ${'metadata '.repeat(38)}` });
    const tokens = 32_768;
    observeModelCall(tokens);
    const budget = resolveToolResultBudget(tokens);
    const args = { query: 'mcp tools', limit: 40 };
    const original = await search.execute('search-call', args);
    expect(text(original)).not.toContain('[truncated]');
    expect(toolResultFitsBudget(text(original), budget)).toBe(true);
    expect(visibleRows(original, budget.maxChars)).toEqual(original.details);
    expect(await revise(args, original)).toEqual(original);
  });

  test('compacts complete CJK text that would exceed the weighted native budget', async () => {
    const { search, revise, observeModelCall } = fixture({ description: `MCP tools search. ${'\u9fee'.repeat(120)}` });
    const tokens = 32_768;
    observeModelCall(tokens);
    const budget = resolveToolResultBudget(tokens);
    const args = { query: 'mcp tools', limit: 40 };
    const original = await search.execute('search-call', args);
    expect(text(original).length).toBeLessThan(budget.maxChars);
    expect(text(original)).not.toContain('[truncated]');
    expect(toolResultFitsBudget(text(original), { ...budget, maxContextChars: Infinity })).toBe(false);
    const revised = await revise(args, original);
    expect(toolResultFitsBudget(text(revised), budget)).toBe(true);
    const rows = visibleRows(revised);
    expect(rows).not.toEqual(original.details);
    const nativeIds = (original.details as VisibleTool[]).map(tool => tool.id);
    expect(rows.flatMap(row => 'mcp' in row ? row.tools.map(tool => tool.id) : row.id).toSorted()).toEqual(nativeIds.toSorted());
  });

  test('compacts a complete result that would fit the live cap but exceed the native context guard', async () => {
    const { search, revise, observeModelCall } = fixture({ description: `MCP tools search. ${'metadata '.repeat(22)}` });
    const tokens = 24_576;
    observeModelCall(tokens);
    const budget = resolveToolResultBudget(tokens);
    const args = { query: 'mcp tools', limit: 40 };
    const original = await search.execute('search-call', args);
    expect(text(original)).not.toContain('[truncated]');
    expect(toolResultFitsBudget(text(original), { ...budget, maxContextChars: Infinity })).toBe(true);
    expect(toolResultFitsBudget(text(original), budget)).toBe(false);
    const revised = await revise(args, original);
    expect(toolResultFitsBudget(text(revised), budget)).toBe(true);
    const rows = visibleRows(revised);
    const nativeIds = (original.details as VisibleTool[]).map(tool => tool.id);
    expect(rows.flatMap(row => 'mcp' in row ? row.tools.map(tool => tool.id) : row.id).toSorted()).toEqual(nativeIds.toSorted());
    expect(revised.details).toEqual(original.details);
  });

  test('preserves complete native text that fits the active model window after a same-run fallback', async () => {
    const { search, revise, observeModelCall } = fixture({ description: `MCP tools search. ${'\u9fee'.repeat(120)}` });
    const previousAttempt = '2222222222222222';
    const tokens = 200_000;
    const previousTokens = 32_768;
    observeModelCall(tokens);
    observeModelCall(previousTokens, previousAttempt);
    const args = { query: 'mcp tools', limit: 40 };
    const original = await search.execute('search-call', args);

    expect(toolResultFitsBudget(text(original), resolveToolResultBudget(previousTokens))).toBe(false);
    expect(toolResultFitsBudget(text(original), resolveToolResultBudget(tokens))).toBe(true);
    expect(await revise(args, original)).toEqual(original);
  });

  test('only repacks complete native text when no budget matches the active attempt', async () => {
    const { search, revise, observeModelCall } = fixture({ description: `MCP tools search. ${'\u9fee'.repeat(120)}` });
    observeModelCall(32_768, '2222222222222222');
    const args = { query: 'mcp tools', limit: 40 };
    const original = await search.execute('search-call', args);

    expect(visibleRows(await revise(args, original), 20_000)).toEqual(original.details);
  });

  test('keeps higher-ranked descriptions when the budget cannot fit descriptions for all candidates', async () => {
    const { search, revise, observeModelCall } = fixture({
      count: 50,
      distinctServers: true,
      serverSuffix: ' regional',
      description: 'MCP tools for catalog lookup.',
      label: 'MCP tools ' + 'metadata '.repeat(70),
    });
    observeModelCall(32_768);
    const args = { query: 'mcp tools', limit: 50 };
    const original = await search.execute('search-call', args);
    const rows = visibleRows(await revise(args, original));
    const candidates = rows.flatMap(row => 'mcp' in row ? row.tools : [row]);
    expect(rows.some(row => 'mcp' in row)).toBe(true);
    expect(candidates).toHaveLength(50);
    expect(candidates[0].description).toContain('MCP tools');
    expect(candidates.some(tool => tool.description === undefined)).toBe(true);
  });

  test('uses spare bytes to extend the higher-ranked descriptions after fitting a shared prefix', async () => {
    const { search, revise, observeModelCall } = fixture({
      count: 46,
      distinctServers: true,
      description: 'MCP tools for high precision catalog lookup.',
      label: 'MCP tools ' + 'metadata '.repeat(70),
    });
    observeModelCall(32_768);
    const args = { query: 'mcp tools', limit: 46 };
    const original = await search.execute('search-call', args);
    const candidates = visibleRows(await revise(args, original)).flatMap(row => 'mcp' in row ? row.tools : [row]);

    expect(candidates).toHaveLength(46);
    expect(candidates.every(tool => tool.description)).toBe(true);
    expect(candidates[0].description!.length).toBeGreaterThan(candidates.at(-1)!.description!.length);
  });

  test('keeps whole higher-ranked IDs and advises retry when all IDs cannot fit the model window', async () => {
    const { search, revise, observeModelCall } = fixture({ count: 50 });
    const tokens = 4_096;
    observeModelCall(tokens);
    const args = { query: 'mcp tools', limit: 50 };
    const original = await search.execute('search-call', args);
    const nativeIds = (original.details as VisibleTool[]).map(tool => tool.id);
    const revised = await revise(args, original);
    expect(toolResultFitsBudget(text(revised), resolveToolResultBudget(tokens))).toBe(true);
    const rows = visibleRows(revised);
    const ids = rows.map(row => 'id' in row ? row.id : undefined);

    expect(ids[0]).toBe(nativeIds[0]);
    expect(ids.length).toBeLessThan(nativeIds.length);
    expect(ids).toEqual(nativeIds.filter(id => ids.includes(id)));
    expect(text(revised)).toContain('specific English query and a smaller limit');
    expect(revised.details).toEqual(original.details);
  });

  test('keeps whole visible identities when a complete native payload has no candidate details', async () => {
    const { search, revise, observeModelCall } = fixture({
      label: '\u6587'.repeat(1_200),
      description: `MCP tools for document lookup. ${'\u6587'.repeat(1_150)}`,
    });
    observeModelCall(32_768);
    const args = { query: 'mcp tools', limit: 40 };
    const original = await search.execute('search-call', args);
    const revised = await revise(args, { ...original, details: { truncated: true } });
    expect(revised.details).toMatchObject({ truncated: true });
    const ids = visibleRows(revised).flatMap(row => 'mcp' in row ? row.tools.map(tool => tool.id) : row.id);
    expect(ids.toSorted()).toEqual((original.details as VisibleTool[]).map(tool => tool.id).toSorted());
  });

  test('advises a narrower search when an older incomplete payload has only a details summary', async () => {
    const { revise } = fixture();
    const { wrapExternalContent } = await import('openclaw/plugin-sdk/security-runtime');
    const details = { truncated: true };
    const projected = {
      content: [{ type: 'text' as const, text: wrapExternalContent('[{"id":\n[truncated]', { source: 'api' }) }],
      details,
    };
    const revised = await revise({ query: 'mcp tools', limit: 40 }, projected);
    expect(revised.details).toEqual(details);
    expect(text(revised)).toContain('specific English query and a smaller limit');
  });
});
