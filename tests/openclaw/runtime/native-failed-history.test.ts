import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test } from 'vitest';

import { normalizeGatewayHistoryForDisplay } from '../../../src/renderer/libs/openclaw-chat/pipeline/history-display-normalizer';
import { isFailedRunMessage, readFailedRunMessageText } from '../../../src/shared/openclaw/runFailureDisplay';

const dist = path.join(
  path.resolve(
    process.env.OPENCLAW_TEST_NATIVE_RUNTIME_DIR ??
      process.env.OPENCLAW_RUNTIME_DIR ?? 'vendor/openclaw-runtime/current',
  ),
  'dist',
);
const projectionFile = fs.existsSync(dist)
  ? fs
      .readdirSync(dist)
      .find(
        name =>
          /^chat-display-projection\.core-.*\.mjs$/u.test(name) &&
          fs
            .readFileSync(path.join(dist, name), 'utf8')
            .includes('function projectChatDisplayMessages('),
      )
  : undefined;

if (process.env.OPENCLAW_RUNTIME_CONTRACT_REQUIRED === '1' && !projectionFile) {
  throw new Error('Required native history projection is missing from the selected runtime.');
}

test.skipIf(!projectionFile)(
  'preserves admitted partial output and displays one failure from the exact native receipt',
  async () => {
    const filename = path.join(dist, projectionFile!);
    const native = await import(pathToFileURL(filename).href);
    const exportName = fs
      .readFileSync(filename, 'utf8')
      .match(/projectChatDisplayMessages as (\w+)/u)?.[1];
    expect(exportName).toBeTruthy();
    const message = {
      role: 'assistant',
      stopReason: 'error',
      errorMessage: 'Provider returned an incomplete or malformed tool call',
      content: [
        {
          type: 'thinking',
          thinking: 'Inspect the environment first.',
          thinkingSignature: 'reasoning_content',
        },
        {
          type: 'text',
          text: 'Checking the environment.',
          textSignature: '{"v":1,"id":"commentary-0","phase":"commentary"}',
        },
      ],
      openclawDelivery: { textPhaseRequiresTerminal: true },
      __openclaw: { id: 'native-failure', runId: 'run-failure', seq: 153 },
    };
    const partial = {
      ...message,
      content: [{ type: 'text', text: 'The first step completed.' }],
      openclawDelivery: undefined,
      __openclaw: { ...message.__openclaw, id: 'partial-failure', seq: 152 },
    };
    const receipt = {
      role: 'custom',
      customType: 'run-failed-before-reply',
      content: 'The request failed after retries.',
      details: { runId: 'run-failure', error: 'PRIVATE_PROVIDER_ERROR' },
      __openclaw: { id: 'terminal-failure', seq: 154 },
    };
    const input = [partial, message, receipt];
    const before = structuredClone(input);
    const options = {
      maxChars: 500_000,
      includeCommentaryFallbacks: true,
    };
    const pending = native[exportName!]([partial, message], options);
    expect(pending.some(isFailedRunMessage)).toBe(false);
    const projected = native[exportName!](input, options);
    const normalized = await normalizeGatewayHistoryForDisplay(projected, {
      sessionKey: 'session-1',
    });

    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toMatchObject({
      role: 'assistant',
      content: partial.content,
      __openclaw: partial.__openclaw,
    });
    expect(normalized.filter(isFailedRunMessage)).toEqual([normalized[1]]);
    expect(readFailedRunMessageText(normalized[1])).toBe(receipt.content);
    expect(normalized[1]).toMatchObject({ openclawRunError: { runId: 'run-failure' } });
    expect(input).toEqual(before);
    expect(JSON.stringify(normalized)).not.toMatch(
      /Inspect the environment first|Checking the environment|thinkingSignature|PRIVATE_PROVIDER_ERROR/u,
    );

    const attachment = {
      type: 'attachment',
      attachment: {
        url: 'https://example.test/report.pdf',
        kind: 'document',
        label: 'report.pdf',
        mimeType: 'application/pdf',
      },
    };
    const withDisplayAttachment = {
      ...message,
      content: [{ type: 'text', text: 'Partial reply' }],
      openclawDisplayContent: [{ type: 'text', text: 'Partial reply' }, attachment],
    };
    const displayProjection = native[exportName!]([withDisplayAttachment, receipt], options);
    expect(JSON.stringify(displayProjection)).toContain('report.pdf');

    const fallbackOnly = {
      ...message,
      content: [{ type: 'text', text: '[assistant turn failed before producing content]' }],
    };
    const failedProjection = native[exportName!]([fallbackOnly, receipt], options);
    const failedNormalized = await normalizeGatewayHistoryForDisplay(failedProjection, {
      sessionKey: 'session-1',
    });
    expect(failedNormalized).toHaveLength(1);
    expect(isFailedRunMessage(failedNormalized[0])).toBe(true);
    expect(readFailedRunMessageText(failedNormalized[0])).toBe(receipt.content);
    expect(JSON.stringify(failedNormalized)).not.toContain(
      '[assistant turn failed before producing content]',
    );
  },
  // Cold imports traverse the complete published native module graph.
  30_000,
);
