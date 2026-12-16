import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { afterEach, expect, test, vi } from 'vitest';

import { registerProductDocumentation } from '../product-documentation';

type Middleware = Parameters<OpenClawPluginApi['registerAgentToolResultMiddleware']>[0];
type Tool = { execute: (id: string, args: object) => Promise<{ content: { text: string }[] }> };

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'product-docs-'));
  roots.push(runtime);
  const rootDir = path.join(runtime, 'dist/extensions/runtime-services');
  fs.mkdirSync(rootDir, { recursive: true });
  fs.mkdirSync(path.join(runtime, 'docs/desktop'), { recursive: true });
  fs.writeFileSync(path.join(runtime, 'docs/docs.json'), JSON.stringify({
    navigation: { groups: [{ pages: ['desktop/index', 'desktop/skills', 'tools/skills', 'desktop/../private'] }] },
  }));
  fs.writeFileSync(path.join(runtime, 'docs/desktop/index.md'), '# Product guides');
  fs.writeFileSync(path.join(runtime, 'docs/desktop/skills.md'), '# Managed skill discovery');
  const registerTool = vi.fn();
  const registerAgentToolResultMiddleware = vi.fn();
  registerProductDocumentation({ rootDir, registerTool, registerAgentToolResultMiddleware });
  return {
    tool: registerTool.mock.calls[0][0] as Tool,
    middleware: registerAgentToolResultMiddleware.mock.calls[0][0] as Middleware,
    middlewareOptions: registerAgentToolResultMiddleware.mock.calls[0][1],
  };
}

test('serves the published guide index and indexed desktop pages by topic only', async () => {
  const { tool } = fixture();

  expect((await tool.execute('index', {})).content[0].text).toBe('# Product guides');
  expect((await tool.execute('skills', { page: 'skills' })).content[0].text).toBe('# Managed skill discovery');
  await expect(tool.execute('outside', { page: '../private' })).rejects.toThrow('Unknown product guide');
  await expect(tool.execute('native', { page: 'tools/skills' })).rejects.toThrow('Unknown product guide');
});

test('clarifies skill storage only for the native personal library description', async () => {
  const { middleware, middlewareOptions } = fixture();
  const details = { id: 'openclaw:core:skill_library', name: 'skill_library', source: 'openclaw', sourceName: 'core' };
  const result = { content: [{ type: 'text' as const, text: JSON.stringify(details) }], details };
  const event = { toolName: 'tool_describe', toolCallId: 'describe', args: { id: details.id }, result };
  const context = { runtime: 'openclaw' as const };

  const amended = await middleware(event, context);

  expect(middlewareOptions).toEqual({ matcher: ['tool_describe'], runtimes: ['openclaw'] });
  expect(amended?.result?.details).toBe(details);
  expect(amended?.result?.content[0]).toBe(result.content[0]);
  expect(amended?.result?.content[1]).toMatchObject({ type: 'text', text: expect.stringContaining('product_docs with page "skills"') });
  await expect(Promise.resolve(middleware({ ...event, result: { ...result, details: { ...details, source: 'mcp' } } }, context))).resolves.toBeUndefined();
});
