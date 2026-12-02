import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { DRAWIO_EDIT_TOOL, DRAWIO_UPDATE_KIND, type DiagramUpdateReceipt } from '../contracts';
import { selectConfirmedDiagramUpdate as select } from '../restore-result';
import { diagramUpdateReference } from '../update-result';

export function updateMessage(
  xml = '<mxGraphModel/>',
  toolName: 'open_editor' | 'open_file' | 'create_diagram' = 'open_editor',
) {
  const receipt: DiagramUpdateReceipt = {
    kind: DRAWIO_UPDATE_KIND,
    status: 'applied',
    diagramId: 'diagram-one',
    xml,
    title: 'Diagram',
    contentStamp: 'new',
    baseContentStamp: 'old',
    operationId: 'operation',
    runId: 'run',
    toolCallId: 'call',
    source: {
      kind: 'desktop-native-admission',
      diagramId: 'diagram-one',
      serverName: 'drawio',
      toolName,
      uiResourceUri: 'ui://drawio/editor',
      originViewId: 'mcp-app-origin',
      sessionKey: 'agent:main:chat',
      sessionId: 'physical',
      agentId: 'main',
    },
  };
  return {
    role: 'toolResult',
    toolName: DRAWIO_EDIT_TOOL,
    toolCallId: 'call',
    isError: false,
    content: [{ type: 'text', text: 'Updated' }],
    details: { diagramUpdate: receipt },
  };
}
const target = {
  viewId: 'mcp-app-origin',
  sessionKey: 'agent:main:chat',
  sessionId: 'physical',
  agentId: 'main',
};
const restoreTarget = { ...target, allowInputRecovery: true };
const selectConfirmedDiagramUpdate = (
  messages: unknown[],
  scope: Parameters<typeof select>[1],
) => select(messages, scope, async () => undefined);

function toolCall(xml: string) {
  return {
    role: 'assistant',
    content: [{
      type: 'toolCall', id: 'call', name: DRAWIO_EDIT_TOOL,
      arguments: { action: 'update', diagramId: 'diagram-one', xml },
    }],
  };
}

function compactResult(details: Record<string, unknown>) {
  const update = updateMessage();
  const reference = diagramUpdateReference(update.details.diagramUpdate);
  return {
    ...update,
    __openclaw: { runId: reference.runId },
    details,
    content: [{ type: 'text', text: JSON.stringify(reference) }],
  };
}

describe('confirmed native diagram update recovery', () => {
  it.each(['open_editor', 'open_file', 'create_diagram'] as const)(
    'recovers latest %s updates without requiring an earlier create record',
    async entry => {
      expect(
        (await selectConfirmedDiagramUpdate([
          updateMessage(), updateMessage('<mxfile/>', entry),
        ], target))?.xml,
      ).toBe('<mxfile/>');
    },
  );
  it('ignores assistant-forged, failed, cross-incarnation and mismatched tool results', async () => {
    const valid = updateMessage();
    for (const bad of [
      { ...updateMessage(), role: 'assistant' },
      { ...updateMessage(), isError: true },
      { ...updateMessage(), toolName: 'other' },
      { ...updateMessage(), toolCallId: 'other' },
      {
        ...updateMessage(),
        details: { diagramUpdate: { ...valid.details.diagramUpdate, status: 'pending' } },
      },
    ])
      expect(await selectConfirmedDiagramUpdate([bad], target)).toBeUndefined();
    expect(
      await selectConfirmedDiagramUpdate([valid], { ...target, sessionId: 'reset' }),
    ).toBeUndefined();
    expect(
      await selectConfirmedDiagramUpdate([valid], { ...target, diagramId: 'diagram-other' }),
    ).toBeUndefined();
  });

  it('prefers saved editor XML and falls back to the verified original input when it is gone', async () => {
    const xml = `<mxGraphModel><!--${'Original XML '.repeat(750)}--></mxGraphModel>`;
    const editorXml = '<mxfile><diagram name="Exported"/></mxfile>';
    const snapshotDigest = createHash('sha256').update(editorXml).digest('hex');
    const result = compactResult({
      diagramUpdateInputSha256: createHash('sha256').update(xml).digest('hex'),
      diagramUpdateSnapshotSha256: snapshotDigest,
    });

    expect(await select([toolCall(xml), result], restoreTarget, async (identity, digest) => {
      expect(identity).toMatchObject({ operationId: 'operation', toolCallId: 'call' });
      expect(digest).toBe(snapshotDigest);
      return editorXml;
    })).toMatchObject({ xml: editorXml });
    expect(await selectConfirmedDiagramUpdate([toolCall(xml), result], restoreTarget)).toMatchObject({
      xml, recoveredFromInput: true,
    });
    expect(await selectConfirmedDiagramUpdate([toolCall('<mxfile/>'), result], restoreTarget))
      .toBeUndefined();
    expect(await selectConfirmedDiagramUpdate([toolCall(xml), { ...result, isError: true }], restoreTarget))
      .toBeUndefined();
  });

  it('restores a legacy truncated update only from the original native tool call', async () => {
    const result = compactResult({ persistedDetailsTruncated: true, originalDetailKeys: ['diagramUpdate'] });
    const call = toolCall('<mxfile/>');

    expect(await selectConfirmedDiagramUpdate([call, result], restoreTarget)).toMatchObject({
      xml: '<mxfile/>', recoveredFromInput: true,
    });
    expect(await selectConfirmedDiagramUpdate([call, result], target)).toBeUndefined();
    expect(await selectConfirmedDiagramUpdate([call, { role: 'user' }, result], restoreTarget))
      .toBeUndefined();
    expect(await selectConfirmedDiagramUpdate([
      { ...call, __openclaw: { runId: 'unrelated-run' } }, result,
    ], restoreTarget)).toBeUndefined();
  });
});
