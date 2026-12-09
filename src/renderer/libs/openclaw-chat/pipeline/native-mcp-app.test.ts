import { describe, expect, it } from 'vitest';

import {
  decodeMcpAppLaunch,
  decodeMcpAppQuestionPreview,
  decodeNativeMcpAppHistoryResult,
  decodeNativeMcpAppResult,
  isNativeMcpAppPreview,
  readFailedNativeMcpAppHistoryDescriptor,
  readNativeMcpAppIdentity,
} from './native-mcp-app';

const descriptor = {
  viewId: 'mcp-app-view',
  serverName: 'demo',
  toolName: 'show',
  uiResourceUri: 'ui://demo/app',
  toolCallId: 'call-1',
};
const preview = {
  kind: 'canvas',
  mcpApp: descriptor,
  view: { id: descriptor.viewId, title: 'Demo' },
  presentation: { target: 'assistant_message', sandbox: 'scripts' },
};
const result = { details: { mcpServer: 'demo', mcpTool: 'show', mcpAppPreview: preview } };

describe('native MCP App admission', () => {
  it('captures native identity and refuses mutation or deserialized copies for editing admission', () => {
    const app = decodeNativeMcpAppResult(JSON.stringify(result), 'demo__show', 'call-1')!;
    expect(readNativeMcpAppIdentity(app)).toEqual(descriptor);
    expect(Object.isFrozen(readNativeMcpAppIdentity(app))).toBe(true);
    expect(readNativeMcpAppIdentity({ ...app })).toBeUndefined();
    app.descriptor!.serverName = 'drawio';
    expect(readNativeMcpAppIdentity(app)).toBeUndefined();
  });

  it('admits authenticated question view references without fabricating tool descriptors', () => {
    const app = decodeMcpAppQuestionPreview({
      preview: { viewId: 'question-preview' },
      title: 'Preview',
    });
    expect(isNativeMcpAppPreview(app)).toBe(true);
    expect(app?.descriptor).toBeNull();
    expect(isNativeMcpAppPreview({ ...app })).toBe(false);
    expect(
      decodeMcpAppQuestionPreview({ preview: { viewId: '../foreign' }, title: 'Preview' }),
    ).toBeUndefined();
    expect(
      decodeMcpAppQuestionPreview({ preview: { viewId: 'question-preview' } }),
    ).toBeUndefined();
  });
  it('admits a canonical MCP result with its exact native tool call identity', () => {
    const app = decodeNativeMcpAppResult(JSON.stringify(result), 'demo__show', 'call-1');
    expect(app?.viewId).toBe(descriptor.viewId);
    expect(isNativeMcpAppPreview(app)).toBe(true);
    expect(isNativeMcpAppPreview({ ...app })).toBe(false);
  });

  it.each([
    { isError: true },
    { ok: false },
    { status: 'error' },
    { status: 'failed' },
    { details: { ...result.details, status: 'error' } },
  ])(
    'uses explicit native failure only to identify a placeholder, never to admit a view %#',
    failure => {
      const source = { role: 'toolResult', ...result, ...failure };
      const identity = readFailedNativeMcpAppHistoryDescriptor(source, 'demo__show', 'call-1');
      expect(identity).toEqual(descriptor);
      expect(isNativeMcpAppPreview(identity)).toBe(false);
      expect(decodeNativeMcpAppHistoryResult(source, 'demo__show', 'call-1')).toBeUndefined();
      expect(
        readFailedNativeMcpAppHistoryDescriptor(source, 'demo__show', 'other'),
      ).toBeUndefined();
    },
  );

  it('rejects forged tool identities, failures and embedded prose', () => {
    expect(
      decodeNativeMcpAppResult(JSON.stringify(result), 'show_widget', 'call-1'),
    ).toBeUndefined();
    expect(decodeNativeMcpAppResult(JSON.stringify(result), 'demo__show', 'other')).toBeUndefined();
    expect(
      decodeNativeMcpAppResult(
        JSON.stringify({ ...result, isError: true }),
        'demo__show',
        'call-1',
      ),
    ).toBeUndefined();
    expect(
      decodeNativeMcpAppResult(
        JSON.stringify({ text: JSON.stringify(result) }),
        'demo__show',
        'call-1',
      ),
    ).toBeUndefined();
    expect(
      decodeNativeMcpAppResult(
        JSON.stringify({ details: { ...result.details, mcpServer: 'forged' } }),
        'demo__show',
        'call-1',
      ),
    ).toBeUndefined();
  });

  it('admits only a matching authenticated manual launch response', () => {
    expect(decodeMcpAppLaunch({ viewId: descriptor.viewId, preview })?.descriptor).toEqual(
      descriptor,
    );
    expect(decodeMcpAppLaunch({ viewId: 'other', preview })).toBeUndefined();
    expect(decodeMcpAppLaunch({ preview })).toBeUndefined();
  });

  it.each(['dispatch_action', 'tool_call'])('checks the resolved MCP identity for %s', dispatcher => {
    const envelope = {
      tool: { source: 'mcp', mcp: { serverName: 'demo', toolName: 'show' } },
      result,
    };
    expect(
      decodeNativeMcpAppResult(JSON.stringify(envelope), dispatcher, 'dispatcher-call')?.viewId,
    ).toBe(descriptor.viewId);
    expect(
      decodeNativeMcpAppResult(
        JSON.stringify({
          ...envelope,
          tool: { ...envelope.tool, mcp: { serverName: 'other', toolName: 'show' } },
        }),
        dispatcher,
        'dispatcher-call',
      ),
    ).toBeUndefined();
  });
});
