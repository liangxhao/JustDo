import { expect, it } from 'vitest';

import { buildKnowledgeMemoryPrompt } from '../src/memory-prompt.js';

it('points to on-demand workflows without a standing Knowledge section', () => {
  const lines = buildKnowledgeMemoryPrompt({
    availableTools: new Set([
      'knowledge_grep', 'knowledge_lookup', 'knowledge_record', 'knowledge_remember',
      'knowledge_save_page', 'knowledge_status', 'knowledge_ontology', 'knowledge_recall',
    ]),
    citationsMode: 'auto',
    projectKey: 'github.com:example/repo',
  });
  const prompt = lines.join('\n');

  expect(prompt).not.toContain('## Knowledge Memory');
  expect(prompt.length).toBeLessThan(600);
  expect(prompt).toContain('knowledge_grep');
  expect(prompt).toContain('knowledge_record');
  expect(prompt).toContain('knowledge-recall');
  expect(prompt).toContain('knowledge-capture');
  expect(prompt).toContain('only when the owner requests automatic recall');
  expect(prompt).toContain('`github.com:example/repo`');
});

it('uses only admitted tools and preserves the citation setting', () => {
  const lines = buildKnowledgeMemoryPrompt({
    availableTools: new Set(['knowledge_record']),
    citationsMode: 'off',
  });
  const prompt = lines.join('\n');

  expect(prompt).toContain('knowledge_record');
  expect(prompt).toContain('Omit Knowledge citations unless requested.');
  expect(prompt).not.toMatch(/knowledge_(grep|lookup|remember|recall)|knowledge-correct/u);
  expect(buildKnowledgeMemoryPrompt({ availableTools: new Set() })).toEqual([]);
});

it('uses the correction workflow when the user replaces an existing claim', () => {
  const lines = buildKnowledgeMemoryPrompt({
    availableTools: new Set(['knowledge_grep', 'knowledge_remember', 'knowledge_correct']),
  });

  expect(lines).toEqual(expect.arrayContaining([
    expect.stringContaining('use `knowledge_remember` for new lasting decisions'),
    'Follow the knowledge-correct skill for changes to existing claims.',
  ]));
});
