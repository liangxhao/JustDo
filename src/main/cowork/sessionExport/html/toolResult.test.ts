import { expect, test } from 'vitest';

import { readSessionExportToolResult } from './toolResult';

test('exports the native command result without its structured envelope or hidden OSC destination', () => {
  const result = readSessionExportToolResult({
    result: {
      content: [{ type: 'text', text: '\x1b[31m<shown>\x1b[0m\x1b]8;;https://example.test/private\x07link\x1b]8;;\x07' }],
      details: { aggregated: 'internal details' },
    },
  }, { name: 'tool_call', input: { id: 'openclaw:core:exec' } });
  expect(result.output).toBe('<shown>link');
  expect(result.outputHtml).toBe('<span style="color:#f92672;font-weight:inherit">&lt;shown&gt;</span>link');
  expect(result.failed).toBe(false);
});

test('respects the native command outcome without changing generic business text', () => {
  const result = {
    isError: false,
    content: [{ type: 'text', text: '\x1b[1mTool not found\x1b[0m' }],
  };
  expect(readSessionExportToolResult(result, { name: 'bash' })).toMatchObject({
    output: 'Tool not found',
    failed: false,
  });
  expect(readSessionExportToolResult(result, { name: 'browser' })).toEqual({
    output: '\x1b[1mTool not found\x1b[0m',
    error: null,
    failed: false,
  });
  expect(readSessionExportToolResult({
    isError: false,
    content: [{ type: 'text', text: 'Tool not found' }],
  }, { name: 'exec' }).failed).toBe(false);
  expect(readSessionExportToolResult({
    content: [{ type: 'text', text: 'Tool not found' }],
  }, { name: 'browser' }).failed).toBe(true);
});

test('keeps the public text and native failure when an image result is displayed separately', () => {
  const image = { type: 'image', artifactId: 'artifact_transcript_image_fixture' };
  const media = [{ type: 'text', text: 'Public explanation' }, image];
  expect(readSessionExportToolResult({
    result: { content: media, status: 'failed' },
  }, { name: 'image_tool', mediaContent: media })).toEqual({
    output: 'Public explanation',
    error: null,
    failed: true,
  });
  expect(readSessionExportToolResult({ content: [image] }, {
    name: 'image_tool', mediaContent: [image],
  })).toEqual({ output: null, error: null, failed: false });
});
