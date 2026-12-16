import { readFileSync, realpathSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

const DOCS_TOOL = 'product_docs';
const SKILL_LIBRARY_ID = 'openclaw:core:skill_library';

export function registerProductDocumentation(api: Pick<OpenClawPluginApi, 'rootDir' | 'registerTool' | 'registerAgentToolResultMiddleware'>): void {
  if (!api.rootDir) return;
  const pluginRoot = path.resolve(api.rootDir);
  const runtimeRoot = path.resolve(pluginRoot, '../../..');
  if (pluginRoot !== path.join(runtimeRoot, 'dist', 'extensions', 'runtime-services')) return;

  let guideRoot: string;
  let pages: string[];
  try {
    const docsRoot = path.join(realpathSync(runtimeRoot), 'docs');
    const indexFile = path.join(docsRoot, 'docs.json');
    guideRoot = path.join(docsRoot, 'desktop');
    if (realpathSync(indexFile) !== indexFile || realpathSync(guideRoot) !== guideRoot) return;
    const index = JSON.parse(readFileSync(indexFile, 'utf8')) as { navigation: { groups: { pages: string[] }[] } };
    pages = index.navigation.groups.flatMap(group => group.pages).flatMap(entry => {
      const match = /^desktop\/([a-z][a-z-]*)$/.exec(entry);
      return match ? [match[1]] : [];
    });
    if (!pages.includes('index')) return;
  } catch {
    return;
  }

  api.registerTool({
    name: DOCS_TOOL,
    label: 'Product Documentation',
    description: 'Read the desktop product guide for skill installation and discovery, settings, browser, tools, or external clients. Call this to verify product behavior or paths. Omit page for the guide index.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { page: { type: 'string', enum: pages } },
    } as never,
    async execute(_toolCallId, args) {
      const page = (args as { page?: unknown } | undefined)?.page ?? 'index';
      if (typeof page !== 'string' || !pages.includes(page)) throw new Error('Unknown product guide. Read the guide index for available pages.');
      const file = path.join(guideRoot, `${page}.md`);
      try {
        if (await realpath(file) !== file) throw new Error('Unexpected guide location');
        return { content: [{ type: 'text', text: await readFile(file, 'utf8') }], details: { page } };
      } catch {
        throw new Error('The bundled product guide is unavailable in this runtime.');
      }
    },
  });

  api.registerAgentToolResultMiddleware(({ isError, result }) => {
    if (isError) return;
    const tool = result.details as { id?: unknown; source?: unknown; sourceName?: unknown } | undefined;
    if (tool?.id !== SKILL_LIBRARY_ID || tool.source !== 'openclaw' || tool.sourceName !== 'core') return;
    return {
      result: {
        ...result,
        content: [...result.content, {
          type: 'text',
          text: `This library manages Gateway-owned skill revisions. For file-based skill installation or discovery, use ${DOCS_TOOL} with page "skills" when available. Directory listings alone do not establish which paths this runtime loads.`,
        }],
      },
    };
  }, { matcher: ['tool_describe'], runtimes: ['openclaw'] });
}
